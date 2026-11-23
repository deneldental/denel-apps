/**
 * F09 / F10 / F11 / F18 / F19 — the server-side check-in operation (decision D6).
 * `POST /api/appointment-workflow/:id/check-in`.
 * See project-docs/DENEL_FRAMADA_AUDIT_2026-10-25.md (Step 3).
 *
 * Before this, "check in with payment" was two requests from the browser: record
 * the payment, then flip the status. If the second failed the payment stayed with
 * no visit, the screen reported success, and the Check In button reappeared (a
 * second payment). The payment never named its visit, and the doctor's pending
 * note was never queued for a booked patient. One request now does all of it, or
 * none of it.
 *
 * Real stack, nothing about authorization or the ledger is mocked: the real app,
 * real signed-in roles, a real database and the real general ledger. Only SMS and
 * Google Calendar are stubbed (no outside world), and the pending-note step can be
 * made to fail on demand to prove the rollback.
 *
 * Task 8.1 (P2-15): the payment names the services it is for (`lines`), and the server
 * prices them, issues an invoice and pays it in the same transaction — the fee is income
 * (a paid invoice, DR 1200 / CR revenue then DR cash / CR 1200), not a deposit on 2200.
 * Check-in without `lines` is refused; the cashier's total (`payment.amount`) is a check
 * value that must equal what the services come to.
 *
 * ── Safety ── commits fixtures; local Postgres only. Patients are named `IT …`
 * so `sweepLeakedFixtures` also removes their invoices, payments and journal entries; the
 * catalogue service is deleted in `afterAll`.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/appointment-check-in.test.ts
 */
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const failNote = vi.hoisted(() => ({ on: false }))
const failPayment = vi.hoisted(() => ({ on: false }))

vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
  getHubtelCredentials: vi.fn(async () => null),
}))
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn(async () => null),
  syncAppointmentCreated: vi.fn(async () => null),
  syncAppointmentDeleted: vi.fn(async () => null),
  syncAppointmentUpdated: vi.fn(async () => null),
}))
// A database fault while the ledger records the payment (deadlock, dropped
// connection, constraint). Off unless a test turns it on.
vi.mock('../../src/lib/payment-service', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/lib/payment-service')>()
  return {
    ...original,
    recordLegacyPayment: async (...args: Parameters<typeof original.recordLegacyPayment>) => {
      if (failPayment.on) {
        const { DrizzleQueryError } = await import('drizzle-orm')
        throw new DrizzleQueryError(
          'insert into "payments" ("patientId", "amount") values ($1, $2)',
          ['secret-patient-id-123', 15000],
          new Error('deadlock detected')
        )
      }
      return original.recordLegacyPayment(...args)
    },
  }
})
vi.mock('../../src/lib/pending-medical-record-service', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../src/lib/pending-medical-record-service')>()
  return {
    ...original,
    ensurePendingMedicalRecord: (
      ...args: Parameters<typeof original.ensurePendingMedicalRecord>
    ) => {
      if (failNote.on) throw new Error('simulated failure while queueing the doctor note')
      return original.ensurePendingMedicalRecord(...args)
    },
  }
})

import type { DB } from '../../src/db'
import {
  appointments,
  auditLogs,
  doctors,
  invoices,
  journalEntries,
  patients,
  paymentAllocations,
  payments,
  pendingMedicalRecords,
  specialists,
  walletTransactions,
} from '../../src/db/schema'
import { sendSMS } from '../../src/lib/sms'
import {
  accountIdByCode,
  type CatalogService,
  deleteCatalogServices,
  makeCatalogService,
  raceBehindInvoiceNumberLock,
  sweepLeakedCatalogServices,
  sweepLeakedFixtures,
} from './_fixtures'
import {
  callAs,
  createLoginUser,
  deleteLoginUsers,
  hasBackendSecrets,
  isLocalDb,
  localDb,
  signInAs,
  type TestApp,
} from './_session'

const skip = !(isLocalDb && hasBackendSecrets)
const db = localDb() as DB

const TAG = `checkin-${Date.now()}`
const PHONE = '0240000041'
const DAY = 24 * 60 * 60 * 1000

