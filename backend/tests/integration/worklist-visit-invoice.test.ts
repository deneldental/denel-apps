/**
 * Task 8.1 (P2-27) — "Create invoice" for a visit with no estimate: `POST /api/worklist/:id/invoice`,
 * what the day's list reports about a visit's money (`GET /api/worklist/reception`: the invoice it
 * picks and `visitPaidTotal`), and `GET /api/appointment-workflow/:id/paid-total`.
 *
 * A visit that came without an estimate could be paid for only by a one-time payment (no invoice) or
 * a walk-in. The route prices the services on the server, issues an invoice for them, links it to the
 * visit and stamps the visit `invoiced`, and — when asked — takes the payment, all in one transaction
 * on the visit's locked row, so a double click makes one invoice.
 *
 * Real routes, real database, `sendSMS` captured.
 *
 * ── Safety ── commits fixtures; local Postgres only. Patients are named `IT …` (swept with their
 * invoices, payments and journal entries by `sweepLeakedFixtures`); the services, the doctor and the
 * specialist are deleted in `afterAll`.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/worklist-visit-invoice.test.ts
 */
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'
import { isLocalDatabaseUrl } from '../_local-db'

const RAW_DB_URL = process.env.DATABASE_URL ?? ''
const skip = !isLocalDatabaseUrl(RAW_DB_URL)

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://localhost:5433/framada',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
  isSelfHealEnabled: () => false,
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/audit', () => ({
  createAuditLog: vi.fn(),
  recordDiffAudit: vi.fn(),
  computeChangedFields: vi.fn(() => ({})),
  redactForAudit: vi.fn((row: unknown) => row),
  auditMiddleware: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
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
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
// The real sum, watched: a caller who may not read payments must not even cause it to be worked out.
vi.mock('../../src/lib/visit-invoice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/visit-invoice')>()
  return { ...actual, visitPaidTotals: vi.fn(actual.visitPaidTotals) }
})

import { and, eq, sql } from 'drizzle-orm'
import { type DB, getDb } from '../../src/db'
import {
  appointments,
  doctors,
  invoiceLines,
  invoices,
  journalEntries,
  patients,
  paymentAllocations,
  payments,
  specialists,
  user as userTable,
} from '../../src/db/schema'
import { createEstimateDraft } from '../../src/lib/estimate-service'
import { getOrCreatePeriodFor } from '../../src/lib/period-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { sendSMS } from '../../src/lib/sms'
import { visitPaidTotals } from '../../src/lib/visit-invoice'
import { appointmentWorkflowApp } from '../../src/routes/appointment-workflow'
import { paymentsApp } from '../../src/routes/payments'
import { worklistApp } from '../../src/routes/worklist'
import {
  type CatalogService,
  deleteCatalogServices,
  makeCatalogService,
  raceBehindInvoiceNumberLock,
  sweepLeakedCatalogServices,
  sweepLeakedFixtures,
  uniqueDocNumber,
} from './_fixtures'

const TAG = `wvi-${Date.now()}`
const PHONE = '0240000071'
const PRICE = 15000

interface VisitRow {
  appointmentId: string
  estimateStatus: string | null
  estimateInvoiceId: string | null
  estimateInvoiceStatus: string | null
  estimateTotal: number | null
  /** The sum for a caller who may read payments, `null` for one who may not — never 0 for "unknown". */
  visitPaidTotal: number | null
}
type Json = Record<string, unknown>

let db: DB
let app: Hono<HonoEnv>
let adminUserId: string
let doctorUserId: string
let specialistId: string
let doctorId: string
let service: CatalogService
let patientId: string
let count = 0

const LINES = () => [{ serviceId: service.serviceId }]

/** A visit for the fixture patient, today, defaulting to one that has arrived. */
async function newVisit(over: Partial<typeof appointments.$inferInsert> = {}) {
  const [a] = await db
    .insert(appointments)
    .values({
      patientId,
      doctorId,
      date: new Date(),
      status: 'checked_in',
      checkedInAt: new Date(),
      type: 'consultation',
      ...over,
    })
    .returning()
  return a
}

async function call(method: 'GET' | 'POST', path: string, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Json }
}
const invoiceVisit = (id: string, body: unknown) =>
  call('POST', `/api/worklist/${id}/invoice`, body)
const dataOf = (r: { body: Json }) => r.body.data as Json

/** The day's list through one lens, by visit (a standalone estimate is keyed by its invoice id). */
async function lens(which: 'reception' | 'doctor'): Promise<Map<string, VisitRow>> {
  const r = await call('GET', `/api/worklist/${which}`)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  const visits = ((r.body.data as Json).visits as VisitRow[]) ?? []
  return new Map(visits.map((v) => [v.appointmentId, v]))
}
const reception = () => lens('reception')

const apptRow = async (id: string) =>
  (await db.select().from(appointments).where(eq(appointments.id, id)))[0]
