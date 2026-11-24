/**
 * Task 8.21-B, B-2 (register P2-167), part (b), as built in fix round 1 — `POST /api/treatment-plans/from-invoice`
 * does not add an estimate's lines to a plan a second time (DB-free).
 *
 * The route turns an ISSUED estimate into a plan. An estimate that names a plan of the same patient that is still
 * going on (`invoices.treatmentPlanId`, from the doctor's "Create Supplemental Estimate") was ADDED to that plan
 * at the moment it was issued (reception's Confirm and the issue route both do it, once). So the route no
 * longer appends: it answers 409 `ALREADY_SUPPLEMENTED` with a sentence, writing nothing, because nothing records
 * that an estimate's lines are already on a plan and a second addition would double them. A plan that cannot take
 * the estimate (another patient's, declined, completed, missing: `findAppendablePlan` answers null) leaves the old
 * route untouched: a plan of its own, its items copied at the quoted prices in line order, and its case. All
 * inside the route's one transaction, behind the same locked estimate row and the same refusals (a draft, a void
 * one, an estimate that already has a plan, an estimate with no lines).
 *
 * The same rules run against a real Postgres in tests/integration/plan-supplemental-estimate.test.ts.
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
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
  isSelfHealEnabled: () => false,
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => testDb.current) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(), recordDiffAudit: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/treatment-gate', () => ({ gateByPlan: vi.fn(async () => null) }))
vi.mock('../../src/lib/plan-supplement', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/plan-supplement')>()),
  appendInvoiceToPlan: vi.fn(async () => null),
  findAppendablePlan: vi.fn(async () => null),
}))
vi.mock('../../src/lib/patient-case-service', () => ({
  attachPlanToVisitCase: vi.fn(async () => ({ id: 'case-new', caseNumber: 'CASE-00099' })),
  ensureCaseForPlan: vi.fn(async () => ({ id: 'case-new', caseNumber: 'CASE-00099' })),
  visitClinicDay: vi.fn(async () => '2026-11-24'),
}))

import { createAuditLog } from '../../src/lib/audit'
import { logError } from '../../src/lib/logger'
import { attachPlanToVisitCase } from '../../src/lib/patient-case-service'
import { appendInvoiceToPlan, findAppendablePlan } from '../../src/lib/plan-supplement'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { treatmentPlansApp } from '../../src/routes/treatment-plans'
import { fakeDb, resetSeen, seen, valuesOf } from './_archived-recording-db'
import { type Clauses, recordClauses } from './_recording-clauses'

const app = new Hono<HonoEnv>().route('/api/treatment-plans', treatmentPlansApp)

const CSRF = 'c'.repeat(64)
const csrf = {
  cookie: `csrf_token=${CSRF}`,
  'x-csrf-token': CSRF,
  'content-type': 'application/json',
}

const INVOICE_ID = '22222222-2222-4222-8222-222222222222'
const PLAN_ID = '11111111-1111-4111-8111-111111111111'

const estimate = (over: Record<string, unknown> = {}) => ({
  id: INVOICE_ID,
  patientId: 'patient-1',
  invoiceNumber: 'INV-2026-00012',
  status: 'issued',
  type: 'one_time',
  appointmentId: null,
  treatmentPlanId: PLAN_ID,
  issuedAt: new Date('2026-11-24T09:00:00Z'),
  createdAt: new Date('2026-11-24T08:00:00Z'),
  ...over,
})

const LINES = [
  { serviceId: 'svc-1', description: 'Consultation', lineTotal: 10000 },
  { serviceId: 'svc-2', description: 'Scaling', lineTotal: 15000 },
]

const NAMED_PLAN = {
  id: PLAN_ID,
  patientId: 'patient-1',
  title: 'Plan A',
  status: 'accepted',
  totalEstimated: 80000,
}

let transactions = 0
let clauses: Clauses

function holds(opts: { invoice?: Record<string, unknown>; existingPlan?: boolean } = {}) {
  seen.answers['select:invoices'] = [estimate(opts.invoice)]
  // The duplicate-plan guard reads treatment_plans.
  seen.answers['select:treatment_plans'] = opts.existingPlan ? [{ id: 'plan-from-this' }] : []
  seen.answers['select:invoice_lines'] = LINES
  seen.answers['insert:treatment_plans'] = [
    { ...NAMED_PLAN, id: 'plan-new', title: 'Plan from Estimate' },
  ]
}

beforeEach(() => {
  resetSeen()
  transactions = 0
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
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'u-doctor',
    email: 'doctor@deneldental.com',
    name: 'Doctor',
    role: null,
    roleId: 'doctor',
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
  vi.mocked(appendInvoiceToPlan).mockResolvedValue(null)
  vi.mocked(findAppendablePlan).mockResolvedValue(null)
  vi.mocked(attachPlanToVisitCase).mockResolvedValue({ id: 'case-new', caseNumber: 'CASE-00099' })
})
afterEach(() => vi.clearAllMocks())

const fromInvoice = (body: Record<string, unknown> = {}) =>
  app.request('/api/treatment-plans/from-invoice', {
    method: 'POST',
    headers: csrf,
    body: JSON.stringify({ invoiceId: INVOICE_ID, ...body }),
  })

const writesTo = (table: string) => seen.reads.filter((r) => r.via === `insert:${table}`)

describe('an estimate that names a plan it was already added to is refused (fix round 1)', () => {
  it('409 ALREADY_SUPPLEMENTED with a sentence that names the estimate and the plan', async () => {
    holds()
    vi.mocked(findAppendablePlan).mockResolvedValue(NAMED_PLAN as never)

    const res = await fromInvoice()

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error:
        'Estimate INV-2026-00012 was added to treatment plan "Plan A" when it was issued, so no plan is built from it.',
      code: 'ALREADY_SUPPLEMENTED',
    })
  })

  it('writes nothing, builds no plan and no case, and does not add the lines a second time', async () => {
    holds()
    vi.mocked(findAppendablePlan).mockResolvedValue(NAMED_PLAN as never)

    await fromInvoice()

    expect(writesTo('treatment_plans')).toEqual([])
    expect(writesTo('treatment_plan_items')).toEqual([])
    expect(attachPlanToVisitCase).not.toHaveBeenCalled()
    expect(appendInvoiceToPlan).not.toHaveBeenCalled()
    expect(createAuditLog).not.toHaveBeenCalled()
  })

  it('asks the question about the patient and the plan the estimate names, on the route’s transaction', async () => {
    holds()
    vi.mocked(findAppendablePlan).mockResolvedValue(NAMED_PLAN as never)

    await fromInvoice()

    expect(transactions).toBe(1)
    expect(findAppendablePlan).toHaveBeenCalledTimes(1)
    expect(findAppendablePlan).toHaveBeenCalledWith(testDb.current, {
      patientId: 'patient-1',
      treatmentPlanId: PLAN_ID,
    })
  })
})

describe('an estimate that no plan can take is built into a plan of its own, as before', () => {
  it('(findAppendablePlan answers null) a plan, its items at the quoted prices, and its case', async () => {
    holds()

    const res = await fromInvoice({ title: 'My plan' })

    expect(res.status).toBe(200)
    expect(valuesOf('insert:treatment_plans')).toEqual(
      expect.objectContaining({
        sourceInvoiceId: INVOICE_ID,
        title: 'My plan',
        totalEstimated: 25000,
        status: 'created',
      })
    )
    expect(valuesOf('insert:treatment_plan_items')).toEqual([
      expect.objectContaining({
        procedureName: 'Consultation',
        estimatedCost: 10000,
        sortOrder: 0,
      }),
      expect.objectContaining({ procedureName: 'Scaling', estimatedCost: 15000, sortOrder: 1 }),
    ])
    expect(attachPlanToVisitCase).toHaveBeenCalledTimes(1)
    const body = (await res.json()) as { data: Record<string, unknown> }
    expect(body.data).toEqual(
      expect.objectContaining({ id: 'plan-new', caseId: 'case-new', caseNumber: 'CASE-00099' })
    )
    expect(vi.mocked(createAuditLog).mock.calls[0][1]).toEqual(
      expect.objectContaining({ action: 'create', entityId: 'plan-new' })
    )
    expect(appendInvoiceToPlan).not.toHaveBeenCalled()
  })

  it('an estimate that names no plan is asked about with no plan, and still becomes a plan of its own', async () => {
    holds({ invoice: { treatmentPlanId: null } })

    const res = await fromInvoice()

    expect(res.status).toBe(200)
    expect(findAppendablePlan).toHaveBeenCalledWith(testDb.current, {
      patientId: 'patient-1',
      treatmentPlanId: null,
    })
    expect(writesTo('treatment_plans')).toHaveLength(1)
  })

  it('reads the estimate’s lines in line order, so the plan’s items follow it (fix round 1)', async () => {
    holds()

    await fromInvoice()

    expect(clauses.orders.filter((o) => o.table === 'invoice_lines')).toEqual([
      { table: 'invoice_lines', sql: '"invoice_lines"."line_number" asc' },
    ])
  })
})

describe('the refusals of the route are unchanged and come before the question', () => {
  it.each([
    ['draft', 409],
    ['void', 409],
  ])('a %s estimate is refused with %i', async (status, code) => {
    holds({ invoice: { status } })

    const res = await fromInvoice()

    expect(res.status).toBe(code)
    expect(findAppendablePlan).not.toHaveBeenCalled()
  })

  it('an estimate that already has a plan built from it is a 409', async () => {
    holds({ existingPlan: true })

    const res = await fromInvoice()

    expect(res.status).toBe(409)
    expect(((await res.json()) as { code?: string }).code).toBeUndefined()
    expect(findAppendablePlan).not.toHaveBeenCalled()
  })

  it('an invoice that is not a one-time estimate is a 404', async () => {
    holds({ invoice: { type: 'plan_installment' } })

    const res = await fromInvoice()

    expect(res.status).toBe(404)
    expect(findAppendablePlan).not.toHaveBeenCalled()
  })

  it('an estimate with no lines is a 400', async () => {
    holds()
    seen.answers['select:invoice_lines'] = []

    const res = await fromInvoice()

    expect(res.status).toBe(400)
    expect(findAppendablePlan).not.toHaveBeenCalled()
  })
})

describe('a failure is logged and answered with the same bare sentence (fix round 1)', () => {
  it('logs the error with its context and still answers the sentence it always did', async () => {
    holds()
    const boom = new Error('deadlock detected')
    ;(testDb.current as unknown as { transaction: unknown }).transaction = async () => {
      throw boom
    }

    const res = await fromInvoice()

    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Failed to create treatment plan from estimate' })
    expect(logError).toHaveBeenCalledWith(boom, { context: 'Treatment plan from estimate' })
  })
})
