/**
 * admin-v1 walk-in smoke tests — the verification gate for the Scheduling
 * walk-in flow (`createWalkIn`): one transactional encounter that creates an
 * appointment, bills the chosen catalog services, and takes payment, all
 * posting to the double-entry GL.
 *
 * Run with `doppler run -- pnpm --filter backend test` (gated on DATABASE_URL).
 * Every test runs inside `withRollback` (always rolled back; the shared dev DB
 * is never mutated) and asserts the actual journal lines — proving the books.
 */

import { randomUUID } from 'node:crypto'
import { Money } from '@denel/utils'
import { and, eq, inArray } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import {
  applicationScopes,
  appointments,
  doctors,
  invoiceLines,
  invoices,
  journalEntries,
  patientWallets,
  serviceDoctors,
  services,
  specialistBalances,
  specialistCommissions,
  treatmentTypes,
} from '../../src/db/schema'
import { createDraftPayment, postPayment } from '../../src/lib/payment-service'
import { getOrCreatePeriodFor } from '../../src/lib/period-service'
import { createWalkIn } from '../../src/lib/walk-in-service'
import { accountIdByCode, anyUserId, makePatient, makeSpecialist } from './_fixtures'
import { expectRejection, noDb, withRollback } from './_setup'

/** withRollback + an OPEN accounting period covering today (issue/post need one). */
async function withPostingRollback(fn: (tx: DB) => Promise<void>) {
  await withRollback(async (tx) => {
    await getOrCreatePeriodFor(tx, new Date())
    await fn(tx)
  })
}

// ── JE helpers (same shape as the money-flow suite) ──────────────────────────

type Line = { accountId: string; debit: number | null; credit: number | null }

async function liveEntry(tx: DB, sourceDocType: string, sourceDocId: string) {
  const e = await tx.query.journalEntries.findFirst({
    where: and(
      eq(journalEntries.sourceDocType, sourceDocType as never),
      eq(journalEntries.sourceDocId, sourceDocId),
      eq(journalEntries.isReversal, false)
    ),
    with: { lines: true },
  })
  if (!e) return null
  return { id: e.id, lines: (e as unknown as { lines: Line[] }).lines }
}

const sumDebit = (lines: Line[]) => lines.reduce((s, l) => s + Number(l.debit ?? 0), 0)
const sumCredit = (lines: Line[]) => lines.reduce((s, l) => s + Number(l.credit ?? 0), 0)
const debitOn = (lines: Line[], id: string) =>
  lines.filter((l) => l.accountId === id).reduce((s, l) => s + Number(l.debit ?? 0), 0)
const creditOn = (lines: Line[], id: string) =>
  lines.filter((l) => l.accountId === id).reduce((s, l) => s + Number(l.credit ?? 0), 0)
const expectBalanced = (lines: Line[]) =>
  expect(Money.from(sumDebit(lines)).eq(Money.from(sumCredit(lines)))).toBe(true)

// ── fixture builders ─────────────────────────────────────────────────────────

/** A `doctors` row sourced from a specialist (satisfies the source-XOR check). */
async function makeDoctor(tx: DB, specialistId: string): Promise<string> {
  const [d] = await tx
    .insert(doctors)
    .values({ specialistId, specialty: 'IT Dentistry' })
    .returning()
  return d.id
}

/**
 * A priced catalog service under a treatment type carrying an ADA group.
 * `amount` is CENTS (migration 0209) — 30000 is GHS 300.00.
 */
