/**
 * Task 8.21-B, B-2 (register P2-167), part (c) — `POST /api/invoices/:id/issue` adds the issued invoice's lines
 * to the plan it names through the ONE helper (`appendInvoiceToPlan`), in the same transaction as the issue,
 * and only when THIS request is the one that issued the invoice (DB-free).
 *
 * `issueInvoice` does not refuse an invoice that is already issued: it hands back the entry it posted. So a
 * second `POST …/issue` reached the old inline addition again and added the lines twice. The route now locks
 * the invoice first and reads the status under the lock: only a request that finds a DRAFT adds the lines. The
 * same rules run against a real Postgres in tests/integration/plan-supplemental-estimate.test.ts, which proves
 * the rows (and the two-requests-at-once case).
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'
import type { HonoEnv } from '../../src/lib/types'

const testDb = vi.hoisted(() => ({ current: null as unknown }))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'development',
  },
  validateBackendEnv: vi.fn(),
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => testDb.current) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(), recordDiffAudit: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/ledger-service', () => ({ writeTimeline: vi.fn() }))
vi.mock('../../src/lib/invoice-service', () => ({
  computeLine: vi.fn(),
  issueInvoice: vi.fn(),
  recomputeInvoiceTotals: vi.fn(),
  voidInvoice: vi.fn(),
}))
vi.mock('../../src/lib/payment-service', () => ({
  applyCreditToInvoice: vi.fn(),
  createDraftPayment: vi.fn(),
  postPayment: vi.fn(),
  postRefund: vi.fn(),
  reversePayment: vi.fn(),
  recordLegacyPayment: vi.fn(),
  getPatientsWithCredit: vi.fn(),
}))
vi.mock('../../src/lib/archive', () => ({ verifyAdminPassword: vi.fn() }))
vi.mock('../../src/lib/db-locks', () => ({ lockInvoice: vi.fn() }))
vi.mock('../../src/lib/plan-supplement', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/plan-supplement')>()),
  appendInvoiceToPlan: vi.fn(async () => null),
}))

import { createAuditLog, recordDiffAudit } from '../../src/lib/audit'
import { lockInvoice } from '../../src/lib/db-locks'
import { issueInvoice } from '../../src/lib/invoice-service'
import { appendInvoiceToPlan } from '../../src/lib/plan-supplement'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { invoicesApp } from '../../src/routes/invoices'
import { fakeDb, resetSeen, seen } from './_archived-recording-db'
import { type Clauses, recordClauses } from './_recording-clauses'

const app = new Hono<HonoEnv>().route('/api/invoices', invoicesApp)

const CSRF = 'a'.repeat(64)
const csrf = {
  cookie: `csrf_token=${CSRF}`,
  'x-csrf-token': CSRF,
  'content-type': 'application/json',
}

const INVOICE_ID = '22222222-2222-4222-8222-222222222222'
const PLAN_ID = '11111111-1111-4111-8111-111111111111'

const invoiceRow = (over: Record<string, unknown> = {}) => ({
  id: INVOICE_ID,
  invoiceNumber: 'INV-2026-00012',
  patientId: 'patient-1',
  treatmentPlanId: PLAN_ID,
  status: 'draft',
  ...over,
})

const LINES = [
  { description: 'Consultation', serviceId: 'svc-1', lineTotal: 10000 },
  { description: 'Scaling', serviceId: 'svc-2', lineTotal: 15000 },
]

let transactions = 0
let clauses: Clauses
const order: string[] = []

beforeEach(() => {
  resetSeen()
  transactions = 0
  order.length = 0
  const db = fakeDb()
  clauses = recordClauses(db)
  const original = db.transaction.bind(db)
  ;(db as unknown as { transaction: unknown }).transaction = async (
    fn: (tx: unknown) => unknown
  ) => {
    transactions += 1
    return original(fn as never)
  }
  testDb.current = db as DB
  seen.answers['select:invoice_lines'] = LINES

  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'u-reception',
    email: 'reception@deneldental.com',
    name: 'Reception',
    role: null,
    roleId: 'receptionist',
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
  vi.mocked(lockInvoice).mockImplementation(async () => {
    order.push('lock')
    return invoiceRow() as never
  })
  vi.mocked(issueInvoice).mockImplementation(async () => {
    order.push('issue')
    return {
      invoice: invoiceRow({ status: 'issued' }),
      journalEntry: { id: 'je-1' },
    } as never
  })
  vi.mocked(appendInvoiceToPlan).mockImplementation(async () => {
    order.push('append')
    return null
  })
})
afterEach(() => vi.clearAllMocks())

const issue = (body: unknown = {}) =>
  app.request(`/api/invoices/${INVOICE_ID}/issue`, {
    method: 'POST',
    headers: csrf,
    body: JSON.stringify(body),
  })

describe('POST /api/invoices/:id/issue adds the lines of an invoice that names a plan', () => {
  it('through the shared helper, with the invoice and its lines', async () => {
    const res = await issue()

    expect(res.status).toBe(200)
    expect(appendInvoiceToPlan).toHaveBeenCalledTimes(1)
    expect(appendInvoiceToPlan).toHaveBeenCalledWith(expect.anything(), {
      invoice: { id: INVOICE_ID, patientId: 'patient-1', treatmentPlanId: PLAN_ID },
      lines: LINES,
    })
    expect(seen.reads.some((r) => r.via === 'select:invoice_lines')).toBe(true)
  })

  it('on the issue’s own transaction: one transaction, and the helper is handed that transaction', async () => {
    const res = await issue()

    expect(res.status).toBe(200)
    expect(transactions).toBe(1)
    // The same handle goes to the lock, the issue and the helper (the fake hands out ONE handle).
    expect(vi.mocked(lockInvoice).mock.calls[0][0]).toBe(testDb.current)
    expect(vi.mocked(issueInvoice).mock.calls[0][0]).toBe(testDb.current)
    expect(vi.mocked(appendInvoiceToPlan).mock.calls[0][0]).toBe(testDb.current)
  })

  it('locks the invoice first, then issues it, then adds the lines', async () => {
    await issue()

    expect(order).toEqual(['lock', 'issue', 'append'])
  })

  it('an invoice that names no plan adds nothing and does not even read its lines', async () => {
    vi.mocked(issueInvoice).mockResolvedValue({
      invoice: invoiceRow({ status: 'issued', treatmentPlanId: null }),
      journalEntry: { id: 'je-1' },
    } as never)

    const res = await issue()

    expect(res.status).toBe(200)
    expect(appendInvoiceToPlan).not.toHaveBeenCalled()
    expect(seen.reads.some((r) => r.via === 'select:invoice_lines')).toBe(false)
  })
})

describe('a second request for the same invoice adds nothing', () => {
  it.each([
    'issued',
    'partially_paid',
    'paid',
    'void',
  ])('an invoice that is already %s when the request finds it: it is answered, and nothing is added', async (status) => {
    vi.mocked(lockInvoice).mockResolvedValue(invoiceRow({ status }) as never)
    // `issueInvoice` hands back the entry it posted instead of refusing: the route still answers 200.

    const res = await issue()

    expect(res.status).toBe(200)
    expect(issueInvoice).toHaveBeenCalledTimes(1)
    expect(appendInvoiceToPlan).not.toHaveBeenCalled()
  })

  it('an invoice that does not exist is the issue’s own refusal, and nothing is added', async () => {
    vi.mocked(lockInvoice).mockResolvedValue(null)
    vi.mocked(issueInvoice).mockRejectedValue(new Error('invoice x not found'))

    const res = await issue()

    expect(res.status).toBe(400)
    expect(appendInvoiceToPlan).not.toHaveBeenCalled()
  })
})

describe('the issue and the addition stand or fall together', () => {
  it('a helper that fails fails the request, and the issue’s audit row is not written', async () => {
    vi.mocked(appendInvoiceToPlan).mockRejectedValue(new Error('the plan could not take it'))

    const res = await issue()

    expect(res.status).toBe(400)
    expect(recordDiffAudit).not.toHaveBeenCalled()
  })

  it('the audit row is written after the transaction, once', async () => {
    const res = await issue()

    expect(res.status).toBe(200)
    expect(recordDiffAudit).toHaveBeenCalledTimes(1)
    expect(vi.mocked(recordDiffAudit).mock.calls[0][1]).toEqual(
      expect.objectContaining({ entityId: INVOICE_ID, module: 'payments' })
    )
  })
})

describe('the lines are added in line order (fix round 1)', () => {
  it('reads them ordered by their line number', async () => {
    await issue()

    expect(clauses.orders.filter((o) => o.table === 'invoice_lines')).toEqual([
      { table: 'invoice_lines', sql: '"invoice_lines"."line_number" asc' },
    ])
  })
})

describe('an addition to a plan writes ONE audit row naming the plan (fix round 1)', () => {
  const PLAN = { id: PLAN_ID, title: 'Plan A', totalEstimated: 50000 }

  it('after the commit: the plan as the entity, ids and numbers only, beside the issue’s own audit row', async () => {
    vi.mocked(appendInvoiceToPlan).mockResolvedValue(PLAN as never)

    const res = await issue()

    expect(res.status).toBe(200)
    expect(createAuditLog).toHaveBeenCalledTimes(1)
    expect(vi.mocked(createAuditLog).mock.calls[0][1]).toEqual({
      userId: 'u-reception',
      action: 'update',
      module: 'medical_records',
      entityId: PLAN_ID,
      entityName: 'Treatment Plan: Plan A',
      changes: {
        addedFromInvoiceId: INVOICE_ID,
        itemCount: 2,
        totalAdded: 25000,
        newTotal: 50000,
      },
    })
    expect(recordDiffAudit).toHaveBeenCalledTimes(1)
  })

  it('no plan row when nothing was added: the plan could not take it, the invoice names none, or it was issued before', async () => {
    // The plan could not take it.
    vi.mocked(appendInvoiceToPlan).mockResolvedValue(null)
    await issue()
    expect(createAuditLog).not.toHaveBeenCalled()

    // The invoice names no plan.
    vi.mocked(issueInvoice).mockResolvedValue({
      invoice: invoiceRow({ status: 'issued', treatmentPlanId: null }),
      journalEntry: { id: 'je-1' },
    } as never)
    await issue()
    expect(createAuditLog).not.toHaveBeenCalled()

    // A second request finds it issued already.
    vi.mocked(lockInvoice).mockResolvedValue(invoiceRow({ status: 'issued' }) as never)
    vi.mocked(appendInvoiceToPlan).mockResolvedValue(PLAN as never)
    await issue()
    expect(createAuditLog).not.toHaveBeenCalled()
  })

  it('and none when the request fails', async () => {
    vi.mocked(appendInvoiceToPlan).mockRejectedValue(new Error('the plan could not take it'))

    const res = await issue()

    expect(res.status).toBe(400)
    expect(createAuditLog).not.toHaveBeenCalled()
  })
})
