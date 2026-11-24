/**
 * The overdue figure on the plan lists is what each plan's SCHEDULE says (Task 8.21-A, P2-172).
 *
 * `GET /api/payment-plans/overdue` (the Overview's "Overdue payments" card, the Reminders page and the Payments
 * page's tabs) and `GET /outstanding` state `overdueAmount` per plan. It used to be a day count (a month counted as
 * 30 days, the installment due on the start date left out), so a plan of four monthly installments of GHS 50 from
 * 1 September, with three dated before 24 November, said GHS 100 while the schedule table said GHS 150. It is now the
 * sum of the plan's schedule items dated before today, less what was paid, from ONE read of the items of every
 * plan on the list; the payment reminder (`overdueAmountForPatient`) states the same figure.
 *
 * DB-free: the plan read and the items read are stand-ins, and the items read is read back as SQL.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const holder = vi.hoisted(() => ({
  db: null as unknown,
  paid: new Map<string, number>(),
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
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => holder.db) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(), recordDiffAudit: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))
// What was paid is the posted allocations to each plan's invoices, read elsewhere (tests/integration/payment-plan-detail*).
vi.mock('../../src/lib/payment-plan-detail', () => ({
  getPlanDetail: vi.fn(),
  postedPaidByPlan: vi.fn(
    async (_db: unknown, plans: Array<{ id: string }>) =>
      new Map(plans.map((p) => [p.id, holder.paid.get(p.id) ?? 0]))
  ),
}))

import { paymentPlanScheduleItems, paymentPlans } from '../../src/db/schema'
import { logError } from '../../src/lib/logger'
import { overdueAmountForPatient } from '../../src/lib/plan-overdue'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { paymentPlansApp } from '../../src/routes/payment-plans'

const USER = { id: 'u-1', email: 'u@x.test', name: 'U', role: null, roleId: 'admin' }
const dialect = new PgDialect()

const app = new Hono<HonoEnv>()
app.route('/api/payment-plans', paymentPlansApp)

type Row = Record<string, unknown>
type Read = { table: unknown; fields: Row; condition: unknown }

const PATIENT = {
  id: 'patient-1',
  name: 'Kojo Mensimah',
  phone: '0244000111',
  patientId: 'FDM-1',
  isChild: false,
  guardianName: null,
  guardianPhone: null,
  archived: false,
}

/** The plan as `db.query.paymentPlans.findMany` answers it. */
const plan = (id: string, over: Row = {}) => ({
  id,
  patientId: 'patient-1',
  invoiceId: `inv-${id}`,
  status: 'overdue',
  amountPerInstallment: 5_000,
  paymentFrequency: 'monthly',
  startDate: new Date('2026-09-01T00:00:00Z'),
  patient: PATIENT,
  payments: [],
  ...over,
})

const item = (planId: string, expectedDate: string, status = 'overdue') => ({
  planId,
  expectedDate,
  expectedAmount: 5_000,
  status,
})

/** Three plans: Kojo's (a schedule), a flexible one (none, never overdue) and an old fixed one (none, counted by days). */
const PLANS = [
  plan('plan-kojo'),
  plan('plan-flex', { amountPerInstallment: null, paymentFrequency: null, status: 'outstanding' }),
  plan('plan-old', { amountPerInstallment: 4_000 }),
]
const ITEMS = [
  item('plan-kojo', '2026-09-01'),
  item('plan-kojo', '2026-10-01'),
  item('plan-kojo', '2026-11-01'),
  item('plan-kojo', '2026-12-01', 'pending'),
]

let plans: Row[]
let items: Row[]
let reads: Read[]

function fakeDb() {
  return {
    query: { paymentPlans: { findMany: async () => plans } },
    select: (fields: Row) => ({
      from: (table: unknown) => ({
        where: async (condition: unknown) => {
          reads.push({ table, fields, condition })
          return table === paymentPlanScheduleItems ? items : plans
        },
      }),
    }),
  }
}

async function overdueAmounts(path: string) {
  const res = await app.request(path)
  expect(res.status).toBe(200)
  const body = (await res.json()) as { data: Array<{ id: string; overdueAmount: number }> }
  return Object.fromEntries(body.data.map((p) => [p.id, p.overdueAmount]))
}

