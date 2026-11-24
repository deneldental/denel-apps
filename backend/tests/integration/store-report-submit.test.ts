/**
 * Task 8.21-D1 (P2-175, P2-176, P2-177) - `POST /api/reports`, the retail part, against a real database.
 *
 * What the controller saw in the browser and in the walk database: a floss sold 3 at a time from a pack of
 * 12 took 3 PACKS off the stock (5 -> 2) and stored a profit of (1000 - 7000) * 3; the till the report
 * asked for left the retail cash out although the books held it; a product deleted from the cart left the
 * report row and the earlier stock moves behind (a bare 500, and the retry was refused as a duplicate
 * day); `productsSold` was never checked against the stock; a retail restock with no inventory id was kept
 * in the report as applied and never applied; a store sale the books could not take was silently dropped.
 *
 * From this task on retail stock is counted in single ITEMS (migration 0247 converts what was made with a
 * pack), the expected till is payments - refunds - expenses + the day's retail (at the SERVER's price), and
 * the submit takes the day's advisory lock, validates every line before it writes, and writes everything in
 * ONE transaction. The books are checked: a sale they cannot take aborts the submit.
 *
 * Every test but the concurrent ones runs in a `withRollback` sandbox on a far-future day, and the route is
 * handed the sandbox (the `getDb` stand-in below): a refusal is a savepoint rolled back, so "nothing was
 * written" is asserted on what the SANDBOX holds afterwards. The concurrent submits need real connections
 * that see each other, so they commit their fixtures (a report or two on far-future days, a product that
 * costs nothing so its sale posts nothing to the books, a legacy draft sale), swept before, after every test
 * and at the end.
 *
 *   cd backend && node ../.superpowers/sdd/production-walkthrough-plan/db-serial.cjs -- node scripts/dev-local.mjs vitest run tests/integration/store-report-submit.test.ts
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'

// The route calls `getDb(...)` itself: while a test is inside its sandbox, hand it the transaction.
const sandbox = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../src/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/db')>()
  return { ...actual, getDb: (url: string) => (sandbox.db as DB | null) ?? actual.getDb(url) }
})
vi.mock('../../src/lib/rbac')

// What the books answer for a store sale: the real service, unless a test says otherwise.
const books = vi.hoisted(() => ({
  answer: null as null | (() => Promise<{ posted: boolean; reason?: string }>),
}))
vi.mock('../../src/lib/retail-service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/retail-service')>()
  return {
    ...actual,
    postRetailSaleToGL: (...args: Parameters<typeof actual.postRetailSaleToGL>) =>
      books.answer ? books.answer() : actual.postRetailSaleToGL(...args),
  }
})

// What builds the frozen digest: the real one, unless a test says otherwise.
const digest = vi.hoisted(() => ({
  override: null as null | ((db: unknown) => Promise<unknown[]>),
}))
vi.mock('../../src/lib/digest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/digest')>()
  return {
    ...actual,
    buildModuleSummaries: (...args: Parameters<typeof actual.buildModuleSummaries>) =>
      digest.override ? digest.override(args[0]) : actual.buildModuleSummaries(...args),
  }
})

import { and, eq, gte, inArray, like, lt, sql } from 'drizzle-orm'
import {
  dailyReports,
  dailyRestockDrafts,
  expenses,
  items,
  journalEntries,
  payments,
  sales,
} from '../../src/db/schema'
import type { ModuleSummary } from '../../src/lib/digest'
import { getOrCreatePeriodFor } from '../../src/lib/period-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import type { HonoEnv } from '../../src/lib/types'
import { reportsApp } from '../../src/routes/reports'
import { accountIdByCode, anyUserId, makePatient, waitForBlockedSessions } from './_fixtures'
import { getTestDb, noDb, withRollback } from './_setup'

/** The report day of the sandbox tests: far in the future, so no real payment, expense or report is on it. */
const DAY = '2097-06-10'
const NEXT_DAY = '2097-06-11'
/** The day of the race: it commits one report row, which is swept. */
const RACE_DAY = '2097-06-12'
const RELOAD_SENTENCE =
  'A payment was recorded while you were filling the report. Reload the figures.'

function mockUser(userId: string) {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: userId,
    email: 'admin@deneldental.com',
    name: 'Admin',
    role: 'admin',
    roleId: 'admin',
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
}

async function inSandbox<T>(fn: (tx: DB, userId: string) => Promise<T>): Promise<T> {
  return withRollback(async (tx) => {
    sandbox.db = tx
    try {
      const userId = await anyUserId(tx)
      mockUser(userId)
      // The books need an open period for the report day; the database seeds none for a far-future month.
      await getOrCreatePeriodFor(tx, new Date(`${DAY}T00:00:00Z`))
      return await fn(tx, userId)
    } finally {
      sandbox.db = null
    }
  })
}

const tag = () => randomUUID().slice(0, 8)

/** A retail product: sellable, stock in single items, the cost of ONE item. */
async function makeProduct(tx: DB, over: Partial<typeof items.$inferInsert> = {}) {
  const [row] = await tx
    .insert(items)
    .values({
      name: `IT Store Product ${tag()}`,
      sellable: true,
      source: 'product',
      stockQuantity: 10,
      price: 1500,
      costPrice: 800,
      quantityPerPack: 1,
      ...over,
    })
    .returning()
  return row
}

/** The day's money: `received` taken in, `refunded` paid back out of the till, `spent` on an expense (pesewas). */
async function seedMoney(tx: DB, opts: { received?: number; refunded?: number; spent?: number }) {
  const patientId = await makePatient(tx, `IT Store ${tag()}`)
  const row = {
    patientId,
    paymentDate: DAY,
    allocatedAmount: 0,
    createdAt: new Date(`${DAY}T09:00:00Z`),
    method: 'it_cash',
    status: 'posted',
  }
  if (opts.received) {
    await tx
      .insert(payments)
      .values({ ...row, amount: opts.received, unallocatedAmount: opts.received })
  }
  if (opts.refunded) {
    await tx.insert(payments).values({
      ...row,
      amount: opts.refunded,
      direction: 'outgoing',
      unallocatedAmount: opts.refunded,
    })
  }
  if (opts.spent) {
    await tx.insert(expenses).values({
      category: 'it_store_test',
      amount: opts.spent,
      date: new Date(`${DAY}T10:00:00Z`),
      status: 'paid',
    })
  }
}

