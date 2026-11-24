/**
 * Task 8.5, fix round 1 (review Minor 3) - a failure inside `POST /api/reports` is logged.
 *
 * The route's catch-all used to swallow the error: `catch { return 'Failed' }`. Since the task it also
 * covers the new reads (the day's payments and expenses for the till check), so a failure there was
 * an opaque 500 with nothing in the log. The answer is still a bare sentence (never the database's
 * text, never a stack); the error goes to `logError` with the route's context.
 *
 * Task 8.21-D1 (P2-175, P2-176, P2-177) - the retail part of the submit. The whole submit runs in ONE
 * transaction that first takes the day's advisory lock, and every refusal below is made before the first
 * write: a sentence naming the product (a line that is not in the Store any more, a line above the stock,
 * the same product listed twice, a restock that names no item), the till that has to add up to the
 * payments less the refunds and expenses PLUS the day's retail at the server's price, and the duplicate
 * day. A refusal is answered as its sentence and is not an error to log. What it writes is pinned against
 * a real database in integration/store-report-submit.test.ts.
 *
 * DB-free: lib/rbac, the logger, the DB and the payments loader are mocked.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dailyReports, items, sales } from '../../src/db/schema'
import type { HonoEnv } from '../../src/lib/types'

vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

/** What each table answers to a read (by table, whatever the WHERE says). */
const rowsOf = new Map<unknown, unknown[]>()

/** A read that answers `rows` however it ends: awaited, or after `.where()` / `.orderBy()` / `.for()` / `.limit()`. */
function answering(rows: unknown[]) {
  const query = Promise.resolve(rows) as Promise<unknown[]> &
    Record<'where' | 'orderBy' | 'for' | 'limit' | 'leftJoin', () => unknown>
  for (const method of ['where', 'orderBy', 'for', 'limit', 'leftJoin'] as const) {
    query[method] = () => query
  }
  return query
}

const refuseWrite = () => {
  throw new Error('a write was attempted')
}
/** What the transaction hands the route: reads answer from `rowsOf`; a write is a loud failure. */
const fakeTx = {
  execute: vi.fn(async (_query?: unknown) => ({ rows: [] })),
  select: vi.fn(() => ({ from: (table: unknown) => answering(rowsOf.get(table) ?? []) })),
  insert: vi.fn(refuseWrite),
  update: vi.fn(refuseWrite),
  delete: vi.fn(refuseWrite),
}
/** The pool has no `select` on purpose: a read made outside the transaction is a TypeError. */
const fakeDb = { transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(fakeTx)) }

vi.mock('../../src/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/db')>()
  return { ...actual, getDb: vi.fn(() => fakeDb) }
})
vi.mock('../../src/lib/received-payments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/received-payments')>()
  return { ...actual, loadDailyPayments: vi.fn() }
})

import { logError } from '../../src/lib/logger'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { dayKey, loadDailyPayments } from '../../src/lib/received-payments'
import { reportsApp } from '../../src/routes/reports'

const mockLoad = vi.mocked(loadDailyPayments)
const NO_MONEY = {
  totalPayments: 0,
  paymentCount: 0,
  refundsTotal: 0,
  refundCount: 0,
  payments: [],
  paymentsHidden: true,
}

const BRUSH = '3f2b9f8e-6d8c-4a3b-9a55-1d6f2f0f0b01'
const GLOVES = '3f2b9f8e-6d8c-4a3b-9a55-1d6f2f0f0b02'

/** A retail product as the transaction's locked read answers it. */
const brush = (over: Record<string, unknown> = {}) => ({
  id: BRUSH,
  name: 'W10 Toothbrush',
  sellable: true,
  stockQuantity: 18,
  price: 1500,
  costPrice: 800,
  ...over,
})

/** What the form sends for a day with nothing in it. */
const BODY = {
  reportDate: '2098-08-04T00:00:00.000Z',
  checkedInCount: 0,
  newPatientsCount: 0,
  totalPayments: 0,
  totalExpenses: 0,
  balances: [],
  inventoryUsed: [],
}

async function post(over: Record<string, unknown> = {}) {
  const app = new Hono<HonoEnv>()
  app.route('/api/reports', reportsApp)
  const res = await app.request('/api/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...BODY, ...over }),
  })
  return { status: res.status, text: await res.text() }
}
const errorOf = (text: string) => (JSON.parse(text) as { error: string }).error

/** The answer's text and the proof that nothing was written. */
function expectNothingWritten() {
  expect(fakeTx.insert).not.toHaveBeenCalled()
  expect(fakeTx.update).not.toHaveBeenCalled()
  expect(fakeTx.delete).not.toHaveBeenCalled()
}

