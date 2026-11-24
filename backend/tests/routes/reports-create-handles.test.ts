/**
 * Task 8.21-D1, fix round 1 (review I-2) - every call of the daily report's submit is given the SUBMIT'S
 * transaction, never the pool.
 *
 * `POST /api/reports` runs in ONE transaction. A helper handed the outer `db` instead of `tx` runs on another
 * connection: the journal entry of a sale survives a refusal (the books hold a sale the report does not), the
 * totals are recalculated on a row the transaction has not committed, the frozen digest misses the submit's own
 * sales. The sandbox tests of the integration files cannot see it (one connection serves both handles there),
 * so this file hands the route a pool that has NOTHING but `transaction`, a transaction that can do everything
 * the submit asks of it, and spies on the helpers it calls:
 *
 *   loadDailyPayments, recalculateReportTotals, postRetailSaleToGL  -> the first argument is the transaction
 *   buildModuleSummaries                                            -> the digest's own SAVEPOINT, opened on it
 *   expenseTotalOn, restockTarget and every write                   -> read and written on the transaction (the
 *                                                                      pool has no select, insert, update or delete:
 *                                                                      a call on it is a TypeError and a 500)
 *
 * The source is also scanned for the identifier `db` (unit/report-submit-uses-its-transaction.test.ts).
 *
 * DB-free: lib/rbac, the logger, the DB and the four helpers' modules are mocked.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dailyReports, expenses, items, sales } from '../../src/db/schema'
import type { HonoEnv } from '../../src/lib/types'

vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

/** What each table answers to a read (by table, whatever the WHERE says). */
const rowsOf = new Map<unknown, unknown[]>()
/** The tables read through the transaction, in order. */
const readFrom: unknown[] = []

/** A read that answers `rows` however it ends: awaited, or after `.where()` / `.orderBy()` / `.for()` / `.limit()`. */
function answering(rows: unknown[]) {
  const query = Promise.resolve(rows) as Promise<unknown[]> &
    Record<'where' | 'orderBy' | 'for' | 'limit' | 'leftJoin', () => unknown>
  for (const method of ['where', 'orderBy', 'for', 'limit', 'leftJoin'] as const) {
    query[method] = () => query
  }
  return query
}

/** A write that works: awaited, or after `.returning()`. */
function writing(rows: unknown[]) {
  const done = Promise.resolve(rows) as Promise<unknown[]> & { returning: () => Promise<unknown[]> }
  done.returning = () => Promise.resolve(rows)
  return done
}

/** The handle the digest's savepoint hands its callback: nothing else is ever given it. */
const fakeSavepoint = { handle: 'the digest savepoint' }

/** The submit's transaction: it reads, writes and opens a savepoint, so the route can reach every helper. */
const fakeTx = {
  execute: vi.fn(async (_query?: unknown) => ({ rows: [] })),
  select: vi.fn((_fields?: unknown) => ({
    from: (table: unknown) => {
      readFrom.push(table)
      return answering(rowsOf.get(table) ?? [])
    },
  })),
  insert: vi.fn((table: unknown) => ({
    values: (values: Record<string, unknown>) => ({
      returning: async () => [
        table === dailyReports
          ? { id: 'report-1', ...values }
          : { id: 'sale-1', status: 'submitted', ...values },
      ],
    }),
  })),
  update: vi.fn((table: unknown) => ({
    set: (values: Record<string, unknown>) => ({
      where: () =>
        writing(table === sales ? [{ ...DRAFT, ...values }] : [{ id: 'row-1', ...values }]),
    }),
  })),
  delete: vi.fn((_table: unknown) => ({ where: async () => undefined })),
  transaction: vi.fn(async (fn: (savepoint: unknown) => unknown) => fn(fakeSavepoint)),
}
/** The pool has nothing but `transaction`: any other call on it is a TypeError. */
const fakeDb = { transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(fakeTx)) }

vi.mock('../../src/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/db')>()
  return { ...actual, getDb: vi.fn(() => fakeDb) }
})
vi.mock('../../src/lib/received-payments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/received-payments')>()
  return { ...actual, loadDailyPayments: vi.fn() }
})
vi.mock('../../src/lib/finance-service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/finance-service')>()
  return { ...actual, recalculateReportTotals: vi.fn(async () => undefined) }
})
vi.mock('../../src/lib/retail-service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/retail-service')>()
  return { ...actual, postRetailSaleToGL: vi.fn(async () => ({ posted: true })) }
})
vi.mock('../../src/lib/digest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/digest')>()
  return { ...actual, buildModuleSummaries: vi.fn(async () => []) }
})

import { buildModuleSummaries } from '../../src/lib/digest'
import { recalculateReportTotals } from '../../src/lib/finance-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { loadDailyPayments } from '../../src/lib/received-payments'
import { postRetailSaleToGL } from '../../src/lib/retail-service'
import { reportsApp } from '../../src/routes/reports'