let app: TestApp
const userIds: string[] = []
const cookies = { receptionist: '', doctor: '', staff: '', admin: '' }
let patientId: string
let doctorId: string
let specialistId: string
let service: CatalogService
const apptIds: string[] = []

/** A visit for the fixture patient, defaulting to later today. */
async function makeAppt(over: Partial<typeof appointments.$inferInsert> = {}) {
  const [a] = await db
    .insert(appointments)
    .values({
      patientId,
      doctorId,
      date: new Date(Date.now() + 60 * 60 * 1000),
      status: 'scheduled',
      type: 'consultation',
      ...over,
    })
    .returning()
  apptIds.push(a.id)
  return a
}

const checkIn = (role: keyof typeof cookies, id: string, body: unknown) =>
  callAs(app, 'portal', cookies[role], 'POST', `/api/appointment-workflow/${id}/check-in`, body)

const asPayload = (j: Record<string, unknown> | null) => (j?.data ?? {}) as Record<string, unknown>

async function apptRow(id: string) {
  const [a] = await db.select().from(appointments).where(eq(appointments.id, id))
  return a
}
const paymentsFor = (id: string) => db.select().from(payments).where(eq(payments.appointmentId, id))
const notesFor = (id: string) =>
  db.select().from(pendingMedicalRecords).where(eq(pendingMedicalRecords.appointmentId, id))
const invoicesOfPatient = () => db.select().from(invoices).where(eq(invoices.patientId, patientId))
const entryCount = async () => (await db.select().from(journalEntries)).length

/** The fee the cashier takes at the desk: one service of 150.00, named so the server can price it. */
const pay = (over: Record<string, unknown> = {}) => ({
  amount: 15000,
  method: 'cash',
  description: 'Consultation',
  sendNotification: false,
  lines: [{ serviceId: service.serviceId }],
  ...over,
})

