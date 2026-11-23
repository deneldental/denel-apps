/**
 * G04 — `GET /api/payments/:id/receipt` for a payment that paid no invoice (an old one-time payment,
 * or a body that names no services), a one-time payment for services, a split group, and a reversal.
 * See project-docs/DENEL_FRAMADA_AUDIT_2026-10-25.md (G04) and step-10-handover.md.
 *
 * A receipt normally lists the invoice lines of the invoices a payment was allocated to. A payment
 * that paid no invoice (it posted as patient credit: every one-time payment before Task 8.1, and a
 * deposit today) has only `payments.treatments` to itemise, so the receipt lists those items WITHOUT
 * inventing an invoice. Since Task 8.1 a one-time payment that names its services (`lines`) is an
 * invoice, paid, so its receipt is an ordinary invoice receipt: the invoice's number and lines, a
 * balance of 0. A split lists its methods in the order they were taken, once. A reversal is reported
 * (`status`, `reversedAmount`, each method's own status) and no longer counts as paid.
 *
 * Task 8.5 (P2-05): the receipt's dates are ISO-8601 text. `generatedAt` is the payment's own moment
 * (`payments.createdAt`, or the wallet row's) and `appointmentDate` is the visit's, never locale
 * text a browser has to read back with `new Date(text)` (the wrong day for the 1st-12th, no date at
 * all from the 13th).
 *
 * Real route, real database, `sendSMS` captured.
 *
 * ── Safety ── commits fixtures; local Postgres only; the patient is named `IT …` so
 * `sweepLeakedFixtures` also removes its invoices, payments, wallet rows and journal entries; the
 * catalogue service is deleted in `afterAll`.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/payment-receipt.test.ts
 */
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'
import { isLocalDatabaseUrl } from '../_local-db'

const RAW_DB_URL = process.env.DATABASE_URL ?? ''
const IS_LOCAL = isLocalDatabaseUrl(RAW_DB_URL)
const skip = !IS_LOCAL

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
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { eq, sql } from 'drizzle-orm'
import { type DB, getDb } from '../../src/db'
import {
  doctors,
  invoices,
  patients,
  payments,
  specialists,
  walletTransactions,
} from '../../src/db/schema'
import { issueInvoice } from '../../src/lib/invoice-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { paymentsApp } from '../../src/routes/payments'
import {
  accountIdByCode,
  type CatalogService,
  deleteCatalogServices,
  makeAppointment,
  makeCatalogService,
  makeDraftInvoice,
  sweepLeakedCatalogServices,
  sweepLeakedFixtures,
} from './_fixtures'

const TAG = `receipt-${Date.now()}`

interface Row {
  id: string
  paymentNumber: string | null
}
interface Receipt {
  patientName: string
  generatedAt: string
  appointmentDate?: string
  amountPaid: number
  totalAmount?: number
  balance?: number
  paymentType: string
  paymentFor: string
  notes: string | null
  status?: string
  reversedAmount?: number
  methods?: Array<{
    method: string
    amount: number
    reference: string | null
    paymentNumber: string | null
    status?: string
  }>
  paymentNumbers?: string[]
  invoiceNumbers?: string[]
  unallocatedAmount?: number
  allocations?: Array<{
    invoiceNumber: string
    invoiceTotal: number | null
    invoiceSubtotal: number | null
    invoiceTaxTotal: number | null
    amountApplied: number
    remainingBalance: number | null
    status: string | null
    treatments: string[]
    items: Array<{ name: string; cost: number }>
  }>
}

let db: DB
let app: Hono<HonoEnv>
let adminUserId: string
let patientId: string
let patientCount = 0
let service: CatalogService
/** A doctor for the visit a payment is made for; committed, so deleted in afterAll. */
let visitDoctor: { doctorId: string; specialistId: string } | null = null

async function newPatient() {
  const [p] = await db
    .insert(patients)
    .values({
      name: `IT Receipt ${TAG}-${++patientCount}`,
      dob: new Date('1990-01-01'),
      gender: 'other',
    })
    .returning({ id: patients.id })
  patientId = p.id
}

async function call(method: 'GET' | 'POST', path: string, payload?: Record<string, unknown>) {
  const res = await app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: payload ? JSON.stringify(payload) : undefined,
  })
  let body: Record<string, unknown> | null = null
  try {
    body = await res.json()
  } catch {
    /* empty */
  }
  return { status: res.status, body }
}