async function makeService(
  tx: DB,
  opts: {
    userId: string
    amount: number
    adaGroup: string
    taxStatus?: string
    discountEligible?: boolean
    /** G01: the application type the service bills against, and its further-unit price. */
    scopeId?: string | null
    additionalUnitPrice?: number | null
    /** Task 8.3: whether a line for it pays the doctor commission (on unless said otherwise), and the catalogue it is in. */
    earnsCommission?: boolean
    category?: string
  }
): Promise<string> {
  const [tt] = await tx
    .insert(treatmentTypes)
    .values({ name: `it-${randomUUID().slice(0, 10)}`, adaGroup: opts.adaGroup })
    .returning()
  const [svc] = await tx
    .insert(services)
    .values({
      category: opts.category ?? 'clinic',
      name: `IT Service ${randomUUID().slice(0, 6)}`,
      amount: opts.amount,
      treatmentTypeId: tt.id,
      taxStatus: opts.taxStatus ?? 'exempt',
      discountEligible: opts.discountEligible ?? true,
      scopeId: opts.scopeId ?? null,
      additionalUnitPrice: opts.additionalUnitPrice ?? null,
      earnsCommission: opts.earnsCommission ?? true,
      status: 'active',
      createdById: opts.userId,
    })
    .returning()
  return svc.id
}

/** G01: a type billed per unit; `stepped` is its first-unit / additional-unit toggle. */
async function makeMultiScope(tx: DB, stepped: boolean): Promise<string> {
  const [row] = await tx
    .insert(applicationScopes)
    .values({
      name: `it_walkin_${randomUUID().slice(0, 8)}`,
      displayName: 'IT walk-in type',
      quantityMode: 'multi',
      additionalUnitPriceEnabled: stepped,
    })
    .returning({ id: applicationScopes.id })
  return row.id
}

const n = (v: unknown) => Money.from(v as never).toNumber()

// ── tests ────────────────────────────────────────────────────────────────────

