/**
 * A commission rate is a percentage of the line: 0 to 100 (batch B2, 3-13).
 *
 * `POST /api/invoices/:id/lines` and `POST /api/payment-plans` accepted any number as a line's
 * `commissionRate`, and the commission engine paid what the line said: a line with 150 and a
 * specialist booked DR 5110 / CR 2100 for 150% of the line when the invoice was issued. The screens
 * cannot send it; an API caller with invoice or plan permission could. The other entry points
 * (Services → doctors, Add/Edit specialist) already refuse it. One schema now guards both routes.
 */

import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  insertedLines: [] as Array<Record<string, unknown>>,
  planInputs: [] as Array<Record<string, unknown>>,
}))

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
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => {
    const tx = {
      query: { invoiceLines: { findMany: vi.fn(async () => []) } },
      insert: () => ({
        values: (row: Record<string, unknown>) => {
          state.insertedLines.push(row)
          return { returning: async () => [{ id: 'line-1', ...row }] }
        },
      }),
    }
    return { transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) }
  }),
}))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(), recordDiffAudit: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/db-locks', () => ({
  lockInvoice: vi.fn(async () => ({ id: 'inv-1', status: 'draft' })),
}))
vi.mock('../../src/lib/invoice-service', () => ({
  computeLine: vi.fn(() => ({
    quantity: 1,
    unitPrice: 10000,
    discountAmount: 0,
    lineSubtotal: 10000,
    lineAfterDiscount: 10000,
    taxAmount: 0,
    lineTotal: 10000,
  })),
  recomputeInvoiceTotals: vi.fn(async () => undefined),
  issueInvoice: vi.fn(async () => ({ invoice: { id: 'inv-9', status: 'issued', total: 10000 } })),
  voidInvoice: vi.fn(),
}))
vi.mock('../../src/lib/ledger-service', () => ({
  writeTimeline: vi.fn(),
  generateFixedPlanInvoices: vi.fn(),
  generateSingleInvoice: vi.fn(),
}))
vi.mock('../../src/lib/payment-service', () => ({ applyCreditToInvoice: vi.fn() }))
vi.mock('../../src/lib/archive', () => ({ verifyAdminPassword: vi.fn() }))
vi.mock('../../src/lib/payment-plan-service', () => ({
  createPlan: vi.fn(async (_db: unknown, input: Record<string, unknown>) => {
    state.planInputs.push(input)
    return {
      plan: { id: 'plan-1' },
      invoice: { id: 'inv-9', status: 'issued', total: 10000 },
      scheduleItems: [],
    }
  }),
  recomputeScheduleStatuses: vi.fn(),
  refreshPlanStatus: vi.fn(),
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { invoicesApp } from '../../src/routes/invoices'
import { paymentPlansApp } from '../../src/routes/payment-plans'

const REFUSAL = 'Commission must be between 0 and 100 percent.'
const USER = { id: 'u-1', email: 'u@x.test', name: 'U', role: null, roleId: 'admin' }
const SPECIALIST = '33333333-3333-4333-8333-333333333333'
const REVENUE_ACCOUNT = '44444444-4444-4444-8444-444444444444'
const PATIENT = '55555555-5555-4555-8555-555555555555'

const app = new Hono<HonoEnv>()
app.route('/api/invoices', invoicesApp)
app.route('/api/payment-plans', paymentPlansApp)

async function post(path: string, body: unknown) {
  const res = await app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

function addLine(commissionRate: unknown) {
  return post('/api/invoices/inv-1/lines', {
    description: 'Crown',
    unitPrice: 10000,
    revenueAccountId: REVENUE_ACCOUNT,
    specialistId: SPECIALIST,
    commissionRate,
  })
}

function createPlan(commissionRate: unknown, extraLine: Record<string, unknown> = {}) {
  return post('/api/payment-plans', {
    type: 'fixed',
    patientId: PATIENT,
    numberOfInstallments: 2,
    paymentFrequency: 'monthly',
    lines: [
      {
        description: 'Crown',
        quantity: 1,
        unitPrice: 10000,
        specialistId: SPECIALIST,
        commissionRate,
        ...extraLine,
      },
    ],
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  state.insertedLines.length = 0
  state.planInputs.length = 0
  vi.mocked(getCurrentUser).mockResolvedValue(USER as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})

describe('POST /api/invoices/:id/lines — the commission rate (3-13)', () => {
  it('refuses 150 with a plain sentence, and writes nothing', async () => {
    const { status, body } = await addLine(150)

    expect(status).toBe(400)
    expect(body.error).toBe(REFUSAL)
    expect(state.insertedLines).toEqual([])
  })

  it.each([[-1], [100.01], [1_000_000], ['150'], ['abc']])('refuses %j', async (rate) => {
    const { status, body } = await addLine(rate)

    expect(status).toBe(400)
    expect(body.error).toBe(REFUSAL)
    expect(state.insertedLines).toEqual([])
  })

  it.each([
    [0, 0],
    [100, 100],
    [12.5, 12.5],
    ['40', 40],
  ])('accepts %j and stores %j', async (rate, stored) => {
    const { status } = await addLine(rate)

    expect(status).toBe(200)
    expect(state.insertedLines).toHaveLength(1)
    expect(state.insertedLines[0].commissionRate).toBe(stored)
  })

  it('no rate at all still means the default of the doctor (null)', async () => {
    for (const rate of [null, undefined]) {
      state.insertedLines.length = 0
      const { status } = await addLine(rate)
      expect(status, String(rate)).toBe(200)
      expect(state.insertedLines[0].commissionRate, String(rate)).toBeNull()
    }
  })

  it('other mistakes in the body still say "Invalid request"', async () => {
    const { status, body } = await post('/api/invoices/inv-1/lines', { description: '' })

    expect(status).toBe(400)
    expect(body.error).toBe('Invalid request')
  })
})

describe('POST /api/payment-plans — the commission rate of a line (3-13)', () => {
  it('refuses 150 with the same sentence, and creates no plan', async () => {
    const { status, body } = await createPlan(150)

    expect(status).toBe(400)
    expect(body.error).toBe(REFUSAL)
    expect(state.planInputs).toEqual([])
  })

  it.each([[-5], [100.5], ['abc'], [1e9]])('refuses %j', async (rate) => {
    const { status, body } = await createPlan(rate)

    expect(status).toBe(400)
    expect(body.error).toBe(REFUSAL)
    expect(state.planInputs).toEqual([])
  })

  it('refuses a bad rate on any line, not only the first', async () => {
    const { status } = await post('/api/payment-plans', {
      type: 'fixed',
      patientId: PATIENT,
      numberOfInstallments: 2,
      paymentFrequency: 'monthly',
      lines: [
        { description: 'Scaling', unitPrice: 5000, commissionRate: 10 },
        { description: 'Crown', unitPrice: 10000, commissionRate: 101 },
      ],
    })

    expect(status).toBe(400)
    expect(state.planInputs).toEqual([])
  })

  it.each([
    [0, 0],
    [100, 100],
    [33.33, 33.33],
  ])('accepts %j and hands the plan %j', async (rate, passed) => {
    const { status } = await createPlan(rate)

    expect(status).toBe(200)
    const lines = state.planInputs[0].lines as Array<Record<string, unknown>>
    expect(lines[0].commissionRate).toBe(passed)
  })

  it('a line with no rate still means the default of the doctor (null)', async () => {
    const { status } = await createPlan(undefined)

    expect(status).toBe(200)
    const lines = state.planInputs[0].lines as Array<Record<string, unknown>>
    expect(lines[0].commissionRate).toBeNull()
  })
})
