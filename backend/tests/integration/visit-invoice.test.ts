/**
 * Task 8.1 (P2-15, P2-27, P2-30) — `invoiceAndPay`: a payment that names services is an invoice, paid.
 *
 * A one-time payment used to post as patient credit (account 2200) with no invoice, so the check-in
 * fee never became income. The helper prices the services on the server exactly as an estimate does
 * (`createEstimateDraft`), issues the invoice (`issueInvoice`: DR 1200 AR / CR revenue) and pays it
 * (`recordLegacyPayment`: DR cash / CR 1200), all on the caller's transaction, so a refusal anywhere
 * leaves nothing behind. Check-in, `POST /api/payments` with `lines` and `POST /api/worklist/:id/invoice`
 * all go through it (their own suites: appointment-check-in, payments-split, payment-receipt and
 * worklist-visit-invoice).
 *
 * Every test but the last runs in `withRollback`; the helper is handed the sandbox transaction, and a
 * refusal is run through a savepoint (`attempt`) the way the routes' transaction would roll it back.
 * The numbering test needs concurrent transactions, so it commits its fixtures and deletes them.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/visit-invoice.test.ts
 */

import { randomUUID } from 'node:crypto'
import { computeGhanaTax, Money } from '@denel/utils'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import {
  applicationScopes,
  appointments,
  doctors,
  invoiceLines,
  invoices,
  journalEntries,
  patientWallets,
  paymentAllocations,
  payments,
  specialistCommissions,
  specialists,
  taxConfigurations,
  user,
  walletTransactions,
} from '../../src/db/schema'
import { createEstimateDraft } from '../../src/lib/estimate-service'
import { voidInvoice } from '../../src/lib/invoice-service'
import { recordLegacyPayment } from '../../src/lib/payment-service'
import { PaymentInputError } from '../../src/lib/payment-sources'
import { getOrCreatePeriodFor } from '../../src/lib/period-service'
import { getTaxRates } from '../../src/lib/tax-config'
import {
  type InvoiceAndPayInput,
  invoiceAndPay,
  VisitAlreadyInvoicedError,
} from '../../src/lib/visit-invoice'
import {
  accountIdByCode,
  anyUserId,
  deleteCatalogServices,
  makeAppointment,
  makeCatalogService,
  makeDoctor,
  makePatient,
  makeSpecialist,
  sweepLeakedCatalogServices,
  sweepLeakedFixtures,
  withCommittedFixtures,
} from './_fixtures'
import { getTestDb, noDb, withRollback } from './_setup'

/** withRollback + an OPEN accounting period covering today (issue/post need one). */
async function withPostingRollback(fn: (tx: DB) => Promise<void>) {
  await withRollback(async (tx) => {
    await getOrCreatePeriodFor(tx, new Date())
    await fn(tx)
  })
}

/**
 * The helper the way a route runs it: inside the caller's transaction, which a refusal rolls back.
 * Here that transaction is a savepoint of the sandbox, so "nothing recorded" can be asserted.
 */
const attempt = (tx: DB, input: InvoiceAndPayInput, userId: string) =>
  tx.transaction((sp) => invoiceAndPay(sp as unknown as DB, input, userId))

// ── journal helpers (the shape of the walk-in suite) ─────────────────────────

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
const touches = (lines: Line[], id: string) => lines.some((l) => l.accountId === id)
const expectBalanced = (lines: Line[]) => expect(sumDebit(lines)).toBe(sumCredit(lines))

// ── fixtures ─────────────────────────────────────────────────────────────────

/** A 150.00 Consultation-sized service, the figure the check-in suite uses too. */
const PRICE = 15000

async function world(tx: DB, amount = PRICE) {
  const userId = await anyUserId(tx)
  const patientId = await makePatient(tx)
  const svc = await makeCatalogService(tx, { userId, amount })
  return { userId, patientId, svc }
}

async function invoicesOf(tx: DB, patientId: string) {
  return tx.select().from(invoices).where(eq(invoices.patientId, patientId))
}
async function paymentsOf(tx: DB, patientId: string) {
  return tx.select().from(payments).where(eq(payments.patientId, patientId))
}
async function creditOf(tx: DB, patientId: string): Promise<number> {
  const wallet = await tx.query.patientWallets.findFirst({
    where: eq(patientWallets.patientId, patientId),
  })
  return Number(wallet?.creditBalance ?? 0)
}

/** A type billed per unit; `stepped` is its first-unit / additional-unit toggle. */
async function makeMultiScope(tx: DB, stepped: boolean): Promise<string> {
  const [row] = await tx
    .insert(applicationScopes)
    .values({
      name: `it_visit_${randomUUID().slice(0, 8)}`,
      displayName: 'IT visit invoice type',
      quantityMode: 'multi',
      additionalUnitPriceEnabled: stepped,
    })
    .returning({ id: applicationScopes.id })
  return row.id
}

