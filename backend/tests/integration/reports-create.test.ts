/**
 * Task 8.5 (P2-35) — `POST /api/reports`, the daily report, with the payload the portal's form really
 * sends.
 *
 * Until now the route could not accept it at all: `balances` is a LIST of what the cashier counted per
 * payment method, the route's schema wanted a record (`unit/reports-create-schema.test.ts` pins the
 * schema). Past that, the route stored the payments total the BROWSER sent (a forged figure, or one
 * the browser added up wrongly from the first 100 payments) and never checked the counted balances.
 * Now the payments total is the books' figure (`lib/received-payments.ts`), and the balances must add
 * up to what should be in the till: payments received, less refunds paid out of it, less what was
 * spent that day. If a payment was recorded while the form was open, the report is refused (409)
 * before anything is written.
 *
 * Each test runs in a `withRollback` sandbox on a far-future day, and the route is handed the sandbox
 * (the `getDb` stand-in below): nothing is committed and no report is left behind.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/reports-create.test.ts
 */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'

// The route calls `getDb(...)` itself: while a test is inside its sandbox, hand it the transaction.
const sandbox = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../src/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/db')>()
  return { ...actual, getDb: (url: string) => (sandbox.db as DB | null) ?? actual.getDb(url) }
})
vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/audit', () => ({
  createAuditLog: vi.fn(),
  recordDiffAudit: vi.fn(),
  computeChangedFields: vi.fn(() => ({})),
  redactForAudit: vi.fn((row: unknown) => row),
  auditMiddleware: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))

