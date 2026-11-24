/**
 * Task 8.21-B, B-2 (register P2-167), part (a) — reception's Confirm (`POST /api/worklist/:id/confirm`) adds a
 * supplemental estimate's lines to the plan it names instead of building a new plan and a new case (DB-free).
 *
 * The doctor's "Create Supplemental Estimate" stores the plan on the estimate (`invoices.treatmentPlanId`).
 * Confirm never read it: it always built "Plan from Estimate INV-…" and a case from the estimate (live: INV-
 * 2026-00012, GHS 100, made plan B and CASE-00007; plan A kept its old total). Now the plan block asks
 * `appendInvoiceToPlan` first, inside the confirm's transaction: a plan comes back and NO plan and NO case are
 * made; null comes back and the old behaviour stays (a plan of its own and its case, behind the same
 * duplicate-plan guard). The lines a split confirm leaves out still name the plan.
 *
 * Fix round 1: the estimate's row is locked FIRST, before anything is written, and its status is read under the
 * lock. An estimate that is not a draft any more was confirmed by another request: this one is answered 409
 * `ESTIMATE_ALREADY_CONFIRMED` from inside the transaction, with no split, no line change, no issue, no plan, no
 * payment and no audit row (`issueInvoice` hands back an invoice that is already issued instead of refusing,
 * so the loser used to go on and charge the patient a second time). An addition to a plan writes ONE audit
 * row naming the plan, and the lines come in line order.
 *
 * The same rules run against a real Postgres in tests/integration/plan-supplemental-estimate.test.ts and
 * tests/integration/worklist-confirm-twice.test.ts.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
vi.mock('../../src/lib/doctor-identity', () => ({
  resolveDoctorIdForUser: vi.fn(async () => 'doc-1'),
  resolveDoctorForUser: vi.fn(async () => ({ id: 'doc-1', specialty: null, via: 'direct' })),
  resolveLoginUserIdForDoctor: vi.fn(async () => 'u-doctor'),
}))
vi.mock('../../src/lib/invoice-service', () => ({
  computeLine: vi.fn(),
  issueInvoice: vi.fn(),
  recomputeInvoiceTotals: vi.fn(),
  voidInvoice: vi.fn(),
}))
vi.mock('../../src/lib/db-locks', () => ({ lockInvoice: vi.fn() }))
vi.mock('../../src/lib/plan-supplement', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/plan-supplement')>()),
  appendInvoiceToPlan: vi.fn(async () => null),
}))
vi.mock('../../src/lib/payment-service', () => ({
  applyCreditToInvoice: vi.fn(),
  createDraftPayment: vi.fn(async () => ({ payment: { id: 'payment-1' } })),
  getPatientsWithCredit: vi.fn(),
  postPayment: vi.fn(async () => ({ payment: { id: 'payment-1' } })),
  postRefund: vi.fn(),
  recordLegacyPayment: vi.fn(),
  reversePayment: vi.fn(),
}))
vi.mock('../../src/lib/patient-case-service', () => ({
  attachPlanToVisitCase: vi.fn(async () => ({ id: 'case-new', caseNumber: 'CASE-00099' })),
  visitClinicDay: vi.fn(async () => '2026-11-24'),
}))
vi.mock('../../src/lib/ledger-service', () => ({
  generateInvoiceNumber: vi.fn(async () => 'INV-IT-REMAINDER'),
}))

import { PgDialect } from 'drizzle-orm/pg-core'
import { createAuditLog } from '../../src/lib/audit'
import { lockInvoice } from '../../src/lib/db-locks'
import { issueInvoice } from '../../src/lib/invoice-service'
import { generateInvoiceNumber } from '../../src/lib/ledger-service'
import { attachPlanToVisitCase } from '../../src/lib/patient-case-service'
import { createDraftPayment, postPayment } from '../../src/lib/payment-service'
import { appendInvoiceToPlan } from '../../src/lib/plan-supplement'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { worklistApp } from '../../src/routes/worklist'
import { fakeDb, optionsOf, resetSeen, seen, valuesOf } from './_archived-recording-db'

const app = new Hono<HonoEnv>().route('/api/worklist', worklistApp)

const CSRF = 'b'.repeat(64)
const csrf = {
  cookie: `csrf_token=${CSRF}`,
  'x-csrf-token': CSRF,
  'content-type': 'application/json',
}

const INVOICE_ID = '22222222-2222-4222-8222-222222222222'
const PLAN_ID = '11111111-1111-4111-8111-111111111111'

const draftRow = (over: Record<string, unknown> = {}) => ({
  id: INVOICE_ID,
  invoiceNumber: 'INV-2026-00012',
  patientId: 'patient-1',
  appointmentId: null,
  type: 'one_time',
  status: 'draft',
  currency: 'GHS',
  visitFrequency: 'single',
  treatmentPlanId: PLAN_ID,
  createdBy: 'u-doctor',
  ...over,
})

const LINE = {
  id: 'line-1',
  invoiceId: INVOICE_ID,
  description: 'Consultation',
  serviceId: 'svc-1',
  lineSubtotal: 10000,
  surchargeAmount: 0,
  discountAmount: 0,
  taxAmount: 0,
  lineTotal: 10000,
}
const SECOND_LINE = {
  ...LINE,
  id: 'line-2',
  description: 'Scaling',
  serviceId: 'svc-2',
  lineSubtotal: 15000,
  lineTotal: 15000,
}

const order: string[] = []

/** What the database holds for a confirm of the estimate; `plans` is what the duplicate-plan guard finds. */
function holds(opts: { plans?: Array<{ id: string }>; draft?: Record<string, unknown> } = {}) {
  seen.answers['select:invoices'] = [draftRow(opts.draft)]
  seen.answers['select:treatment_plans'] = opts.plans ?? []
  seen.answers['query:invoiceLines.findMany'] = [LINE]
  seen.answers['insert:treatment_plans'] = [{ id: 'plan-new', patientId: 'patient-1' }]
}