/** An active sales tax of `rate` (0.15 = 15%) that a service can stack onto its price. */
async function makeTax(tx: DB, taxType: string, rate: number): Promise<string> {
  const [row] = await tx
    .insert(taxConfigurations)
    .values({ taxType, rate, applicableTo: 'income', isActive: true })
    .returning({ id: taxConfigurations.id })
  return row.id
}

describe.skipIf(noDb)(
  'invoiceAndPay — a payment for services is an invoice, paid (Task 8.1)',
  () => {
    it('paid in full → invoice paid, payment unallocatedAmount 0, one allocation, no wallet row', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx)

        const res = await invoiceAndPay(
          tx,
          {
            patientId,
            lines: [{ serviceId: svc.serviceId }],
            sources: [{ method: 'cash', amount: PRICE }],
            coverage: 'exact',
          },
          userId
        )

        expect(res.invoice).toMatchObject({ status: 'paid', type: 'one_time', patientId })
        expect(res.invoice.total).toBe(PRICE)
        expect(res.invoice.balance).toBe(0)
        expect(res.invoice.paidAmount).toBe(PRICE)
        expect(res.paymentGroupId).toBeNull()

        expect(res.payments).toHaveLength(1)
        const { payment } = res.payments[0]
        expect(payment).toMatchObject({ status: 'posted', direction: 'incoming', method: 'cash' })
        expect(payment.amount).toBe(PRICE)
        expect(payment.allocatedAmount).toBe(PRICE)
        expect(payment.unallocatedAmount).toBe(0)

        const allocations = await tx
          .select()
          .from(paymentAllocations)
          .where(eq(paymentAllocations.paymentId, payment.id))
        expect(allocations).toHaveLength(1)
        expect(allocations[0]).toMatchObject({ targetType: 'invoice', targetId: res.invoice.id })
        expect(allocations[0].amount).toBe(PRICE)

        // Not one pesewa went to the patient's credit.
        const walletRows = await tx
          .select()
          .from(walletTransactions)
          .where(eq(walletTransactions.patientId, patientId))
        expect(walletRows).toHaveLength(0)
        expect(await creditOf(tx, patientId)).toBe(0)
      })
    })

    it('books DR 1200 / CR revenue at issue, then DR cash / CR 1200; nothing on 2200', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx)
        const res = await invoiceAndPay(
          tx,
          {
            patientId,
            lines: [{ serviceId: svc.serviceId }],
            sources: [{ method: 'cash', amount: PRICE }],
            coverage: 'exact',
          },
          userId
        )

        const ar = await accountIdByCode(tx, '1200')
        const revenue = await accountIdByCode(tx, '4100') // Diagnostic → 4100
        const cash = await accountIdByCode(tx, '1000')
        const deposits = await accountIdByCode(tx, '2200')

        const issued = await liveEntry(tx, 'invoice', res.invoice.id)
        if (!issued) throw new Error('no invoice entry')
        expectBalanced(issued.lines)
        expect(debitOn(issued.lines, ar)).toBe(PRICE)
        expect(creditOn(issued.lines, revenue)).toBe(PRICE)
        expect(touches(issued.lines, deposits)).toBe(false)

        const paid = await liveEntry(tx, 'payment', res.payments[0].payment.id)
        if (!paid) throw new Error('no payment entry')
        expectBalanced(paid.lines)
        expect(debitOn(paid.lines, cash)).toBe(PRICE)
        expect(creditOn(paid.lines, ar)).toBe(PRICE)
        expect(touches(paid.lines, deposits)).toBe(false)

        // AR nets to zero across the two entries: the fee is income, not a deposit.
        expect(debitOn(issued.lines, ar) - creditOn(paid.lines, ar)).toBe(0)
      })
    })

    it('two methods → one group, allocation in order, treatments on the first payment only', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx)

        const res = await invoiceAndPay(
          tx,
          {
            patientId,
            lines: [{ serviceId: svc.serviceId }],
            sources: [
              { method: 'cash', amount: 10000 },
              { method: 'card', amount: 5000 },
            ],
            coverage: 'exact',
            description: 'Consultation',
          },
          userId
        )

        expect(res.invoice.status).toBe('paid')
        expect(res.paymentGroupId).toBeTruthy()
        expect(res.payments.map((p) => [p.payment.method, p.payment.amount])).toEqual([
          ['cash', 10000],
          ['card', 5000],
        ])
        expect(new Set(res.payments.map((p) => p.payment.paymentGroupId))).toEqual(
          new Set([res.paymentGroupId])
        )

        // Each method pays its part of the one invoice, in the order given.
        const [first, second] = res.payments.map((p) => p.payment.id)
        const allocs = await tx
          .select()
          .from(paymentAllocations)
          .where(inArray(paymentAllocations.paymentId, [first, second]))
        const byPayment = new Map(allocs.map((a) => [a.paymentId, a]))
        expect(byPayment.get(first)).toMatchObject({ targetId: res.invoice.id, amount: 10000 })
        expect(byPayment.get(second)).toMatchObject({ targetId: res.invoice.id, amount: 5000 })
        expect(res.payments.every((p) => p.payment.unallocatedAmount === 0)).toBe(true)

        // What the payment was for is stored once, built from the invoice's own lines.
        expect(res.payments[0].payment.treatments).toEqual([
          { treatmentId: svc.serviceId, name: svc.name, amount: PRICE },
        ])
        expect(res.payments[1].payment.treatments).toEqual([])
        expect(res.payments[0].payment.description).toBe('Consultation')
      })
    })

    it('150.00 + 10% − 5.00 = 160.00 equals previewServiceLine', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx)

        // The portal's `previewServiceLine` must come to the same 160.00 for this line (its own test
        // pins the figure): 150.00 + a 10% surcharge (15.00) − a 5.00 discount.
        const res = await invoiceAndPay(
          tx,
          {
            patientId,
            lines: [
              {
                serviceId: svc.serviceId,
                surcharge: { type: 'percent', value: 10 },
                discount: { type: 'amount', value: 500, reason: 'IT visit invoice' },
              },
            ],
            sources: [{ method: 'cash', amount: 16000 }],
            coverage: 'exact',
          },
          userId
        )

        expect(res.invoice.total).toBe(16000)
        expect(res.invoice.status).toBe('paid')
        expect(res.invoice.surchargeTotal).toBe(1500)
        expect(res.invoice.discountTotal).toBe(500)
      })
    })

    it('a stepped line (100 + 2 × 60) = 220', async () => {
      await withPostingRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        const svc = await makeCatalogService(tx, {
          userId,
          amount: 10000,
          scopeId: await makeMultiScope(tx, true),
          additionalUnitPrice: 6000,
        })

        const res = await invoiceAndPay(
          tx,
          {
            patientId,
            lines: [{ serviceId: svc.serviceId, quantity: 3 }],
            sources: [{ method: 'cash', amount: 22000 }],
            coverage: 'exact',
          },
          userId
        )

        expect(res.invoice.total).toBe(22000)
        expect(res.invoice.status).toBe('paid')
      })
    })

    it('a wallet source of 100 pays a 100 invoice; a wallet amount over the total is refused with nothing recorded', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx, 10000)
        // Credit the patient already holds.
        await recordLegacyPayment(tx, { patientId, amount: 50000, method: 'cash' }, userId)
        expect(await creditOf(tx, patientId)).toBe(50000)

        const res = await invoiceAndPay(
          tx,
          {
            patientId,
            lines: [{ serviceId: svc.serviceId }],
            sources: [{ method: 'wallet', amount: 10000 }],
            coverage: 'exact',
          },
          userId
        )
        expect(res.invoice.status).toBe('paid')
        expect(res.payments[0].payment.method).toBe('wallet')
        expect(await creditOf(tx, patientId)).toBe(40000)

        // 200.00 of wallet for a 100.00 invoice: refused, and nothing of the attempt is kept.
        const invoicesBefore = (await invoicesOf(tx, patientId)).length
        const paymentsBefore = (await paymentsOf(tx, patientId)).length
        await expect(
          attempt(
            tx,
            {
              patientId,
              lines: [{ serviceId: svc.serviceId }],
              sources: [{ method: 'wallet', amount: 20000 }],
              coverage: 'exact',
            },
            userId
          )
        ).rejects.toThrow(/GHS 100\.00 \(tax included\).*GHS 200\.00/)
        expect((await invoicesOf(tx, patientId)).length).toBe(invoicesBefore)
        expect((await paymentsOf(tx, patientId)).length).toBe(paymentsBefore)
        expect(await creditOf(tx, patientId)).toBe(40000)
      })
    })

    it('short or over methods → the sentence with the total, nothing recorded', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx, 10000)
        const lines = [{ serviceId: svc.serviceId }]

        await expect(
          attempt(
            tx,
            { patientId, lines, sources: [{ method: 'cash', amount: 9000 }], coverage: 'exact' },
            userId
          )
        ).rejects.toThrow(
          'The services come to GHS 100.00 (tax included); the payment methods add up to GHS 90.00'
        )
        await expect(
          attempt(
            tx,
            { patientId, lines, sources: [{ method: 'cash', amount: 11000 }], coverage: 'exact' },
            userId
          )
        ).rejects.toThrow(
          'The services come to GHS 100.00 (tax included); the payment methods add up to GHS 110.00'
        )
        // It is a refusal the cashier can act on, so it travels as a PaymentInputError (a 400).
        await expect(
          attempt(
            tx,
            { patientId, lines, sources: [{ method: 'cash', amount: 9000 }], coverage: 'exact' },
            userId
          )
        ).rejects.toBeInstanceOf(PaymentInputError)

        expect(await invoicesOf(tx, patientId)).toHaveLength(0)
        expect(await paymentsOf(tx, patientId)).toHaveLength(0)
      })
    })

    it('an unknown payment method (D23) rolls the invoice back', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx)
        const entriesBefore = Number(
          (await tx.execute<{ n: string }>(sql`SELECT count(*) AS n FROM journal_entries`)).rows[0]
            .n
        )

        await expect(
          attempt(
            tx,
            {
              patientId,
              lines: [{ serviceId: svc.serviceId }],
              sources: [
                { method: 'cash', amount: 10000 },
                // A method nobody has set up (the type is a closed list; real callers cast the slug).
                { method: 'banana' as never, amount: 5000 },
              ],
              coverage: 'exact',
            },
            userId
          )
        ).rejects.toThrow('unknown payment method "banana"')

        // The invoice that was issued a moment earlier, its ledger entry and the cash payment are gone.
        expect(await invoicesOf(tx, patientId)).toHaveLength(0)
        expect(await paymentsOf(tx, patientId)).toHaveLength(0)
        const entriesAfter = Number(
          (await tx.execute<{ n: string }>(sql`SELECT count(*) AS n FROM journal_entries`)).rows[0]
            .n
        )
        expect(entriesAfter).toBe(entriesBefore)
      })
    })

    it('an inactive or non-discount-eligible service → a sentence', async () => {
      await withPostingRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        const inactive = await makeCatalogService(tx, { userId, amount: 10000, isActive: false })
        const noDiscount = await makeCatalogService(tx, {
          userId,
          amount: 10000,
          discountEligible: false,
        })

        const notActive = attempt(
          tx,
          { patientId, lines: [{ serviceId: inactive.serviceId }], coverage: 'up_to_total' },
          userId
        )
        await expect(notActive).rejects.toThrow(`service "${inactive.name}" is not active`)
        await expect(notActive).rejects.toBeInstanceOf(PaymentInputError)

        await expect(
          attempt(
            tx,
            {
              patientId,
              lines: [
                { serviceId: noDiscount.serviceId, discount: { type: 'percent', value: 10 } },
              ],
              coverage: 'up_to_total',
            },
            userId
          )
        ).rejects.toThrow(`service "${noDiscount.name}" is not discount-eligible`)
        expect(await invoicesOf(tx, patientId)).toHaveLength(0)
      })
    })

    it('invoices.description is null', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx)

        const res = await invoiceAndPay(
          tx,
          {
            patientId,
            lines: [{ serviceId: svc.serviceId }],
            sources: [{ method: 'cash', amount: PRICE }],
            coverage: 'exact',
            description: 'Consultation - paid at the desk',
          },
          userId
        )

        // The wording the cashier typed is the payment's (receipt and text); the invoice has none.
        expect(res.invoice.description).toBeNull()
        expect(res.payments[0].payment.description).toBe('Consultation - paid at the desk')
      })
    })

    it('a dated payment is booked on its own day: the invoice and the payment fall on the same date', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx)
        // A payment keyed in for another day of the (open) month than today. Booking the invoice on
        // today while the cash is booked on that day would credit the receivable before it was debited
        // (and, across a month end, in another period).
        const earlier = new Date()
        earlier.setUTCDate(earlier.getUTCDate() === 1 ? 2 : 1)
        earlier.setUTCHours(0, 0, 0, 0)

        const res = await invoiceAndPay(
          tx,
          {
            patientId,
            lines: [{ serviceId: svc.serviceId }],
            sources: [{ method: 'cash', amount: PRICE }],
            coverage: 'exact',
            paymentDate: earlier,
          },
          userId
        )

        const day = earlier.toISOString().slice(0, 10)
        const issued = await tx.query.journalEntries.findFirst({
          where: and(
            eq(journalEntries.sourceDocId, res.invoice.id),
            eq(journalEntries.isReversal, false)
          ),
        })
        const paid = await tx.query.journalEntries.findFirst({
          where: and(
            eq(journalEntries.sourceDocId, res.payments[0].payment.id),
            eq(journalEntries.isReversal, false)
          ),
        })
        expect(issued?.entryDate).toBe(day)
        expect(paid?.entryDate).toBe(day)
        expect(res.invoice.issueDate).toBe(day)
      })
    })

    it('a visit already invoiced → VisitAlreadyInvoicedError', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx)
        const doctorId = await makeDoctor(tx)
        const visitId = await makeAppointment(tx, { patientId, doctorId, status: 'checked_in' })
        const lines = [{ serviceId: svc.serviceId }]

        const first = await invoiceAndPay(
          tx,
          { patientId, appointmentId: visitId, linkToVisit: true, lines, coverage: 'up_to_total' },
          userId
        )
        // Linking is what makes the visit "invoiced": the invoice names the visit, the visit says so.
        expect(first.invoice.appointmentId).toBe(visitId)
        const [visit] = await tx.select().from(appointments).where(eq(appointments.id, visitId))
        expect(visit.estimateStatus).toBe('invoiced')

        const second = attempt(
          tx,
          { patientId, appointmentId: visitId, linkToVisit: true, lines, coverage: 'up_to_total' },
          userId
        )
        await expect(second).rejects.toBeInstanceOf(VisitAlreadyInvoicedError)
        await expect(second).rejects.toThrow(first.invoice.invoiceNumber)
        expect(await invoicesOf(tx, patientId)).toHaveLength(1)

        // An invoice that was voided no longer counts.
        await voidInvoice(tx, first.invoice.id, { userId, reason: 'IT void' })
        const again = await invoiceAndPay(
          tx,
          { patientId, appointmentId: visitId, linkToVisit: true, lines, coverage: 'up_to_total' },
          userId
        )
        expect(again.invoice.appointmentId).toBe(visitId)
      })
    })

    it('a doctor’s draft estimate counts as the visit’s invoice, and a check-in invoice is never linked', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx)
        const doctorId = await makeDoctor(tx)
        const visitId = await makeAppointment(tx, { patientId, doctorId, status: 'checked_in' })
        const lines = [{ serviceId: svc.serviceId }]

        // The check-in way: the visit is named (locked, checked) but the invoice is not linked to it, so
        // it never takes the estimate's slot and the doctor can still write an estimate afterwards.
        const checkIn = await invoiceAndPay(
          tx,
          {
            patientId,
            appointmentId: visitId,
            linkToVisit: false,
            lines,
            sources: [{ method: 'cash', amount: PRICE }],
            coverage: 'exact',
          },
          userId
        )
        expect(checkIn.invoice.appointmentId).toBeNull()
        expect(checkIn.payments[0].payment.appointmentId).toBe(visitId)
        const [visit] = await tx.select().from(appointments).where(eq(appointments.id, visitId))
        expect(visit.estimateStatus).toBeNull()
        await createEstimateDraft(tx, { appointmentId: visitId, lines }, userId)

        // …and now that an estimate is linked to the visit, an invoice for it is refused.
        await expect(
          attempt(
            tx,
            {
              patientId,
              appointmentId: visitId,
              linkToVisit: true,
              lines,
              coverage: 'up_to_total',
            },
            userId
          )
        ).rejects.toBeInstanceOf(VisitAlreadyInvoicedError)
      })
    })

    // Task 8.3 (P2-16, owner answer 4): the visit's doctor is on every line an invoice for the visit is
    // made of, without reception naming one; a Consultation (a service that earns nothing) keeps the
    // doctor on the line at rate 0.
    it("a Create-invoice line with no specialistId accrues for the visit's doctor; a Consultation line does not", async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx, 20000)
        const consultation = await makeCatalogService(tx, {
          userId,
          amount: 15000,
          earnsCommission: false,
        })
        const specialistId = await makeSpecialist(tx, { commissionRate: 40 })
        const [doctor] = await tx
          .insert(doctors)
          .values({ specialistId, specialty: 'IT Dentistry' })
          .returning({ id: doctors.id })
        const visitId = await makeAppointment(tx, {
          patientId,
          doctorId: doctor.id,
          status: 'checked_in',
        })

        const res = await invoiceAndPay(
          tx,
          {
            patientId,
            appointmentId: visitId,
            linkToVisit: true,
            lines: [{ serviceId: svc.serviceId }, { serviceId: consultation.serviceId }],
            sources: [{ method: 'cash', amount: 35000 }],
            coverage: 'up_to_total',
          },
          userId
        )

        const lines = await tx
          .select()
          .from(invoiceLines)
          .where(eq(invoiceLines.invoiceId, res.invoice.id))
          .orderBy(invoiceLines.lineNumber)
        expect(lines.map((l) => [l.specialistId, l.commissionRate])).toEqual([
          [specialistId, null],
          [specialistId, 0],
        ])

        // Only the first line earns: 40% of GHS 200.00. The invoice is paid in full, so it is payable.
        const rows = await tx
          .select()
          .from(specialistCommissions)
          .where(eq(specialistCommissions.invoiceId, res.invoice.id))
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({
          specialistId,
          invoiceLineId: lines[0].id,
          grossAmount: 20000,
          commissionAmount: 8000,
          payableAmount: 8000,
          status: 'payable',
        })
        expect(Number(rows[0].commissionRate)).toBe(40)
        expect(res.invoice.status).toBe('paid')
      })
    })

    // Review of Task 8.3, Minor 3: no visit = no "visit's doctor". A payment for services that names no
    // visit used to credit the CASHIER's own specialist (the estimate's fallback for a doctor's own
    // standalone estimate), so an administrator who is also a doctor would earn commission on every sale
    // rung up with no visit, and the ordinary one-time-payment sheet shows no doctor to see or change it.
    // A line that NAMES a doctor still gets that doctor.
    it('a payment for services with no visit credits no doctor, even to a cashier who owns a specialist; a line that names a doctor gets that doctor', async () => {
      await withPostingRollback(async (tx) => {
        const { patientId, svc } = await world(tx)
        const cashierId = randomUUID()
        await tx.insert(user).values({
          id: cashierId,
          name: 'IT Cashier',
          email: `it-cashier-${cashierId}@it.local`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        const [own] = await tx
          .insert(specialists)
          .values({ name: 'IT Cashier Specialist', userId: cashierId, defaultCommissionRate: 40 })
          .returning({ id: specialists.id })
        const linesOf = (invoiceId: string) =>
          tx.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId))
        const commissionsOf = (invoiceId: string) =>
          tx
            .select()
            .from(specialistCommissions)
            .where(eq(specialistCommissions.invoiceId, invoiceId))

        // No visit, no doctor named: nobody is credited, the cashier included.
        const unnamed = await invoiceAndPay(
          tx,
          {
            patientId,
            lines: [{ serviceId: svc.serviceId }],
            sources: [{ method: 'cash', amount: PRICE }],
            coverage: 'exact',
          },
          cashierId
        )
        const [line] = await linesOf(unnamed.invoice.id)
        expect(line.specialistId).toBeNull()
        expect(line.commissionRate).toBeNull()
        expect(await commissionsOf(unnamed.invoice.id)).toHaveLength(0)

        // A line that names a doctor gets that doctor, at the doctor's own default rate.
        const named = await makeSpecialist(tx, { commissionRate: 30 })
        const namedPayment = await invoiceAndPay(
          tx,
          {
            patientId,
            lines: [{ serviceId: svc.serviceId, specialistId: named }],
            sources: [{ method: 'cash', amount: PRICE }],
            coverage: 'exact',
          },
          cashierId
        )
        const [namedLine] = await linesOf(namedPayment.invoice.id)
        expect(namedLine.specialistId).toBe(named)
        const accrued = await commissionsOf(namedPayment.invoice.id)
        expect(accrued).toHaveLength(1)
        expect(accrued[0]).toMatchObject({ specialistId: named, commissionAmount: 4500 })
        expect(accrued.some((c) => c.specialistId === own.id)).toBe(false)
      })
    })

    it('a cancelled visit is refused', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx)
        const doctorId = await makeDoctor(tx)

        for (const [status, wording] of [
          ['cancelled', /cancelled/],
          ['no_show', /no-show/],
        ] as const) {
          const visitId = await makeAppointment(tx, { patientId, doctorId, status })
          // Bill-only: with no payment the ledger's own check of the visit never runs, so this is the
          // helper's own refusal, and it comes before any invoice is raised.
          await expect(
            attempt(
              tx,
              {
                patientId,
                appointmentId: visitId,
                lines: [{ serviceId: svc.serviceId }],
                coverage: 'up_to_total',
              },
              userId
            )
          ).rejects.toThrow(wording)
        }
        expect(await invoicesOf(tx, patientId)).toHaveLength(0)
        expect(await paymentsOf(tx, patientId)).toHaveLength(0)
      })
    })

    it('a visit that belongs to another patient is refused', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx)
        const otherPatient = await makePatient(tx, 'IT Other Patient')
        const doctorId = await makeDoctor(tx)
        const visitId = await makeAppointment(tx, {
          patientId: otherPatient,
          doctorId,
          status: 'checked_in',
        })

        await expect(
          attempt(
            tx,
            {
              patientId,
              appointmentId: visitId,
              lines: [{ serviceId: svc.serviceId }],
              coverage: 'up_to_total',
            },
            userId
          )
        ).rejects.toThrow(/another patient/)
        expect(await invoicesOf(tx, patientId)).toHaveLength(0)
      })
    })

    it('issue-only and up_to_total leave issued / partially_paid', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx)
        const lines = [{ serviceId: svc.serviceId }]

        // Bill now, collect later: issued, nothing paid, the whole amount owed.
        const issuedOnly = await invoiceAndPay(
          tx,
          { patientId, lines, coverage: 'up_to_total' },
          userId
        )
        expect(issuedOnly.invoice).toMatchObject({
          status: 'issued',
          paidAmount: 0,
          balance: PRICE,
        })
        expect(issuedOnly.payments).toHaveLength(0)
        expect(issuedOnly.paymentGroupId).toBeNull()
        expect(await paymentsOf(tx, patientId)).toHaveLength(0)

        // A part payment is allowed for up_to_total…
        const part = await invoiceAndPay(
          tx,
          {
            patientId,
            lines,
            sources: [{ method: 'cash', amount: 4000 }],
            coverage: 'up_to_total',
          },
          userId
        )
        expect(part.invoice).toMatchObject({
          status: 'partially_paid',
          paidAmount: 4000,
          balance: 11000,
        })

        // …the whole of it is paid in full…
        const whole = await invoiceAndPay(
          tx,
          {
            patientId,
            lines,
            sources: [{ method: 'cash', amount: PRICE }],
            coverage: 'up_to_total',
          },
          userId
        )
        expect(whole.invoice.status).toBe('paid')

        // …and an overpayment is refused (the rest would only become credit nobody asked to hold).
        await expect(
          attempt(
            tx,
            {
              patientId,
              lines,
              sources: [{ method: 'cash', amount: PRICE + 1000 }],
              coverage: 'up_to_total',
            },
            userId
          )
        ).rejects.toThrow(
          'The services come to GHS 150.00 (tax included); the payment methods add up to GHS 160.00'
        )
        expect(await invoicesOf(tx, patientId)).toHaveLength(3)
      })
    })

    it('exact refuses a short total, which is what "exact" means', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx)

        // (Under `exact` a part payment is not a part payment: it is a mistake in the total.)
        await expect(
          attempt(
            tx,
            {
              patientId,
              lines: [{ serviceId: svc.serviceId }],
              sources: [{ method: 'cash', amount: 4000 }],
              coverage: 'exact',
            },
            userId
          )
        ).rejects.toThrow('the payment methods add up to GHS 40.00')
        expect(await invoicesOf(tx, patientId)).toHaveLength(0)
      })
    })

    it('a negative surcharge is refused', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx)

        // A negative surcharge would act as a discount with no eligibility gate.
        for (const surcharge of [
          { type: 'amount' as const, value: -500 },
          { type: 'percent' as const, value: -10 },
        ]) {
          const refused = attempt(
            tx,
            {
              patientId,
              lines: [{ serviceId: svc.serviceId, surcharge }],
              coverage: 'up_to_total',
            },
            userId
          )
          await expect(refused).rejects.toBeInstanceOf(PaymentInputError)
          await expect(refused).rejects.toThrow(/cannot be negative/)
        }
        // …a negative discount likewise, and a figure the database cannot keep.
        await expect(
          attempt(
            tx,
            {
              patientId,
              lines: [{ serviceId: svc.serviceId, discount: { type: 'amount', value: -500 } }],
              coverage: 'up_to_total',
            },
            userId
          )
        ).rejects.toThrow(/cannot be negative/)
        await expect(
          attempt(
            tx,
            {
              patientId,
              lines: [{ serviceId: svc.serviceId, surcharge: { type: 'percent', value: 12.5 } }],
              coverage: 'up_to_total',
            },
            userId
          )
        ).rejects.toThrow(/whole number/)
        expect(await invoicesOf(tx, patientId)).toHaveLength(0)
      })
    })

    it('a payment can name at most 50 services: 51 are refused before anything is priced, 50 are fine', async () => {
      await withPostingRollback(async (tx) => {
        const { userId, patientId, svc } = await world(tx)
        const services = (n: number) =>
          Array.from({ length: n }, () => ({ serviceId: svc.serviceId }))

        // The invoice-number lock is taken before the lines are priced and kept to the end of the
        // transaction: an unbounded list would stall every other invoice meanwhile.
        const refused = attempt(
          tx,
          { patientId, lines: services(51), coverage: 'up_to_total' },
          userId
        )
        await expect(refused).rejects.toBeInstanceOf(PaymentInputError)
        await expect(refused).rejects.toThrow('a payment can name at most 50 services')
        expect(await invoicesOf(tx, patientId)).toHaveLength(0)

        const res = await invoiceAndPay(
          tx,
          { patientId, lines: services(50), coverage: 'up_to_total' },
          userId
        )
        expect(res.invoice).toMatchObject({ status: 'issued', total: 50 * PRICE })
      })
    })

    it('a taxed line (15%): invoice.total includes the tax and the exact-total sentence says so', async () => {
      await withPostingRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        const vat = await makeTax(tx, 'VAT', 0.15)
        const svc = await makeCatalogService(tx, { userId, amount: 10000, taxIds: [vat] })
        const lines = [{ serviceId: svc.serviceId }]

        // The services alone come to 100.00; the tax makes the invoice 115.00, and that is what is owed.
        await expect(
          attempt(
            tx,
            { patientId, lines, sources: [{ method: 'cash', amount: 10000 }], coverage: 'exact' },
            userId
          )
        ).rejects.toThrow(
          'The services come to GHS 115.00 (tax included); the payment methods add up to GHS 100.00'
        )

        const res = await invoiceAndPay(
          tx,
          { patientId, lines, sources: [{ method: 'cash', amount: 11500 }], coverage: 'exact' },
          userId
        )
        expect(res.invoice).toMatchObject({
          status: 'paid',
          subtotal: 10000,
          taxTotal: 1500,
          total: 11500,
        })

        // The 15.00 is output tax owed to the state (2300), not revenue.
        const taxAccount = await accountIdByCode(tx, '2300')
        const issued = await liveEntry(tx, 'invoice', res.invoice.id)
        if (!issued) throw new Error('no invoice entry')
        expect(creditOn(issued.lines, taxAccount)).toBe(1500)
      })
    })

    it('a standard-rated service takes the blended levy rate, and the invoice comes to the same total', async () => {
      await withPostingRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        const svc = await makeCatalogService(tx, { userId, amount: 10000, taxStatus: 'standard' })

        // The blended rate of the clinic's levies (20.75% at the GRA rates: NHIL 2.5% + GETFund 2.5% +
        // VAT 15% on the levy-inclusive base), the same step the estimate takes.
        const rates = await getTaxRates(tx)
        const blendedPct = computeGhanaTax(100, { rates }).effectiveRate * 100
        const expectedTotal = 10000 + Money.from(10000).percent(blendedPct).toDbValue()

        const res = await invoiceAndPay(
          tx,
          {
            patientId,
            lines: [{ serviceId: svc.serviceId }],
            sources: [{ method: 'cash', amount: expectedTotal }],
            coverage: 'exact',
          },
          userId
        )
        expect(res.invoice.total).toBe(expectedTotal)
        expect(res.invoice.status).toBe('paid')
      })
    })

    it('refuses the database itself: the helper has to run inside the caller’s transaction', async () => {
      // Handed the pool, every step would commit on its own and a refusal could not undo the invoice.
      await expect(
        invoiceAndPay(
          getTestDb(),
          {
            patientId: randomUUID(),
            lines: [{ serviceId: randomUUID() }],
            sources: [{ method: 'cash', amount: 100 }],
            coverage: 'exact',
          },
          randomUUID()
        )
      ).rejects.toThrow(/inside a transaction/)
    })
  }
)