async function pay(extra: Record<string, unknown>) {
  const { status, body } = await call('POST', '/api/payments', { patientId, ...extra })
  expect(status, JSON.stringify(body)).toBe(200)
  return body as unknown as { data: Row; payments: Row[]; paymentGroupId: string | null }
}

async function receiptOf(id: string, query = ''): Promise<Receipt> {
  const { status, body } = await call('GET', `/api/payments/${id}/receipt${query}`)
  expect(status, JSON.stringify(body)).toBe(200)
  return (body as { data: Receipt }).data
}

const TREATMENTS = [
  { treatmentId: 'svc-1', name: 'Scaling', amount: 15000 },
  { treatmentId: 'svc-2', name: 'Fluoride', amount: 5000 },
]
const ITEMS = [
  { name: 'Scaling', cost: 15000 },
  { name: 'Fluoride', cost: 5000 },
]

/** The doctors this file made (patients, and so their visits, are swept first). */
async function deleteVisitDoctors() {
  const made = await db.execute<{ id: string }>(
    sql`SELECT id FROM specialists WHERE name = 'IT Receipt Doctor'`
  )
  for (const { id } of made.rows) {
    await db.delete(doctors).where(eq(doctors.specialistId, id))
    await db.delete(specialists).where(eq(specialists.id, id))
  }
  visitDoctor = null
}

