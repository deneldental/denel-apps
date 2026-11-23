/**
 * Task 8.5 (P2-35): `GET /api/reports/daily-payments?date=YYYY-MM-DD`, the day's money received for
 * the daily report and the report detail page.
 *
 *   - the TOTALS go to a caller with `reports:create` (the submitter) or `reports:read` (the detail
 *     page; the doctor role holds it and deliberately no payments access);
 *   - the ROWS (who paid what, by which method) go only to a caller with `payments:read`;
 *   - the figures come from `lib/received-payments.ts`, the one definition of money received.
 *
 * DB-free: lib/rbac, the DB and the loader are mocked, and the loader's rule is pinned by rendering
 * the SQL it is built from. The same rule against real rows is in
 * `integration/received-payments.test.ts`.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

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
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/db')>()
  return { ...actual, getDb: vi.fn(() => ({ fake: 'db' })) }
})
vi.mock('../../src/lib/received-payments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/received-payments')>()
  return { ...actual, loadDailyPayments: vi.fn() }
})

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import {
  type DailyPayments,
  loadDailyPayments,
  receivedBetween,
  receivedOn,
  refundedOn,
} from '../../src/lib/received-payments'
import { reportsApp } from '../../src/routes/reports'

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockCheckPermission = vi.mocked(checkPermission)
const mockLoad = vi.mocked(loadDailyPayments)

const reception = {
  id: 'user-reception-001',
  email: 'reception@deneldental.com',
  name: 'Reception',
  role: 'user',
  roleId: 'receptionist',
}

const ROW = {
  id: 'pay-1',
  patientName: 'Ama Mensah',
  methodLabel: 'Cash',
  amount: 10000,
  at: '2026-11-10T09:00:00.000Z',
}
const FIGURES: DailyPayments = {
  totalPayments: 70000,
  paymentCount: 5,
  refundsTotal: 3000,
  refundCount: 1,
  payments: [ROW],
  paymentsHidden: false,
}

type Permission = `${string}:${string}`
/** Sign in as a caller who holds exactly these module:action permissions. */
function holding(...held: Permission[]) {
  mockGetCurrentUser.mockResolvedValue(reception)
  mockCheckPermission.mockImplementation((async (
    _c: unknown,
    _userId: string,
    module: string,
    action: string
  ) => held.includes(`${module}:${action}`)) as never)
}

type JsonBody = { success?: boolean; error?: string; data?: Record<string, unknown> }
async function ask(query: string) {
  const app = new Hono<HonoEnv>()
  app.route('/api/reports', reportsApp)
  const res = await app.request(`/api/reports/daily-payments${query}`)
  return { status: res.status, body: (await res.json()) as JsonBody }
}

describe('GET /api/reports/daily-payments', () => {
  beforeEach(() => {
    holding('reports:create', 'payments:read')
    mockLoad.mockResolvedValue(FIGURES)
  })
  afterEach(() => vi.clearAllMocks())

  it('answers 401 without a session', async () => {
    mockGetCurrentUser.mockResolvedValue(null)

    expect((await ask('?date=2026-11-10')).status).toBe(401)
    expect(mockLoad).not.toHaveBeenCalled()
  })

  it('answers 403 without reports:create or reports:read', async () => {
    holding('payments:read', 'expenses:read')

    expect((await ask('?date=2026-11-10')).status).toBe(403)
    expect(mockLoad).not.toHaveBeenCalled()
  })

  it.each([
    ['no date', ''],
    ['an empty date', '?date='],
    ['a word', '?date=tomorrow'],
    ['a month that is not one', '?date=2026-13-45'],
    ['a day without its zeros', '?date=2026-2-3'],
    ['a date with a time', '?date=2026-11-10T09:00:00Z'],
    // Impossible days read like real ones (V8 rolls 31 February over to March), and the database
    // refuses them: a 400 here, not a logged 500 there.
    ['31 February', '?date=2026-02-31'],
    ['31 April', '?date=2026-04-31'],
    ['29 February of a year that has none', '?date=2025-02-29'],
  ])('answers 400 for %s', async (_what, query) => {
    const { status, body } = await ask(query)

    expect(status).toBe(400)
    expect(body.error).toMatch(/YYYY-MM-DD/)
    expect(mockLoad).not.toHaveBeenCalled()
  })

  it('answers a leap day of a leap year', async () => {
    const { status } = await ask('?date=2024-02-29')

    expect(status).toBe(200)
    expect(mockLoad).toHaveBeenCalledWith(expect.anything(), '2024-02-29', { withRows: true })
  })

  it('answers the day’s figures, with the rows', async () => {
    const { status, body } = await ask('?date=2026-11-10')

    expect(status).toBe(200)
    expect(body.success).toBe(true)
    expect(Object.keys(body.data ?? {}).sort()).toEqual([
      'paymentCount',
      'payments',
      'paymentsHidden',
      'refundCount',
      'refundsTotal',
      'totalPayments',
    ])
    expect(body.data).toEqual(FIGURES)
    expect(mockLoad).toHaveBeenCalledWith(expect.anything(), '2026-11-10', { withRows: true })
  })

  it('without payments:read it returns totals and no rows (paymentsHidden)', async () => {
    holding('reports:create')
    mockLoad.mockResolvedValue({ ...FIGURES, payments: [], paymentsHidden: true })

    const { status, body } = await ask('?date=2026-11-10')

    expect(status).toBe(200)
    expect(body.data).toMatchObject({
      totalPayments: 70000,
      paymentCount: 5,
      refundsTotal: 3000,
      refundCount: 1,
      payments: [],
      paymentsHidden: true,
    })
    // The loader is told not to read the rows at all.
    expect(mockLoad).toHaveBeenCalledWith(expect.anything(), '2026-11-10', { withRows: false })
  })

  it('does not let a loader that returned the rows hand them to a caller without payments:read', async () => {
    holding('reports:create')
    mockLoad.mockResolvedValue(FIGURES)

    const { body } = await ask('?date=2026-11-10')

    expect(body.data).toMatchObject({ totalPayments: 70000, payments: [], paymentsHidden: true })
    expect(JSON.stringify(body)).not.toContain('Ama Mensah')
  })

  it('a caller with reports:read and no payments access gets totals without rows', async () => {
    holding('reports:read')
    mockLoad.mockResolvedValue({ ...FIGURES, payments: [], paymentsHidden: true })

    const { status, body } = await ask('?date=2026-11-10')

    expect(status).toBe(200)
    expect(body.data).toMatchObject({ totalPayments: 70000, payments: [], paymentsHidden: true })
    expect(JSON.stringify(body)).not.toContain('Ama Mensah')
  })

  it('answers a sentence, never the database’s text, when the figures cannot be worked out', async () => {
    mockLoad.mockRejectedValue(new Error('relation "payments" does not exist'))

    const { status, body } = await ask('?date=2026-11-10')

    expect(status).toBe(500)
    expect(body.error).toBe('Failed to compute the payments for this date')
  })
})