const invoicesOfPatient = () => db.select().from(invoices).where(eq(invoices.patientId, patientId))
const paymentsOfPatient = () => db.select().from(payments).where(eq(payments.patientId, patientId))

/**
 * An invoice written straight into the table, `ageMinutes` old (the ranking reads `createdAt`). With no
 * visit (`null`) and the status `draft` it is a standalone estimate.
 */
async function rawInvoice(
  appointmentId: string | null,
  status: string,
  ageMinutes: number,
  total = PRICE,
  over: Partial<typeof invoices.$inferInsert> = {}
) {
  const [inv] = await db
    .insert(invoices)
    .values({
      invoiceNumber: uniqueDocNumber('INV'),
      patientId,
      type: 'one_time',
      status,
      amount: total,
      subtotal: total,
      total,
      balance: status === 'paid' ? 0 : total,
      paidAmount: status === 'paid' ? total : 0,
      appointmentId,
      createdAt: new Date(Date.now() - ageMinutes * 60_000),
      ...over,
    })
    .returning()
  return inv
}

/** A payment row written straight into the table (no ledger entry: only what it says is read). */
async function rawPayment(
  appointmentId: string,
  over: Partial<typeof payments.$inferInsert> & { amount: number }
) {
  const [p] = await db
    .insert(payments)
    .values({
      patientId,
      appointmentId,
      method: 'cash',
      status: 'posted',
      direction: 'incoming',
      allocatedAmount: 0,
      unallocatedAmount: over.amount,
      ...over,
    })
    .returning()
  return p
}

function asUser(canDo: (module: string, action: string) => boolean) {
  vi.mocked(checkPermission).mockImplementation(
    async (_c: unknown, _userId: string, module: string, action: string) => canDo(module, action)
  )
}