describe('POST /api/reports when something fails inside it', () => {
  beforeEach(() => {
    vi.mocked(getCurrentUser).mockResolvedValue({
      id: 'user-reception-001',
      email: 'reception@deneldental.com',
      name: 'Reception',
      role: 'user',
      roleId: 'receptionist',
    })
    vi.mocked(checkPermission).mockResolvedValue(true)
    rowsOf.clear()
    fakeTx.select.mockImplementation(() => ({
      from: (table: unknown) => answering(rowsOf.get(table) ?? []),
    }))
    mockLoad.mockResolvedValue(NO_MONEY)
  })
  afterEach(() => vi.clearAllMocks())

  it('logs a failed till check, and answers a bare sentence with none of its text', async () => {
    const failure = new Error('relation "payments" does not exist')
    mockLoad.mockRejectedValue(failure)

    const { status, text } = await post()

    expect(status).toBe(500)
    expect(JSON.parse(text)).toEqual({ error: 'Failed' })
    expect(text).not.toMatch(/relation|payments|stack|at /i)
    expect(logError).toHaveBeenCalledWith(failure, { context: '[reports/create]' })
  })

  it('logs a failure of the first read just the same', async () => {
    const failure = new Error('connection terminated unexpectedly')
    fakeTx.select.mockImplementation(() => {
      throw failure
    })

    const { status, text } = await post()

    expect(status).toBe(500)
    expect(JSON.parse(text)).toEqual({ error: 'Failed' })
    expect(logError).toHaveBeenCalledWith(failure, { context: '[reports/create]' })
  })

  it('logs a failure of the write itself, and answers the same bare sentence', async () => {
    // A day with nothing in it passes every check and reaches its first write, which the fake refuses.
    const { status, text } = await post()

    expect(status).toBe(500)
    expect(JSON.parse(text)).toEqual({ error: 'Failed' })
    expect(fakeTx.insert).toHaveBeenCalledTimes(1)
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'a write was attempted' }),
      {
        context: '[reports/create]',
      }
    )
  })
})

