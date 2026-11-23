/**
 * Task 8.5 (P2-35) — "money received" is ONE definition, `lib/received-payments.ts`: a payment that is
 * INCOMING, POSTED, not paid from the patient's own credit (`method = 'wallet'`) and counted on its
 * PAYMENT DAY (a back-dated `payment_date`, else the creation day).
 *
 * It used to be counted seven ways (the daily report summed every row of the browser's day, the digest
 * every incoming row of any status, the dashboards every posted row of any direction or method), so a
 * wallet payment, a refund or a reversed payment was "received" on some screens and not on others.
 *
 * Every test runs in a `withRollback` sandbox against the local database, on a far-future day nobody
 * has data for, and the routes are handed the sandbox (the `getDb` stand-in below), so nothing is
 * committed and nothing is left behind.
 *
 * The readers it drives through their real routes: the daily report's figures, the period report, the
 * dashboards (admin and receptionist), Financial Records, the quarterly analytics, and, since the
 * task's review, the Executive Overview, the insurance payer mix and the store page's monthly revenue.
 * The Executive Overview's "now" figures (today, yesterday, month to date, the same days of last
 * month) are read with the clock set to a far-future day (only `Date` is faked, the database is real).
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/received-payments.test.ts
 */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'

// The routes call `getDb(...)` themselves. While a test is inside its sandbox, hand them the sandbox's
// transaction, so they see the rows the test inserted and everything is rolled back at the end.
const sandbox = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../src/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/db')>()
  return { ...actual, getDb: (url: string) => (sandbox.db as DB | null) ?? actual.getDb(url) }
})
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