describe.skipIf(skip)(
  'Task 8.1 — Create invoice for a visit, and what the list says about its money (local Postgres)',
  () => {
    beforeAll(async () => {
      db = getDb(RAW_DB_URL)
      await sweepLeakedFixtures()
      await sweepLeakedCatalogServices(db)
      await getOrCreatePeriodFor(db, new Date())
      const users = await db.execute<{ id: string }>(
        sql`SELECT id FROM "user" ORDER BY "createdAt" LIMIT 1`
      )
      adminUserId = users.rows[0]?.id
      if (!adminUserId)
        throw new Error('No rows in "user" — run `pnpm --filter backend seed:admin`')

      const [s] = await db
        .insert(specialists)
        .values({
          name: `IT VisitInvoice Spec ${TAG}`,
          defaultCommissionRate: 0,
          withholdingTaxRate: 0,
        })
        .returning({ id: specialists.id })
      specialistId = s.id
      const [d] = await db
        .insert(doctors)
        .values({ specialistId, specialty: 'General Dentistry' })
        .returning({ id: doctors.id })
      doctorId = d.id
      // The login the doctor's own sheet is read as: a non-admin who reaches the doctor row through their
      // specialist, the shape the portal's add-specialist flow creates. A bare user row is enough (the
      // session and the permissions are mocked); a crashed run's leftover is swept here.
      await db.execute(sql`DELETE FROM "user" WHERE email LIKE 'doctor-wvi-%@worklist.test'`)
      doctorUserId = crypto.randomUUID()
      await db.insert(userTable).values({
        id: doctorUserId,
        name: `IT VisitInvoice Doctor ${TAG}`,
        email: `doctor-${TAG}@worklist.test`,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      service = await makeCatalogService(db, { userId: adminUserId, amount: PRICE })

      app = new Hono<HonoEnv>()
      app.route('/api/worklist', worklistApp)
      app.route('/api/appointment-workflow', appointmentWorkflowApp)
      app.route('/api/payments', paymentsApp)
    }, 120_000)

    afterAll(async () => {
      if (skip || !db) return
      // Patients first (their invoices, payments and ledger entries), then what they pointed at.
      await sweepLeakedFixtures()
      await db.delete(doctors).where(eq(doctors.id, doctorId))
      await db.delete(specialists).where(eq(specialists.id, specialistId))
      await deleteCatalogServices(db, [service])
      if (doctorUserId) await db.delete(userTable).where(eq(userTable.id, doctorUserId))
    })

    beforeEach(async () => {
      vi.clearAllMocks()
      vi.mocked(sendSMS).mockResolvedValue({ success: true } as never)
      vi.mocked(getCurrentUser).mockResolvedValue({
        id: adminUserId,
        email: 'admin@deneldental.com',
        name: 'Admin',
        role: 'admin',
        roleId: 'admin',
      } as never)
      vi.mocked(checkPermission).mockResolvedValue(true)
      const [p] = await db
        .insert(patients)
        .values({
          name: `IT VisitInvoice ${TAG}-${++count}`,
          dob: new Date('1990-01-01'),
          gender: 'other',
          phone: PHONE,
        })
        .returning({ id: patients.id })
      patientId = p.id
    })

    describe('POST /api/worklist/:id/invoice', () => {
      it('issues, links and stamps the visit invoiced', async () => {
        const visit = await newVisit()

        const r = await invoiceVisit(visit.id, { lines: LINES() })

        expect(r.status, JSON.stringify(r.body)).toBe(200)
        const data = dataOf(r)
        expect(data).toMatchObject({
          total: PRICE,
          status: 'issued',
          paymentIds: [],
          paymentGroupId: null,
        })
        const [inv] = await invoicesOfPatient()
        expect(inv).toMatchObject({
          id: data.invoiceId,
          invoiceNumber: data.invoiceNumber,
          appointmentId: visit.id,
          status: 'issued',
          type: 'one_time',
          description: null,
        })
        expect((await apptRow(visit.id)).estimateStatus).toBe('invoiced')
        // The invoice is in the ledger: issued, so DR 1200 / CR revenue.
        const [entry] = await db
          .select()
          .from(journalEntries)
          .where(and(eq(journalEntries.sourceDocId, inv.id), eq(journalEntries.isReversal, false)))
        expect(entry).toBeTruthy()
      })

      it('pay now → paid and allocated', async () => {
        const visit = await newVisit()

        const r = await invoiceVisit(visit.id, {
          lines: LINES(),
          sources: [{ method: 'cash', amount: PRICE }],
          description: 'Consultation',
        })

        expect(r.status, JSON.stringify(r.body)).toBe(200)
        const data = dataOf(r)
        expect(data).toMatchObject({ status: 'paid', total: PRICE })
        const paid = await paymentsOfPatient()
        expect(paid).toHaveLength(1)
        expect(paid[0]).toMatchObject({
          appointmentId: visit.id,
          status: 'posted',
          direction: 'incoming',
          method: 'cash',
          allocatedAmount: PRICE,
          unallocatedAmount: 0,
        })
        expect(data.paymentIds).toEqual([paid[0].id])
        const allocs = await db
          .select()
          .from(paymentAllocations)
          .where(eq(paymentAllocations.paymentId, paid[0].id))
        expect(allocs).toHaveLength(1)
        expect(allocs[0]).toMatchObject({ targetId: data.invoiceId, amount: PRICE })
      })

      it('pay later → issued, no payment', async () => {
        const visit = await newVisit()

        const r = await invoiceVisit(visit.id, { lines: LINES() })

        expect(r.status, JSON.stringify(r.body)).toBe(200)
        expect(dataOf(r)).toMatchObject({ status: 'issued', paymentIds: [] })
        expect(await paymentsOfPatient()).toHaveLength(0)
        const [inv] = await invoicesOfPatient()
        expect(inv).toMatchObject({ balance: PRICE, paidAmount: 0 })
      })

      it('a part payment is allowed and an overpayment is refused, recording nothing', async () => {
        const visit = await newVisit()

        const over = await invoiceVisit(visit.id, {
          lines: LINES(),
          sources: [{ method: 'cash', amount: PRICE + 1 }],
        })
        expect(over.status, JSON.stringify(over.body)).toBe(400)
        expect(String(over.body.error)).toContain('GHS 150.00')
        expect(await invoicesOfPatient()).toHaveLength(0)
        expect(await paymentsOfPatient()).toHaveLength(0)
        expect((await apptRow(visit.id)).estimateStatus).toBeNull()

        const part = await invoiceVisit(visit.id, {
          lines: LINES(),
          sources: [{ method: 'cash', amount: 4000 }],
        })
        expect(part.status, JSON.stringify(part.body)).toBe(200)
        expect(dataOf(part)).toMatchObject({ status: 'partially_paid', total: PRICE })
        const [inv] = await invoicesOfPatient()
        expect(inv).toMatchObject({ paidAmount: 4000, balance: 11000 })
      })

      it('Promise.all of two requests → one invoice', async () => {
        const visit = await newVisit()
        const body = { lines: LINES(), sources: [{ method: 'cash', amount: PRICE }] }

        // Two requests that start together may or may not overlap, so the overlap is forced: the
        // invoice-number lock is held from outside while both are sent, and released once two sessions
        // are provably blocked on a lock (no guessed delay). Both have then read the visit (and found no
        // invoice) before either can commit — unless the visit's row is locked, which sends the second
        // one to wait for the first.
        const [a, b] = await raceBehindInvoiceNumberLock(() => [
          invoiceVisit(visit.id, body),
          invoiceVisit(visit.id, body),
        ])

        // One request raises the invoice and takes the money; the other waits for the visit's row, then
        // finds the invoice and is refused. Nobody is charged twice.
        expect([a.status, b.status].sort()).toEqual([200, 409])
        const refused = a.status === 409 ? a : b
        expect(refused.body.code).toBe('VISIT_ALREADY_INVOICED')
        expect(await invoicesOfPatient()).toHaveLength(1)
        expect(await paymentsOfPatient()).toHaveLength(1)
      })

      it('a linked draft → 409 ESTIMATE_PENDING and the draft survives', async () => {
        const visit = await newVisit()
        const estimate = await createEstimateDraft(
          db,
          { appointmentId: visit.id, lines: LINES() },
          adminUserId
        )

        const r = await invoiceVisit(visit.id, { lines: LINES() })

        expect(r.status).toBe(409)
        expect(r.body.code).toBe('ESTIMATE_PENDING')
        const [draft] = await db.select().from(invoices).where(eq(invoices.id, estimate.invoice.id))
        expect(draft).toMatchObject({ status: 'draft', appointmentId: visit.id })
        expect((await apptRow(visit.id)).estimateStatus).toBe('estimate_ready')
        expect(await invoicesOfPatient()).toHaveLength(1)

        // A visit that is only waiting for the doctor's estimate is not billable here either.
        const waiting = await newVisit({
          estimateStatus: 'awaiting_estimate',
          requiresEstimate: true,
        })
        const w = await invoiceVisit(waiting.id, { lines: LINES() })
        expect(w.status).toBe(409)
        expect(w.body.code).toBe('ESTIMATE_PENDING')

        // Nor is one whose estimate was split by a confirm: it reads "invoiced" and its issued part is
        // paid, but the part left behind is still a draft estimate, waiting to be confirmed.
        const split = await newVisit({ estimateStatus: 'invoiced' })
        await rawInvoice(split.id, 'paid', 20)
        const remainder = await rawInvoice(split.id, 'draft', 1)
        const s = await invoiceVisit(split.id, { lines: LINES() })
        expect(s.status).toBe(409)
        expect(s.body.code).toBe('ESTIMATE_PENDING')
        const [kept] = await db.select().from(invoices).where(eq(invoices.id, remainder.id))
        expect(kept.status).toBe('draft')
      })

      it('a visit that already has an invoice is refused and named', async () => {
        const visit = await newVisit()
        const existing = await rawInvoice(visit.id, 'issued', 5)

        const r = await invoiceVisit(visit.id, { lines: LINES() })

        expect(r.status).toBe(409)
        expect(r.body.code).toBe('VISIT_ALREADY_INVOICED')
        expect(String(r.body.error)).toContain(existing.invoiceNumber)
        expect(await invoicesOfPatient()).toHaveLength(1)
      })

      it.each([
        'scheduled',
        'confirmed',
        'cancelled',
        'no_show',
      ])('a booked or cancelled visit → 409 VISIT_NOT_BILLABLE (%s)', async (status) => {
        const visit = await newVisit({ status, checkedInAt: null })

        const r = await invoiceVisit(visit.id, {
          lines: LINES(),
          sources: [{ method: 'cash', amount: PRICE }],
        })

        expect(r.status, JSON.stringify(r.body)).toBe(409)
        expect(r.body.code).toBe('VISIT_NOT_BILLABLE')
        expect(await invoicesOfPatient()).toHaveLength(0)
        expect(await paymentsOfPatient()).toHaveLength(0)
      })

      it('a seated visit can be invoiced too', async () => {
        const visit = await newVisit({ status: 'in_chair' })
        const r = await invoiceVisit(visit.id, { lines: LINES() })
        expect(r.status, JSON.stringify(r.body)).toBe(200)
      })

      // Task 8.8 (P2-24): a completed visit stays on the day's list under Done, and a bill that was
      // forgotten can still be raised from there. The visit stays completed (nothing reopens it).
      it('POST /:id/invoice accepts a completed visit', async () => {
        const visit = await newVisit({ status: 'completed' })

        const r = await invoiceVisit(visit.id, {
          lines: LINES(),
          sources: [{ method: 'cash', amount: PRICE }],
        })

        expect(r.status, JSON.stringify(r.body)).toBe(200)
        expect(dataOf(r)).toMatchObject({ total: PRICE, status: 'paid' })
        const after = await apptRow(visit.id)
        expect(after.status).toBe('completed')
        expect(after.estimateStatus).toBe('invoiced')
        // The Done row of the day's list now carries that invoice.
        expect((await reception()).get(visit.id)).toMatchObject({
          estimateInvoiceId: dataOf(r).invoiceId,
          estimateInvoiceStatus: 'paid',
          visitPaidTotal: PRICE,
        })
      })

      it('a completed visit that already has an invoice is refused and named, like any other', async () => {
        const visit = await newVisit({ status: 'completed' })
        const existing = await rawInvoice(visit.id, 'issued', 5)

        const r = await invoiceVisit(visit.id, { lines: LINES() })

        expect(r.status).toBe(409)
        expect(r.body.code).toBe('VISIT_ALREADY_INVOICED')
        expect(String(r.body.error)).toContain(existing.invoiceNumber)
      })

      it('an unknown visit is a 404', async () => {
        const r = await invoiceVisit('00000000-0000-0000-0000-000000000000', { lines: LINES() })
        expect(r.status).toBe(404)
        expect(r.body.code).toBe('APPOINTMENT_NOT_FOUND')

        // An id that is not even an id is the same answer, not a database error.
        const malformed = await invoiceVisit('not-a-visit', { lines: LINES() })
        expect(malformed.status).toBe(404)
        expect(malformed.body.code).toBe('APPOINTMENT_NOT_FOUND')
      })

      it('no payments:create → 403', async () => {
        const visit = await newVisit()

        // A doctor holds appointments:update but takes no money.
        asUser((module, action) => !(module === 'payments' && action === 'create'))
        const noMoney = await invoiceVisit(visit.id, { lines: LINES() })
        expect(noMoney.status).toBe(403)

        // And someone who may take money but not change visits is not enough either: both are needed.
        asUser((module, action) => !(module === 'appointments' && action === 'update'))
        const noVisits = await invoiceVisit(visit.id, { lines: LINES() })
        expect(noVisits.status).toBe(403)

        expect(await invoicesOfPatient()).toHaveLength(0)
        expect((await apptRow(visit.id)).estimateStatus).toBeNull()
      })

      it('only the clinic portal may call it: a Team-app or HR request is refused', async () => {
        const visit = await newVisit()
        // The apps are told apart by the request's Origin (the Team app's and the HR app's own), and the
        // permissions are held here by everyone, so only the app check can refuse.
        for (const origin of ['http://localhost:5175', 'http://localhost:5176']) {
          const invoice = await app.request(`/api/worklist/${visit.id}/invoice`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: origin },
            body: JSON.stringify({ lines: LINES() }),
          })
          expect(invoice.status, origin).toBe(403)
          const paidTotal = await app.request(`/api/appointment-workflow/${visit.id}/paid-total`, {
            headers: { Origin: origin },
          })
          expect(paidTotal.status, origin).toBe(403)
        }
        expect(await invoicesOfPatient()).toHaveLength(0)
      })

      it('specialistId reaches invoice_lines', async () => {
        const visit = await newVisit()

        const r = await invoiceVisit(visit.id, {
          lines: [{ serviceId: service.serviceId, specialistId }],
        })

        expect(r.status, JSON.stringify(r.body)).toBe(200)
        const lines = await db
          .select()
          .from(invoiceLines)
          .where(eq(invoiceLines.invoiceId, dataOf(r).invoiceId as string))
        expect(lines).toHaveLength(1)
        expect(lines[0].specialistId).toBe(specialistId)
      })

      it.each([
        ['no services', () => ({ lines: [] })],
        ['no lines at all', () => ({})],
        [
          'a negative surcharge',
          () => ({
            lines: [{ serviceId: service.serviceId, surcharge: { type: 'amount', value: -1 } }],
          }),
        ],
        ['a method with no name', () => ({ lines: LINES(), sources: [{ amount: 100 }] })],
      ])('rejects %s with a 400 and records nothing', async (_what, makeBody) => {
        const visit = await newVisit()

        const r = await invoiceVisit(visit.id, makeBody())

        expect(r.status, JSON.stringify(r.body)).toBe(400)
        expect(await invoicesOfPatient()).toHaveLength(0)
        expect((await apptRow(visit.id)).estimateStatus).toBeNull()
      })

      it('more than 50 services is a 400 with the sentence, before anything is priced or recorded', async () => {
        const visit = await newVisit()
        const lines = Array.from({ length: 51 }, () => ({ serviceId: service.serviceId }))

        const r = await invoiceVisit(visit.id, { lines })

        expect(r.status, JSON.stringify(r.body)).toBe(400)
        expect(String(r.body.error)).toMatch(/at most 50 services/)
        expect(await invoicesOfPatient()).toHaveLength(0)
        expect((await apptRow(visit.id)).estimateStatus).toBeNull()
      })

      it('sendSms texts the patient once with the posted total; a failed text rides along as smsError', async () => {
        const first = await newVisit()
        const ok = await invoiceVisit(first.id, {
          lines: LINES(),
          sources: [{ method: 'cash', amount: PRICE }],
          description: 'Consultation',
          sendSms: true,
        })
        expect(ok.status, JSON.stringify(ok.body)).toBe(200)
        expect(sendSMS).toHaveBeenCalledTimes(1)
        const [recipients] = vi.mocked(sendSMS).mock.calls[0]
        expect(recipients[0].phone).toBe(PHONE)
        expect(recipients[0].message).toContain('GHS 150.00')

        vi.mocked(sendSMS).mockResolvedValueOnce({
          success: false,
          error: 'Hubtel API error',
        } as never)
        const second = await newVisit()
        const failed = await invoiceVisit(second.id, {
          lines: LINES(),
          sources: [{ method: 'cash', amount: PRICE }],
          sendSms: true,
        })
        expect(failed.status, JSON.stringify(failed.body)).toBe(200)
        expect(failed.body.smsError).toBe('Hubtel API error')
        expect(dataOf(failed).status).toBe('paid')

        // Asked for nothing, sent nothing, and a plan to pay later texts nobody.
        vi.mocked(sendSMS).mockClear()
        const third = await newVisit()
        await invoiceVisit(third.id, { lines: LINES(), sendSms: true })
        const fourth = await newVisit()
        await invoiceVisit(fourth.id, {
          lines: LINES(),
          sources: [{ method: 'cash', amount: PRICE }],
        })
        expect(sendSMS).not.toHaveBeenCalled()
      })
    })

    describe('a payment for services that names a visit (POST /api/payments with lines)', () => {
      it('is refused for a visit that already has an invoice (409) and for a cancelled one (400)', async () => {
        const visit = await newVisit()
        const existing = await rawInvoice(visit.id, 'issued', 5)
        const body = (appointmentId: string) => ({
          patientId,
          appointmentId,
          lines: LINES(),
          sources: [{ method: 'cash', amount: PRICE }],
        })

        // A second invoice for one visit is what the one-time sheet at a walk-in (or a second click)
        // would otherwise raise, leaving the first open.
        const invoiced = await call('POST', '/api/payments', body(visit.id))
        expect(invoiced.status, JSON.stringify(invoiced.body)).toBe(409)
        expect(invoiced.body.code).toBe('VISIT_ALREADY_INVOICED')
        expect(String(invoiced.body.error)).toContain(existing.invoiceNumber)

        const cancelled = await newVisit({ status: 'cancelled', checkedInAt: null })
        const refused = await call('POST', '/api/payments', body(cancelled.id))
        expect(refused.status, JSON.stringify(refused.body)).toBe(400)
        expect(String(refused.body.error)).toMatch(/cancelled/)

        expect(await invoicesOfPatient()).toHaveLength(1)
        expect(await paymentsOfPatient()).toHaveLength(0)
      })
    })

    describe('GET /api/worklist/reception — which invoice a visit shows', () => {
      it('GET /reception returns the linked invoice and ranks it: the draft only while estimate_ready, issued-unpaid over paid, a split-off draft never chosen after a confirm', async () => {
        // A: the doctor's estimate, waiting to be confirmed → the draft.
        const a = await newVisit({ estimateStatus: 'estimate_ready' })
        const draftA = await rawInvoice(a.id, 'draft', 5)

        // B: a paid invoice, an unpaid one and a newer draft → the unpaid one ("Collect Payment"): a
        // draft never reaches it, and what can still be collected comes before what is settled.
        const b = await newVisit({ estimateStatus: 'invoiced' })
        await rawInvoice(b.id, 'paid', 30)
        const issuedB = await rawInvoice(b.id, 'issued', 20)
        await rawInvoice(b.id, 'draft', 1)

        // C: a confirm that split the estimate: the ticked lines were issued, the rest stay a draft. While
        // the issued part is owed (or partly paid) it is the invoice; the split-off draft is not chosen.
        const c = await newVisit({ estimateStatus: 'invoiced' })
        const issuedC = await rawInvoice(c.id, 'partially_paid', 20)
        await rawInvoice(c.id, 'draft', 1)

        // D: the newest of two open invoices wins.
        const d = await newVisit({ estimateStatus: 'invoiced' })
        await rawInvoice(d.id, 'issued', 40)
        const newestD = await rawInvoice(d.id, 'issued', 10)

        // E: only a paid invoice → it is still the visit's invoice (the lens drops the row, not the server).
        const e = await newVisit({ estimateStatus: 'invoiced' })
        const paidE = await rawInvoice(e.id, 'paid', 10)

        // F: a void invoice and a written-off one are ignored; beside a paid one the paid one is chosen.
        const f = await newVisit({ estimateStatus: 'invoiced' })
        await rawInvoice(f.id, 'void', 1)
        await rawInvoice(f.id, 'written_off', 2)
        const paidF = await rawInvoice(f.id, 'paid', 50)

        // G: nothing but a void invoice → no invoice at all.
        const g = await newVisit({ estimateStatus: 'invoiced' })
        await rawInvoice(g.id, 'void', 1)

        const visits = await reception()
        const chosen = (id: string) => visits.get(id)?.estimateInvoiceId ?? null

        expect(chosen(a.id)).toBe(draftA.id)
        expect(visits.get(a.id)?.estimateInvoiceStatus).toBe('draft')
        expect(chosen(b.id)).toBe(issuedB.id)
        expect(visits.get(b.id)?.estimateInvoiceStatus).toBe('issued')
        expect(chosen(c.id)).toBe(issuedC.id)
        expect(chosen(d.id)).toBe(newestD.id)
        expect(chosen(e.id)).toBe(paidE.id)
        expect(visits.get(e.id)?.estimateInvoiceStatus).toBe('paid')
        expect(chosen(f.id)).toBe(paidF.id)
        expect(chosen(g.id)).toBeNull()
        expect(visits.get(g.id)?.estimateTotal).toBeNull()
      })

      it('two invoices of one rank made at the same instant: the higher invoice number wins, whichever was stored first', async () => {
        // The tie is broken by the number, not by the order the rows come back in. Two visits store the
        // same two invoices in opposite orders, so a pick that took "the first" (or "the lower number")
        // would get one of them wrong.
        const at = new Date(Date.now() - 5 * 60_000)
        const tag = uniqueDocNumber('INV')
        const low = `${tag}-1`
        const high = `${tag}-2`
        const forward = await newVisit({ estimateStatus: 'invoiced' })
        await rawInvoice(forward.id, 'issued', 0, PRICE, { invoiceNumber: low, createdAt: at })
        await rawInvoice(forward.id, 'issued', 0, PRICE, { invoiceNumber: high, createdAt: at })
        const reverse = await newVisit({ estimateStatus: 'invoiced' })
        await rawInvoice(reverse.id, 'issued', 0, PRICE, {
          invoiceNumber: `${tag}-4`,
          createdAt: at,
        })
        await rawInvoice(reverse.id, 'issued', 0, PRICE, {
          invoiceNumber: `${tag}-3`,
          createdAt: at,
        })

        const rows = await reception()

        const numberOf = async (id: string | null | undefined) =>
          id ? (await db.select().from(invoices).where(eq(invoices.id, id)))[0].invoiceNumber : null
        expect(await numberOf(rows.get(forward.id)?.estimateInvoiceId)).toBe(high)
        expect(await numberOf(rows.get(reverse.id)?.estimateInvoiceId)).toBe(`${tag}-4`)
      })

      it('offers the remainder of a split estimate once the issued part is paid', async () => {
        const visit = await newVisit({ estimateStatus: 'invoiced' })
        const issued = await rawInvoice(visit.id, 'issued', 20)
        const remainder = await rawInvoice(visit.id, 'draft', 1)
        expect((await reception()).get(visit.id)?.estimateInvoiceId).toBe(issued.id)

        await db
          .update(invoices)
          .set({ status: 'paid', paidAmount: PRICE, balance: 0 })
          .where(eq(invoices.id, issued.id))

        const row = (await reception()).get(visit.id)
        expect(row?.estimateInvoiceId).toBe(remainder.id)
        expect(row?.estimateInvoiceStatus).toBe('draft')
      })

      it('a visit the route invoiced reads as invoiced, with the invoice and what it came to', async () => {
        const visit = await newVisit()
        const r = await invoiceVisit(visit.id, { lines: LINES() })
        expect(r.status, JSON.stringify(r.body)).toBe(200)

        const row = (await reception()).get(visit.id)

        expect(row).toMatchObject({
          estimateStatus: 'invoiced',
          estimateInvoiceId: dataOf(r).invoiceId,
          estimateInvoiceStatus: 'issued',
          estimateTotal: PRICE,
          visitPaidTotal: 0,
        })
      })
    })

    describe('what was paid for a visit', () => {
      it("visitPaidTotal sums the visit's posted incoming non-wallet payments", async () => {
        const visit = await newVisit()
        const other = await newVisit()
        const none = await newVisit()
        await rawPayment(visit.id, { amount: 5000 })
        await rawPayment(visit.id, { amount: 3000, method: 'card' })
        // Not money received for the visit: the wallet only moved credit, a reversal is undone, a draft
        // is not posted, a refund goes out, and another visit's payment is its own.
        await rawPayment(visit.id, { amount: 2000, method: 'wallet' })
        await rawPayment(visit.id, { amount: 4000, status: 'reversed' })
        await rawPayment(visit.id, { amount: 1000, status: 'draft' })
        await rawPayment(visit.id, { amount: 700, direction: 'outgoing' })
        await rawPayment(other.id, { amount: 9000 })

        const rows = await reception()

        expect(rows.get(visit.id)?.visitPaidTotal).toBe(8000)
        expect(rows.get(other.id)?.visitPaidTotal).toBe(9000)
        expect(rows.get(none.id)?.visitPaidTotal).toBe(0)
        expect(typeof rows.get(visit.id)?.visitPaidTotal).toBe('number')
      })

      it('visitPaidTotal follows payments:read: without it both lenses say null, never 0, and the sum is not even worked out', async () => {
        const visit = await newVisit()
        const none = await newVisit()
        await rawPayment(visit.id, { amount: 5000 })
        // A standalone estimate has no visit; its row carries the field too.
        const standalone = await rawInvoice(null, 'draft', 1)

        // Whoever may read payments gets the figures, a number on every row (0 where nothing came in).
        for (const which of ['reception', 'doctor'] as const) {
          vi.mocked(visitPaidTotals).mockClear()
          const rows = await lens(which)
          expect(rows.get(visit.id)?.visitPaidTotal, which).toBe(5000)
          expect(rows.get(none.id)?.visitPaidTotal, which).toBe(0)
          expect(rows.get(standalone.id)?.visitPaidTotal, which).toBe(0)
          expect(vi.mocked(visitPaidTotals).mock.calls.length, which).toBe(1)
        }

        // A doctor holds appointments:read and estimates but not payments: the clinic's rule is that a
        // doctor quotes without seeing what anyone paid. Every row says null — the visit that was paid
        // for, the one that was not, and the standalone estimate: "not allowed to know" must never read
        // as 0 ("nothing was paid") and must never be the amount.
        asUser((module, action) => !(module === 'payments' && action === 'read'))
        for (const which of ['reception', 'doctor'] as const) {
          vi.mocked(visitPaidTotals).mockClear()
          const rows = await lens(which)
          expect(rows.get(visit.id), which).toBeDefined()
          expect(rows.get(visit.id)?.visitPaidTotal, which).toBeNull()
          expect(rows.get(none.id)?.visitPaidTotal, which).toBeNull()
          expect(rows.get(standalone.id)?.visitPaidTotal, which).toBeNull()
          // The figure is not looked up and thrown away: the payments table is never asked. Counted, not
          // `not.toHaveBeenCalled()`: that one prints the call's arguments when it fails, the first of
          // which is the whole Drizzle handle, and printing it took minutes.
          expect(vi.mocked(visitPaidTotals).mock.calls.length, which).toBe(0)
        }
      })

      it("the doctor's own sheet follows payments:read too: a non-admin doctor, found through their specialist, gets null without it", async () => {
        // The test above drives GET /doctor as an admin. A doctor takes the other branch (their own doctor
        // row through `resolveDoctorForUser`, only their visits, only the estimates they wrote), which has
        // its own way to the one `loadVisits` call: a refactor that gave each branch a call of its own must
        // not drop the gate from either.
        await db
          .update(specialists)
          .set({ userId: doctorUserId })
          .where(eq(specialists.id, specialistId))
        try {
          vi.mocked(getCurrentUser).mockResolvedValue({
            id: doctorUserId,
            email: `doctor-${TAG}@worklist.test`,
            name: 'Doctor',
            role: 'doctor',
            roleId: 'doctor',
          } as never)
          const visit = await newVisit()
          const none = await newVisit()
          await rawPayment(visit.id, { amount: 5000 })
          const own = await rawInvoice(null, 'draft', 1, PRICE, { createdBy: doctorUserId })
          const someoneElses = await rawInvoice(null, 'draft', 2)

          // With payments:read the figures (a doctor does not hold it; the gate is the permission, so the
          // test grants it to see the numbers the null replaces). The non-admin branch really ran: only
          // the estimate this doctor wrote is on the sheet, not the one nobody wrote.
          vi.mocked(visitPaidTotals).mockClear()
          let rows = await lens('doctor')
          expect(rows.has(own.id)).toBe(true)
          expect(rows.has(someoneElses.id)).toBe(false)
          expect(rows.get(visit.id)?.visitPaidTotal).toBe(5000)
          expect(rows.get(none.id)?.visitPaidTotal).toBe(0)
          expect(rows.get(own.id)?.visitPaidTotal).toBe(0)
          expect(vi.mocked(visitPaidTotals).mock.calls.length).toBe(1)

          // Without it, as a doctor really is: null on every row, and the sum is not read.
          asUser((module, action) => !(module === 'payments' && action === 'read'))
          vi.mocked(visitPaidTotals).mockClear()
          rows = await lens('doctor')
          expect(rows.has(own.id)).toBe(true)
          expect(rows.has(someoneElses.id)).toBe(false)
          expect(rows.get(visit.id)?.visitPaidTotal).toBeNull()
          expect(rows.get(none.id)?.visitPaidTotal).toBeNull()
          expect(rows.get(own.id)?.visitPaidTotal).toBeNull()
          expect(vi.mocked(visitPaidTotals).mock.calls.length).toBe(0)
        } finally {
          await db.update(specialists).set({ userId: null }).where(eq(specialists.id, specialistId))
        }
      })

      it('GET /:id/paid-total returns the same figure; 403 without payments:read', async () => {
        const visit = await newVisit()
        const none = await newVisit()
        await rawPayment(visit.id, { amount: 5000 })
        await rawPayment(visit.id, { amount: 3000, method: 'card' })
        await rawPayment(visit.id, { amount: 2000, method: 'wallet' })
        const listed = (await reception()).get(visit.id)?.visitPaidTotal

        const r = await call('GET', `/api/appointment-workflow/${visit.id}/paid-total`)

        expect(r.status, JSON.stringify(r.body)).toBe(200)
        expect(dataOf(r)).toEqual({ paidTotal: 8000 })
        expect(dataOf(r).paidTotal).toBe(listed)
        expect(
          dataOf(await call('GET', `/api/appointment-workflow/${none.id}/paid-total`))
        ).toEqual({
          paidTotal: 0,
        })

        asUser((module, action) => !(module === 'payments' && action === 'read'))
        const denied = await call('GET', `/api/appointment-workflow/${visit.id}/paid-total`)
        expect(denied.status).toBe(403)
        expect(JSON.stringify(denied.body)).not.toContain('8000')

        vi.mocked(checkPermission).mockResolvedValue(true)
        expect((await call('GET', '/api/appointment-workflow/not-a-visit/paid-total')).status).toBe(
          404
        )
      })
    })
  }
)