describe('POST /api/reports takes the day first and refuses before it writes (Task 8.21-D1)', () => {
  beforeEach(() => {
    vi.mocked(getCurrentUser).mockResolvedValue({
      id: 'user-reception-001',
      email: 'reception@deneldental.com',
      name: 'Reception',
      role: 'user',
      roleId: 'receptionist',
    })
    vi.mocked(checkPermission).mockResolvedValue(true)
    rowsOf.clear()
    fakeTx.select.mockImplementation(() => ({
      from: (table: unknown) => answering(rowsOf.get(table) ?? []),
    }))
    mockLoad.mockResolvedValue(NO_MONEY)
  })
  afterEach(() => vi.clearAllMocks())

  it('runs the whole submit in one transaction and takes the report day`s advisory lock before it reads anything', async () => {
    await post()

    expect(fakeDb.transaction).toHaveBeenCalledTimes(1)
    expect(fakeTx.execute).toHaveBeenCalledTimes(1)
    const lock = new PgDialect().sqlToQuery(fakeTx.execute.mock.calls[0][0] as never)
    expect(lock.sql).toMatch(/pg_advisory_xact_lock\(hashtext\(\$1\)\)/)
    expect(lock.params).toEqual([`daily-report:${dayKey(new Date(BODY.reportDate))}`])
    // The lock comes first: before the duplicate-day read and before the day's money is read.
    const [lockedAt] = fakeTx.execute.mock.invocationCallOrder
    const [readAt] = fakeTx.select.mock.invocationCallOrder
    expect(lockedAt).toBeLessThan(readAt)
    expect(lockedAt).toBeLessThan(mockLoad.mock.invocationCallOrder[0])
  })

  it('answers 409 for a day that already has a report, as its sentence and with nothing logged or written', async () => {
    rowsOf.set(dailyReports, [{ id: 'report-1' }])

    const { status, text } = await post()

    expect(status).toBe(409)
    expect(errorOf(text)).toBe('A report for this date already exists.')
    expect(logError).not.toHaveBeenCalled()
    expect(mockLoad).not.toHaveBeenCalled()
    expectNothingWritten()
  })

  it('refuses a line above the stock with a sentence that names the product, and writes nothing', async () => {
    rowsOf.set(items, [brush()])

    const { status, text } = await post({ productsSold: [{ id: BRUSH, quantity: 20 }] })

    expect(status).toBe(400)
    expect(errorOf(text)).toBe('Not enough stock of "W10 Toothbrush": 18 available, 20 asked.')
    expect(logError).not.toHaveBeenCalled()
    expectNothingWritten()
  })

  it('adds up a product listed twice before it compares with the stock', async () => {
    rowsOf.set(items, [brush()])

    const { status, text } = await post({
      productsSold: [
        { id: BRUSH, quantity: 10 },
        { id: BRUSH.toUpperCase(), quantity: 10 },
      ],
    })

    expect(status).toBe(400)
    expect(errorOf(text)).toBe('Not enough stock of "W10 Toothbrush": 18 available, 20 asked.')
    expectNothingWritten()
  })

  it('refuses a product that is no longer sold, by its name', async () => {
    rowsOf.set(items, [brush({ name: 'Exam Gloves', sellable: false })])

    const { status, text } = await post({ productsSold: [{ id: BRUSH, quantity: 1 }] })

    expect(status).toBe(400)
    expect(errorOf(text)).toBe('The product "Exam Gloves" is no longer sold.')
    expectNothingWritten()
  })

  it('refuses a product that is not in the catalogue at all', async () => {
    rowsOf.set(items, [])

    const { status, text } = await post({ productsSold: [{ id: BRUSH, quantity: 1 }] })

    expect(status).toBe(400)
    expect(errorOf(text)).toBe(
      'A product in this report is no longer sold. Remove it and submit again.'
    )
    expect(logError).not.toHaveBeenCalled()
    expectNothingWritten()
  })

  it('ignores a line that sells nothing instead of refusing the report', async () => {
    // Only a zero line: nothing to look up, nothing to refuse; the day then goes on to its first write.
    const { status } = await post({ productsSold: [{ id: BRUSH, quantity: 0 }] })

    expect(status).toBe(500)
    expect(fakeTx.insert).toHaveBeenCalledTimes(1)
  })

  it('wants the counted till to include the day`s retail at the server`s price, and refuses one that leaves it out', async () => {
    // 2 x GHS 15.00 = GHS 30.00 of retail on a day with no payments, refunds or expenses.
    rowsOf.set(items, [brush()])

    const withoutRetail = await post({ productsSold: [{ id: BRUSH, quantity: 2 }] })

    expect(withoutRetail.status).toBe(409)
    expect(errorOf(withoutRetail.text)).toBe(
      'A payment was recorded while you were filling the report. Reload the figures.'
    )
    expectNothingWritten()

    // A price the browser makes up for the line is not the price: the line only names a product.
    const forged = await post({
      productsSold: [{ id: BRUSH, quantity: 2, unitPrice: 1 }],
      balances: [{ method: 'cash', amount: 2 }],
    })
    expect(forged.status).toBe(409)
    expectNothingWritten()

    // Counted with the retail: the till check is passed and the submit reaches its first write.
    const counted = await post({
      productsSold: [{ id: BRUSH, quantity: 2 }],
      balances: [{ method: 'cash', amount: 3000 }],
    })
    expect(counted.status).toBe(500)
    expect(errorOf(counted.text)).toBe('Failed')
    expect(fakeTx.insert).toHaveBeenCalledTimes(1)
  })

  it('adds the totals of the legacy draft sales it finalises to the till', async () => {
    rowsOf.set(sales, [
      { id: 'draft-1', itemId: BRUSH, quantity: 3, totalAmount: 4500, status: 'draft' },
      // Already finalised by an earlier report: not retail of this one.
      { id: 'draft-2', itemId: BRUSH, quantity: 9, totalAmount: 99999, status: 'submitted' },
    ])
    rowsOf.set(items, [brush()])
    const saleIds = ['3f2b9f8e-6d8c-4a3b-9a55-1d6f2f0f0c01', '3f2b9f8e-6d8c-4a3b-9a55-1d6f2f0f0c02']

    const without = await post({ saleIds })
    expect(without.status).toBe(409)
    expectNothingWritten()

    const counted = await post({ saleIds, balances: [{ method: 'cash', amount: 4500 }] })
    expect(counted.status).toBe(500)
    expect(fakeTx.insert).toHaveBeenCalledTimes(1)
  })

  it('refuses a restock that names no item in stock, by its name, before it writes', async () => {
    // No inventory id and no item of that name.
    rowsOf.set(items, [])

    const { status, text } = await post({
      restockedItems: [{ inventoryId: null, name: 'Nope', quantityAdded: 5 }],
    })

    expect(status).toBe(400)
    expect(errorOf(text)).toBe(
      'The restock of "Nope" names no item in stock: remove it or pick the item.'
    )
    expect(logError).not.toHaveBeenCalled()
    expectNothingWritten()
  })

  it('refuses a restock whose name fits two items', async () => {
    rowsOf.set(items, [
      { id: GLOVES, name: 'Gloves' },
      { id: BRUSH, name: 'gloves' },
    ])

    const { status, text } = await post({
      restockedItems: [{ inventoryId: null, name: 'GLOVES', quantityAdded: 5 }],
    })

    expect(status).toBe(400)
    expect(errorOf(text)).toBe(
      'The restock of "GLOVES" names no item in stock: remove it or pick the item.'
    )
    expectNothingWritten()
  })

  it('refuses a restock that names an item id that is gone', async () => {
    rowsOf.set(items, [])

    const { status, text } = await post({
      restockedItems: [{ inventoryId: GLOVES, name: 'Gloves', quantityAdded: 5 }],
    })

    expect(status).toBe(400)
    expect(errorOf(text)).toBe(
      'The restock of "Gloves" names no item in stock: remove it or pick the item.'
    )
    expectNothingWritten()
  })
})