describe.skipIf(noDb)('admin-v1 walk-in — catalog-priced encounter → GL', () => {
  it('full cash payment: appointment checked-in, invoice paid, books balanced', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const specId = await makeSpecialist(tx, { commissionRate: 10 })
      const doctorId = await makeDoctor(tx, specId)
      const serviceId = await makeService(tx, { userId, amount: 30000, adaGroup: 'Restorative' })

      const res = await createWalkIn(
        tx,
        {
          patientId,
          appointment: { doctorId },
          lines: [{ serviceId }],
          payment: { method: 'cash', amount: 30000 },
        },
        userId
      )

      // Encounter + invoice state.
      expect(res.appointment.status).toBe('checked_in')
      expect(res.appointment.checkedInAt).toBeTruthy()
      expect(res.invoice.status).toBe('paid')
      expect(n(res.invoice.total)).toBe(300)
      expect(n(res.invoice.balance)).toBe(0)
      expect(res.payment).not.toBeNull()

      const rev = await accountIdByCode(tx, '4120') // Restorative → 4120
      const ar = await accountIdByCode(tx, '1200')
      const cash = await accountIdByCode(tx, '1000')

      const inv = await liveEntry(tx, 'invoice', res.invoice.id)
      if (!inv) throw new Error('no invoice entry')
      expectBalanced(inv.lines)
      // `n()` reports cedis; the raw journal lines are cents.
      expect(creditOn(inv.lines, rev)).toBe(30000)
      expect(debitOn(inv.lines, ar)).toBe(30000)

      const payment = res.payment
      if (!payment) throw new Error('expected a posted payment')
      const pay = await liveEntry(tx, 'payment', payment.id)
      if (!pay) throw new Error('no payment entry')
      expectBalanced(pay.lines)
      expect(debitOn(pay.lines, cash)).toBe(30000)
      expect(creditOn(pay.lines, ar)).toBe(30000)

      // AR nets to zero across issue + payment.
      expect(debitOn(inv.lines, ar) - creditOn(pay.lines, ar)).toBe(0)
    })
  })

  it('partial payment leaves the invoice partially paid with a balance', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const specId = await makeSpecialist(tx)
      const doctorId = await makeDoctor(tx, specId)
      const serviceId = await makeService(tx, { userId, amount: 30000, adaGroup: 'Preventive' })

      const res = await createWalkIn(
        tx,
        {
          patientId,
          appointment: { doctorId },
          lines: [{ serviceId }],
          payment: { method: 'cash', amount: 10000 },
        },
        userId
      )

      expect(res.invoice.status).toBe('partially_paid')
      expect(n(res.invoice.balance)).toBe(200)

      const cash = await accountIdByCode(tx, '1000')
      const ar = await accountIdByCode(tx, '1200')
      const payment = res.payment
      if (!payment) throw new Error('expected a posted payment')
      const pay = await liveEntry(tx, 'payment', payment.id)
      if (!pay) throw new Error('no payment entry')
      expectBalanced(pay.lines)
      expect(debitOn(pay.lines, cash)).toBe(10000)
      expect(creditOn(pay.lines, ar)).toBe(10000)
    })
  })

  it('overpayment posts the remainder to the patient wallet (2200)', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const specId = await makeSpecialist(tx)
      const doctorId = await makeDoctor(tx, specId)
      const serviceId = await makeService(tx, { userId, amount: 10000, adaGroup: 'Diagnostic' })

      const res = await createWalkIn(
        tx,
        {
          patientId,
          appointment: { doctorId },
          lines: [{ serviceId }],
          payment: { method: 'cash', amount: 15000 },
        },
        userId
      )

      expect(res.invoice.status).toBe('paid')
      expect(n(res.invoice.balance)).toBe(0)

      const cash = await accountIdByCode(tx, '1000')
      const ar = await accountIdByCode(tx, '1200')
      const deposits = await accountIdByCode(tx, '2200')
      const payment = res.payment
      if (!payment) throw new Error('expected a posted payment')
      const pay = await liveEntry(tx, 'payment', payment.id)
      if (!pay) throw new Error('no payment entry')
      expectBalanced(pay.lines)
      expect(debitOn(pay.lines, cash)).toBe(15000)
      expect(creditOn(pay.lines, ar)).toBe(10000)
      expect(creditOn(pay.lines, deposits)).toBe(5000)

      const wallet = await tx.query.patientWallets.findFirst({
        where: eq(patientWallets.patientId, patientId),
      })
      expect(n(wallet?.creditBalance ?? 0)).toBe(50)
    })
  })

  it('a standard-rated service carries Ghana output tax to 2300', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const specId = await makeSpecialist(tx)
      const doctorId = await makeDoctor(tx, specId)
      const serviceId = await makeService(tx, {
        userId,
        amount: 10000,
        adaGroup: 'Preventive',
        taxStatus: 'standard',
      })

      // Bill now, collect later — issue only, so we can assert the tax split
      // without first knowing the tax-inclusive total.
      const res = await createWalkIn(
        tx,
        { patientId, appointment: { doctorId }, lines: [{ serviceId }] },
        userId
      )

      expect(res.invoice.status).toBe('issued')
      expect(res.payment).toBeNull()
      expect(n(res.invoice.subtotal)).toBe(100)
      // Compared in cents so the total never rides on float division.
      const taxCents = Number(res.invoice.taxTotal)
      expect(taxCents).toBeGreaterThan(0)
      expect(Number(res.invoice.total)).toBe(10000 + taxCents)

      const rev = await accountIdByCode(tx, '4110') // Preventive → 4110
      const taxAcct = await accountIdByCode(tx, '2300')
      const inv = await liveEntry(tx, 'invoice', res.invoice.id)
      if (!inv) throw new Error('no invoice entry')
      expectBalanced(inv.lines)
      expect(creditOn(inv.lines, rev)).toBe(10000)
      expect(creditOn(inv.lines, taxAcct)).toBe(taxCents)
    })
  })

  it('a specialist line accrues commission (DR 5110 / CR 2100) at issue', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const specId = await makeSpecialist(tx, { commissionRate: 10 })
      const doctorId = await makeDoctor(tx, specId)
      const serviceId = await makeService(tx, { userId, amount: 20000, adaGroup: 'Endodontics' })

      const res = await createWalkIn(
        tx,
        {
          patientId,
          appointment: { doctorId },
          lines: [{ serviceId, specialistId: specId }],
        },
        userId
      )

      const commExpense = await accountIdByCode(tx, '5110')
      const commPayable = await accountIdByCode(tx, '2100')
      const inv = await liveEntry(tx, 'invoice', res.invoice.id)
      if (!inv) throw new Error('no invoice entry')
      expectBalanced(inv.lines)
      // 10% of the GHS 200.00 line.
      expect(debitOn(inv.lines, commExpense)).toBe(2000)
      expect(creditOn(inv.lines, commPayable)).toBe(2000)
    })
  })

  // Task 8.1 (P2-30): the invoice a walk-in raises belongs to its visit. It used to name no visit, so
  // the day's list could not show "View invoice / Collect Payment" for it, and the payment step had
  // no invoice to pay.
  it('the walk-in invoice carries appointmentId and the visit reads invoiced', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const specId = await makeSpecialist(tx)
      const doctorId = await makeDoctor(tx, specId)
      const serviceId = await makeService(tx, { userId, amount: 30000, adaGroup: 'Restorative' })

      const res = await createWalkIn(
        tx,
        { patientId, appointment: { doctorId }, lines: [{ serviceId }] },
        userId
      )

      expect(res.invoice.appointmentId).toBe(res.appointment.id)
      expect(res.appointment.estimateStatus).toBe('invoiced')
      // What was stored, not only what was returned.
      const [storedInvoice] = await tx
        .select()
        .from(invoices)
        .where(eq(invoices.id, res.invoice.id))
      expect(storedInvoice.appointmentId).toBe(res.appointment.id)
      const [visit] = await tx
        .select()
        .from(appointments)
        .where(eq(appointments.id, res.appointment.id))
      expect(visit.estimateStatus).toBe('invoiced')
    })
  })

  it('paying it by draft + post leaves it paid and the wallet 0', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const specId = await makeSpecialist(tx)
      const doctorId = await makeDoctor(tx, specId)
      const serviceId = await makeService(tx, { userId, amount: 30000, adaGroup: 'Restorative' })

      // Recorded with no payment (bill now, collect later), as the portal's walk-in sheet does.
      const res = await createWalkIn(
        tx,
        { patientId, appointment: { doctorId }, lines: [{ serviceId }] },
        userId
      )
      expect(res.invoice.status).toBe('issued')

      // …then paid the way Receive Payment pays an invoice: a draft payment allocated to it, posted.
      const { payment } = await createDraftPayment(
        tx,
        {
          patientId,
          amount: 30000,
          method: 'cash',
          appointmentId: res.appointment.id,
          allocations: [{ targetType: 'invoice', targetId: res.invoice.id, amount: 30000 }],
        },
        userId
      )
      await postPayment(tx, payment.id, userId)

      const [paid] = await tx.select().from(invoices).where(eq(invoices.id, res.invoice.id))
      expect(paid.status).toBe('paid')
      expect(n(paid.balance)).toBe(0)
      const wallet = await tx.query.patientWallets.findFirst({
        where: eq(patientWallets.patientId, patientId),
      })
      expect(n(wallet?.creditBalance ?? 0)).toBe(0)
    })
  })

  it('rejects a discount on a non-discount-eligible service', async () => {
    await expectRejection(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const specId = await makeSpecialist(tx)
      const doctorId = await makeDoctor(tx, specId)
      const serviceId = await makeService(tx, {
        userId,
        amount: 100,
        adaGroup: 'Preventive',
        discountEligible: false,
      })
      await createWalkIn(
        tx,
        {
          patientId,
          appointment: { doctorId },
          lines: [{ serviceId, discount: { type: 'percent', value: 10 } }],
        },
        userId
      )
    }, /discount-eligible/)
  })
})