beforeEach(() => {
  resetSeen()
  order.length = 0
  testDb.current = fakeDb()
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
    return draftRow() as never
  })
  vi.mocked(issueInvoice).mockImplementation(async () => {
    order.push('issue')
    return {
      invoice: {
        id: INVOICE_ID,
        invoiceNumber: 'INV-2026-00012',
        patientId: 'patient-1',
        status: 'issued',
        total: 10000,
        balance: 10000,
        treatmentPlanId: PLAN_ID,
      },
      journalEntry: { id: 'je-1' },
    } as never
  })
  vi.mocked(appendInvoiceToPlan).mockImplementation(async () => {
    order.push('append')
    return null
  })
  vi.mocked(attachPlanToVisitCase).mockResolvedValue({ id: 'case-new', caseNumber: 'CASE-00099' })
})
afterEach(() => vi.clearAllMocks())

const confirm = (body: unknown = {}) =>
  app.request(`/api/worklist/${INVOICE_ID}/confirm`, {
    method: 'POST',
    headers: csrf,
    body: JSON.stringify(body),
  })

const writesTo = (table: string) => seen.reads.filter((r) => r.via === `insert:${table}`)

/** The issued invoice no longer names its plan (the estimate was an ordinary one). */
function issuedNamingNoPlan() {
  vi.mocked(issueInvoice).mockResolvedValue({
    invoice: {
      id: INVOICE_ID,
      invoiceNumber: 'INV-2026-00012',
      patientId: 'patient-1',
      status: 'issued',
      total: 10000,
      balance: 10000,
      treatmentPlanId: null,
    },
    journalEntry: { id: 'je-1' },
  } as never)
}

describe('an estimate that names a plan it can be added to', () => {
  it('has its lines added to that plan: no plan is built and no case is made', async () => {
    holds()
    vi.mocked(appendInvoiceToPlan).mockResolvedValue({ id: PLAN_ID } as never)

    const res = await confirm()

    expect(res.status).toBe(200)
    expect(appendInvoiceToPlan).toHaveBeenCalledTimes(1)
    expect(appendInvoiceToPlan).toHaveBeenCalledWith(expect.anything(), {
      invoice: { id: INVOICE_ID, patientId: 'patient-1', treatmentPlanId: PLAN_ID },
      lines: [LINE],
    })
    expect(writesTo('treatment_plans')).toEqual([])
    expect(writesTo('treatment_plan_items')).toEqual([])
    expect(attachPlanToVisitCase).not.toHaveBeenCalled()
  })

  it('is handed the confirm’s own transaction, and answers as it always did', async () => {
    holds()
    vi.mocked(appendInvoiceToPlan).mockResolvedValue({ id: PLAN_ID } as never)

    const res = await confirm()

    expect(vi.mocked(appendInvoiceToPlan).mock.calls[0][0]).toBe(testDb.current)
    expect(await res.json()).toEqual({
      success: true,
      data: { invoiceId: INVOICE_ID, paymentId: null },
    })
  })

  it('a plan that cannot take it (null) leaves the old behaviour: a plan of its own and its case', async () => {
    holds()
    vi.mocked(appendInvoiceToPlan).mockResolvedValue(null)

    const res = await confirm()

    expect(res.status).toBe(200)
    expect(appendInvoiceToPlan).toHaveBeenCalledTimes(1)
    expect(writesTo('treatment_plans')).toHaveLength(1)
    expect(valuesOf('insert:treatment_plans')).toEqual(
      expect.objectContaining({
        sourceInvoiceId: INVOICE_ID,
        title: 'Plan from Estimate INV-2026-00012',
        status: 'created',
      })
    )
    expect(writesTo('treatment_plan_items')).toHaveLength(1)
    expect(attachPlanToVisitCase).toHaveBeenCalledTimes(1)
  })
})