/** What `daily-report-form.tsx` sends for a day with nothing in it. */
function payload(overrides: Record<string, unknown> = {}, day = DAY) {
  return {
    reportDate: `${day}T00:00:00.000Z`,
    checkedInCount: 0,
    newPatientsCount: 0,
    totalPayments: 999_999,
    totalExpenses: 0,
    balances: [{ method: 'it_cash', amount: 0 }],
    inventoryUsed: [],
    productsSold: [],
    restockedItems: [],
    saleIds: [],
    isMissedReport: false,
    ...overrides,
  }
}

interface PostBody {
  error?: string
  data?: {
    id: string
    totalPayments: number
    restockedItems: Array<{ inventoryId: string | null }>
  }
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

const stockOf = async (tx: DB, id: string) =>
  (await tx.select({ n: items.stockQuantity }).from(items).where(eq(items.id, id)))[0].n

async function reportsOn(tx: DB, day = DAY, nextDay = NEXT_DAY) {
  return tx
    .select()
    .from(dailyReports)
    .where(
      and(
        gte(dailyReports.reportDate, new Date(`${day}T00:00:00Z`)),
        lt(dailyReports.reportDate, new Date(`${nextDay}T00:00:00Z`))
      )
    )
}

/** Nothing of a refused submit is left: no report, no sale of these items, their stock as it was, no entry on the day. */
async function expectNothingWritten(tx: DB, products: Array<{ id: string; stock: number }>) {
  expect(await reportsOn(tx)).toEqual([])
  const ids = products.map((p) => p.id)
  expect(await tx.select({ id: sales.id }).from(sales).where(inArray(sales.itemId, ids))).toEqual(
    []
  )
  for (const product of products) expect(await stockOf(tx, product.id)).toBe(product.stock)
  const entries = await tx
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(eq(journalEntries.entryDate, DAY))
  expect(entries).toEqual([])
}

describe.skipIf(noDb)('POST /api/reports - the Store part (Task 8.21-D1)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    books.answer = null
    digest.override = null
  })
  afterEach(() => {
    sandbox.db = null
    books.answer = null
    digest.override = null
  })

  // (1) A sale: what it changes, what it stores, what it posts.
  it('sells 2 toothbrushes: the stock goes down by 2, one sale at the server price, one entry DR cash / CR 4200, and the frozen store block counts it', async () => {
    await inSandbox(async (tx) => {
      await seedMoney(tx, { received: 10000 })
      const brush = await makeProduct(tx, {
        name: `IT Store Toothbrush ${tag()}`,
        price: 1500,
        costPrice: 800,
        stockQuantity: 20,
      })

      // 100.00 received + 30.00 of retail = 130.00 in the till.
      const { status, body } = await post(
        payload({
          productsSold: [{ id: brush.id, quantity: 2 }],
          balances: [{ method: 'it_cash', amount: 13000 }],
        })
      )

      expect(status, JSON.stringify(body)).toBe(200)
      expect(await stockOf(tx, brush.id)).toBe(18)

      const rows = await tx.select().from(sales).where(eq(sales.itemId, brush.id))
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        quantity: 2,
        unitPrice: 1500,
        costPrice: 800,
        totalAmount: 3000,
        profit: 1400,
        status: 'submitted',
        dailyReportId: body.data?.id,
      })

      // The books: one entry for the sale, DR cash 3000 / CR retail revenue 4200 3000.
      const entry = await tx.query.journalEntries.findFirst({
        where: and(
          eq(journalEntries.sourceDocType, 'retail_sale'),
          eq(journalEntries.sourceDocId, rows[0].id)
        ),
        with: { lines: true },
      })
      const lines = ((entry as unknown as { lines: Array<Record<string, unknown>> } | undefined)
        ?.lines ?? []) as Array<{ accountId: string; debit: number | null; credit: number | null }>
      expect(lines).toHaveLength(2)
      const cash = await accountIdByCode(tx, '1000')
      const revenue = await accountIdByCode(tx, '4200')
      const on = (accountId: string, side: 'debit' | 'credit') =>
        lines.filter((l) => l.accountId === accountId).reduce((s, l) => s + Number(l[side] ?? 0), 0)
      expect(on(cash, 'debit')).toBe(3000)
      expect(on(revenue, 'credit')).toBe(3000)

      // The report: the payments figure (not the browser's, not with the retail in it), the lines it sold, and
      // the store block frozen AFTER the sale, so it counts it.
      const [report] = await reportsOn(tx)
      expect(report.totalPayments).toBe(10000)
      expect(body.data?.totalPayments).toBe(10000)
      expect(report.productsSold).toEqual([{ id: brush.id, quantity: 2 }])
      const store = (report.moduleSummaries as ModuleSummary[]).find((b) => b.module === 'store')
      expect(store?.metrics).toEqual([
        { label: 'Sales', value: 1 },
        { label: 'Total', value: 'GHS 30.00' },
      ])
    })
  })

  // (2) Stock in single items, profit per item, the pack column read by nothing.
  it('counts stock in single items: 3 sold from 60 leaves 57 and the profit is worked out per item, whatever pack an old row still holds', async () => {
    await inSandbox(async (tx) => {
      // The floss after the conversion: 60 items, GHS 10 an item, GHS 5.83 of cost an item.
      const floss = await makeProduct(tx, {
        name: `IT Store Floss ${tag()}`,
        price: 1000,
        costPrice: 583,
        stockQuantity: 60,
      })
      // A row that still carries its pack of 12: the pack is a column nothing reads any more.
      const packed = await makeProduct(tx, {
        name: `IT Store Packed ${tag()}`,
        price: 1000,
        costPrice: 583,
        stockQuantity: 60,
        quantityPerPack: 12,
      })
      // A legacy draft sale of 3 for a product that still carries a pack: finalised, it takes 3 items
      // (the old route took 3 / 12 of a pack, which the integer column refused).
      const drafted = await makeProduct(tx, {
        name: `IT Store Drafted ${tag()}`,
        price: 1000,
        costPrice: 583,
        stockQuantity: 60,
        quantityPerPack: 12,
      })
      const [draft] = await tx
        .insert(sales)
        .values({
          itemId: drafted.id,
          quantity: 3,
          unitPrice: 1000,
          costPrice: 583,
          totalAmount: 3000,
          profit: 1251,
          status: 'draft',
          saleDate: new Date(`${DAY}T08:00:00Z`),
        })
        .returning()

      // 3 x 10.00 + 3 x 10.00 + the draft's 30.00 = 90.00 of retail, nothing else in the till.
      const { status, body } = await post(
        payload({
          productsSold: [
            { id: floss.id, quantity: 1 },
            { id: packed.id, quantity: 3 },
            { id: floss.id, quantity: 2 },
          ],
          saleIds: [draft.id],
          balances: [{ method: 'it_cash', amount: 9000 }],
        })
      )

      expect(status, JSON.stringify(body)).toBe(200)
      expect(await stockOf(tx, floss.id)).toBe(57)
      expect(await stockOf(tx, packed.id)).toBe(57)
      expect(await stockOf(tx, drafted.id)).toBe(57)

      // The floss was listed twice (1 + 2): ONE sale of 3, and the report keeps the merged line.
      const flossSales = await tx.select().from(sales).where(eq(sales.itemId, floss.id))
      expect(flossSales).toHaveLength(1)
      const [flossSale] = flossSales
      const [report] = await reportsOn(tx)
      expect(report.productsSold).toEqual([
        { id: floss.id, quantity: 3 },
        { id: packed.id, quantity: 3 },
      ])
      expect(flossSale).toMatchObject({
        quantity: 3,
        unitPrice: 1000,
        costPrice: 583,
        totalAmount: 3000,
        profit: (1000 - 583) * 3,
      })

      // The draft is finalised into this report and is on the books.
      const [finalised] = await tx.select().from(sales).where(eq(sales.id, draft.id))
      expect(finalised).toMatchObject({ status: 'submitted', dailyReportId: body.data?.id })
      const [entry] = await tx
        .select({ id: journalEntries.id })
        .from(journalEntries)
        .where(
          and(
            eq(journalEntries.sourceDocType, 'retail_sale'),
            eq(journalEntries.sourceDocId, draft.id)
          )
        )
      expect(entry).toBeDefined()
    })
  })

  // (3) The till.
  it('wants the counted till to include the retail: counted with it passes, counted without it is 409 and writes nothing', async () => {
    await inSandbox(async (tx) => {
      // 100.00 received, 20.00 refunded, 30.00 spent = 50.00 in the till; 2 x 15.00 of retail makes it 80.00.
      await seedMoney(tx, { received: 10000, refunded: 2000, spent: 3000 })
      const brush = await makeProduct(tx, { price: 1500, costPrice: 800, stockQuantity: 20 })
      const sold = [{ id: brush.id, quantity: 2 }]

      const without = await post(
        payload({ productsSold: sold, balances: [{ method: 'it_cash', amount: 5000 }] })
      )
      expect(without.status).toBe(409)
      expect(without.body.error).toBe(RELOAD_SENTENCE)
      expect(await reportsOn(tx)).toEqual([])
      expect(await stockOf(tx, brush.id)).toBe(20)
      expect(
        await tx.select({ id: sales.id }).from(sales).where(eq(sales.itemId, brush.id))
      ).toEqual([])

      const counted = await post(
        payload({ productsSold: sold, balances: [{ method: 'it_cash', amount: 8000 }] })
      )
      expect(counted.status, JSON.stringify(counted.body)).toBe(200)
      expect(await stockOf(tx, brush.id)).toBe(18)
      const [report] = await reportsOn(tx)
      // The payments figure stays the payments: the retail is in the sales and in the store block.
      expect(report.totalPayments).toBe(10000)
      expect(report.totalExpenses).toBe(3000)
    })
  })

  it('uses the server`s price, never a price the browser sends on the line', async () => {
    await inSandbox(async (tx) => {
      const brush = await makeProduct(tx, { price: 1500, costPrice: 800, stockQuantity: 20 })
      const forged = [{ id: brush.id, quantity: 2, unitPrice: 1, costPrice: 1 }]

      // Counted at the forged price (GHS 0.02): refused.
      const cheap = await post(
        payload({ productsSold: forged, balances: [{ method: 'it_cash', amount: 2 }] })
      )
      expect(cheap.status).toBe(409)

      // Counted at the real price: accepted, and the stored sale carries the real price and cost.
      const real = await post(
        payload({ productsSold: forged, balances: [{ method: 'it_cash', amount: 3000 }] })
      )
      expect(real.status, JSON.stringify(real.body)).toBe(200)
      const [sale] = await tx.select().from(sales).where(eq(sales.itemId, brush.id))
      expect(sale).toMatchObject({ unitPrice: 1500, costPrice: 800, totalAmount: 3000 })
    })
  })

  // (4) Nothing is written for a line that cannot be sold.
  it('refuses a product that is gone, an oversell, a product listed twice and a consumable before it writes anything, and the same day then takes a correct report', async () => {
    await inSandbox(async (tx) => {
      const brush = await makeProduct(tx, {
        name: `IT Store W10 Toothbrush ${tag()}`,
        price: 1500,
        costPrice: 800,
        stockQuantity: 5,
      })
      const [gloves] = await tx
        .insert(items)
        .values({ name: `IT Store Gloves ${tag()}`, consumable: true, stockQuantity: 50 })
        .returning()
      const world = [
        { id: brush.id, stock: 5 },
        { id: gloves.id, stock: 50 },
      ]

      // A product deleted from the cart (it is not in the catalogue), beside a good line.
      const gone = await post(
        payload({
          productsSold: [
            { id: brush.id, quantity: 1 },
            { id: randomUUID(), quantity: 1 },
          ],
        })
      )
      expect(gone.status).toBe(400)
      expect(gone.body.error).toBe(
        'A product in this report is no longer sold. Remove it and submit again.'
      )
      await expectNothingWritten(tx, world)

      // More than the stock.
      const over = await post(payload({ productsSold: [{ id: brush.id, quantity: 6 }] }))
      expect(over.status).toBe(400)
      expect(over.body.error).toBe(`Not enough stock of "${brush.name}": 5 available, 6 asked.`)
      await expectNothingWritten(tx, world)

      // The same product twice: it is the SUM that is compared with the stock.
      const twice = await post(
        payload({
          productsSold: [
            { id: brush.id, quantity: 3 },
            { id: brush.id, quantity: 3 },
          ],
        })
      )
      expect(twice.status).toBe(400)
      expect(twice.body.error).toBe(`Not enough stock of "${brush.name}": 5 available, 6 asked.`)
      await expectNothingWritten(tx, world)

      // A consumable is not for sale.
      const consumable = await post(payload({ productsSold: [{ id: gloves.id, quantity: 1 }] }))
      expect(consumable.status).toBe(400)
      expect(consumable.body.error).toBe(`The product "${gloves.name}" is no longer sold.`)
      await expectNothingWritten(tx, world)

      // After all of that the day takes a correct report: its duplicate guard was never tripped.
      const ok = await post(
        payload({
          productsSold: [{ id: brush.id, quantity: 5 }],
          balances: [{ method: 'it_cash', amount: 7500 }],
        })
      )
      expect(ok.status, JSON.stringify(ok.body)).toBe(200)
      expect(await stockOf(tx, brush.id)).toBe(0)
      expect(await reportsOn(tx)).toHaveLength(1)
    })
  })

  it('keeps inventoryUsed as it was: an item that is short is skipped, never driven below zero and never refused', async () => {
    await inSandbox(async (tx) => {
      const [short] = await tx
        .insert(items)
        .values({ name: `IT Store Short ${tag()}`, consumable: true, stockQuantity: 2 })
        .returning()
      const [plenty] = await tx
        .insert(items)
        .values({ name: `IT Store Plenty ${tag()}`, consumable: true, stockQuantity: 9 })
        .returning()

      const { status, body } = await post(
        payload({
          inventoryUsed: [
            { id: short.id, quantity: 5 },
            { id: plenty.id, quantity: 4 },
          ],
        })
      )

      expect(status, JSON.stringify(body)).toBe(200)
      expect(await stockOf(tx, short.id)).toBe(2)
      expect(await stockOf(tx, plenty.id)).toBe(5)
    })
  })

  // The stock a line is checked against is read BEFORE the submit takes anything off it. An item that is both
  // retail and a consumable can be used (inventoryUsed) and sold in one report, so the sold decrement is guarded
  // too: a line that finds the stock short refuses the whole submit (fix round 1, review Minor 1).
  it('refuses a sold line that the same report`s use of the item leaves short, and saves nothing', async () => {
    await inSandbox(async (tx) => {
      const both = await makeProduct(tx, {
        name: `IT Store Both ${tag()}`,
        consumable: true,
        price: 1500,
        costPrice: 800,
        stockQuantity: 5,
      })

      // 3 used + 4 sold of a stock of 5: each is fine alone (the 4 are checked against the 5 read at the start),
      // together they would end at -2. The used 3 leave 2, so the 4 sold are short.
      const refused = await post(
        payload({
          inventoryUsed: [{ id: both.id, quantity: 3 }],
          productsSold: [{ id: both.id, quantity: 4 }],
          balances: [{ method: 'it_cash', amount: 6000 }],
        })
      )

      expect(refused.status, JSON.stringify(refused.body)).toBe(400)
      expect(refused.body.error).toBe(`Not enough stock of "${both.name}": 2 available, 4 asked.`)
      // Everything the submit had done is undone: the 3 used are back, no sale, no report, nothing on the books.
      await expectNothingWritten(tx, [{ id: both.id, stock: 5 }])

      // Used 3 + sold 2 fit exactly: the same day takes that report.
      const fits = await post(
        payload({
          inventoryUsed: [{ id: both.id, quantity: 3 }],
          productsSold: [{ id: both.id, quantity: 2 }],
          balances: [{ method: 'it_cash', amount: 3000 }],
        })
      )
      expect(fits.status, JSON.stringify(fits.body)).toBe(200)
      expect(await stockOf(tx, both.id)).toBe(0)
    })
  })

  // (5) The books.
  it.each([
    ['closed_period', 'the accounting period for this date is closed'],
    ['no_revenue_account', 'the retail sales account (4200) or the cash account is not set up'],
  ])('aborts the whole submit with a 409 when the books answer %s, and saves nothing', async (reason, words) => {
    await inSandbox(async (tx) => {
      const brush = await makeProduct(tx, { price: 1500, costPrice: 800, stockQuantity: 20 })
      books.answer = async () => ({ posted: false, reason })
      const body = payload({
        productsSold: [{ id: brush.id, quantity: 2 }],
        balances: [{ method: 'it_cash', amount: 3000 }],
      })

      const refused = await post(body)

      expect(refused.status).toBe(409)
      expect(refused.body.error).toBe(
        `The store sales could not be put on the books (${words}). Nothing was saved.`
      )
      await expectNothingWritten(tx, [{ id: brush.id, stock: 20 }])

      // Once the books can take the sale, the same day is submitted.
      books.answer = null
      const retry = await post(body)
      expect(retry.status, JSON.stringify(retry.body)).toBe(200)
      expect(await stockOf(tx, brush.id)).toBe(18)
    })
  })

  it('aborts the submit too when posting to the books throws', async () => {
    await inSandbox(async (tx) => {
      const brush = await makeProduct(tx, { price: 1500, costPrice: 800, stockQuantity: 20 })
      books.answer = async () => {
        throw new Error('the ledger is unreachable')
      }

      const refused = await post(
        payload({
          productsSold: [{ id: brush.id, quantity: 2 }],
          balances: [{ method: 'it_cash', amount: 3000 }],
        })
      )

      expect(refused.status).toBe(409)
      expect(refused.body.error).toMatch(
        /^The store sales could not be put on the books \(.+\)\. Nothing was saved\.$/
      )
      expect(refused.body.error).not.toMatch(/unreachable/)
      await expectNothingWritten(tx, [{ id: brush.id, stock: 20 }])
    })
  })

  it('does not hold a sale of a product with no price against the books: there is nothing to post', async () => {
    await inSandbox(async (tx) => {
      const free = await makeProduct(tx, { price: 0, costPrice: 0, stockQuantity: 4 })

      const { status, body } = await post(payload({ productsSold: [{ id: free.id, quantity: 1 }] }))

      expect(status, JSON.stringify(body)).toBe(200)
      expect(await stockOf(tx, free.id)).toBe(3)
    })
  })

  it('builds the frozen digest inside a savepoint: a statement that fails there leaves the submit alive and only the digest out', async () => {
    await inSandbox(async (tx) => {
      const brush = await makeProduct(tx, { price: 1500, costPrice: 800, stockQuantity: 20 })
      // A digest provider whose query fails. buildModuleSummaries swallows the error, but the failed
      // statement leaves the transaction it ran in aborted: on the submit's own transaction every later
      // write would fail, and a block that used to be left out would now refuse the day's report.
      digest.override = async (db) => {
        try {
          await (db as DB).execute(sql`SELECT 1 FROM it_no_such_table_for_the_digest`)
        } catch {
          // swallowed, as buildModuleSummaries does for a provider
        }
        return []
      }

      const { status, body } = await post(
        payload({
          productsSold: [{ id: brush.id, quantity: 2 }],
          balances: [{ method: 'it_cash', amount: 3000 }],
        })
      )

      expect(status, JSON.stringify(body)).toBe(200)
      expect(await stockOf(tx, brush.id)).toBe(18)
      const [report] = await reportsOn(tx)
      expect(report.moduleSummaries).toEqual([])
    })
  })

  // (6) Restocks.
  it('restocks a retail product by its id, and resolves an entry with no id by its name (capitals ignored)', async () => {
    await inSandbox(async (tx) => {
      const byId = await makeProduct(tx, { name: `IT Store ById ${tag()}`, stockQuantity: 10 })
      const byName = await makeProduct(tx, {
        name: `IT Store Gloves ${tag().toUpperCase()}`,
        stockQuantity: 3,
      })
      await tx.insert(dailyRestockDrafts).values({
        date: DAY,
        inventoryId: null,
        inventoryType: 'product',
        name: byName.name,
        quantityAdded: 7,
      })

      const { status, body } = await post(
        payload({
          restockedItems: [
            {
              inventoryId: byId.id,
              inventoryType: 'product',
              name: 'Floss (as the restock draft called it)',
              quantityAdded: 5,
            },
            {
              inventoryId: null,
              inventoryType: 'product',
              name: byName.name.toLowerCase(),
              quantityAdded: 7,
            },
          ],
        })
      )

      expect(status, JSON.stringify(body)).toBe(200)
      expect(await stockOf(tx, byId.id)).toBe(15)
      expect(await stockOf(tx, byName.id)).toBe(10)
      // What the report keeps says which item received the stock.
      const [report] = await reportsOn(tx)
      expect(
        (report.restockedItems as Array<{ inventoryId: string | null }>).map((r) => r.inventoryId)
      ).toEqual([byId.id, byName.id])
      expect(body.data?.restockedItems.map((r) => r.inventoryId)).toEqual([byId.id, byName.id])
      // The draft is applied: it is cleared with the report.
      expect(
        await tx.select().from(dailyRestockDrafts).where(eq(dailyRestockDrafts.date, DAY))
      ).toEqual([])
    })
  })

  it('refuses a restock that names no item in stock, or an item id that is gone, or a name that fits two items, and saves nothing', async () => {
    await inSandbox(async (tx) => {
      const twin = `IT Store Twin ${tag()}`
      const first = await makeProduct(tx, { name: twin, stockQuantity: 10 })
      await makeProduct(tx, { name: twin.toUpperCase(), stockQuantity: 10 })
      const kept = await makeProduct(tx, { stockQuantity: 10 })
      const draft = {
        date: DAY,
        inventoryId: null,
        inventoryType: 'product',
        name: 'Nope',
        quantityAdded: 5,
      }
      await tx.insert(dailyRestockDrafts).values(draft)
      const sentence = (name: string) =>
        `The restock of "${name}" names no item in stock: remove it or pick the item.`

      // A good restock beside a bad one: neither is applied.
      const noName = await post(
        payload({
          restockedItems: [
            { inventoryId: kept.id, name: kept.name, quantityAdded: 5 },
            { inventoryId: null, name: 'Nope', quantityAdded: 5 },
          ],
        })
      )
      expect(noName.status).toBe(400)
      expect(noName.body.error).toBe(sentence('Nope'))

      const goneId = await post(
        payload({
          restockedItems: [{ inventoryId: randomUUID(), name: 'Vanished', quantityAdded: 5 }],
        })
      )
      expect(goneId.status).toBe(400)
      expect(goneId.body.error).toBe(sentence('Vanished'))

      const ambiguous = await post(
        payload({ restockedItems: [{ inventoryId: null, name: twin, quantityAdded: 5 }] })
      )
      expect(ambiguous.status).toBe(400)
      expect(ambiguous.body.error).toBe(sentence(twin))

      expect(await reportsOn(tx)).toEqual([])
      expect(await stockOf(tx, kept.id)).toBe(10)
      expect(await stockOf(tx, first.id)).toBe(10)
      // The draft is still there to be removed or fixed.
      expect(
        await tx.select().from(dailyRestockDrafts).where(eq(dailyRestockDrafts.date, DAY))
      ).toHaveLength(1)
    })
  })
})