import { and, eq, inArray } from 'drizzle-orm'
import { expenses, paymentMethods, payments } from '../../src/db/schema'
import { cache } from '../../src/lib/cache'
import { loadPaymentMethodLabels, paymentMethodLabel } from '../../src/lib/channel-accounts'
import { buildModuleSummaries } from '../../src/lib/digest'
import { buildPeriodSummary } from '../../src/lib/period-report-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import {
  type DailyPayments,
  dayKey,
  isMoneyIn,
  loadDailyPayments,
  paymentMoment,
  receivedOn,
  refundedOn,
} from '../../src/lib/received-payments'
import type { HonoEnv } from '../../src/lib/types'
import { analyticsApp } from '../../src/routes/analytics'
import analyticsInsuranceApp from '../../src/routes/analytics-insurance'
import analyticsStoreApp from '../../src/routes/analytics-store'
import { dashboardApp } from '../../src/routes/dashboard'
import { financialsApp } from '../../src/routes/financials'
import { reportsApp } from '../../src/routes/reports'
import { anyUserId, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

interface Transaction {
  id: string
  type: string
  date: string
  amount: number
}

/** What the tests read of `GET /api/analytics/executive-overview`. */
interface Overview {
  tiles: {
    todayRevenue: { value: number; deltaPct: number | null }
    mtdCashPosition: { value: number; deltaPct: number | null }
  }
  revenueTrend: Array<{
    day: string
    cash: number
    card: number
    momo: number
    insurance: number
    transfer: number
    other: number
    total: number
  }>
}

/** What the tests read of `GET /api/analytics/insurance`. */
interface InsuranceAnalytics {
  tiles: { insuranceSharePct: number; insuranceAmount: number; oopAmount: number }
  methodMix: Array<{ method: string; amount: number; count: number; sharePct: number }>
  monthlyMix: Array<{ month: string; insurance: number; oop: number; insurancePct: number }>
}

/** What the tests read of `GET /api/analytics/store/expenses`. */
interface StoreExpenses {
  tiles: { totalExpense: number; totalRevenue: number; expenseToRevenuePct: number }
  monthly: Array<{ month: string; expense: number; revenue: number; ratio: number }>
}

/** The day of the fixtures: far in the future, so no real payment is on it. */
const DAY = '2098-07-21'

interface Seed {
  key: string
  amount: number
  method: string
  createdAt: string
  status?: string
  direction?: string
  partyType?: string
  paymentDate?: string
  /** A supplier payment belongs to no patient. */
  noPatient?: boolean
}

// Slugs of their own, so the labels and the totals do not depend on what the clinic set up.
const ROWS: Seed[] = [
  // Counted on DAY:
  { key: 'cash', amount: 10000, method: 'it_cash', createdAt: `${DAY}T09:00:00.000Z` },
  { key: 'momo', amount: 8000, method: 'it_momo', createdAt: `${DAY}T10:00:00.000Z` },
  { key: 'cardLate', amount: 900, method: 'it_card', createdAt: `${DAY}T23:59:59.999Z` },
  // Created the next morning, dated to DAY by the cashier: it counts on DAY, not on the 22nd.
  {
    key: 'backDatedIn',
    amount: 5000,
    method: 'it_cash',
    createdAt: '2098-07-22T08:00:00.000Z',
    paymentDate: DAY,
  },
  // Not money received:
  {
    key: 'reversed',
    amount: 6000,
    method: 'it_momo',
    createdAt: `${DAY}T11:00:00.000Z`,
    status: 'reversed',
  },
  { key: 'wallet', amount: 4000, method: 'wallet', createdAt: `${DAY}T12:00:00.000Z` },
  {
    key: 'draft',
    amount: 2000,
    method: 'it_cash',
    createdAt: `${DAY}T13:00:00.000Z`,
    status: 'draft',
  },
  {
    key: 'supplier',
    amount: 7000,
    method: 'it_cash',
    createdAt: `${DAY}T15:00:00.000Z`,
    direction: 'outgoing',
    partyType: 'supplier',
    noPatient: true,
  },
  // A deposit refunded to a patient: paid out of the till, so it lowers the till (not "received").
  {
    key: 'refund',
    amount: 3000,
    method: 'it_cash',
    createdAt: `${DAY}T14:00:00.000Z`,
    direction: 'outgoing',
    partyType: 'patient',
    paymentDate: DAY,
  },
  {
    key: 'refundReversed',
    amount: 2500,
    method: 'it_cash',
    createdAt: `${DAY}T17:00:00.000Z`,
    direction: 'outgoing',
    partyType: 'patient',
    status: 'reversed',
  },
  // Created on DAY but dated to the day before: it counts on the 20th.
  {
    key: 'backDatedAway',
    amount: 1500,
    method: 'it_cash',
    createdAt: `${DAY}T16:00:00.000Z`,
    paymentDate: '2098-07-20',
  },
  // The first instant of the next day.
  { key: 'nextDay', amount: 1100, method: 'it_cash', createdAt: '2098-07-22T00:00:00.000Z' },
  // Created in the first minutes of October, dated to the last day of September: the third quarter's.
  {
    key: 'quarterEdge',
    amount: 700,
    method: 'it_cash',
    createdAt: '2098-10-01T00:05:00.000Z',
    paymentDate: '2098-09-30',
  },
]

/** What `DAY` should show: cash 10000 + momo 8000 + card 900 + back-dated-in 5000. */
const RECEIVED_ON_DAY = ['cash', 'momo', 'cardLate', 'backDatedIn']
const RECEIVED_TOTAL = 23900

async function seedMoneyDay(tx: DB) {
  const patientName = `IT Received ${randomUUID().slice(0, 8)}`
  const patientId = await makePatient(tx, patientName)
  const ids: Record<string, string> = {}
  for (const row of ROWS) {
    const [p] = await tx
      .insert(payments)
      .values({
        patientId: row.noPatient ? null : patientId,
        amount: row.amount,
        method: row.method,
        status: row.status ?? 'posted',
        direction: row.direction ?? 'incoming',
        partyType: row.partyType ?? 'patient',
        paymentDate: row.paymentDate ?? null,
        allocatedAmount: 0,
        unallocatedAmount: row.amount,
        createdAt: new Date(row.createdAt),
      })
      .returning({ id: payments.id })
    ids[row.key] = p.id
  }
  return { patientId, patientName, ids }
}

/** The fixtures' ids that `where` selects. */
async function idsWhere(tx: DB, where: ReturnType<typeof receivedOn>, ids: Record<string, string>) {
  const rows = await tx
    .select({ id: payments.id })
    .from(payments)
    .where(and(where, inArray(payments.id, Object.values(ids))))
  const found = new Set(rows.map((r) => r.id))
  return Object.entries(ids)
    .filter(([, id]) => found.has(id))
    .map(([key]) => key)
    .sort()
}

/** Run `fn` in a sandbox that the routes' `getDb` also sees. */
async function inSandbox<T>(fn: (tx: DB, userId: string) => Promise<T>): Promise<T> {
  return withRollback(async (tx) => {
    sandbox.db = tx
    try {
      return await fn(tx, await anyUserId(tx))
    } finally {
      sandbox.db = null
    }
  })
}

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/reports', reportsApp)
  app.route('/api/dashboard', dashboardApp)
  app.route('/api/financials', financialsApp)
  app.route('/api/analytics', analyticsApp)
  // `app.ts` mounts these two on the analytics router; here they are mounted beside it.
  app.route('/api/analytics', analyticsInsuranceApp)
  app.route('/api/analytics', analyticsStoreApp)
  return app
}