describe('an estimate that names no plan', () => {
  it('is never offered to the helper and gets its own plan and case, as before', async () => {
    holds()
    issuedNamingNoPlan()

    const res = await confirm()

    expect(res.status).toBe(200)
    expect(appendInvoiceToPlan).not.toHaveBeenCalled()
    expect(writesTo('treatment_plans')).toHaveLength(1)
    expect(attachPlanToVisitCase).toHaveBeenCalledTimes(1)
  })
})

describe('an estimate that already has a plan built from it', () => {
  it('adds nothing and builds nothing, even when it also names a plan', async () => {
    holds({ plans: [{ id: 'plan-from-this-estimate' }] })

    const res = await confirm()

    expect(res.status).toBe(200)
    expect(appendInvoiceToPlan).not.toHaveBeenCalled()
    expect(writesTo('treatment_plans')).toEqual([])
    expect(attachPlanToVisitCase).not.toHaveBeenCalled()
  })
})

/** Every write a route made: inserts, updates and deletes. */
const anyWrite = () => seen.reads.filter((r) => /^(insert|update|delete):/.test(r.via))

describe('an estimate that is not a draft any more, found under the lock, is refused (fix round 1)', () => {
  const REFUSAL = {
    error: 'This estimate was already confirmed.',
    code: 'ESTIMATE_ALREADY_CONFIRMED',
  }

  it.each([
    'issued',
    'partially_paid',
    'paid',
    'void',
  ])('a %s estimate: 409 ESTIMATE_ALREADY_CONFIRMED, and nothing is written', async (status) => {
    holds()
    vi.mocked(lockInvoice).mockResolvedValue(draftRow({ status }) as never)

    const res = await confirm({ payments: [{ method: 'cash', amount: 10000 }] })

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual(REFUSAL)
    expect(issueInvoice).not.toHaveBeenCalled()
    expect(appendInvoiceToPlan).not.toHaveBeenCalled()
    expect(attachPlanToVisitCase).not.toHaveBeenCalled()
    expect(anyWrite()).toEqual([])
    expect(createAuditLog).not.toHaveBeenCalled()
  })

  it('takes no payment: the loser of a race is not charged a second time', async () => {
    holds()
    vi.mocked(lockInvoice).mockResolvedValue(draftRow({ status: 'paid' }) as never)

    await confirm({ payments: [{ method: 'cash', amount: 10000 }] })

    expect(createDraftPayment).not.toHaveBeenCalled()
    expect(postPayment).not.toHaveBeenCalled()
  })

  it('and the winner is charged once: a draft under the lock goes on to take its payment', async () => {
    holds()

    const res = await confirm({ payments: [{ method: 'cash', amount: 10000 }] })

    expect(res.status).toBe(200)
    expect(createDraftPayment).toHaveBeenCalledTimes(1)
    expect(postPayment).toHaveBeenCalledTimes(1)
    expect(((await res.json()) as { data: { paymentId: string } }).data.paymentId).toBe('payment-1')
  })

  it('refuses BEFORE a split: the lines are not read, no remainder is made, no number is taken', async () => {
    holds()
    seen.queues['query:invoiceLines.findMany'] = [[LINE, SECOND_LINE], [LINE]]
    vi.mocked(lockInvoice).mockResolvedValue(draftRow({ status: 'issued' }) as never)

    const res = await confirm({ acceptedLineItemIds: ['line-1'], payments: [] })

    expect(res.status).toBe(409)
    expect(seen.reads.some((r) => r.via === 'query:invoiceLines.findMany')).toBe(false)
    expect(generateInvoiceNumber).not.toHaveBeenCalled()
    expect(anyWrite()).toEqual([])
  })

  it('locks the estimate FIRST: before the lines are read for a split and before it is issued', async () => {
    holds()
    seen.queues['query:invoiceLines.findMany'] = [[LINE, SECOND_LINE], [LINE]]
    seen.answers['insert:invoices'] = [{ id: 'invoice-remainder' }]

    await confirm({ acceptedLineItemIds: ['line-1'], payments: [] })

    const lockedAt = vi.mocked(lockInvoice).mock.invocationCallOrder[0]
    expect(lockedAt).toBeLessThan(vi.mocked(generateInvoiceNumber).mock.invocationCallOrder[0])
    expect(lockedAt).toBeLessThan(vi.mocked(issueInvoice).mock.invocationCallOrder[0])
  })

  it('an estimate that is gone under the lock (deleted since it was read) is a 404, not "confirmed"', async () => {
    holds()
    vi.mocked(lockInvoice).mockResolvedValue(null)

    const res = await confirm({ payments: [] })

    expect(res.status).toBe(404)
    expect(((await res.json()) as { code: string }).code).toBe('ESTIMATE_NOT_FOUND')
    expect(issueInvoice).not.toHaveBeenCalled()
    expect(anyWrite()).toEqual([])
  })

  it('answers the refusal for a plain estimate too, whatever plan it names', async () => {
    holds()
    issuedNamingNoPlan()
    vi.mocked(lockInvoice).mockResolvedValue(draftRow({ status: 'issued' }) as never)

    const res = await confirm({})

    expect(res.status).toBe(409)
    expect(writesTo('treatment_plans')).toEqual([])
  })

  it('locks the estimate before it issues it, and adds the lines after', async () => {
    holds()
    vi.mocked(appendInvoiceToPlan).mockImplementation(async () => {
      order.push('append')
      return { id: PLAN_ID } as never
    })

    await confirm()

    expect(order).toEqual(['lock', 'issue', 'append'])
    expect(vi.mocked(lockInvoice).mock.calls[0][1]).toBe(INVOICE_ID)
  })
})