// (7) Concurrent submits. They need real connections that can see each other, so they COMMIT their fixtures
// and sweep them before and after. Each is held at the lock it is about until two sessions are provably waiting
// on a lock, then both are let go together, so the outcome never depends on how the two requests happen to
// interleave: without the lock under test the two would already be through it.
describe.skipIf(noDb)('POST /api/reports - concurrent submits (Task 8.21-D1)', () => {
  const DAY_A = '2097-06-14'
  const DAY_B = '2097-06-15'
  const SWEEP_FROM = new Date(`${RACE_DAY}T00:00:00Z`)
  const SWEEP_TO = new Date('2097-06-16T00:00:00Z')

  const sweep = async () => {
    const db = getTestDb()
    await db
      .delete(dailyReports)
      .where(and(gte(dailyReports.reportDate, SWEEP_FROM), lt(dailyReports.reportDate, SWEEP_TO)))
    const leaked = await db
      .select({ id: items.id })
      .from(items)
      .where(like(items.name, 'IT Store Race %'))
    if (leaked.length > 0) {
      const ids = leaked.map((row) => row.id)
      await db.delete(sales).where(inArray(sales.itemId, ids))
      await db.delete(items).where(inArray(items.id, ids))
    }
  }
  // Swept after every test too: the reports of one test would answer the next one's days with a 409.
  beforeAll(sweep)
  afterEach(sweep)
  afterAll(sweep)

  /** Hold what `lock` takes from a transaction of its own; the returned function lets it go. */
  async function holdTransaction(lock: (tx: DB) => Promise<unknown>): Promise<() => Promise<void>> {
    let open!: () => void
    const opened = new Promise<void>((resolve) => {
      open = resolve
    })
    let held!: () => void
    const isHeld = new Promise<void>((resolve) => {
      held = resolve
    })
    const holder = getTestDb().transaction(async (tx) => {
      await lock(tx as unknown as DB)
      held()
      await opened
    })
    holder.catch(() => held())
    await isHeld
    return async () => {
      open()
      await holder
    }
  }

  /** Send the submits, let them reach the held lock, release it, and answer what they answered. */
  async function raceBehind(
    release: () => Promise<void>,
    send: () => Array<ReturnType<typeof post>>,
    what: string
  ) {
    let requests: Array<ReturnType<typeof post>> = []
    try {
      requests = send()
      try {
        await waitForBlockedSessions(2)
      } catch (error) {
        throw new Error(`the two submits never waited for ${what}: ${(error as Error).message}`)
      }
    } catch (error) {
      await release()
      await Promise.allSettled(requests)
      throw error
    }
    await release()
    return Promise.all(requests)
  }

  /** A product that costs nothing, so a committed sale of it posts nothing to the books. */
  const makeFreeProduct = async (name: string, stockQuantity: number) => {
    const [row] = await getTestDb()
      .insert(items)
      .values({ name, sellable: true, source: 'product', stockQuantity, price: 0, costPrice: 0 })
      .returning()
    return row
  }

  it('make exactly ONE report of one day: the day is locked, and the second submit answers 409 instead of passing the duplicate check beside the first', async () => {
    const userId = await anyUserId(getTestDb())
    mockUser(userId)
    const body = payload({}, RACE_DAY)

    const release = await holdTransaction((tx) =>
      tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`daily-report:${RACE_DAY}`}))`)
    )
    const answers = await raceBehind(
      release,
      () => [post(body), post(body)],
      `the day's advisory lock (daily-report:${RACE_DAY})`
    )

    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
    const refused = answers.find((a) => a.status === 409)
    expect(refused?.body.error).toBe('A report for this date already exists.')
    const rows = await getTestDb()
      .select({ id: dailyReports.id })
      .from(dailyReports)
      .where(
        and(
          gte(dailyReports.reportDate, SWEEP_FROM),
          lt(dailyReports.reportDate, new Date('2097-06-13T00:00:00Z'))
        )
      )
    expect(rows).toHaveLength(1)
  })

  it('two reports of different days that sell the last of one product take turns on its row: one sells it, the other is told there is none left', async () => {
    const db = getTestDb()
    mockUser(await anyUserId(db))
    const last = await makeFreeProduct(`IT Store Race Last ${tag()}`, 5)
    const sell = (day: string) =>
      post(payload({ productsSold: [{ id: last.id, quantity: 5 }] }, day))

    const release = await holdTransaction((tx) =>
      tx.execute(sql`SELECT id FROM items WHERE id = ${last.id} FOR UPDATE`)
    )
    const answers = await raceBehind(
      release,
      () => [sell(DAY_A), sell(DAY_B)],
      'the row of the product they both sell'
    )

    // The outcome that must hold whatever protects it: the stock never goes below zero. (Two things now keep it
    // there: the locking read, and the guarded decrement of fix round 1; the next test pins the lock on its own.)
    expect(answers.map((a) => a.status).sort()).toEqual([200, 400])
    const refused = answers.find((a) => a.status === 400)
    expect(refused?.body.error).toBe(`Not enough stock of "${last.name}": 0 available, 5 asked.`)
    const [after] = await db
      .select({ n: items.stockQuantity })
      .from(items)
      .where(eq(items.id, last.id))
    expect(after.n).toBe(0)
    expect(
      await db.select({ id: sales.id }).from(sales).where(eq(sales.itemId, last.id))
    ).toHaveLength(1)
  })

  // The items a submit touches are locked in ONE read, so two submits that share items cannot lock them in
  // opposite orders. Without that read each one locks its items one by one, as its lines come, and two reports
  // that sell the same products in opposite order deadlock: Postgres aborts one of them (a 500). The guarded
  // decrement does not help here (it only waits for the row), so this is what the lock is for.
  //
  // The deadlock is forced, not hoped for: a third item Z is held from outside and both reports sell it BETWEEN
  // their two other items (A: X, Z, Y; B: Y, Z, X). With no locking read A has taken X and B has taken Y before
  // either reaches Z; when Z is let go, A wants Y and B wants X.
  it('two reports of different days that sell the same products in opposite order both go through: the items are locked in one ordered read', async () => {
    const db = getTestDb()
    mockUser(await anyUserId(db))
    const x = await makeFreeProduct(`IT Store Race Order X ${tag()}`, 5)
    const y = await makeFreeProduct(`IT Store Race Order Y ${tag()}`, 5)
    const z = await makeFreeProduct(`IT Store Race Order Z ${tag()}`, 5)
    const sell = (day: string, order: Array<{ id: string }>) =>
      post(payload({ productsSold: order.map(({ id }) => ({ id, quantity: 1 })) }, day))

    const release = await holdTransaction((tx) =>
      tx.execute(sql`SELECT id FROM items WHERE id = ${z.id} FOR UPDATE`)
    )
    const answers = await raceBehind(
      release,
      () => [sell(DAY_A, [x, z, y]), sell(DAY_B, [y, z, x])],
      'the row of the item both reports sell between their other two'
    )

    expect(
      answers.map((a) => a.status),
      JSON.stringify(answers.map((a) => a.body))
    ).toEqual([200, 200])
    for (const item of [x, y, z]) {
      const [after] = await db
        .select({ n: items.stockQuantity })
        .from(items)
        .where(eq(items.id, item.id))
      expect(after.n).toBe(3)
    }
  })

  it('two reports of different days that name one legacy draft sale finalise it once: the stock comes off once', async () => {
    const db = getTestDb()
    mockUser(await anyUserId(db))
    const item = await makeFreeProduct(`IT Store Race Draft ${tag()}`, 10)
    const [draft] = await db
      .insert(sales)
      .values({
        itemId: item.id,
        quantity: 3,
        unitPrice: 0,
        costPrice: 0,
        totalAmount: 0,
        profit: 0,
        status: 'draft',
        saleDate: new Date(`${DAY_A}T08:00:00Z`),
      })
      .returning()
    const finalise = (day: string) => post(payload({ saleIds: [draft.id] }, day))

    const release = await holdTransaction((tx) =>
      tx.execute(sql`SELECT id FROM sales WHERE id = ${draft.id} FOR UPDATE`)
    )
    const answers = await raceBehind(
      release,
      () => [finalise(DAY_A), finalise(DAY_B)],
      'the legacy draft sale they both name'
    )

    expect(answers.map((a) => a.status)).toEqual([200, 200])
    // Without the lock both read the draft as a draft, both finalise it, and the stock comes off twice (4).
    const [after] = await db
      .select({ n: items.stockQuantity })
      .from(items)
      .where(eq(items.id, item.id))
    expect(after.n).toBe(7)
    const [row] = await db.select().from(sales).where(eq(sales.id, draft.id))
    expect(row.status).toBe('submitted')
  })
})