const itemReads = () => reads.filter((r) => r.table === paymentPlanScheduleItems)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-24T09:30:00Z'))
  holder.db = fakeDb()
  holder.paid = new Map([['plan-kojo', 5_000]])
  plans = PLANS
  items = ITEMS
  reads = []
  vi.mocked(getCurrentUser).mockResolvedValue(USER as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('the overdue figure of each plan on the lists (Task 8.21-A, P2-172)', () => {
  it.each([
    '/api/payment-plans/overdue',
    '/api/payment-plans/overdue?status=overdue',
    '/api/payment-plans/outstanding',
  ])('GET %s states each plan’s overdue amount from its own schedule items', async (path) => {
    expect(await overdueAmounts(path)).toEqual({
      // Three installments of GHS 50 are dated before 24 November (GHS 150), GHS 50 paid: the day count said GHS 100 - 50.
      'plan-kojo': 10_000,
      // A flexible plan has no schedule: it is never overdue.
      'plan-flex': 0,
      // No schedule items (an old fixed plan): counted by days, the installment due on the start date included.
      'plan-old': 12_000,
    })
  })

  it('reads the schedule items of every plan on the list in ONE query', async () => {
    await overdueAmounts('/api/payment-plans/overdue')

    expect(itemReads()).toHaveLength(1)
    const { sql, params } = dialect.sqlToQuery(itemReads()[0].condition as never)
    expect(sql).toContain('"payment_plan_id" in ($1, $2, $3)')
    expect(params).toEqual(['plan-kojo', 'plan-flex', 'plan-old'])
    expect(Object.keys(itemReads()[0].fields).sort()).toEqual([
      'expectedAmount',
      'expectedDate',
      'planId',
      'status',
    ])
  })

  it('reads no schedule items for an empty list', async () => {
    plans = []

    expect(await overdueAmounts('/api/payment-plans/overdue')).toEqual({})
    expect(itemReads()).toHaveLength(0)
  })

  it('does not count an installment dated today, nor a waived one', async () => {
    items = [
      item('plan-kojo', '2026-11-24', 'pending'),
      item('plan-kojo', '2026-11-01', 'waived'),
      item('plan-kojo', '2026-10-01'),
    ]
    holder.paid = new Map()

    expect((await overdueAmounts('/api/payment-plans/overdue'))['plan-kojo']).toBe(5_000)
  })

  it('stops a plan with no schedule at its number of installments (a finished plan does not keep accruing)', async () => {
    // GHS 40 an installment, started 84 days ago: three would have fallen due by the day count, the plan has two.
    plans = [plan('plan-old', { amountPerInstallment: 4_000, numberOfInstallments: 2 })]
    items = []

    expect((await overdueAmounts('/api/payment-plans/overdue'))['plan-old']).toBe(8_000)
  })

  it('logs a failure of the list and still answers Failed', async () => {
    const boom = new Error('connection lost')
    holder.db = {
      query: {
        paymentPlans: {
          findMany: async () => {
            throw boom
          },
        },
      },
    }

    const res = await app.request('/api/payment-plans/overdue')

    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Failed' })
    expect(logError).toHaveBeenCalledWith(boom, { context: 'payment-plans list by status' })
  })

  it('logs a failure of the schedule read too (the read the figure added)', async () => {
    const boom = new Error('items read failed')
    holder.db = {
      query: { paymentPlans: { findMany: async () => plans } },
      select: () => ({
        from: () => ({
          where: async () => {
            throw boom
          },
        }),
      }),
    }

    const res = await app.request('/api/payment-plans/overdue')

    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Failed' })
    expect(logError).toHaveBeenCalledWith(boom, { context: 'payment-plans list by status' })
  })

  it('is the figure the payment reminder states for the same patient, to the pesewa', async () => {
    const listed = await overdueAmounts('/api/payment-plans/overdue')

    const stated = await overdueAmountForPatient(holder.db as never, 'patient-1')

    expect(stated).toBe(listed['plan-kojo'] + listed['plan-flex'] + listed['plan-old'])
    expect(stated).toBe(22_000)
    // The reminder asked for the same schedule items in ONE query as well.
    expect(itemReads()).toHaveLength(2)
    expect(reads.filter((r) => r.table === paymentPlans)).toHaveLength(1)
  })
})