// G01 — first-unit / additional-unit tariff, carried through the ledger. A service of a type
// billed in steps costs its price for the first unit and its additional-unit price for each
// further one; with the type's toggle off it is billed flat, as it always was.
describe.skipIf(noDb)('admin-v1 walk-in — first-unit / additional-unit tariff → GL', () => {
  /** A walk-in of three units of a 100.00 service whose further units cost 60.00 each. */
  async function walkInThreeUnits(tx: DB, stepped: boolean, payment?: number) {
    const userId = await anyUserId(tx)
    const patientId = await makePatient(tx)
    const specId = await makeSpecialist(tx)
    const doctorId = await makeDoctor(tx, specId)
    const scopeId = await makeMultiScope(tx, stepped)
    const serviceId = await makeService(tx, {
      userId,
      amount: 10000,
      adaGroup: 'Restorative',
      scopeId,
      additionalUnitPrice: 6000,
    })
    const res = await createWalkIn(
      tx,
      {
        patientId,
        appointment: { doctorId },
        lines: [{ serviceId, quantity: 3 }],
        ...(payment ? { payment: { method: 'cash', amount: payment } } : {}),
      },
      userId
    )
    return { res, scopeId, userId, patientId, doctorId, serviceId }
  }

  it('toggle on: bills 100 + 2 × 60 and books exactly that', async () => {
    await withPostingRollback(async (tx) => {
      const { res } = await walkInThreeUnits(tx, true, 22000)

      expect(n(res.invoice.total)).toBe(220)
      expect(res.invoice.status).toBe('paid')
      const rev = await accountIdByCode(tx, '4120') // Restorative → 4120
      const ar = await accountIdByCode(tx, '1200')
      const inv = await liveEntry(tx, 'invoice', res.invoice.id)
      if (!inv) throw new Error('no invoice entry')
      expectBalanced(inv.lines)
      expect(creditOn(inv.lines, rev)).toBe(22000)
      expect(debitOn(inv.lines, ar)).toBe(22000)
    })
  })

  it('toggle off: bills 3 × 100 and books exactly that', async () => {
    await withPostingRollback(async (tx) => {
      const { res } = await walkInThreeUnits(tx, false, 30000)

      expect(n(res.invoice.total)).toBe(300)
      expect(res.invoice.status).toBe('paid')
      const rev = await accountIdByCode(tx, '4120')
      const inv = await liveEntry(tx, 'invoice', res.invoice.id)
      if (!inv) throw new Error('no invoice entry')
      expectBalanced(inv.lines)
      expect(creditOn(inv.lines, rev)).toBe(30000)
    })
  })

  it('an invoice raised before the toggle was switched on keeps its total and its entry', async () => {
    await withPostingRollback(async (tx) => {
      const { res, scopeId, userId, patientId, serviceId } = await walkInThreeUnits(tx, false)
      expect(n(res.invoice.total)).toBe(300)

      await tx
        .update(applicationScopes)
        .set({ additionalUnitPriceEnabled: true })
        .where(eq(applicationScopes.id, scopeId))

      // The invoice already raised is stored as it was, and its ledger entry with it.
      const [stored] = await tx.select().from(invoices).where(eq(invoices.id, res.invoice.id))
      expect(n(stored.total)).toBe(300)
      const rev = await accountIdByCode(tx, '4120')
      const inv = await liveEntry(tx, 'invoice', res.invoice.id)
      if (!inv) throw new Error('no invoice entry')
      expect(creditOn(inv.lines, rev)).toBe(30000)

      // The next one is priced by the new rule. (Another doctor: the first is booked for now.)
      const otherDoctorId = await makeDoctor(tx, await makeSpecialist(tx))
      const next = await createWalkIn(
        tx,
        {
          patientId,
          appointment: { doctorId: otherDoctorId },
          lines: [{ serviceId, quantity: 3 }],
        },
        userId
      )
      expect(n(next.invoice.total)).toBe(220)
    })
  })

  it('one unit is billed at the first-unit price alone, with the toggle on', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const specId = await makeSpecialist(tx)
      const doctorId = await makeDoctor(tx, specId)
      const scopeId = await makeMultiScope(tx, true)
      const serviceId = await makeService(tx, {
        userId,
        amount: 10000,
        adaGroup: 'Restorative',
        scopeId,
        additionalUnitPrice: 6000,
      })

      const res = await createWalkIn(
        tx,
        { patientId, appointment: { doctorId }, lines: [{ serviceId, quantity: 1 }] },
        userId
      )

      expect(n(res.invoice.total)).toBe(100)
    })
  })
})