// (8) Migration 0247 on real rows.
describe.skipIf(noDb)('migration 0247 on real rows (Task 8.21-D1)', () => {
  const FILE = join(resolve(__dirname, '../../migrations'), '0247_store_stock_in_items.sql')
  const statements = () =>
    readFileSync(FILE, 'utf8')
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean)
  /** The migration's own SQL, statement by statement, the way migrate.mjs runs it. */
  async function applyMigration(tx: DB) {
    for (const statement of statements()) await tx.execute(sql.raw(statement))
  }
  const sale = (
    tx: DB,
    itemId: string,
    quantity: number,
    unitPrice: number,
    costPrice: number,
    status = 'submitted'
  ) =>
    tx
      .insert(sales)
      .values({
        itemId,
        quantity,
        unitPrice,
        costPrice,
        totalAmount: unitPrice * quantity,
        profit: (unitPrice - costPrice) * quantity,
        status,
      })
      .returning()
      .then((rows) => rows[0])
  const itemRow = async (tx: DB, id: string) =>
    (await tx.select().from(items).where(eq(items.id, id)))[0]
  const saleRow = async (tx: DB, id: string) =>
    (await tx.select().from(sales).where(eq(sales.id, id)))[0]

  it('turns a 12-pack floss of 5 packs at GHS 70 a pack into 60 items at GHS 5.83, restates its stored sales, and leaves every other row alone - twice over', async () => {
    await withRollback(async (tx) => {
      const floss = await makeProduct(tx, {
        name: `IT Store Floss 12 ${tag()}`,
        stockQuantity: 5,
        quantityPerPack: 12,
        price: 1000,
        costPrice: 7000,
      })
      const first = await sale(tx, floss.id, 3, 1000, 7000)
      const second = await sale(tx, floss.id, 1, 1000, 7000)
      const draft = await sale(tx, floss.id, 2, 1000, 7000, 'draft')

      // A product with a pack of 1: untouched, and so is its sale.
      const single = await makeProduct(tx, {
        name: `IT Store Single ${tag()}`,
        stockQuantity: 7,
        quantityPerPack: 1,
        price: 1500,
        costPrice: 500,
      })
      const singleSale = await sale(tx, single.id, 2, 1500, 500)

      // A consumable with a pack of 6 is not retail: untouched.
      const [consumable] = await tx
        .insert(items)
        .values({
          name: `IT Store Consumable ${tag()}`,
          consumable: true,
          sellable: false,
          stockQuantity: 4,
          quantityPerPack: 6,
          costPrice: 1200,
        })
        .returning()

      // A retail pack with no cost: its stock is converted, its cost stays none, and its sale (cost 0) stays at 0 (0 / 10).
      const noCost = await makeProduct(tx, {
        name: `IT Store NoCost ${tag()}`,
        stockQuantity: 3,
        quantityPerPack: 10,
        price: 800,
        costPrice: null,
      })
      const noCostSale = await sale(tx, noCost.id, 2, 800, 0)

      // A pack product whose cost was EDITED after its sale (raised from 7000 to 8400 a pack): the sale is a
      // snapshot of the cost it had, so it keeps that cost, divided by the pack, and is not re-valued at the
      // item's new cost.
      const edited = await makeProduct(tx, {
        name: `IT Store Edited ${tag()}`,
        stockQuantity: 4,
        quantityPerPack: 12,
        price: 1000,
        costPrice: 8400,
      })
      const editedSale = await sale(tx, edited.id, 2, 1000, 7000)

      // A pack product whose cost was CLEARED after its sale (the form stores a cleared cost as NULL): the sale
      // still holds the cost per pack it was made at, so it is converted too, not left at the pack cost.
      const cleared = await makeProduct(tx, {
        name: `IT Store Cleared ${tag()}`,
        stockQuantity: 2,
        quantityPerPack: 12,
        price: 1000,
        costPrice: null,
      })
      const clearedSale = await sale(tx, cleared.id, 3, 1000, 7000)

      // An item that was sold once and is a consumable only now (not retail any more): neither it nor its sale is touched.
      const [wasRetail] = await tx
        .insert(items)
        .values({
          name: `IT Store WasRetail ${tag()}`,
          consumable: true,
          sellable: false,
          stockQuantity: 5,
          quantityPerPack: 6,
          price: 500,
          costPrice: 1200,
        })
        .returning()
      const wasRetailSale = await sale(tx, wasRetail.id, 1, 500, 1200)

      const check = async () => {
        // 5 packs of 12 = 60 items; 7000 a pack / 12 = 583 an item (rounded).
        expect(await itemRow(tx, floss.id)).toMatchObject({
          stockQuantity: 60,
          costPrice: 583,
          quantityPerPack: 1,
          price: 1000,
        })
        // The stored sales are restated to the cost of one item: profit = (1000 - 583) * quantity.
        expect(await saleRow(tx, first.id)).toMatchObject({
          costPrice: 583,
          profit: 1251,
          totalAmount: 3000,
          quantity: 3,
        })
        expect(await saleRow(tx, second.id)).toMatchObject({ costPrice: 583, profit: 417 })
        expect(await saleRow(tx, draft.id)).toMatchObject({
          costPrice: 583,
          profit: 834,
          status: 'draft',
        })

        expect(await itemRow(tx, single.id)).toMatchObject({
          stockQuantity: 7,
          costPrice: 500,
          quantityPerPack: 1,
        })
        expect(await saleRow(tx, singleSale.id)).toMatchObject({ costPrice: 500, profit: 2000 })

        expect(await itemRow(tx, consumable.id)).toMatchObject({
          stockQuantity: 4,
          costPrice: 1200,
          quantityPerPack: 6,
        })

        expect(await itemRow(tx, noCost.id)).toMatchObject({
          stockQuantity: 30,
          costPrice: null,
          quantityPerPack: 1,
        })
        expect(await saleRow(tx, noCostSale.id)).toMatchObject({ costPrice: 0, profit: 1600 })

        // Edited cost: 4 packs of 12 = 48 items at 8400 / 12 = 700 an item, but the sale (2 x 1000, cost 7000 a
        // pack when it was made) is restated at 7000 / 12 = 583, profit (1000 - 583) * 2 = 834: NOT at 700.
        expect(await itemRow(tx, edited.id)).toMatchObject({
          stockQuantity: 48,
          costPrice: 700,
          quantityPerPack: 1,
        })
        expect(await saleRow(tx, editedSale.id)).toMatchObject({
          costPrice: 583,
          profit: 834,
          totalAmount: 2000,
        })

        // Cleared cost: the item keeps no cost, and its sale (cost 7000 a pack) is converted all the same.
        expect(await itemRow(tx, cleared.id)).toMatchObject({
          stockQuantity: 24,
          costPrice: null,
          quantityPerPack: 1,
        })
        expect(await saleRow(tx, clearedSale.id)).toMatchObject({ costPrice: 583, profit: 1251 })

        // No longer retail: its pack, its stock and its stored sale stay as they were.
        expect(await itemRow(tx, wasRetail.id)).toMatchObject({
          stockQuantity: 5,
          costPrice: 1200,
          quantityPerPack: 6,
        })
        expect(await saleRow(tx, wasRetailSale.id)).toMatchObject({ costPrice: 1200, profit: -700 })
      }

      await applyMigration(tx)
      await check()

      // A second run finds no product with a pack above 1: nothing moves.
      await applyMigration(tx)
      await check()
    })
  })

  it('has no sellable item with a pack above 1 left in the whole table after it runs', async () => {
    await withRollback(async (tx) => {
      await makeProduct(tx, {
        name: `IT Store Any ${tag()}`,
        stockQuantity: 2,
        quantityPerPack: 24,
      })

      await applyMigration(tx)

      const left = await tx
        .select({ id: items.id })
        .from(items)
        .where(and(eq(items.sellable, true), sql`${items.quantityPerPack} > 1`))
      expect(left).toEqual([])
    })
  })
})