async function get<T>(path: string) {
  const res = await makeApp().request(path, { headers: { Origin: 'http://localhost:5173' } })
  return { status: res.status, body: (await res.json()) as { data: T } }
}

function signInAs(
  userId: string,
  permissions: (module: string, action: string) => boolean = () => true
) {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: userId,
    email: 'admin@deneldental.com',
    name: 'Admin',
    role: 'admin',
    roleId: 'admin',
  } as never)
  vi.mocked(checkPermission).mockImplementation((async (
    _c: unknown,
    _userId: string,
    module: string,
    action: string
  ) => permissions(module, action)) as never)
}

/** The admin's Total Revenue and the receptionist's Today's Payments, read through the real routes. */
async function dashboardFigures() {
  // The stats are memoised for 30 s; a test reads them before and after it writes.
  cache.delete('dashboard:stats:admin:day')
  cache.delete('dashboard:stats:receptionist:day')
  const admin = await get<{ totalRevenue: number }>('/api/dashboard/stats?period=day')
  const reception = await get<{ todayPayments: number }>(
    '/api/dashboard/receptionist/stats?period=day'
  )
  expect(admin.status).toBe(200)
  expect(reception.status).toBe(200)
  return {
    totalRevenue: admin.body.data.totalRevenue,
    todayPayments: reception.body.data.todayPayments,
  }
}

/**
 * Five payments dated TODAY. Only the 100.00 in cash is money received: the rest is paid from credit
 * (wallet), money going out (a refund), undone (reversed) or not yet posted (draft).
 */
async function seedPaymentsDatedToday(tx: DB) {
  const patientId = await makePatient(tx, `IT Received ${randomUUID().slice(0, 8)}`)
  const base = { patientId, paymentDate: dayKey(new Date()), allocatedAmount: 0 }
  await tx.insert(payments).values([
    { ...base, amount: 10000, method: 'it_cash', status: 'posted', unallocatedAmount: 10000 },
    { ...base, amount: 4000, method: 'wallet', status: 'posted', unallocatedAmount: 4000 },
    {
      ...base,
      amount: 3000,
      method: 'it_cash',
      status: 'posted',
      direction: 'outgoing',
      unallocatedAmount: 3000,
    },
    { ...base, amount: 6000, method: 'it_cash', status: 'reversed', unallocatedAmount: 6000 },
    { ...base, amount: 2000, method: 'it_cash', status: 'draft', unallocatedAmount: 2000 },
  ])
}

/**
 * The Executive Overview as it reads when the clock says `now`. Its tiles are point-in-time by design
 * (today, yesterday, month to date, the same days of last month), so a far-future day is reached by
 * setting the clock; only `Date` is faked, and the database is the real one.
 */