// Task 8.3 (P2-16, owner answer 4) — the visit's doctor is on every line the server prices. The line
// carries the doctor and the rate of the doctor↔service link; with no link the rate stays NULL and the
// commission engine reads the doctor's own default when the invoice is issued, so the commission is
// recognised at issue (DR 5110 / CR 2100 inside the invoice's own entry) and becomes payable as the
// patient pays. A service that earns nothing (Consultation, X-ray, lab) keeps the doctor on the line at
// rate 0. The rules themselves are pinned DB-free in tests/unit/line-commission.test.ts.
describe.skipIf(noDb)(
  'admin-v1 walk-in — the visit’s doctor earns on every line (Task 8.3)',
  () => {
    const commissionsOf = (tx: DB, invoiceId: string) =>
      tx.select().from(specialistCommissions).where(eq(specialistCommissions.invoiceId, invoiceId))
    const linesOf = (tx: DB, invoiceId: string) =>
      tx
        .select()
        .from(invoiceLines)
        .where(eq(invoiceLines.invoiceId, invoiceId))
        .orderBy(invoiceLines.lineNumber)

    it("a walk-in line with no specialistId accrues the visit doctor's default at issue (20000 × 10% = 2000 on 5110/2100)", async () => {
      await withPostingRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        const specId = await makeSpecialist(tx, { commissionRate: 10 })
        const doctorId = await makeDoctor(tx, specId)
        const serviceId = await makeService(tx, { userId, amount: 20000, adaGroup: 'Endodontics' })

        // No `specialistId` on the line: the server puts the visit's doctor on it.
        const res = await createWalkIn(
          tx,
          { patientId, appointment: { doctorId }, lines: [{ serviceId }] },
          userId
        )

        const commExpense = await accountIdByCode(tx, '5110')
        const commPayable = await accountIdByCode(tx, '2100')
        const inv = await liveEntry(tx, 'invoice', res.invoice.id)
        if (!inv) throw new Error('no invoice entry')
        expectBalanced(inv.lines)
        expect(debitOn(inv.lines, commExpense)).toBe(2000)
        expect(creditOn(inv.lines, commPayable)).toBe(2000)

        const [line] = await linesOf(tx, res.invoice.id)
        expect(line.specialistId).toBe(specId)
        // The doctor's default is read when the invoice is issued, never copied onto the line.
        expect(line.commissionRate).toBeNull()
        // The doctor is credited through the specialist alone: revenue by provider adds up both lists, so a
        // line that named the login as well would count twice.
        expect(line.providerId).toBeNull()

        const rows = await commissionsOf(tx, res.invoice.id)
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({
          specialistId: specId,
          invoiceLineId: line.id,
          grossAmount: 20000,
          commissionAmount: 2000,
          payableAmount: 0,
          status: 'accrued',
        })
        // The rate the engine used is the doctor's default (the column is a numeric, read back as text).
        expect(Number(rows[0].commissionRate)).toBe(10)
      })
    })

    it('a Consultation (earnsCommission=false) line accrues nothing for a doctor with no link', async () => {
      await withPostingRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        const specId = await makeSpecialist(tx, { commissionRate: 40 })
        const doctorId = await makeDoctor(tx, specId)
        const serviceId = await makeService(tx, {
          userId,
          amount: 15000,
          adaGroup: 'Diagnostic',
          earnsCommission: false,
        })

        const res = await createWalkIn(
          tx,
          { patientId, appointment: { doctorId }, lines: [{ serviceId }] },
          userId
        )

        // The doctor stays on the line (the revenue-by-provider figures), at rate 0.
        const [line] = await linesOf(tx, res.invoice.id)
        expect(line.specialistId).toBe(specId)
        expect(line.commissionRate).toBe(0)
        expect(await commissionsOf(tx, res.invoice.id)).toHaveLength(0)

        const commExpense = await accountIdByCode(tx, '5110')
        const inv = await liveEntry(tx, 'invoice', res.invoice.id)
        if (!inv) throw new Error('no invoice entry')
        expectBalanced(inv.lines)
        expect(debitOn(inv.lines, commExpense)).toBe(0)
      })
    })

    it('an X-ray or lab service earns nothing even when its own switch is on', async () => {
      await withPostingRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const commExpense = await accountIdByCode(tx, '5110')

        for (const category of ['xray', 'lab']) {
          const patientId = await makePatient(tx)
          const doctorId = await makeDoctor(tx, await makeSpecialist(tx, { commissionRate: 40 }))
          const serviceId = await makeService(tx, {
            userId,
            amount: 25000,
            adaGroup: 'Diagnostic',
            category,
            earnsCommission: true,
          })

          const res = await createWalkIn(
            tx,
            { patientId, appointment: { doctorId }, lines: [{ serviceId }] },
            userId
          )

          const [line] = await linesOf(tx, res.invoice.id)
          expect(line.commissionRate, category).toBe(0)
          expect(await commissionsOf(tx, res.invoice.id), category).toHaveLength(0)
          const inv = await liveEntry(tx, 'invoice', res.invoice.id)
          if (!inv) throw new Error('no invoice entry')
          expect(debitOn(inv.lines, commExpense), category).toBe(0)
        }
      })
    })

    it('an explicit null removes the doctor', async () => {
      await withPostingRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        const specId = await makeSpecialist(tx, { commissionRate: 10 })
        const doctorId = await makeDoctor(tx, specId)
        const serviceId = await makeService(tx, { userId, amount: 20000, adaGroup: 'Endodontics' })

        const res = await createWalkIn(
          tx,
          { patientId, appointment: { doctorId }, lines: [{ serviceId, specialistId: null }] },
          userId
        )

        const [line] = await linesOf(tx, res.invoice.id)
        expect(line.specialistId).toBeNull()
        expect(line.commissionRate).toBeNull()
        expect(await commissionsOf(tx, res.invoice.id)).toHaveLength(0)
      })
    })

    it('a doctor named on the line replaces the visit’s doctor', async () => {
      await withPostingRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        const visitSpec = await makeSpecialist(tx, { commissionRate: 10 })
        const doctorId = await makeDoctor(tx, visitSpec)
        const otherSpec = await makeSpecialist(tx, { commissionRate: 30 })
        const serviceId = await makeService(tx, { userId, amount: 20000, adaGroup: 'Endodontics' })

        const res = await createWalkIn(
          tx,
          { patientId, appointment: { doctorId }, lines: [{ serviceId, specialistId: otherSpec }] },
          userId
        )

        const rows = await commissionsOf(tx, res.invoice.id)
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({ specialistId: otherSpec, commissionAmount: 6000 })
      })
    })

    it('the doctor↔service link sets the rate: its rate is on the line, "no commission" makes it 0', async () => {
      await withPostingRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const specId = await makeSpecialist(tx, { commissionRate: 10 })
        const doctorId = await makeDoctor(tx, specId)
        const serviceId = await makeService(tx, { userId, amount: 20000, adaGroup: 'Endodontics' })
        const noCommissionServiceId = await makeService(tx, {
          userId,
          amount: 20000,
          adaGroup: 'Endodontics',
        })
        await tx.insert(serviceDoctors).values([
          { serviceId, doctorId: specId, commissionRate: 25 },
          { serviceId: noCommissionServiceId, doctorId: specId, noCommission: true },
        ])

        const first = await createWalkIn(
          tx,
          { patientId: await makePatient(tx), appointment: { doctorId }, lines: [{ serviceId }] },
          userId
        )
        const [firstLine] = await linesOf(tx, first.invoice.id)
        expect(firstLine.commissionRate).toBe(25)
        const [accrual] = await commissionsOf(tx, first.invoice.id)
        expect(Number(accrual.commissionRate)).toBe(25)
        expect(accrual.commissionAmount).toBe(5000)

        // The doctor is with the first patient until that visit is over.
        await tx
          .update(appointments)
          .set({ status: 'completed' })
          .where(eq(appointments.id, first.appointment.id))
        const second = await createWalkIn(
          tx,
          {
            patientId: await makePatient(tx),
            appointment: { doctorId },
            lines: [{ serviceId: noCommissionServiceId }],
          },
          userId
        )
        const [secondLine] = await linesOf(tx, second.invoice.id)
        expect(secondLine.specialistId).toBe(specId)
        expect(secondLine.commissionRate).toBe(0)
        expect(await commissionsOf(tx, second.invoice.id)).toHaveLength(0)
      })
    })

    it('a doctor that does not exist is refused with a sentence, and nothing is recorded', async () => {
      const error = await expectRejection(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        const doctorId = await makeDoctor(tx, await makeSpecialist(tx))
        const serviceId = await makeService(tx, { userId, amount: 20000, adaGroup: 'Endodontics' })
        await createWalkIn(
          tx,
          {
            patientId,
            appointment: { doctorId },
            lines: [{ serviceId, specialistId: randomUUID() }],
          },
          userId
        )
      }, /doctor/i)

      // A sentence for the person at the desk, not the database's complaint about a foreign key.
      expect(error.message).not.toMatch(/violates|foreign key|constraint/i)
    })

    it('20 walk-ins: Σ specialist_commissions = 10% of the lines, balances accrued = same, payable 0; paying one in full makes only that one payable', async () => {
      await withPostingRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const serviceId = await makeService(tx, { userId, amount: 20000, adaGroup: 'Restorative' })

        // A doctor with a visit in progress cannot take a second walk-in, so each walk-in has its own.
        const specialistIds: string[] = []
        const results: Awaited<ReturnType<typeof createWalkIn>>[] = []
        for (let i = 0; i < 20; i++) {
          const specId = await makeSpecialist(tx, { commissionRate: 10 })
          specialistIds.push(specId)
          results.push(
            await createWalkIn(
              tx,
              {
                patientId: await makePatient(tx),
                appointment: { doctorId: await makeDoctor(tx, specId) },
                lines: [{ serviceId }],
                // Only the first is paid, in full.
                ...(i === 0 ? { payment: { method: 'cash' as const, amount: 20000 } } : {}),
              },
              userId
            )
          )
        }

        const invoiceIds = results.map((r) => r.invoice.id)
        const rows = await tx
          .select()
          .from(specialistCommissions)
          .where(inArray(specialistCommissions.invoiceId, invoiceIds))
        expect(rows).toHaveLength(20)
        // 10% of 20 lines of GHS 200.00.
        expect(rows.reduce((sum, r) => sum + r.commissionAmount, 0)).toBe(20 * 2000)
        expect(rows.reduce((sum, r) => sum + r.grossAmount, 0)).toBe(20 * 20000)

        const balances = await tx
          .select()
          .from(specialistBalances)
          .where(inArray(specialistBalances.specialistId, specialistIds))
        expect(balances).toHaveLength(20)

        // Paying the first invoice in full made its commission payable, and only its.
        const paidRow = rows.find((r) => r.invoiceId === invoiceIds[0])
        if (!paidRow) throw new Error('no commission row for the paid walk-in')
        expect(paidRow).toMatchObject({
          commissionAmount: 2000,
          payableAmount: 2000,
          status: 'payable',
        })
        for (const r of rows.filter((x) => x.id !== paidRow.id)) {
          expect(r).toMatchObject({ payableAmount: 0, status: 'accrued' })
        }
        expect(balances.reduce((sum, b) => sum + b.accruedAmount, 0)).toBe(19 * 2000)
        expect(balances.reduce((sum, b) => sum + b.payableAmount, 0)).toBe(2000)
        expect(balances.reduce((sum, b) => sum + b.paidAmount, 0)).toBe(0)
      })
    })
  }
)