describe('the lines of the estimate are added to the plan in line order (fix round 1)', () => {
  it('reads them ordered by their line number', async () => {
    holds()

    await confirm()

    const read = optionsOf('query:invoiceLines.findMany') as { orderBy?: unknown[] } | undefined
    expect(read?.orderBy).toHaveLength(1)
    expect(new PgDialect().sqlToQuery(read?.orderBy?.[0] as never).sql).toBe(
      '"invoice_lines"."line_number" asc'
    )
  })

  it('and hands the helper that order', async () => {
    holds()
    seen.answers['query:invoiceLines.findMany'] = [LINE, SECOND_LINE]
    vi.mocked(appendInvoiceToPlan).mockResolvedValue({ id: PLAN_ID } as never)

    await confirm()

    expect(vi.mocked(appendInvoiceToPlan).mock.calls[0][1].lines).toEqual([LINE, SECOND_LINE])
  })
})

describe('an addition to a plan writes ONE audit row naming the plan (fix round 1)', () => {
  const PLAN = { id: PLAN_ID, title: 'Plan A', totalEstimated: 35000 }

  it('after the commit: the plan as the entity, ids and numbers only', async () => {
    holds()
    vi.mocked(appendInvoiceToPlan).mockResolvedValue(PLAN as never)

    const res = await confirm()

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
        itemCount: 1,
        totalAdded: 10000,
        newTotal: 35000,
      },
    })
  })

  it('counts every line it added, in one row', async () => {
    holds()
    seen.answers['query:invoiceLines.findMany'] = [LINE, SECOND_LINE]
    vi.mocked(appendInvoiceToPlan).mockResolvedValue({ ...PLAN, totalEstimated: 50000 } as never)

    await confirm()

    expect(createAuditLog).toHaveBeenCalledTimes(1)
    expect(vi.mocked(createAuditLog).mock.calls[0][1].changes).toEqual({
      addedFromInvoiceId: INVOICE_ID,
      itemCount: 2,
      totalAdded: 25000,
      newTotal: 50000,
    })
  })

  it('no row when nothing was added to a plan (a plan of its own was built, or the estimate names none)', async () => {
    holds()
    vi.mocked(appendInvoiceToPlan).mockResolvedValue(null)
    await confirm()
    expect(createAuditLog).not.toHaveBeenCalled()

    issuedNamingNoPlan()
    await confirm()
    expect(createAuditLog).not.toHaveBeenCalled()
  })
})

describe('a split confirm', () => {
  it('leaves the lines it did not accept on a draft that still names the plan', async () => {
    holds()
    seen.queues['query:invoiceLines.findMany'] = [[LINE, SECOND_LINE], [LINE]]
    seen.answers['insert:invoices'] = [{ id: 'invoice-remainder' }]
    vi.mocked(appendInvoiceToPlan).mockResolvedValue({ id: PLAN_ID } as never)

    const res = await confirm({ acceptedLineItemIds: ['line-1'] })

    expect(res.status).toBe(200)
    expect(valuesOf('insert:invoices')).toEqual(
      expect.objectContaining({
        invoiceNumber: 'INV-IT-REMAINDER',
        status: 'draft',
        treatmentPlanId: PLAN_ID,
        total: 15000,
      })
    )
    // Only the accepted line is offered to the plan.
    expect(appendInvoiceToPlan).toHaveBeenCalledWith(expect.anything(), {
      invoice: expect.objectContaining({ treatmentPlanId: PLAN_ID }),
      lines: [LINE],
    })
  })
})