async function overviewAt(now: string, query = '') {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(now))
  try {
    return await get<Overview>(`/api/analytics/executive-overview${query}`)
  } finally {
    vi.useRealTimers()
  }
}

/** A window of whole months of 2098, the way the analytics pages are asked for one. */
const monthsOf2098 = (fromMonth: string, toMonthExclusive: string) =>
  `?granularity=monthly&from=2098-${fromMonth}-01T00:00:00.000Z&to=2098-${toMonthExclusive}-01T00:00:00.000Z`

describe.skipIf(noDb)('Task 8.5 — money received is one definition', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => {
    sandbox.db = null
    vi.useRealTimers()
  })

  describe('receivedOn', () => {
    it('counts only posted incoming non-wallet payments, the back-dated row on its payment_date', async () => {
      await inSandbox(async (tx) => {
        const { ids } = await seedMoneyDay(tx)

        expect(await idsWhere(tx, receivedOn(DAY, DAY), ids)).toEqual([...RECEIVED_ON_DAY].sort())
        // The row created on DAY but dated the 20th counts on the 20th, and on no other day.
        expect(await idsWhere(tx, receivedOn('2098-07-20', '2098-07-20'), ids)).toEqual([
          'backDatedAway',
        ])
        // The first instant of the 22nd is the 22nd's; the row dated DAY is not.
        expect(await idsWhere(tx, receivedOn('2098-07-22', '2098-07-22'), ids)).toEqual(['nextDay'])
        // A window counts each row once, on its own day.
        expect(await idsWhere(tx, receivedOn('2098-07-20', '2098-07-22'), ids)).toEqual(
          [...RECEIVED_ON_DAY, 'backDatedAway', 'nextDay'].sort()
        )
      })
    })

    it('leaves out a wallet payment, a draft, a reversed payment and money going out', async () => {
      await inSandbox(async (tx) => {
        const { ids } = await seedMoneyDay(tx)

        const counted = await idsWhere(tx, receivedOn('2098-07-20', '2098-07-22'), ids)

        for (const key of ['wallet', 'draft', 'reversed', 'supplier', 'refund', 'refundReversed']) {
          expect(counted, key).not.toContain(key)
        }
      })
    })

    it('isMoneyIn is the same rule for a row in hand: incoming and not wallet', async () => {
      await inSandbox(async (tx) => {
        const { ids } = await seedMoneyDay(tx)
        const posted = await tx
          .select({ id: payments.id, direction: payments.direction, method: payments.method })
          .from(payments)
          .where(and(inArray(payments.id, Object.values(ids)), eq(payments.status, 'posted')))
        const counted = new Set(
          (await idsWhere(tx, receivedOn('2098-07-20', '2098-10-01'), ids)).map((key) => ids[key])
        )

        // For every POSTED fixture, "money in" is exactly "counted on some day of the window", except
        // that `isMoneyIn` does not know the day (a back-dated row is in the window all the same).
        for (const p of posted) expect(isMoneyIn(p), p.id).toBe(counted.has(p.id))
        expect(isMoneyIn({ direction: 'incoming', method: 'cash' })).toBe(true)
        expect(isMoneyIn({ direction: 'incoming', method: 'wallet' })).toBe(false)
        expect(isMoneyIn({ direction: 'outgoing', method: 'cash' })).toBe(false)
      })
    })
  })

  describe('refundedOn', () => {
    it('is the posted outgoing payments to a patient: not a supplier, not a reversed refund', async () => {
      await inSandbox(async (tx) => {
        const { ids } = await seedMoneyDay(tx)

        expect(await idsWhere(tx, refundedOn(DAY, DAY), ids)).toEqual(['refund'])
      })
    })
  })

  describe('the day the readers agree on', () => {
    it('the digest block equals it', async () => {
      await inSandbox(async (tx) => {
        await seedMoneyDay(tx)

        const blocks = await buildModuleSummaries(tx, new Date(`${DAY}T10:00:00.000Z`))
        const block = blocks.find((b) => b.module === 'payments')
        const metric = (label: string) => block?.metrics.find((m) => m.label === label)?.value

        expect(metric('Count')).toBe(RECEIVED_ON_DAY.length)
        expect(metric('Total')).toBe('GHS 239.00')
        // The reversal stays its own block, on the day it was undone.
        expect(blocks.find((b) => b.module === 'payment-reversals')).toBeUndefined()
      })
    })

    it('loadDailyPayments gives the same count and total, with the refunds apart', async () => {
      await inSandbox(async (tx) => {
        const { ids } = await seedMoneyDay(tx)

        const withRows = await loadDailyPayments(tx, DAY, { withRows: true })
        const totalsOnly = await loadDailyPayments(tx, DAY, { withRows: false })

        expect(withRows).toMatchObject({
          totalPayments: RECEIVED_TOTAL,
          paymentCount: 4,
          refundsTotal: 3000,
          refundCount: 1,
          paymentsHidden: false,
        })
        expect(withRows.payments.map((p) => p.id)).toEqual(
          ['cash', 'momo', 'cardLate', 'backDatedIn'].map((key) => ids[key])
        )
        expect(withRows.payments.reduce((sum, p) => sum + p.amount, 0)).toBe(RECEIVED_TOTAL)
        // The caller who may not see the rows gets the same figures and no rows.
        expect(totalsOnly).toEqual({ ...withRows, payments: [], paymentsHidden: true })
      })
    })

    it('GET /api/reports/daily-payments is that, with the rows only for payments:read', async () => {
      await inSandbox(async (tx, userId) => {
        const { ids, patientName } = await seedMoneyDay(tx)
        await tx
          .insert(paymentMethods)
          .values({ name: 'it_momo', displayName: 'IT Mobile Money' })
          .onConflictDoNothing()

        signInAs(userId)
        const full = await get<DailyPayments>(`/api/reports/daily-payments?date=${DAY}`)

        expect(full.status).toBe(200)
        expect(full.body.data).toMatchObject({
          totalPayments: RECEIVED_TOTAL,
          paymentCount: 4,
          refundsTotal: 3000,
          refundCount: 1,
          paymentsHidden: false,
        })
        expect(full.body.data.payments[0]).toEqual({
          id: ids.cash,
          patientName,
          methodLabel: 'It Cash',
          amount: 10000,
          at: `${DAY}T09:00:00.000Z`,
        })
        // A method with a name set up in Settings shows that name; one without shows its slug in words.
        expect(full.body.data.payments[1].methodLabel).toBe('IT Mobile Money')

        signInAs(userId, (module, action) => !(module === 'payments' && action === 'read'))
        const totalsOnly = await get<DailyPayments>(`/api/reports/daily-payments?date=${DAY}`)

        expect(totalsOnly.status).toBe(200)
        expect(totalsOnly.body.data).toMatchObject({
          totalPayments: RECEIVED_TOTAL,
          paymentCount: 4,
          refundsTotal: 3000,
          paymentsHidden: true,
          payments: [],
        })
      })
    })

    describe('the dashboard revenue, the period report and financials exclude a wallet-method payment', () => {
      it('the period report counts it: no wallet payment, the back-dated row on its day', async () => {
        await inSandbox(async (tx) => {
          await seedMoneyDay(tx)

          const summary = await buildPeriodSummary(tx, DAY, DAY)

          const byMethod = Object.fromEntries(
            summary.finance.paymentsByMethod.map((m) => [m.method, m.amount])
          )
          expect(byMethod).toEqual({ it_cash: 15000, it_momo: 8000, it_card: 900 })
          expect(summary.finance.paymentsByDay).toEqual([{ date: DAY, amount: RECEIVED_TOTAL }])
        })
      })

      it('Financial Records, by day and by month, count the same payments, each on its payment day', async () => {
        await inSandbox(async (tx, userId) => {
          signInAs(userId)
          const { ids } = await seedMoneyDay(tx)

          // Financial Records, the day: the same four payments, the back-dated one at its payment day.
          const daily = await get<{ transactions: Array<Transaction> }>(
            `/api/financials/daily?date=${DAY}&pageSize=50`
          )
          expect(daily.status).toBe(200)
          const income = daily.body.data.transactions.filter((t) => t.type === 'income')
          expect(income.map((t) => t.id).sort()).toEqual(
            RECEIVED_ON_DAY.map((key) => ids[key]).sort()
          )
          expect(income.reduce((sum, t) => sum + t.amount, 0)).toBe(RECEIVED_TOTAL)
          expect(income.find((t) => t.id === ids.backDatedIn)?.date).toBe(`${DAY}T08:00:00.000Z`)

          // Financial Records, the month: every posted incoming non-wallet payment of July, each on its day.
          const month = await get<{
            totalIncome: number
            transactionCount: number
            records: Array<{ date: string; income: number }>
          }>(`/api/financials/records?view=month&date=${DAY}`)
          expect(month.status).toBe(200)
          expect(month.body.data.totalIncome).toBe(RECEIVED_TOTAL + 1500 + 1100)
          expect(month.body.data.transactionCount).toBe(6)
          const byDay = Object.fromEntries(
            month.body.data.records
              .filter((r) => r.income > 0)
              .map((r) => [r.date.slice(0, 10), r.income])
          )
          expect(byDay).toEqual({ '2098-07-20': 1500, [DAY]: RECEIVED_TOTAL, '2098-07-22': 1100 })
        })
      })

      it('the admin dashboard’s Total Revenue leaves out a wallet-method payment, a refund, a reversed and a draft one', async () => {
        await inSandbox(async (tx, userId) => {
          signInAs(userId)

          const before = await dashboardFigures()
          await seedPaymentsDatedToday(tx)
          const after = await dashboardFigures()

          // Only the 10000 cash payment is money received today.
          expect(after.totalRevenue - before.totalRevenue).toBe(10000)
        })
      })

      // The Executive Overview is the admin's landing page: its revenue tiles and its trend are read
      // here the way the dashboard's Total Revenue is. They used to count every posted row (a
      // wallet-method payment a second time, a deposit refund as revenue), by the day it was created.
      it('the Executive Overview’s today, yesterday and month-to-date figures count only money received, on the payment day', async () => {
        await inSandbox(async (tx, userId) => {
          signInAs(userId)
          const { patientId } = await seedMoneyDay(tx)
          // August: 127.00 in cash on the 5th, to give the month-to-date figure something to compare with.
          await tx.insert(payments).values({
            patientId,
            amount: 12700,
            method: 'it_cash',
            status: 'posted',
            allocatedAmount: 0,
            unallocatedAmount: 12700,
            createdAt: new Date('2098-08-05T09:00:00.000Z'),
          })

          // The clock says 22 July, noon. Today = the 22nd: only the 11.00 whose payment day it is (the
          // 50.00 created that morning was dated the 21st). Yesterday = the 21st: GHS 239.00. Month to
          // date = 1-22 July: 239.00 + the 20th's 15.00 + the 22nd's 11.00.
          const july = await overviewAt('2098-07-22T12:00:00.000Z')
          expect(july.status).toBe(200)
          expect(july.body.data.tiles.todayRevenue.value).toBe(1100)
          // (1100 - 23900) / 23900, to one decimal.
          expect(july.body.data.tiles.todayRevenue.deltaPct).toBe(-95.4)
          expect(july.body.data.tiles.mtdCashPosition.value).toBe(RECEIVED_TOTAL + 1500 + 1100)
          expect(july.body.data.tiles.mtdCashPosition.deltaPct).toBeNull()

          // The clock says 21 August. Month to date = 127.00. The same days of July (the 1st to the
          // 21st, by payment day) = 239.00 + the 20th's 15.00 = 254.00; the 22nd's 11.00 is past the
          // 21st. So the figure is half of last month's: -50.0.
          const august = await overviewAt('2098-08-21T12:00:00.000Z')
          expect(august.status).toBe(200)
          expect(august.body.data.tiles.mtdCashPosition.value).toBe(12700)
          expect(august.body.data.tiles.mtdCashPosition.deltaPct).toBe(-50)
          expect(august.body.data.tiles.todayRevenue.value).toBe(0)
          expect(august.body.data.tiles.todayRevenue.deltaPct).toBeNull()
        })
      })

      it('the Executive Overview’s revenue trend files each payment on its payment day, by method, without a refund or a wallet-method payment', async () => {
        await inSandbox(async (tx, userId) => {
          signInAs(userId)
          await seedMoneyDay(tx)

          const overview = await get<Overview>(
            `/api/analytics/executive-overview${monthsOf2098('07', '08')}`
          )

          expect(overview.status).toBe(200)
          const days = Object.fromEntries(
            overview.body.data.revenueTrend.filter((d) => d.total > 0).map((d) => [d.day, d])
          )
          // The 20th: the payment created on the 21st and dated the 20th. The 21st: cash, mobile money
          // and card, and the 50.00 created the next morning and dated the 21st; no wallet payment (it
          // would be "other"), no supplier payment, no refund. The 22nd: its own 11.00 only.
          expect(Object.keys(days)).toEqual(['2098-07-20', DAY, '2098-07-22'])
          expect(days['2098-07-20']).toMatchObject({ cash: 1500, total: 1500 })
          expect(days[DAY]).toMatchObject({
            cash: 15000,
            momo: 8000,
            card: 900,
            other: 0,
            total: RECEIVED_TOTAL,
          })
          expect(days['2098-07-22']).toMatchObject({ cash: 1100, total: 1100 })
        })
      })
    })

    describe("the receptionist's Today's Payments and the monthly revenue exclude a refund and a wallet-method payment", () => {
      it('the receptionist’s Today’s Payments leaves out a refund, a wallet-method, a reversed and a draft payment', async () => {
        await inSandbox(async (tx, userId) => {
          signInAs(userId)

          const before = await dashboardFigures()
          await seedPaymentsDatedToday(tx)
          const after = await dashboardFigures()

          // Only the 10000 cash payment is money received today.
          expect(after.todayPayments - before.todayPayments).toBe(10000)
        })
      })

      it('the quarterly breakdown’s monthly revenue and the methods under it count only money received, each on its payment month', async () => {
        await inSandbox(async (tx, userId) => {
          signInAs(userId)
          await seedMoneyDay(tx)

          const quarterly = await get<{
            Q3: {
              revenue: { total: number }
              paymentMethods: Array<{ method: string; amount: number }>
            }
            Q4: { revenue: { total: number } }
          }>('/api/analytics?year=2098')

          expect(quarterly.status).toBe(200)
          const q3 = quarterly.body.data.Q3
          // July: DAY's four, the 20th's 1500 and the 22nd's 1100; September: the 700 created in October
          // but dated the 30th (it is the third quarter's, and the fourth has nothing).
          expect(q3.revenue.total).toBe(RECEIVED_TOTAL + 1500 + 1100 + 700)
          expect(quarterly.body.data.Q4.revenue.total).toBe(0)
          const methods = q3.paymentMethods
          expect(methods.map((m) => m.method).sort()).toEqual(['it_card', 'it_cash', 'it_momo'])
          expect(methods.reduce((sum, m) => sum + m.amount, 0)).toBe(q3.revenue.total)
        })
      })

      it('the insurance payer mix and its monthly trend count only money received, each on its payment month', async () => {
        await inSandbox(async (tx, userId) => {
          signInAs(userId)
          const { patientId } = await seedMoneyDay(tx)
          // The insurer's 60.00 on the 21st: a method of its own, counted as received.
          await tx.insert(payments).values({
            patientId,
            amount: 6000,
            method: 'insurance',
            status: 'posted',
            paymentDate: DAY,
            allocatedAmount: 0,
            unallocatedAmount: 6000,
            createdAt: new Date(`${DAY}T09:30:00.000Z`),
          })

          const july = await get<InsuranceAnalytics>(
            `/api/analytics/insurance${monthsOf2098('07', '08')}`
          )

          expect(july.status).toBe(200)
          // July by payment day: 176.00 in cash (four payments), 80.00 mobile money, 9.00 card, 60.00
          // insurance. No wallet payment, no supplier payment, no refund, nothing reversed or draft.
          const mix = Object.fromEntries(
            july.body.data.methodMix.map((m) => [m.method, [m.amount, m.count]])
          )
          expect(mix).toEqual({
            it_cash: [17600, 4],
            it_momo: [8000, 1],
            it_card: [900, 1],
            insurance: [6000, 1],
          })
          expect(july.body.data.tiles).toMatchObject({
            insuranceAmount: 6000,
            oopAmount: 26500,
            insuranceSharePct: 18.5,
          })
          expect(july.body.data.monthlyMix).toEqual([
            { month: '2098-07', insurance: 6000, oop: 26500, insurancePct: 18.5 },
          ])

          // September and October: the 7.00 created on 1 October and dated 30 September is September's.
          const autumn = await get<InsuranceAnalytics>(
            `/api/analytics/insurance${monthsOf2098('09', '11')}`
          )
          expect(autumn.body.data.monthlyMix).toEqual([
            { month: '2098-09', insurance: 0, oop: 700, insurancePct: 0 },
          ])
          expect(autumn.body.data.methodMix).toEqual([
            { method: 'it_cash', amount: 700, count: 1, sharePct: 100 },
          ])
        })
      })

      it('the store page’s monthly revenue, behind the expense ratio, counts only money received, each on its payment month', async () => {
        await inSandbox(async (tx, userId) => {
          signInAs(userId)
          await seedMoneyDay(tx)
          // 26.50 spent in July: a tenth of what was received.
          await tx.insert(expenses).values({
            category: 'it_store_ratio',
            amount: 2650,
            date: new Date(`${DAY}T10:00:00.000Z`),
            status: 'paid',
          })

          const july = await get<StoreExpenses>(
            `/api/analytics/store/expenses${monthsOf2098('07', '08')}`
          )

          expect(july.status).toBe(200)
          expect(july.body.data.monthly).toEqual([
            { month: '2098-07', expense: 2650, revenue: 26500, ratio: 10 },
          ])
          expect(july.body.data.tiles).toMatchObject({
            totalExpense: 2650,
            totalRevenue: 26500,
            expenseToRevenuePct: 10,
          })

          // The 7.00 created on 1 October and dated 30 September is September's revenue.
          const autumn = await get<StoreExpenses>(
            `/api/analytics/store/expenses${monthsOf2098('09', '11')}`
          )
          expect(autumn.body.data.monthly).toEqual([
            { month: '2098-09', expense: 0, revenue: 700, ratio: 0 },
          ])
        })
      })
    })
  })

  describe('the words for a payment method', () => {
    it('are the lookup’s display name, else the slug in title case', async () => {
      await inSandbox(async (tx) => {
        await tx.insert(paymentMethods).values([
          { name: 'it_card_pos', displayName: 'IT Card / POS' },
          { name: 'it_bank_draft', displayName: null },
        ])

        const labels = await loadPaymentMethodLabels(tx)

        expect(paymentMethodLabel(labels, 'it_card_pos')).toBe('IT Card / POS')
        expect(paymentMethodLabel(labels, 'it_bank_draft')).toBe('It Bank Draft')
        // No row at all: still words, never the slug.
        expect(paymentMethodLabel(labels, 'it_gone_method')).toBe('It Gone Method')
      })
    })
  })

  describe('the moment a payment counts at', () => {
    it('is when it was recorded, unless it was dated to another day', () => {
      const createdAt = new Date('2098-07-22T08:15:30.250Z')

      expect(paymentMoment({ createdAt, paymentDate: null })).toBe(createdAt)
      expect(paymentMoment({ createdAt, paymentDate: '2098-07-22' }).toISOString()).toBe(
        createdAt.toISOString()
      )
      expect(paymentMoment({ createdAt, paymentDate: DAY }).toISOString()).toBe(
        `${DAY}T08:15:30.250Z`
      )
    })
  })
})