// The rule is written once, in SQL. These pin what it asks for, so that it is held even where no
// database is there to run it (the real rows are in integration/received-payments.test.ts).
describe('the rule the figures come from', () => {
  const dialect = new PgDialect()
  const rendered = (query: Parameters<PgDialect['sqlToQuery']>[0]) => dialect.sqlToQuery(query)

  it('refundsTotal counts only posted outgoing patient payments, on the payment day', () => {
    const { sql, params } = rendered(refundedOn('2026-11-10', '2026-11-10'))

    expect(sql).toContain('"payments"."direction" = $1')
    expect(sql).toContain('"payments"."status" = $2')
    expect(sql).toContain('"payments"."party_type" = $3')
    expect(sql).toContain('COALESCE("payments"."payment_date"')
    expect(params).toEqual(['outgoing', 'posted', 'patient', '2026-11-10', '2026-11-10'])
  })

  it('money received is posted incoming payments not paid from credit, on the payment day', () => {
    const { sql, params } = rendered(receivedOn('2026-11-10', '2026-11-12'))

    expect(sql).toContain('"payments"."direction" = $1')
    expect(sql).toContain('"payments"."status" = $2')
    expect(sql).toContain('"payments"."method" <> $3')
    expect(sql).toContain('COALESCE("payments"."payment_date"')
    expect(params).toEqual(['incoming', 'posted', 'wallet', '2026-11-10', '2026-11-12'])
  })

  // The analytics pages state a window as instants, `createdAt >= from AND createdAt < to`. It is read
  // as the days from the first instant's day through the day of the last instant, on the one rule.
  // Dates are built from local parts so that the answer does not depend on the machine's zone.
  describe('a window of instants that stops before its end', () => {
    it('a whole month is its first day through its last', () => {
      const { sql, params } = rendered(receivedBetween(new Date(2098, 6, 1), new Date(2098, 7, 1)))

      expect(sql).toContain('"payments"."method" <> $3')
      expect(sql).toContain('COALESCE("payments"."payment_date"')
      expect(params).toEqual(['incoming', 'posted', 'wallet', '2098-07-01', '2098-07-31'])
    })

    it('yesterday (from midnight to the next midnight) is that one day', () => {
      const { params } = rendered(receivedBetween(new Date(2098, 6, 21), new Date(2098, 6, 22)))

      expect(params.slice(-2)).toEqual(['2098-07-21', '2098-07-21'])
    })

    it('a window that stops part-way through a day counts that day', () => {
      const { params } = rendered(
        receivedBetween(new Date(2098, 6, 1), new Date(2098, 6, 22, 12, 30))
      )

      expect(params.slice(-2)).toEqual(['2098-07-01', '2098-07-22'])
    })

    it('a window that ends at midnight on the 1st ends on the last day of the month before, whatever its length', () => {
      const { params } = rendered(receivedBetween(new Date(2098, 1, 1), new Date(2098, 2, 1)))

      // February 2098 has 28 days.
      expect(params.slice(-2)).toEqual(['2098-02-01', '2098-02-28'])
    })
  })
})