import { and, eq, gte, lt } from 'drizzle-orm'
import { dailyReports, expenses, items, labCases, labVendors, payments } from '../../src/db/schema'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import type { HonoEnv } from '../../src/lib/types'
import { reportsApp } from '../../src/routes/reports'
import { anyUserId, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

/** The report day: far in the future, so no real payment or report is on it. */
const DAY = '2098-08-04'
const RELOAD_SENTENCE =
  'A payment was recorded while you were filling the report. Reload the figures.'
/** The item the form's restock line (no inventory id: a draft from the Low Stock card) names. */
const RESTOCK_ITEM = 'IT Report Gloves'

async function inSandbox<T>(fn: (tx: DB, userId: string) => Promise<T>): Promise<T> {
  return withRollback(async (tx) => {
    sandbox.db = tx
    try {
      const userId = await anyUserId(tx)
      vi.mocked(getCurrentUser).mockResolvedValue({
        id: userId,
        email: 'admin@deneldental.com',
        name: 'Admin',
        role: 'admin',
        roleId: 'admin',
      } as never)
      vi.mocked(checkPermission).mockResolvedValue(true)
      // The item the form's restock line names (Task 8.21-D1): a restock entry with no inventory id is
      // resolved by its name, and one that names no item in stock is refused.
      await tx.insert(items).values({ name: RESTOCK_ITEM, consumable: true, stockQuantity: 10 })
      return await fn(tx, userId)
    } finally {
      sandbox.db = null
    }
  })
}

/** The day's money: 100.00 received (and 40.00 paid from credit, which is not), 20.00 refunded, 30.00 spent. */
async function seedDay(tx: DB, opts: { spent?: number } = {}) {
  const patientId = await makePatient(tx, `IT Report ${randomUUID().slice(0, 8)}`)
  const row = {
    patientId,
    paymentDate: DAY,
    allocatedAmount: 0,
    createdAt: new Date(`${DAY}T09:00:00Z`),
  }
  await tx.insert(payments).values([
    { ...row, amount: 10000, method: 'it_cash', status: 'posted', unallocatedAmount: 10000 },
    { ...row, amount: 4000, method: 'wallet', status: 'posted', unallocatedAmount: 4000 },
    {
      ...row,
      amount: 2000,
      method: 'it_cash',
      status: 'posted',
      direction: 'outgoing',
      unallocatedAmount: 2000,
    },
    { ...row, amount: 6000, method: 'it_cash', status: 'reversed', unallocatedAmount: 6000 },
  ])
  const [expense] = await tx
    .insert(expenses)
    .values({
      category: 'it_report_test',
      amount: opts.spent ?? 3000,
      date: new Date(`${DAY}T10:00:00Z`),
      status: 'paid',
    })
    .returning({ id: expenses.id })
  return { patientId, expenseId: expense.id }
}

/** What `daily-report-form.tsx` sends, with the totals the browser worked out (wrongly, here). */
function formPayload(overrides: Record<string, unknown> = {}) {
  return {
    reportDate: `${DAY}T00:00:00.000Z`,
    checkedInCount: 3,
    newPatientsCount: 1,
    totalPayments: 999_999,
    totalExpenses: 3000,
    // 100.00 - 20.00 refunded - 30.00 spent
    balances: [{ method: 'it_cash', amount: 5000 }],
    inventoryUsed: [],
    productsSold: [],
    restockedItems: [
      {
        inventoryId: null,
        inventoryType: 'inventory',
        name: RESTOCK_ITEM,
        quantityAdded: 10,
        location: null,
      },
    ],
    saleIds: [],
    isMissedReport: false,
    ...overrides,
  }
}

interface PostBody {
  error?: string
  data: { totalPayments: number }
}

async function post(body: unknown) {
  const app = new Hono<HonoEnv>()
  app.route('/api/reports', reportsApp)
  const res = await app.request('/api/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as PostBody }
}

async function reportsOnDay(tx: DB) {
  return tx
    .select()
    .from(dailyReports)
    .where(
      and(
        gte(dailyReports.reportDate, new Date(`${DAY}T00:00:00Z`)),
        lt(dailyReports.reportDate, new Date('2098-08-05T00:00:00Z'))
      )
    )
}

describe.skipIf(noDb)('POST /api/reports — the daily report (Task 8.5)', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => {
    sandbox.db = null
  })

  it('for a far-future day with the portal’s real payload is accepted and totalPayments is the server’s figure, not a forged one', async () => {
    await inSandbox(async (tx) => {
      const { expenseId } = await seedDay(tx)

      const { status, body } = await post(formPayload())

      expect(status, JSON.stringify(body)).toBe(200)
      const [stored] = await reportsOnDay(tx)
      // 100.00 received. Not the 999999 the browser sent, not the 40.00 paid from credit, not the
      // 20.00 refund, not the reversed 60.00.
      expect(stored.totalPayments).toBe(10000)
      expect(body.data.totalPayments).toBe(10000)
      expect(stored.balances).toEqual([{ method: 'it_cash', amount: 5000 }])
      // The expenses are the ones the server linked, as before.
      expect(stored.totalExpenses).toBe(3000)
      const [expense] = await tx.select().from(expenses).where(eq(expenses.id, expenseId))
      expect(expense.dailyReportId).toBe(stored.id)
    })
  })

  // Task 8.7 (P2-36): the lab's cost is booked when the case is ordered, so no report waits for it. The
  // gate this replaces counted every lab case whose `expenseReadyAt` was set and whose expense was not
  // recorded, and answered 409 "N lab expenses must be recorded before submitting this report".
  it('POST /api/reports succeeds with a booked, unpaid lab case', async () => {
    await inSandbox(async (tx) => {
      await seedDay(tx)
      const [vendor] = await tx
        .insert(labVendors)
        .values({ name: `IT Vendor ${randomUUID().slice(0, 8)}`, type: 'external' })
        .returning({ id: labVendors.id })
      const owed = {
        vendorId: vendor.id,
        serviceName: 'IT Crown',
        status: 'sent',
        domain: 'external',
        labCost: 40000,
        cost: 40000,
        costBookedAt: new Date(`${DAY}T08:00:00Z`),
        costBookedAmount: 40000,
      }
      // One the old mechanism had stamped "ready" (the patient had paid its cost), one it had not: the
      // lab is unpaid on both, and neither stops the report.
      await tx.insert(labCases).values([
        {
          ...owed,
          caseNumber: `IT-LAB-${randomUUID().slice(0, 8)}`,
          expenseReadyAt: new Date('2098-01-01'),
        },
        { ...owed, caseNumber: `IT-LAB-${randomUUID().slice(0, 8)}` },
      ])

      const { status, body } = await post(formPayload())

      expect(status, JSON.stringify(body)).toBe(200)
      expect(await reportsOnDay(tx)).toHaveLength(1)
      // Submitting did not pay anyone: both bills are still to be paid.
      const unpaid = await tx
        .select({ n: labCases.externalExpenseId })
        .from(labCases)
        .where(eq(labCases.vendorId, vendor.id))
      expect(unpaid.map((r) => r.n)).toEqual([null, null])
    })
  })

  it('does not trust a total that is too low either: the books’ figure is stored', async () => {
    await inSandbox(async (tx) => {
      await seedDay(tx)

      const { status } = await post(formPayload({ totalPayments: 0 }))

      expect(status).toBe(200)
      expect((await reportsOnDay(tx))[0].totalPayments).toBe(10000)
    })
  })

  it('typed balances that do not add up to the server total - refunds - expenses → 409 with the reload sentence', async () => {
    await inSandbox(async (tx) => {
      const { expenseId } = await seedDay(tx)

      // The old formula: payments - expenses (700.00), forgetting the 20.00 refunded out of the till.
      const { status, body } = await post(
        formPayload({ balances: [{ method: 'it_cash', amount: 7000 }] })
      )

      expect(status).toBe(409)
      expect(body.error).toBe(RELOAD_SENTENCE)
      // Refused before anything was written: no report, and the expense is still unlocked.
      expect(await reportsOnDay(tx)).toEqual([])
      const [expense] = await tx.select().from(expenses).where(eq(expenses.id, expenseId))
      expect(expense.dailyReportId).toBeNull()
    })
  })

  it('refuses a report whose balances add up to the figures of a moment ago, after a payment was recorded', async () => {
    await inSandbox(async (tx) => {
      const { patientId } = await seedDay(tx)
      // The form loaded 100.00 received and counted 50.00 in the till. Then another payment came in.
      await tx.insert(payments).values({
        patientId,
        amount: 6000,
        method: 'it_cash',
        status: 'posted',
        paymentDate: DAY,
        allocatedAmount: 0,
        unallocatedAmount: 6000,
        createdAt: new Date(`${DAY}T11:00:00Z`),
      })

      const stale = await post(formPayload())
      expect(stale.status).toBe(409)
      expect(stale.body.error).toBe(RELOAD_SENTENCE)

      // After a reload the till holds 160.00 - 20.00 - 30.00 = 110.00, and that is accepted.
      const fresh = await post(formPayload({ balances: [{ method: 'it_cash', amount: 11000 }] }))
      expect(fresh.status, JSON.stringify(fresh.body)).toBe(200)
      expect((await reportsOnDay(tx))[0].totalPayments).toBe(16000)
    })
  })

  // The check is the first thing the route does that can refuse, and the stock update is the first
  // thing it writes. If the check came after the stock loop, a refused report would still have taken
  // the stock off, and the retry the 409 asks for would take it off a second time.
  it('refuses before any write: a 409 leaves the stock alone, and a good submit takes it off exactly once', async () => {
    await inSandbox(async (tx) => {
      await seedDay(tx)
      const [item] = await tx
        .insert(items)
        .values({
          name: `IT Report Gloves ${randomUUID().slice(0, 8)}`,
          consumable: true,
          stockQuantity: 10,
        })
        .returning({ id: items.id })
      const stock = async () =>
        (await tx.select({ n: items.stockQuantity }).from(items).where(eq(items.id, item.id)))[0].n
      const used = [{ id: item.id, quantity: 3 }]

      // A count that does not add up (the old formula, forgetting the refund): refused, and the stock
      // was not touched on the way to the refusal.
      const refused = await post(
        formPayload({ inventoryUsed: used, balances: [{ method: 'it_cash', amount: 7000 }] })
      )
      expect(refused.status).toBe(409)
      expect(refused.body.error).toBe(RELOAD_SENTENCE)
      expect(await stock()).toBe(10)
      expect(await reportsOnDay(tx)).toEqual([])

      // The right count: accepted, and the three used come off the stock once.
      const accepted = await post(formPayload({ inventoryUsed: used }))
      expect(accepted.status, JSON.stringify(accepted.body)).toBe(200)
      expect(await stock()).toBe(7)

      // The same report again is a duplicate of the day's report: refused, and nothing more comes off.
      const again = await post(formPayload({ inventoryUsed: used }))
      expect(again.status).toBe(409)
      expect(await stock()).toBe(7)
    })
  })

  it('splits the till across methods: the balances are checked by their sum', async () => {
    await inSandbox(async (tx) => {
      await seedDay(tx)

      const { status } = await post(
        formPayload({
          balances: [
            { method: 'it_cash', amount: 3000 },
            { method: 'it_momo', amount: 2000 },
          ],
        })
      )

      expect(status).toBe(200)
    })
  })

  it('an overspent day has nothing in the till to count: balances are empty, and only empty', async () => {
    await inSandbox(async (tx) => {
      // 100.00 - 20.00 refunded - 90.00 spent = a deficit of 10.00.
      await seedDay(tx, { spent: 9000 })

      const counted = await post(
        formPayload({ totalExpenses: 9000, balances: [{ method: 'it_cash', amount: 1000 }] })
      )
      expect(counted.status).toBe(409)
      expect(await reportsOnDay(tx)).toEqual([])

      const overspent = await post(
        formPayload({
          totalExpenses: 9000,
          balances: [],
          additionalNote: 'We owe the lab GHS 10.00',
        })
      )
      expect(overspent.status, JSON.stringify(overspent.body)).toBe(200)
      expect((await reportsOnDay(tx))[0]).toMatchObject({
        totalPayments: 10000,
        totalExpenses: 9000,
        balances: [],
      })
    })
  })

  it('a day with nothing in it takes a report of nothing', async () => {
    await inSandbox(async (tx) => {
      const { status } = await post(
        formPayload({ totalExpenses: 0, balances: [{ method: 'it_cash', amount: 0 }] })
      )

      expect(status).toBe(200)
      expect((await reportsOnDay(tx))[0]).toMatchObject({ totalPayments: 0, totalExpenses: 0 })
    })
  })

  it('answers 400 to the old record-shaped balances', async () => {
    await inSandbox(async (tx) => {
      await seedDay(tx)

      const { status } = await post(formPayload({ balances: { it_cash: 5000 } }))

      expect(status).toBe(400)
      expect(await reportsOnDay(tx)).toEqual([])
    })
  })
})