describe.skipIf(skip)('check-in: one request, all or nothing (D6)', () => {
  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const { validateBackendEnv } = await import('../../src/config/env')
    validateBackendEnv()
    app = (await import('../../src/app')).app as unknown as TestApp
    await sweepLeakedFixtures()
    await sweepLeakedCatalogServices(db)

    for (const [key, roleId] of [
      ['receptionist', 'receptionist'],
      ['doctor', 'doctor'],
      ['staff', 'staff'],
      ['admin', 'admin'],
    ] as const) {
      userIds.push(
        await createLoginUser(db, {
          email: `${key}-${TAG}@checkin.test`,
          name: `CheckIn ${key} ${TAG}`,
          roleId,
          baRole: key === 'admin' ? 'admin' : undefined,
        })
      )
      cookies[key] = await signInAs(
        app,
        `${key}-${TAG}@checkin.test`,
        key === 'staff' ? 'pwa' : 'portal'
      )
    }

    const [p] = await db
      .insert(patients)
      .values({
        name: `IT CheckIn ${TAG}`,
        dob: new Date('1990-01-01'),
        gender: 'other',
        phone: PHONE,
      })
      .returning({ id: patients.id })
    patientId = p.id
    const [s] = await db
      .insert(specialists)
      .values({ name: `IT CheckIn Spec ${TAG}`, defaultCommissionRate: 0, withholdingTaxRate: 0 })
      .returning({ id: specialists.id })
    specialistId = s.id
    const [d] = await db
      .insert(doctors)
      .values({ specialistId, specialty: 'General Dentistry' })
      .returning({ id: doctors.id })
    doctorId = d.id
    // The service the fee is for: 150.00, exempt of tax, so the invoice comes to exactly 15000.
    service = await makeCatalogService(db, { userId: userIds[0], amount: 15000 })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (skip) return
    if (apptIds.length) {
      await db
        .delete(pendingMedicalRecords)
        .where(inArray(pendingMedicalRecords.appointmentId, apptIds))
    }
    // The sweeper finds a patient's ledger entries THROUGH their payments, so the
    // payments must still exist when it runs (deleting them first orphans the
    // journal entries, which are immutable and then cannot be found again).
    await sweepLeakedFixtures()
    if (apptIds.length) await db.delete(appointments).where(inArray(appointments.id, apptIds))
    await db.delete(doctors).where(eq(doctors.id, doctorId))
    await db.delete(specialists).where(eq(specialists.id, specialistId))
    // The service names its creator, so it goes before the logins do.
    if (service) await deleteCatalogServices(db, [service])
    await deleteLoginUsers(db, userIds)
  })

  beforeEach(() => {
    failNote.on = false
    failPayment.on = false
    vi.clearAllMocks()
  })

  describe('with a payment', () => {
    it('records the payment against the visit, checks the patient in and queues the doctor note', async () => {
      const a = await makeAppt()
      const { status, json } = await checkIn('receptionist', a.id, { payment: pay() })

      expect(status, JSON.stringify(json)).toBe(200)
      expect(asPayload(json).alreadyCheckedIn).toBe(false)

      const after = await apptRow(a.id)
      expect(after.status).toBe('checked_in')
      expect(after.checkedInAt).toBeInstanceOf(Date)

      const paid = await paymentsFor(a.id)
      expect(paid).toHaveLength(1)
      expect(paid[0]).toMatchObject({
        patientId,
        appointmentId: a.id,
        method: 'cash',
        status: 'posted',
      })
      expect(Number(paid[0].amount)).toBe(15000)

      // It reached the general ledger.
      const entries = await db
        .select()
        .from(journalEntries)
        .where(eq(journalEntries.sourceDocId, paid[0].id))
      expect(entries.length).toBeGreaterThan(0)

      // The doctor's to-do exists (F18).
      const notes = await notesFor(a.id)
      expect(notes).toHaveLength(1)
      expect(notes[0]).toMatchObject({ patientId, doctorId, status: 'pending' })
    })

    it('check-in with lines → a paid invoice and an allocated payment, invoices.appointmentId null, the response names the invoice', async () => {
      const a = await makeAppt()
      const walletBefore = (
        await db
          .select()
          .from(walletTransactions)
          .where(eq(walletTransactions.patientId, patientId))
      ).length

      const { status, json } = await checkIn('receptionist', a.id, { payment: pay() })

      expect(status, JSON.stringify(json)).toBe(200)
      const [payment] = await paymentsFor(a.id)
      expect(payment).toMatchObject({
        status: 'posted',
        direction: 'incoming',
        allocatedAmount: 15000,
        unallocatedAmount: 0,
      })

      // The payment pays one invoice, in full…
      const allocations = await db
        .select()
        .from(paymentAllocations)
        .where(eq(paymentAllocations.paymentId, payment.id))
      expect(allocations).toHaveLength(1)
      expect(allocations[0]).toMatchObject({ targetType: 'invoice', amount: 15000 })
      const [invoice] = await db
        .select()
        .from(invoices)
        .where(eq(invoices.id, allocations[0].targetId))
      expect(invoice).toMatchObject({
        patientId,
        status: 'paid',
        type: 'one_time',
        total: 15000,
        paidAmount: 15000,
        balance: 0,
        description: null,
      })
      // …which is not linked to the visit (that slot belongs to the doctor's estimate)…
      expect(invoice.appointmentId).toBeNull()
      expect((await apptRow(a.id)).estimateStatus).toBeNull()

      // …and the response names it, so the receipt and the screen can say which.
      expect(asPayload(json).invoice).toMatchObject({
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        status: 'paid',
        total: 15000,
        balance: 0,
      })
      expect(asPayload(json).payment).toMatchObject({ id: payment.id })

      // Income, not a deposit: AR is debited at issue and credited by the payment; 2200 is untouched.
      const deposits = await accountIdByCode(db, '2200')
      for (const sourceDocId of [invoice.id, payment.id]) {
        const entry = await db.query.journalEntries.findFirst({
          where: eq(journalEntries.sourceDocId, sourceDocId),
          with: { lines: true },
        })
        expect(entry?.lines.some((l) => l.accountId === deposits)).toBe(false)
      }
      expect(
        (
          await db
            .select()
            .from(walletTransactions)
            .where(eq(walletTransactions.patientId, patientId))
        ).length
      ).toBe(walletBefore)
    })

    it('uses the visit’s own patient, ignoring any patient the request names', async () => {
      const a = await makeAppt()
      const { status } = await checkIn('receptionist', a.id, {
        payment: pay({ patientId: '00000000-0000-0000-0000-000000000000' }),
      })
      expect(status).toBe(200)
      expect((await paymentsFor(a.id))[0].patientId).toBe(patientId)
    })

    it('sends the receipt SMS when asked, and a failed SMS never undoes the check-in', async () => {
      vi.mocked(sendSMS).mockRejectedValueOnce(new Error('Hubtel credentials not configured'))
      const a = await makeAppt()
      const { status, json } = await checkIn('receptionist', a.id, {
        payment: pay({ sendNotification: true }),
      })

      expect(status, JSON.stringify(json)).toBe(200)
      expect(json?.smsError).toContain('Hubtel credentials not configured')
      expect((await apptRow(a.id)).status).toBe('checked_in')
      expect(await paymentsFor(a.id)).toHaveLength(1)
      // The text carries the total the server posted.
      const [recipients] = vi.mocked(sendSMS).mock.calls[0]
      expect(recipients[0].message).toContain('GHS 150.00')
    })

    // D23: a method nobody has set up used to be posted to the Cash account without a word.
    it('a payment method nobody has set up is refused, and the check-in rolls back', async () => {
      const a = await makeAppt()
      const invoicesBefore = (await invoicesOfPatient()).length
      const { status, json } = await checkIn('receptionist', a.id, {
        payment: pay({ method: 'banana' }),
      })

      expect(status).toBe(400)
      expect(json?.code).toBe('CHECKIN_PAYMENT_REJECTED')
      expect(String(json?.error)).toBe('unknown payment method "banana"')
      expect((await apptRow(a.id)).status).toBe('scheduled')
      expect(await paymentsFor(a.id)).toHaveLength(0)
      // The invoice that was raised a moment earlier is gone with it.
      expect(await invoicesOfPatient()).toHaveLength(invoicesBefore)
    })

    it('a payment the ledger refuses rolls the whole check-in back', async () => {
      const a = await makeAppt()
      const invoicesBefore = (await invoicesOfPatient()).length
      // The patient holds no wallet credit (every fee so far was an invoice, paid), so a wallet
      // payment of the right total is one the ledger refuses.
      const { status, json } = await checkIn('receptionist', a.id, {
        payment: pay({ method: 'wallet' }),
      })

      expect(status).toBe(400)
      expect(json?.code).toBe('CHECKIN_PAYMENT_REJECTED')
      expect(String(json?.error)).toMatch(/exceeds available credit/)
      expect((await apptRow(a.id)).status).toBe('scheduled')
      expect(await paymentsFor(a.id)).toHaveLength(0)
      expect(await notesFor(a.id)).toHaveLength(0)
      expect(await invoicesOfPatient()).toHaveLength(invoicesBefore)
    })

    it('a total that does not match the services is refused, naming both figures, and nothing is kept', async () => {
      const a = await makeAppt()
      const invoicesBefore = (await invoicesOfPatient()).length
      const entriesBefore = await entryCount()

      const { status, json } = await checkIn('receptionist', a.id, {
        payment: pay({ amount: 9000 }),
      })

      expect(status, JSON.stringify(json)).toBe(400)
      expect(json?.code).toBe('CHECKIN_PAYMENT_REJECTED')
      expect(String(json?.error)).toBe(
        'The services come to GHS 150.00 (tax included); the payment methods add up to GHS 90.00'
      )
      expect((await apptRow(a.id)).status).toBe('scheduled')
      expect(await paymentsFor(a.id)).toHaveLength(0)
      expect(await invoicesOfPatient()).toHaveLength(invoicesBefore)
      expect(await entryCount()).toBe(entriesBefore)
    })

    it('check-in without lines → 400 CHECKIN_PAYMENT_NEEDS_SERVICES', async () => {
      const a = await makeAppt()
      const invoicesBefore = (await invoicesOfPatient()).length

      // A stale browser tab (or a caller that never heard of lines) sends the old body: nothing says
      // what the money is for, so no invoice can be raised, and the fee must not become a deposit.
      const stale = await checkIn('receptionist', a.id, {
        payment: { amount: 15000, method: 'cash', description: 'Consultation' },
      })
      expect(stale.status, JSON.stringify(stale.json)).toBe(400)
      expect(stale.json?.code).toBe('CHECKIN_PAYMENT_NEEDS_SERVICES')

      const empty = await checkIn('receptionist', a.id, { payment: pay({ lines: [] }) })
      expect(empty.status).toBe(400)
      expect(empty.json?.code).toBe('CHECKIN_PAYMENT_NEEDS_SERVICES')

      expect((await apptRow(a.id)).status).toBe('scheduled')
      expect(await paymentsFor(a.id)).toHaveLength(0)
      expect(await notesFor(a.id)).toHaveLength(0)
      expect(await invoicesOfPatient()).toHaveLength(invoicesBefore)
    })
  })

  describe('a database fault is not a cashier error', () => {
    it('is a generic 500: no SQL, no parameters and no database wording reach the browser', async () => {
      const a = await makeAppt()
      failPayment.on = true
      const { status, json } = await checkIn('receptionist', a.id, { payment: pay() })

      expect(status).toBe(500)
      expect(json?.code).toBe('CHECKIN_FAILED')
      const body = JSON.stringify(json)
      for (const leak of [
        'insert into',
        'secret-patient-id-123',
        'deadlock',
        'Failed query',
        'params',
      ]) {
        expect(body, `response leaked "${leak}"`).not.toContain(leak)
      }
      expect((await apptRow(a.id)).status).toBe('scheduled')
      expect(await paymentsFor(a.id)).toHaveLength(0)
    })

    it('and a genuine ledger refusal is still a 400 the cashier can act on (control)', async () => {
      const a = await makeAppt()
      const { status, json } = await checkIn('receptionist', a.id, {
        payment: pay({ method: 'wallet' }),
      })
      expect(status).toBe(400)
      expect(json?.code).toBe('CHECKIN_PAYMENT_REJECTED')
    })
  })

  describe('atomicity (F10)', () => {
    it('if queueing the doctor note fails, there is no payment, no check-in and no ledger entry', async () => {
      const a = await makeAppt()
      const entriesBefore = await entryCount()
      failNote.on = true
      const { status, json } = await checkIn('receptionist', a.id, { payment: pay() })

      expect(status).toBe(500)
      expect(json?.code).toBe('CHECKIN_FAILED')
      expect((await apptRow(a.id)).status).toBe('scheduled')
      expect((await apptRow(a.id)).checkedInAt).toBeNull()
      expect(await paymentsFor(a.id)).toHaveLength(0)
      expect(await entryCount()).toBe(entriesBefore)

      // …and a retry, once the fault is gone, completes cleanly with ONE payment.
      failNote.on = false
      const retry = await checkIn('receptionist', a.id, { payment: pay() })
      expect(retry.status).toBe(200)
      expect(await paymentsFor(a.id)).toHaveLength(1)
    })

    it('if queueing the doctor note fails there is no invoice either (journal count unchanged)', async () => {
      const a = await makeAppt()
      const invoicesBefore = (await invoicesOfPatient()).length
      const entriesBefore = await entryCount()
      failNote.on = true

      const { status, json } = await checkIn('receptionist', a.id, { payment: pay() })

      // The invoice is issued and paid BEFORE the doctor's note is queued; the note fails, and the
      // whole transaction goes: no invoice, none of its two ledger entries, no payment.
      expect(status, JSON.stringify(json)).toBe(500)
      expect(await invoicesOfPatient()).toHaveLength(invoicesBefore)
      expect(await entryCount()).toBe(entriesBefore)
      expect(await paymentsFor(a.id)).toHaveLength(0)

      // The retry raises exactly one.
      failNote.on = false
      expect((await checkIn('receptionist', a.id, { payment: pay() })).status).toBe(200)
      expect(await invoicesOfPatient()).toHaveLength(invoicesBefore + 1)
    })
  })

  describe('a second request can never charge twice (F09)', () => {
    it('a retry after success is an idempotent success with no new payment', async () => {
      const a = await makeAppt()
      expect((await checkIn('receptionist', a.id, { payment: pay() })).status).toBe(200)
      const invoicesAfterFirst = (await invoicesOfPatient()).length

      const again = await checkIn('receptionist', a.id, { payment: pay() })
      expect(again.status).toBe(200)
      expect(asPayload(again.json).alreadyCheckedIn).toBe(true)
      expect(asPayload(again.json).payment).toBeNull()
      expect(await paymentsFor(a.id)).toHaveLength(1)
      expect(await notesFor(a.id)).toHaveLength(1)
      // The repeat raised no second invoice.
      expect(await invoicesOfPatient()).toHaveLength(invoicesAfterFirst)
    })

    it('two simultaneous requests (a double-click) take exactly one payment', async () => {
      const a = await makeAppt()
      const [r1, r2] = await Promise.all([
        checkIn('receptionist', a.id, { payment: pay() }),
        checkIn('receptionist', a.id, { payment: pay() }),
      ])

      expect([r1.status, r2.status]).toEqual([200, 200])
      const flags = [r1, r2].map((r) => asPayload(r.json).alreadyCheckedIn)
      expect(flags.sort()).toEqual([false, true])
      expect(await paymentsFor(a.id)).toHaveLength(1)
      expect(await notesFor(a.id)).toHaveLength(1)
    })

    it('a double click → one invoice and one payment', async () => {
      const a = await makeAppt()
      const invoicesBefore = (await invoicesOfPatient()).length

      // The overlap is forced (two requests that start together may not overlap at all): the
      // invoice-number lock is held from outside while both are sent, and released once two sessions
      // are provably blocked on a lock (no guessed delay), so each has read the visit before either
      // can commit.
      const [first, second] = await raceBehindInvoiceNumberLock(() => [
        checkIn('receptionist', a.id, { payment: pay() }),
        checkIn('receptionist', a.id, { payment: pay() }),
      ])

      // The second request waits for the visit's row, finds the patient already checked in, and is
      // answered without raising an invoice or taking money.
      expect([first.status, second.status]).toEqual([200, 200])
      expect(await paymentsFor(a.id)).toHaveLength(1)
      expect(await invoicesOfPatient()).toHaveLength(invoicesBefore + 1)
      const [payment] = await paymentsFor(a.id)
      const allocations = await db
        .select()
        .from(paymentAllocations)
        .where(eq(paymentAllocations.paymentId, payment.id))
      expect(allocations).toHaveLength(1)
    })

    it.each(['checked_in', 'in_chair'])('a visit already %s takes no payment', async (state) => {
      const a = await makeAppt({ status: state, checkedInAt: new Date() })
      const invoicesBefore = (await invoicesOfPatient()).length
      const { status, json } = await checkIn('receptionist', a.id, { payment: pay() })

      expect(status).toBe(200)
      expect(asPayload(json).alreadyCheckedIn).toBe(true)
      expect(await paymentsFor(a.id)).toHaveLength(0)
      expect(await invoicesOfPatient()).toHaveLength(invoicesBefore)
    })
  })

  describe('who and what may be checked in', () => {
    it.each([
      'scheduled',
      'confirmed',
      'rescheduled',
    ])('a %s visit can be checked in', async (state) => {
      const a = await makeAppt({ status: state })
      const { status } = await checkIn('receptionist', a.id, { noPaymentReason: 'courtesy visit' })
      expect(status).toBe(200)
      expect((await apptRow(a.id)).status).toBe('checked_in')
    })

    it.each([
      'completed',
      'cancelled',
      'no_show',
    ])('a %s visit is refused and takes no payment', async (state) => {
      const a = await makeAppt({ status: state })
      const { status, json } = await checkIn('receptionist', a.id, { payment: pay() })

      expect(status).toBe(409)
      expect(json?.code).toBe('APPOINTMENT_TERMINAL')
      expect((await apptRow(a.id)).status).toBe(state)
      expect(await paymentsFor(a.id)).toHaveLength(0)
    })

    it('an unknown visit is a 404', async () => {
      const { status } = await checkIn('receptionist', '00000000-0000-0000-0000-000000000000', {
        payment: pay(),
      })
      expect(status).toBe(404)
    })

    it('a doctor can check in without payment but cannot take one', async () => {
      const a = await makeAppt()
      const withPay = await checkIn('doctor', a.id, { payment: pay() })
      expect(withPay.status).toBe(403)
      expect((await apptRow(a.id)).status).toBe('scheduled')
      expect(await paymentsFor(a.id)).toHaveLength(0)

      const without = await checkIn('doctor', a.id, { noPaymentReason: 'doctor walk-through' })
      expect(without.status).toBe(200)
    })

    it('Team-app staff may not check anyone in', async () => {
      const a = await makeAppt()
      const { status } = await callAs(
        app,
        'pwa',
        cookies.staff,
        'POST',
        `/api/appointment-workflow/${a.id}/check-in`,
        { noPaymentReason: 'should be refused' }
      )
      expect(status).toBe(403)
      expect((await apptRow(a.id)).status).toBe('scheduled')
    })
  })

  describe('no payment, and payment taken elsewhere', () => {
    it('a no-payment check-in keeps the reason on the visit and creates no payment', async () => {
      const a = await makeAppt()
      const { status } = await checkIn('receptionist', a.id, {
        noPaymentReason: 'follow-up, covered',
      })

      expect(status).toBe(200)
      const after = await apptRow(a.id)
      expect(after.status).toBe('checked_in')
      expect(after.notes).toContain('Checked in without payment')
      expect(after.notes).toContain('follow-up, covered')
      expect(await paymentsFor(a.id)).toHaveLength(0)
      expect(await notesFor(a.id)).toHaveLength(1)
    })

    // Task 8.8 (P2-29): the note carried `[checked_in 2026-11-10T18:42:07.123Z]: Checked in without payment —
    // …`, which the details box printed as it was. It is now one sentence with who and when.
    it("the no-payment note reads 'Checked in without payment: follow-up, covered (Name, …)' and has no ISO string", async () => {
      const a = await makeAppt({ notes: 'Booked by phone' })
      const { status } = await checkIn('receptionist', a.id, {
        noPaymentReason: '  follow-up, covered  ',
      })

      expect(status).toBe(200)
      const notes = (await apptRow(a.id)).notes ?? ''
      // The person is the signed-in receptionist (first name), the stamp is the clinic's day and clock.
      expect(notes).toMatch(
        /^Booked by phone\nChecked in without payment: follow-up, covered \(CheckIn, \d{1,2} [A-Z][a-z]{2,3} \d{2}:\d{2}\)$/
      )
      expect(notes).not.toMatch(/\d{4}-\d{2}-\d{2}/)
      expect(notes).not.toMatch(/[[\]]/)
      expect(notes).not.toContain('—')
    })

    it('"payment recorded separately" (plan or insurance) checks in and creates no payment', async () => {
      const a = await makeAppt()
      const { status } = await checkIn('receptionist', a.id, { paymentRecordedElsewhere: true })

      expect(status).toBe(200)
      expect((await apptRow(a.id)).status).toBe('checked_in')
      expect(await paymentsFor(a.id)).toHaveLength(0)
      expect(await notesFor(a.id)).toHaveLength(1)
    })

    it('a payment naming more than 50 services is refused (the invoice-number lock is held while they are priced) and changes nothing', async () => {
      const a = await makeAppt()
      const invoicesBefore = (await invoicesOfPatient()).length
      const lines = Array.from({ length: 51 }, () => ({ serviceId: service.serviceId }))

      const { status, json } = await checkIn('receptionist', a.id, { payment: pay({ lines }) })

      expect(status).toBe(400)
      expect(json?.code).toBe('CHECKIN_PAYMENT_REJECTED')
      expect(String(json?.error)).toMatch(/at most 50 services/)
      expect((await apptRow(a.id)).status).toBe('scheduled')
      expect(await paymentsFor(a.id)).toHaveLength(0)
      expect(await invoicesOfPatient()).toHaveLength(invoicesBefore)
    })

    const MODE_SENTENCE = 'Give exactly one of payment, noPaymentReason or paymentRecordedElsewhere'
    const MODE = { code: 'CHECKIN_PAYMENT_MODE_REQUIRED', error: MODE_SENTENCE }
    const refusals: Array<
      [string, () => unknown, { code?: string; error?: string; alsoIssue?: string }]
    > = [
      ['no mode at all', () => ({}), MODE],
      ['two modes', () => ({ payment: pay(), noPaymentReason: 'both' }), MODE],
      ['a reason that is too short', () => ({ noPaymentReason: 'x' }), {}],
      ['a zero amount', () => ({ payment: pay({ amount: 0 }) }), {}],
      ['a negative amount', () => ({ payment: pay({ amount: -5 }) }), {}],
      ['no method', () => ({ payment: { amount: 100, lines: pay().lines } }), {}],
      [
        'a service line that is not a service',
        () => ({ payment: pay({ lines: [{ serviceId: 'x' }] }) }),
        {},
      ],
      [
        'a negative surcharge',
        () => ({
          payment: pay({
            lines: [{ serviceId: service.serviceId, surcharge: { type: 'amount', value: -100 } }],
          }),
        }),
        { error: 'a surcharge or discount cannot be negative' },
      ],
      [
        // Two problems at once: the validator lists the line's own issue first and the "which of the
        // three" rule last, so `error` is the line's sentence and there is NO mode code, while `issues`
        // still holds the mode violation. (A type error, such as `payment: 'x'`, skips the rule.)
        'a bad line together with two modes',
        () => ({
          payment: pay({
            lines: [{ serviceId: service.serviceId, surcharge: { type: 'amount', value: -100 } }],
          }),
          noPaymentReason: 'both',
        }),
        { error: 'a surcharge or discount cannot be negative', alsoIssue: MODE_SENTENCE },
      ],
    ]
    it.each(refusals)('rejects %s and changes nothing', async (_label, makeBody, expected) => {
      const a = await makeAppt()
      const invoicesBefore = (await invoicesOfPatient()).length
      const { status, json } = await checkIn('receptionist', a.id, makeBody())

      expect(status).toBe(400)
      // The answer is the first problem in its own words (as on the other two routes that take lines),
      // not a blanket sentence; the full list rides along as `issues`. The "which of the three" code
      // belongs to that one rule: a bad line must not be reported as a missing payment mode.
      const issues = json?.issues as Array<{ message: string }>
      expect(Array.isArray(issues)).toBe(true)
      expect(json?.error).toBe(issues[0].message)
      expect(json?.error).not.toBe('Invalid check-in request')
      if (expected.error) expect(json?.error).toBe(expected.error)
      // A row that is meant to hold a second problem really does (else it would prove nothing).
      if (expected.alsoIssue) expect(issues.map((i) => i.message)).toContain(expected.alsoIssue)
      expect(json?.code).toBe(expected.code)
      expect((await apptRow(a.id)).status).toBe('scheduled')
      expect(await paymentsFor(a.id)).toHaveLength(0)
      expect(await notesFor(a.id)).toHaveLength(0)
      expect(await invoicesOfPatient()).toHaveLength(invoicesBefore)
    })
  })

  describe('estimate routing is preserved', () => {
    it('a requires-estimate visit goes to the doctor’s estimate queue', async () => {
      const a = await makeAppt({ requiresEstimate: true })
      expect(
        (await checkIn('receptionist', a.id, { noPaymentReason: 'estimate visit' })).status
      ).toBe(200)
      expect((await apptRow(a.id)).estimateStatus).toBe('awaiting_estimate')
    })
  })

  describe('past days (D6)', () => {
    const yesterday = () => new Date(Date.now() - DAY - 60 * 60 * 1000)

    it('a receptionist cannot check in a visit from a previous day', async () => {
      const a = await makeAppt({ date: yesterday() })
      const { status, json } = await checkIn('receptionist', a.id, { payment: pay() })

      expect(status).toBe(403)
      expect(json?.code).toBe('APPOINTMENT_PAST_LOCKED')
      expect((await apptRow(a.id)).status).toBe('scheduled')
      expect(await paymentsFor(a.id)).toHaveLength(0)
    })

    it('an admin needs a written reason, and then it is recorded in the audit trail', async () => {
      const a = await makeAppt({ date: yesterday() })
      const without = await checkIn('admin', a.id, { noPaymentReason: 'late entry' })
      expect(without.status).toBe(400)
      expect(without.json?.code).toBe('OVERRIDE_REASON_REQUIRED')

      const withReason = await checkIn('admin', a.id, {
        noPaymentReason: 'late entry',
        overrideReason: 'Receptionist forgot to check the patient in yesterday',
      })
      expect(withReason.status, JSON.stringify(withReason.json)).toBe(200)
      expect((await apptRow(a.id)).status).toBe('checked_in')

      const rows = await db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.entityId, a.id), eq(auditLogs.module, 'appointments')))
      expect(rows.some((r) => r.reason?.includes('Receptionist forgot'))).toBe(true)
    })
  })
})