describe.skipIf(skip)('G04 — payment receipts (local Postgres)', () => {
  beforeAll(async () => {
    db = getDb(RAW_DB_URL)
    await sweepLeakedFixtures()
    const users = await db.execute<{ id: string }>(
      sql`SELECT id FROM "user" ORDER BY "createdAt" LIMIT 1`
    )
    adminUserId = users.rows[0]?.id
    if (!adminUserId) throw new Error('No rows in "user" — run `pnpm --filter backend seed:admin`')
    app = new Hono<HonoEnv>()
    app.route('/api/payments', paymentsApp)
    await sweepLeakedCatalogServices(db)
    service = await makeCatalogService(db, { userId: adminUserId, amount: 20000 })
    await deleteVisitDoctors()
    const [specialist] = await db
      .insert(specialists)
      .values({ name: 'IT Receipt Doctor', defaultCommissionRate: 0, withholdingTaxRate: 0 })
      .returning({ id: specialists.id })
    const [doctor] = await db
      .insert(doctors)
      .values({ specialistId: specialist.id, specialty: 'General' })
      .returning({ id: doctors.id })
    visitDoctor = { doctorId: doctor.id, specialistId: specialist.id }
  })

  afterAll(async () => {
    if (skip || !db) return
    await sweepLeakedFixtures()
    if (service) await deleteCatalogServices(db, [service])
    await deleteVisitDoctors()
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.mocked(getCurrentUser).mockResolvedValue({
      id: adminUserId,
      email: 'admin@deneldental.com',
      name: 'Admin',
      role: 'admin',
      roleId: 'admin',
    } as never)
    vi.mocked(checkPermission).mockResolvedValue(true)
    await newPatient()
  })

  describe('a one-time payment for services (lines)', () => {
    it("a lines-shape receipt has one invoiceNumber, items = the invoice's lines, balance 0, unallocatedAmount 0", async () => {
      const { data } = await pay({
        lines: [{ serviceId: service.serviceId }],
        sources: [{ method: 'cash', amount: 20000 }],
        description: 'Consultation - paid in full',
        // What the old sheet also sent; the receipt is made from the invoice, not from this.
        treatments: [{ treatmentId: 'ignored', name: 'Ignored label', amount: 1 }],
      })
      const [invoice] = await db.select().from(invoices).where(eq(invoices.patientId, patientId))

      const receipt = await receiptOf(data.id)

      // An ordinary invoice receipt: the invoice's number, its own lines, nothing owing.
      expect(receipt.invoiceNumbers).toEqual([invoice.invoiceNumber])
      expect(receipt.allocations).toHaveLength(1)
      expect(receipt.allocations?.[0]).toMatchObject({
        invoiceNumber: invoice.invoiceNumber,
        invoiceTotal: 20000,
        amountApplied: 20000,
        remainingBalance: 0,
        status: 'paid',
        treatments: [service.name],
      })
      expect(receipt.allocations?.[0].items).toEqual([{ name: service.name, cost: 20000 }])
      expect(receipt.totalAmount).toBe(20000)
      expect(receipt.balance).toBe(0)
      expect(receipt.unallocatedAmount).toBe(0)
      expect(receipt.paymentFor).toBe(service.name)
      expect(receipt.notes).toBe('Consultation - paid in full')
      expect(receipt.amountPaid).toBe(20000)
      expect(receipt.status).toBe('posted')
    })

    it('a split of it is one receipt for the one invoice, whichever method is asked for', async () => {
      const { payments: rows } = await pay({
        lines: [{ serviceId: service.serviceId }],
        sources: [
          { method: 'cash', amount: 12000 },
          { method: 'card', amount: 8000, externalReference: 'POS-88' },
        ],
      })

      const first = await receiptOf(rows[0].id)
      const second = await receiptOf(rows[1].id)

      expect(first.invoiceNumbers).toHaveLength(1)
      expect(second.invoiceNumbers).toEqual(first.invoiceNumbers)
      expect(first.allocations?.[0]).toMatchObject({ amountApplied: 20000, remainingBalance: 0 })
      expect(first.balance).toBe(0)
      expect(first.unallocatedAmount).toBe(0)
      expect(first.methods?.map((m) => [m.method, m.amount])).toEqual([
        ['cash', 12000],
        ['card', 8000],
      ])
      expect(second.allocations).toEqual(first.allocations)
    })
  })

  describe('a legacy one-time payment that paid no invoice (an old row, or a body with no lines)', () => {
    it('lists the items it recorded, without inventing an invoice', async () => {
      const { data } = await pay({
        amount: 20000,
        method: 'cash',
        treatments: TREATMENTS,
        description: 'Scaling, Fluoride - paid in full',
      })

      const receipt = await receiptOf(data.id)

      expect(receipt.allocations).toEqual([
        {
          invoiceNumber: '',
          invoiceTotal: null,
          invoiceSubtotal: null,
          invoiceTaxTotal: null,
          amountApplied: 20000,
          remainingBalance: null,
          status: null,
          treatments: ['Scaling', 'Fluoride'],
          items: ITEMS,
        },
      ])
      // No invoice behind it, so nothing that comes from an invoice is reported.
      expect(receipt.invoiceNumbers).toEqual([])
      expect(receipt.totalAmount).toBeUndefined()
      expect(receipt.balance).toBeUndefined()
      expect(receipt.paymentFor).toBe('Scaling, Fluoride')
      expect(receipt.notes).toBe('Scaling, Fluoride - paid in full')
      expect(receipt.amountPaid).toBe(20000)
      expect(receipt.status).toBe('posted')
      expect(receipt.reversedAmount).toBeUndefined()
      // It all went to the patient's credit.
      expect(receipt.unallocatedAmount).toBe(20000)
      expect(receipt.methods).toEqual([
        expect.objectContaining({ method: 'cash', amount: 20000, status: 'posted' }),
      ])
    })

    it('has no allocations when it recorded no items, as before', async () => {
      const { data } = await pay({ amount: 5000, method: 'cash', description: 'Top-up' })

      const receipt = await receiptOf(data.id)

      expect(receipt.allocations).toEqual([])
      expect(receipt.paymentFor).toBe('Top-up')
    })

    it('drops items that have no usable name or amount', async () => {
      const { data } = await pay({
        amount: 15000,
        method: 'cash',
        treatments: [
          { name: '', amount: 100 },
          { name: 'Crown' },
          { name: 'Scaling', amount: 15000 },
        ],
      })

      const receipt = await receiptOf(data.id)

      expect(receipt.allocations?.[0].items).toEqual([{ name: 'Scaling', cost: 15000 }])
    })
  })

  describe('a payment split across methods', () => {
    it('lists the items once and every method, in the order they were taken', async () => {
      const { payments: rows } = await pay({
        sources: [
          { method: 'cash', amount: 12000 },
          { method: 'card', amount: 8000, externalReference: 'POS-77' },
        ],
        treatments: TREATMENTS,
      })

      const receipt = await receiptOf(rows[1].id)

      expect(receipt.allocations).toHaveLength(1)
      expect(receipt.allocations?.[0].items).toEqual(ITEMS)
      expect(receipt.methods?.map((m) => [m.method, m.amount, m.reference])).toEqual([
        ['cash', 12000, null],
        ['card', 8000, 'POS-77'],
      ])
      expect(receipt.amountPaid).toBe(20000)
      expect(receipt.paymentNumbers).toEqual(rows.map((r) => r.paymentNumber))
    })

    it('is the same receipt whichever of its payments is asked for', async () => {
      const { payments: rows } = await pay({
        sources: [
          { method: 'cash', amount: 12000 },
          { method: 'card', amount: 8000 },
        ],
        treatments: TREATMENTS,
      })

      const first = await receiptOf(rows[0].id)
      const second = await receiptOf(rows[1].id)

      for (const field of [
        'amountPaid',
        'methods',
        'allocations',
        'paymentNumbers',
        'status',
      ] as const) {
        expect(second[field]).toEqual(first[field])
      }
    })

    it('keeps the methods in order when the payments carry the same timestamp', async () => {
      const { payments: rows } = await pay({
        sources: [
          { method: 'cash', amount: 12000 },
          { method: 'card', amount: 8000 },
        ],
      })
      // A split is recorded in one transaction, so its payments share a creation time; the order
      // must then come from the payment numbers. Touching the cash row moves it after the card
      // row in the table, which is the order a query without a tie-break would answer in.
      await db.execute(sql`UPDATE payments SET description = description WHERE id = ${rows[0].id}`)

      const receipt = await receiptOf(rows[1].id)

      expect(receipt.methods?.map((m) => m.method)).toEqual(['cash', 'card'])
    })
  })

  describe('a receipt for an invoice', () => {
    it('is unchanged: the invoice’s lines, its totals and its number', async () => {
      const revenue = await accountIdByCode(db, '4100')
      const { invoiceId, invoiceNumber } = await makeDraftInvoice(db, {
        patientId,
        userId: adminUserId,
        amount: 25000,
        revenueAccountId: revenue,
      })
      await issueInvoice(db, invoiceId, adminUserId)
      const { data } = await pay({ amount: 10000, method: 'cash', invoiceId })

      const receipt = await receiptOf(data.id)

      expect(receipt.invoiceNumbers).toEqual([invoiceNumber])
      expect(receipt.allocations).toHaveLength(1)
      expect(receipt.allocations?.[0]).toMatchObject({
        invoiceNumber,
        invoiceTotal: 25000,
        amountApplied: 10000,
        remainingBalance: 15000,
      })
      expect(receipt.allocations?.[0].items).toEqual([{ name: 'IT line', cost: 25000 }])
      expect(receipt.totalAmount).toBe(25000)
      expect(receipt.balance).toBe(15000)
      expect(receipt.status).toBe('posted')
    })

    it('is not replaced by the payment’s own items when it was allocated', async () => {
      const revenue = await accountIdByCode(db, '4100')
      const { invoiceId } = await makeDraftInvoice(db, {
        patientId,
        userId: adminUserId,
        amount: 25000,
        revenueAccountId: revenue,
      })
      await issueInvoice(db, invoiceId, adminUserId)
      const { data } = await pay({
        amount: 10000,
        method: 'cash',
        invoiceId,
        treatments: TREATMENTS,
      })

      const receipt = await receiptOf(data.id)

      // The invoice's own line, not the two treatments the payment happens to carry.
      expect(receipt.allocations?.[0].items).toEqual([{ name: 'IT line', cost: 25000 }])
    })
  })

  describe('a reversed payment', () => {
    it('says it was reversed, counts nothing as paid, and shows what was reversed', async () => {
      const { data } = await pay({
        amount: 20000,
        method: 'cash',
        treatments: TREATMENTS,
      })
      const reversed = await call('POST', `/api/payments/${data.id}/reverse`, {
        reason: 'keyed in error',
      })
      expect(reversed.status, JSON.stringify(reversed.body)).toBe(200)

      const receipt = await receiptOf(data.id)

      expect(receipt.status).toBe('reversed')
      expect(receipt.amountPaid).toBe(0)
      expect(receipt.reversedAmount).toBe(20000)
      expect(receipt.unallocatedAmount).toBe(0)
      expect(receipt.methods).toEqual([
        expect.objectContaining({ method: 'cash', amount: 20000, status: 'reversed' }),
      ])
      // What the payment was for still shows, so the slip can say what was undone.
      expect(receipt.allocations?.[0].items).toEqual(ITEMS)
    })

    it('says only some methods of a split were reversed, and counts the rest as paid', async () => {
      const { payments: rows } = await pay({
        sources: [
          { method: 'cash', amount: 12000 },
          { method: 'card', amount: 8000 },
        ],
        treatments: TREATMENTS,
      })
      await call('POST', `/api/payments/${rows[1].id}/reverse`, { reason: 'wrong terminal' })

      const receipt = await receiptOf(rows[0].id)

      expect(receipt.status).toBe('partly_reversed')
      expect(receipt.amountPaid).toBe(12000)
      expect(receipt.reversedAmount).toBe(8000)
      expect(receipt.unallocatedAmount).toBe(12000)
      expect(receipt.methods?.map((m) => [m.method, m.status])).toEqual([
        ['cash', 'posted'],
        ['card', 'reversed'],
      ])
    })

    it('says a split is reversed once every method has been', async () => {
      const { payments: rows } = await pay({
        sources: [
          { method: 'cash', amount: 12000 },
          { method: 'card', amount: 8000 },
        ],
      })
      for (const row of rows) {
        await call('POST', `/api/payments/${row.id}/reverse`, { reason: 'cancelled' })
      }

      const receipt = await receiptOf(rows[0].id)

      expect(receipt.status).toBe('reversed')
      expect(receipt.amountPaid).toBe(0)
      expect(receipt.reversedAmount).toBe(20000)
    })
  })

  describe('a wallet receipt', () => {
    it('is unchanged', async () => {
      await pay({ amount: 7000, method: 'cash' })
      const [credit] = await db
        .select()
        .from(walletTransactions)
        .where(eq(walletTransactions.patientId, patientId))

      const receipt = await receiptOf(credit.id, '?source=wallet')

      expect(receipt).toMatchObject({
        paymentType: 'wallet_credit',
        amountPaid: 7000,
        balance: 7000,
      })
      // Nothing from the payment receipt leaks into it.
      expect(receipt).not.toHaveProperty('status')
      expect(receipt).not.toHaveProperty('methods')
      expect(receipt).not.toHaveProperty('allocations')
    })
  })

  describe('the receipt’s dates (P2-05)', () => {
    const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

    it('generatedAt is the payment’s own creation moment as ISO text, the same on every fetch', async () => {
      const { data } = await pay({ amount: 5000, method: 'cash' })
      const [row] = await db.select().from(payments).where(eq(payments.id, data.id))

      const first = await receiptOf(data.id)
      const second = await receiptOf(data.id)

      expect(first.generatedAt).toBe(row.createdAt.toISOString())
      expect(first.generatedAt).toMatch(ISO)
      expect(second.generatedAt).toBe(first.generatedAt)
    })

    it('a split carries one moment, the one of the payment that was asked for', async () => {
      const { payments: rows } = await pay({
        sources: [
          { method: 'cash', amount: 12000 },
          { method: 'card', amount: 8000 },
        ],
      })
      const [asked] = await db.select().from(payments).where(eq(payments.id, rows[1].id))

      const receipt = await receiptOf(rows[1].id)

      expect(receipt.generatedAt).toBe(asked.createdAt.toISOString())
    })

    it('the wallet receipt carries its moment as ISO text too', async () => {
      await pay({ amount: 7000, method: 'cash' })
      const [credit] = await db
        .select()
        .from(walletTransactions)
        .where(eq(walletTransactions.patientId, patientId))

      const receipt = await receiptOf(credit.id, '?source=wallet')

      expect(receipt.generatedAt).toBe(credit.createdAt.toISOString())
      expect(receipt.generatedAt).toMatch(ISO)
    })

    it('a payment made for a visit carries the visit’s date as ISO text', async () => {
      const appointmentId = await makeAppointment(db, {
        patientId,
        doctorId: visitDoctor?.doctorId as string,
        date: new Date('2026-11-12T09:00:00.000Z'),
      })
      const { data } = await pay({ amount: 5000, method: 'cash', appointmentId })

      const receipt = await receiptOf(data.id)

      expect(receipt.appointmentDate).toBe('2026-11-12T09:00:00.000Z')
      expect(receipt.appointmentDate).toMatch(ISO)
    })

    it('a payment made for no visit has no appointment date', async () => {
      const { data } = await pay({ amount: 5000, method: 'cash' })

      expect((await receiptOf(data.id)).appointmentDate).toBeUndefined()
    })
  })

  describe('when there is no such payment', () => {
    it.each([
      ['a payment', ''],
      ['a wallet transaction', '?source=wallet'],
    ])('answers 404 for %s', async (_what, query) => {
      const res = await call(
        'GET',
        `/api/payments/00000000-0000-0000-0000-000000000000/receipt${query}`
      )
      expect(res.status).toBe(404)
    })
  })
})