const BRUSH = '3f2b9f8e-6d8c-4a3b-9a55-1d6f2f0f0d01'
const DRAFT_ID = '3f2b9f8e-6d8c-4a3b-9a55-1d6f2f0f0d02'
/** A legacy draft sale of one toothbrush at GHS 15.00. */
const DRAFT = {
  id: DRAFT_ID,
  itemId: BRUSH,
  quantity: 1,
  unitPrice: 1500,
  costPrice: 800,
  totalAmount: 1500,
  profit: 700,
  status: 'draft',
}
/** The retail product: GHS 15.00 an item, 18 in stock. */
const BRUSH_ROW = {
  id: BRUSH,
  name: 'W10 Toothbrush',
  sellable: true,
  stockQuantity: 18,
  price: 1500,
  costPrice: 800,
}

const NO_MONEY = {
  totalPayments: 0,
  paymentCount: 0,
  refundsTotal: 0,
  refundCount: 0,
  payments: [],
  paymentsHidden: true,
}

/**
 * A report that reaches every call: 2 toothbrushes sold (GHS 30.00), a legacy draft finalised (GHS 15.00), a
 * restock named by its name, on a day with no payments and no expenses: the till holds the GHS 45.00 of retail.
 */
const REPORT = {
  reportDate: '2098-08-04T00:00:00.000Z',
  checkedInCount: 0,
  newPatientsCount: 0,
  totalPayments: 0,
  totalExpenses: 0,
  balances: [{ method: 'cash', amount: 4500 }],
  inventoryUsed: [],
  productsSold: [{ id: BRUSH, quantity: 2 }],
  saleIds: [DRAFT_ID],
  restockedItems: [{ inventoryId: null, name: 'W10 Toothbrush', quantityAdded: 5 }],
}

async function submit() {
  const app = new Hono<HonoEnv>()
  app.route('/api/reports', reportsApp)
  const res = await app.request('/api/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(REPORT),
  })
  return { status: res.status, text: await res.text() }
}

describe('POST /api/reports hands the submit`s transaction to everything it calls (Task 8.21-D1, review I-2)', () => {
  let answer: { status: number; text: string }

  beforeEach(async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({
      id: 'user-reception-001',
      email: 'reception@deneldental.com',
      name: 'Reception',
      role: 'user',
      roleId: 'receptionist',
    })
    vi.mocked(checkPermission).mockResolvedValue(true)
    rowsOf.clear()
    readFrom.length = 0
    rowsOf.set(items, [BRUSH_ROW])
    rowsOf.set(sales, [DRAFT])
    vi.mocked(loadDailyPayments).mockResolvedValue(NO_MONEY)
    answer = await submit()
  })
  afterEach(() => vi.clearAllMocks())

  it('goes through: the report is made, with the pool used for nothing but its one transaction', () => {
    expect(answer.status, answer.text).toBe(200)
    expect(fakeDb.transaction).toHaveBeenCalledTimes(1)
  })

  it('loadDailyPayments reads the day`s money on the transaction', () => {
    expect(vi.mocked(loadDailyPayments)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(loadDailyPayments).mock.calls[0][0]).toBe(fakeTx)
  })

  it('expenseTotalOn reads the day`s expenses on the transaction', () => {
    // It is the route's own function, so it cannot be spied on: it reads `expenses` from the handle it is
    // given, and the pool has no `select`.
    expect(readFrom).toContain(expenses)
    expect(fakeTx.select).toHaveBeenCalled()
  })

  it('restockTarget looks the item up by its name on the transaction', () => {
    // The lookup, the locked read of the items and the draft read all go through the transaction.
    expect(readFrom.filter((table) => table === items).length).toBeGreaterThanOrEqual(2)
    expect(readFrom).toContain(sales)
  })

  it('the books are told of the draft and of the sold line on the transaction', () => {
    const calls = vi.mocked(postRetailSaleToGL).mock.calls
    expect(calls).toHaveLength(2)
    expect(calls.map((call) => call[0])).toEqual([fakeTx, fakeTx])
  })

  it('recalculateReportTotals runs on the transaction, for the report just made', () => {
    expect(vi.mocked(recalculateReportTotals)).toHaveBeenCalledTimes(1)
    const [handle, reportId] = vi.mocked(recalculateReportTotals).mock.calls[0]
    expect(handle).toBe(fakeTx)
    expect(reportId).toBe('report-1')
  })

  it('the frozen digest is built on a savepoint of the transaction, not on the pool and not on the transaction itself', () => {
    expect(fakeTx.transaction).toHaveBeenCalledTimes(1)
    expect(vi.mocked(buildModuleSummaries)).toHaveBeenCalledTimes(1)
    const [handle] = vi.mocked(buildModuleSummaries).mock.calls[0]
    expect(handle).toBe(fakeSavepoint)
    expect(handle).not.toBe(fakeDb)
    expect(handle).not.toBe(fakeTx)
  })

  it('every write goes through the transaction', () => {
    expect(fakeTx.insert).toHaveBeenCalled()
    expect(fakeTx.update).toHaveBeenCalled()
    expect(fakeTx.delete).toHaveBeenCalled()
    // The report row and its sale are the transaction's inserts.
    const tables = fakeTx.insert.mock.calls.map((call) => call[0])
    expect(tables).toContain(dailyReports)
    expect(tables).toContain(sales)
  })
})