// ── the invoice number: simultaneous visits must not collide ─────────────────

describe.skipIf(noDb)('invoice numbers under concurrency (Task 8.1, audit D21)', () => {
  beforeAll(async () => {
    if (noDb) return
    await sweepLeakedFixtures()
    await sweepLeakedCatalogServices(getTestDb())
  })

  // Not in `withRollback`: inside one transaction an advisory transaction lock is re-entrant, so the
  // test would pass with no lock at all. These are separate connections, committed.
  it('two invoices issued in parallel get different numbers', async () => {
    const db = getTestDb()
    const userId = await anyUserId(db)
    await getOrCreatePeriodFor(db, new Date())
    const svc = await makeCatalogService(db, { userId, amount: 10000 })
    try {
      await withCommittedFixtures(
        async (d) => ({ patientId: await makePatient(d, 'IT Parallel Numbers') }),
        async ({ db: d, patientId, trackEntry }) => {
          // Check-in raises invoices on the hot path: four desks at once, one invoice each.
          const issue = () =>
            d.transaction((tx) =>
              invoiceAndPay(
                tx as unknown as DB,
                { patientId, lines: [{ serviceId: svc.serviceId }], coverage: 'up_to_total' },
                userId
              )
            )
          const settled = await Promise.allSettled([issue(), issue(), issue(), issue()])
          const done = settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []))
          for (const r of done) if (r.invoice.journalEntryId) trackEntry(r.invoice.journalEntryId)

          // Without the lock two of them read the same highest number and one dies on the unique key.
          const failed = settled.flatMap((s) => (s.status === 'rejected' ? [String(s.reason)] : []))
          expect(failed).toEqual([])
          expect(new Set(done.map((r) => r.invoice.invoiceNumber)).size).toBe(4)
        }
      )
    } finally {
      await deleteCatalogServices(db, [svc])
    }
  })
})
