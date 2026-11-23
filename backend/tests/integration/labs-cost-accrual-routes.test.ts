/**
 * Task 8.7 (P2-36) — the lab routes put the lab's cost on the books.
 *
 * `lab-cost-accrual.test.ts` proves the accrual itself. This file proves it is wired where the
 * receptionist meets it, with the real routes and the real database:
 *
 *   POST   /api/labs/cases                 books the cost when the case is ordered (and a failure does not
 *                                          fail the order: the case is booked by its next edit)
 *   PATCH  /api/labs/cases/:id             units / labCost change → a delta entry; cancelled with nothing
 *                                          paid → the cost comes back; a case never booked → booked in full
 *   DELETE /api/labs/cases/:id             the accrual comes back with the case (after the paid expense)
 *   POST   /api/labs/cases/:id/clear-expense   pays the lab: DR 2150 / CR cash; refuses wallet and insurance
 *   GET    /api/labs/cases/expense-ready   the lab bills still to pay (writes nothing)
 *   GET    /api/labs/cases                 no longer stamps old cases "ready" (the 14-day fallback is gone)
 *   DELETE /api/expenses/:id               a lab payment deleted on the Expenses page gives the case back
 *
 * Fix round 1 (the task review): once the lab is paid an ordinary edit changes nothing on the books (C1),
 * a deleted lab payment unlinks the case (I1), a month that is closed is said in the words of what was
 * being done (M1), and the guards around the books in PATCH and DELETE are pinned (M5).
 *
 * Each test runs in a `withRollback` sandbox and the routes are handed the sandbox (the `getDb` stand-in
 * below): nothing is committed, the walk database's own lab case is never changed, and a killed run
 * leaves nothing behind. The senders are mocked.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/labs-cost-accrual-routes.test.ts
 */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'

// The routes call `getDb(...)` themselves: while a test is inside its sandbox, hand them the transaction.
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
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
// The real accrual, wrapped so one test can make the order-time booking fail once and another the
// booking after an edit.
vi.mock('../../src/lib/lab-cost-accrual', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/lab-cost-accrual')>()
  return {
    ...actual,
    bookLabCaseCost: vi.fn(actual.bookLabCaseCost),
    syncLabCaseCostAfterEdit: vi.fn(actual.syncLabCaseCostAfterEdit),
  }
})

import { eq, sql } from 'drizzle-orm'
import { expenses, labBaseServices, labCases, labServices, labVendors } from '../../src/db/schema'
import { createAuditLog } from '../../src/lib/audit'
import { bookLabCaseCost, syncLabCaseCostAfterEdit } from '../../src/lib/lab-cost-accrual'
import { logError } from '../../src/lib/logger'
import { getOrCreatePeriodFor } from '../../src/lib/period-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import type { HonoEnv } from '../../src/lib/types'
import { expensesApp } from '../../src/routes/expenses'
import { labsApp } from '../../src/routes/labs'
import { anyUserId, makePatient } from './_fixtures'
import {
  caseRow,
  closeTodaysMonth,
  creditOn,
  debitOn,
  entryLines,
  isBalanced,
  labCostEntries,
  makeLabCase,
  mapLabWork,
  nets,
  reopenTodaysMonth,
  withPostingRollback,
} from './_lab-ledger'
import { noDb } from './_setup'

const COST = 40000
const PAY_OUT_SENTENCE = 'An expense is paid by cash, bank transfer, card or mobile money.'

interface Answer {
  error?: string
  warning?: string
}
interface CaseAnswer extends Answer {
  data: { id: string; costBookedAmount: number }
}
interface ClearAnswer extends Answer {
  data: {
    caseId: string
    expense: { id: string; category: string; amount: number; status: string }
  }
}
interface ListAnswer extends Answer {
  data: Array<{
    id: string
    caseNumber: string
    costBookedAmount: number
    vendor?: { name: string } | null
  }>
}

/** Call a route. A path that starts with `/api/` is used as it is; any other path is under `/api/labs`. */
async function send<T extends Answer = Answer>(method: string, path: string, body?: unknown) {
  const app = new Hono<HonoEnv>()
  app.route('/api/labs', labsApp)
  app.route('/api/expenses', expensesApp)
  const res = await app.request(path.startsWith('/api/') ? path : `/api/labs${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json().catch(() => ({}))) as T }
}

/** Run a test in the sandbox as an administrator, with a patient the case can be about. */
async function inSandbox(
  fn: (ctx: { tx: DB; userId: string; patientId: string }) => Promise<void>
): Promise<void> {
  await withPostingRollback(async (tx) => {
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
      await mapLabWork(tx, '5210')
      await fn({ tx, userId, patientId: await makePatient(tx, 'IT Lab Accrual') })
    } finally {
      sandbox.db = null
    }
  })
}

/** A case the way the routes find one: with a patient, so a status change can queue its reminder. */
const caseFor = (tx: DB, patientId: string, over: Parameters<typeof makeLabCase>[1] = {}) =>
  makeLabCase(tx, { patientId, ...over })

/** What a vendor offers for GHS 400.00 a unit: the rows `POST /cases` looks up. */
async function offering(tx: DB): Promise<{ vendorId: string; serviceId: string }> {
  const [vendor] = await tx
    .insert(labVendors)
    .values({ name: `IT Vendor ${randomUUID().slice(0, 8)}`, type: 'external' })
    .returning({ id: labVendors.id })
  const [base] = await tx
    .insert(labBaseServices)
    .values({ name: `IT Base ${randomUUID().slice(0, 8)}`, unitType: 'per_tooth' })
    .returning({ id: labBaseServices.id })
  const [service] = await tx
    .insert(labServices)
    .values({ vendorId: vendor.id, baseServiceId: base.id, regularCost: COST })
    .returning({ id: labServices.id })
  return { vendorId: vendor.id, serviceId: service.id }
}

describe.skipIf(noDb)('the lab routes book the lab cost (Task 8.7)', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => {
    sandbox.db = null
    // Back to the real booking: a one-time failure a test queued must not reach the next test.
    vi.mocked(bookLabCaseCost).mockReset()
    vi.mocked(syncLabCaseCostAfterEdit).mockReset()
  })

  it('POST /cases books the cost', async () => {
    await inSandbox(async ({ tx, patientId }) => {
      const { vendorId, serviceId } = await offering(tx)

      const { status, json } = await send<CaseAnswer>('POST', '/cases', {
        vendorId,
        serviceId,
        domain: 'internal',
        patientId,
        units: [{ label: '#11', cost: COST }],
        patientCharge: 90000,
      })

      expect(status, JSON.stringify(json)).toBe(200)
      const id = json.data.id
      // The patient is invoiced as before …
      const row = await caseRow(tx, id)
      expect(row.invoiceId).not.toBeNull()
      // … and the lab's cost is booked now, not when somebody clears it.
      expect(row.labCost).toBe(COST)
      expect(row.costBookedAt).not.toBeNull()
      expect(row.costBookedAmount).toBe(COST)
      expect(json.data.costBookedAmount).toBe(COST)
      const lines = await entryLines(tx, 'lab_case_cost', id)
      expect(lines).toHaveLength(2)
      expect(isBalanced(lines ?? [])).toBe(true)
      expect(debitOn(lines ?? [], '5210')).toBe(COST)
      expect(creditOn(lines ?? [], '2150')).toBe(COST)
    })
  })

  it('a failing booking does not fail the order, and the case is booked by its next edit', async () => {
    await inSandbox(async ({ tx, patientId }) => {
      const { vendorId, serviceId } = await offering(tx)
      vi.mocked(bookLabCaseCost).mockRejectedValueOnce(new Error('the books are down'))

      const { status, json } = await send<CaseAnswer>('POST', '/cases', {
        vendorId,
        serviceId,
        domain: 'internal',
        patientId,
        units: [{ label: '#11', cost: COST }],
        patientCharge: 90000,
      })

      // The case exists and was invoiced; nothing was booked, and the failure was logged.
      expect(status, JSON.stringify(json)).toBe(200)
      const id = json.data.id
      const row = await caseRow(tx, id)
      expect(row.invoiceId).not.toBeNull()
      expect(row.costBookedAt).toBeNull()
      expect(await entryLines(tx, 'lab_case_cost', id)).toBeNull()
      expect(logError).toHaveBeenCalledWith(expect.any(Error), expect.anything())

      // Its next edit of the cost books it in full.
      const edit = await send('PATCH', `/cases/${id}`, { labCost: COST })
      expect(edit.status).toBe(200)
      expect((await caseRow(tx, id)).costBookedAmount).toBe(COST)
      expect(debitOn((await entryLines(tx, 'lab_case_cost', id)) ?? [], '5210')).toBe(COST)
    })
  })

  it('PATCH units / labCost posts the delta (lowering the cost posts the reverse delta)', async () => {
    await inSandbox(async ({ tx, userId, patientId }) => {
      const lc = await caseFor(tx, patientId)
      await bookLabCaseCost(tx, lc.id, userId)

      // Raise it to 450.00 by its units.
      const up = await send('PATCH', `/cases/${lc.id}`, { units: [{ label: '#11', cost: 45000 }] })
      expect(up.status, JSON.stringify(up.json)).toBe(200)
      let entries = await labCostEntries(tx, lc.caseNumber)
      expect(entries).toHaveLength(2)
      expect(debitOn(entries[1].lines, '5210')).toBe(5000)
      expect(creditOn(entries[1].lines, '2150')).toBe(5000)
      expect((await caseRow(tx, lc.id)).costBookedAmount).toBe(45000)

      // Lower it to 420.00 by labCost.
      const down = await send('PATCH', `/cases/${lc.id}`, { labCost: 42000 })
      expect(down.status).toBe(200)
      entries = await labCostEntries(tx, lc.caseNumber)
      expect(entries).toHaveLength(3)
      expect(debitOn(entries[2].lines, '2150')).toBe(3000)
      expect(creditOn(entries[2].lines, '5210')).toBe(3000)
      expect((await caseRow(tx, lc.id)).costBookedAmount).toBe(42000)
      expect(await nets(tx, lc.caseNumber)).toMatchObject({ '5210': 42000, '2150': -42000 })

      // An edit that is not the cost or the status books nothing.
      const note = await send('PATCH', `/cases/${lc.id}`, { notes: 'Shade A2' })
      expect(note.status).toBe(200)
      expect(await labCostEntries(tx, lc.caseNumber)).toHaveLength(3)
    })
  })

  it('PATCH status cancelled on an unpaid case reverses', async () => {
    await inSandbox(async ({ tx, userId, patientId }) => {
      const lc = await caseFor(tx, patientId)
      await bookLabCaseCost(tx, lc.id, userId)

      const { status, json } = await send('PATCH', `/cases/${lc.id}`, { status: 'cancelled' })

      expect(status, JSON.stringify(json)).toBe(200)
      const totals = await nets(tx, lc.caseNumber)
      expect(totals['2150']).toBe(0)
      expect(totals['5210']).toBe(0)
      const row = await caseRow(tx, lc.id)
      expect(row.costBookedAt).toBeNull()
      expect(row.costBookedAmount).toBe(0)
      expect(row.status).toBe('cancelled')

      // Bringing it back books the cost again.
      const back = await send('PATCH', `/cases/${lc.id}`, { status: 'sent' })
      expect(back.status).toBe(200)
      expect((await caseRow(tx, lc.id)).costBookedAmount).toBe(COST)
      expect(await nets(tx, lc.caseNumber)).toMatchObject({ '5210': COST, '2150': -COST })
    })
  })

  it('PATCH status cancelled on a paid case leaves the books', async () => {
    await inSandbox(async ({ tx, userId, patientId }) => {
      const lc = await caseFor(tx, patientId)
      await bookLabCaseCost(tx, lc.id, userId)
      const paid = await send<ClearAnswer>('POST', `/cases/${lc.id}/clear-expense`, {
        paymentMethod: 'cash',
      })
      expect(paid.status, JSON.stringify(paid.json)).toBe(200)
      const expenseId = paid.json.data.expense.id
      const before = await nets(tx, lc.caseNumber, [expenseId])

      const { status } = await send('PATCH', `/cases/${lc.id}`, { status: 'cancelled' })

      expect(status).toBe(200)
      expect(await nets(tx, lc.caseNumber, [expenseId])).toEqual(before)
      expect((await caseRow(tx, lc.id)).costBookedAmount).toBe(COST)
    })
  })

  it('DELETE of a booked-and-cleared case nets 2150 and 5210 to zero', async () => {
    await inSandbox(async ({ tx, userId, patientId }) => {
      const lc = await caseFor(tx, patientId)
      await bookLabCaseCost(tx, lc.id, userId)
      const paid = await send<ClearAnswer>('POST', `/cases/${lc.id}/clear-expense`, {
        paymentMethod: 'cash',
      })
      expect(paid.status, JSON.stringify(paid.json)).toBe(200)
      const expenseId = paid.json.data.expense.id
      // Before the delete the lab is paid: 5210 carries the cost, 2150 is clear.
      const beforeDelete = await nets(tx, lc.caseNumber, [expenseId])
      expect(beforeDelete['5210']).toBe(COST)
      expect(beforeDelete['2150']).toBe(0)

      const { status, json } = await send('DELETE', `/cases/${lc.id}`)

      expect(status, JSON.stringify(json)).toBe(200)
      expect(await tx.select().from(labCases).where(eq(labCases.id, lc.id))).toEqual([])
      expect(await tx.select().from(expenses).where(eq(expenses.id, expenseId))).toEqual([])
      const totals = await nets(tx, lc.caseNumber, [expenseId])
      expect(totals['2150']).toBe(0)
      expect(totals['5210']).toBe(0)
      // Every account the case touched is back where it was, the cash the lab was paid from included.
      for (const net of Object.values(totals)) expect(net).toBe(0)
    })
  })

  it('DELETE of an unpaid booked case takes the cost off the books, and one never booked posts nothing', async () => {
    await inSandbox(async ({ tx, userId, patientId }) => {
      const booked = await caseFor(tx, patientId)
      await bookLabCaseCost(tx, booked.id, userId)
      const never = await caseFor(tx, patientId)

      expect((await send('DELETE', `/cases/${booked.id}`)).status).toBe(200)
      expect((await send('DELETE', `/cases/${never.id}`)).status).toBe(200)

      const totals = await nets(tx, booked.caseNumber)
      expect(totals['2150']).toBe(0)
      expect(totals['5210']).toBe(0)
      expect(await labCostEntries(tx, never.caseNumber)).toEqual([])
    })
  })

  it('DELETE is refused whole when the cost cannot be taken back, and the case stays', async () => {
    await inSandbox(async ({ tx, userId, patientId }) => {
      const lc = await caseFor(tx, patientId)
      await bookLabCaseCost(tx, lc.id, userId)
      await closeTodaysMonth(tx)

      const { status, json } = await send('DELETE', `/cases/${lc.id}`)

      expect(status).toBe(409)
      expect(String(json.error)).toMatch(/closed/i)
      expect((await caseRow(tx, lc.id)).costBookedAmount).toBe(COST)
    })
  })

  it('clear-expense refuses wallet and insurance with the pay-out sentence', async () => {
    await inSandbox(async ({ tx, userId, patientId }) => {
      const lc = await caseFor(tx, patientId)
      await bookLabCaseCost(tx, lc.id, userId)
      const before = await nets(tx, lc.caseNumber)

      for (const paymentMethod of ['wallet', 'insurance', 'Wallet Credit']) {
        const { status, json } = await send('POST', `/cases/${lc.id}/clear-expense`, {
          paymentMethod,
        })
        expect(status, paymentMethod).toBe(400)
        expect(json.error).toBe(PAY_OUT_SENTENCE)
      }

      // Nothing was recorded or posted, and the lab bill is still to be paid.
      expect(await tx.select().from(expenses).where(eq(expenses.linkedEntityId, lc.id))).toEqual([])
      expect((await caseRow(tx, lc.id)).externalExpenseId).toBeNull()
      expect(await nets(tx, lc.caseNumber)).toEqual(before)

      // A method a lab can be paid by goes through.
      const ok = await send('POST', `/cases/${lc.id}/clear-expense`, {
        paymentMethod: 'bank_transfer',
      })
      expect(ok.status, JSON.stringify(ok.json)).toBe(200)
    })
  })

  it('clear-expense pays the lab: the answer is the expense, and the books show DR 2150 / CR cash', async () => {
    await inSandbox(async ({ tx, userId, patientId }) => {
      const lc = await caseFor(tx, patientId)
      await bookLabCaseCost(tx, lc.id, userId)

      const { status, json } = await send<ClearAnswer>('POST', `/cases/${lc.id}/clear-expense`, {
        paymentMethod: 'cash',
      })

      expect(status, JSON.stringify(json)).toBe(200)
      expect(json.data.caseId).toBe(lc.id)
      expect(json.data.expense).toMatchObject({
        category: 'lab_work',
        amount: COST,
        status: 'paid',
      })
      const lines = await entryLines(tx, 'expense', json.data.expense.id)
      expect(debitOn(lines ?? [], '2150')).toBe(COST)
      expect((lines ?? []).filter((l) => l.code === '5210')).toEqual([])
      expect((await caseRow(tx, lc.id)).externalExpenseId).toBe(json.data.expense.id)

      // Paying twice is refused, as it always was.
      const again = await send('POST', `/cases/${lc.id}/clear-expense`, { paymentMethod: 'cash' })
      expect(again.status).toBe(400)
      expect(String(again.json.error)).toMatch(/already cleared/i)
    })
  })

  it('adjust and reverse on a case cleared the old way (externalExpenseId set, costBookedAt null) post nothing', async () => {
    await inSandbox(async ({ tx, patientId }) => {
      const lc = await caseFor(tx, patientId, { externalExpenseId: randomUUID() })

      const raise = await send('PATCH', `/cases/${lc.id}`, {
        units: [{ label: '#11', cost: 45000 }],
      })
      const cancel = await send('PATCH', `/cases/${lc.id}`, { status: 'cancelled' })
      const back = await send('PATCH', `/cases/${lc.id}`, { status: 'sent' })

      expect([raise.status, cancel.status, back.status]).toEqual([200, 200, 200])
      expect(await labCostEntries(tx, lc.caseNumber)).toEqual([])
      const row = await caseRow(tx, lc.id)
      expect(row.costBookedAt).toBeNull()
      expect(row.costBookedAmount).toBe(0)
      expect(row.labCost).toBe(45000)
    })
  })

  it('a case never booked (the order-time booking failed) is booked in full by its next edit', async () => {
    await inSandbox(async ({ tx, patientId }) => {
      const byCost = await caseFor(tx, patientId)
      const byStatus = await caseFor(tx, patientId, { labCost: 25000 })
      expect(byCost.costBookedAt).toBeNull()

      // An edit that is neither the cost nor the status books nothing.
      await send('PATCH', `/cases/${byCost.id}`, { notes: 'Shade A2' })
      expect(await labCostEntries(tx, byCost.caseNumber)).toEqual([])

      // The next edit of the cost books the WHOLE cost (not just the change) …
      const a = await send('PATCH', `/cases/${byCost.id}`, { labCost: 41000 })
      expect(a.status, JSON.stringify(a.json)).toBe(200)
      const entries = await labCostEntries(tx, byCost.caseNumber)
      expect(entries).toHaveLength(1)
      expect(debitOn(entries[0].lines, '5210')).toBe(41000)
      expect(creditOn(entries[0].lines, '2150')).toBe(41000)
      expect((await caseRow(tx, byCost.id)).costBookedAmount).toBe(41000)

      // … and so does the next change of status.
      const b = await send('PATCH', `/cases/${byStatus.id}`, { status: 'received' })
      expect(b.status).toBe(200)
      const row = await caseRow(tx, byStatus.id)
      expect(row.costBookedAmount).toBe(25000)
      expect(row.costBookedAt).not.toBeNull()
      expect(await nets(tx, byStatus.caseNumber)).toMatchObject({ '5210': 25000, '2150': -25000 })
    })
  })

  it('GET /cases/expense-ready lists the lab bills still to pay, and writes nothing', async () => {
    await inSandbox(async ({ tx, userId, patientId }) => {
      const unpaid = await caseFor(tx, patientId)
      const booked = await caseFor(tx, patientId)
      await bookLabCaseCost(tx, booked.id, userId)
      const paidTheOldWay = await caseFor(tx, patientId, { externalExpenseId: randomUUID() })
      const cancelled = await caseFor(tx, patientId, { status: 'cancelled' })
      const noCost = await caseFor(tx, patientId, { labCost: 0 })
      const costOnlyInLegacyColumn = await caseFor(tx, patientId, { labCost: null, cost: 18000 })
      const before = await caseRow(tx, unpaid.id)

      const { status, json } = await send<ListAnswer>('GET', '/cases/expense-ready')

      expect(status, JSON.stringify(json)).toBe(200)
      const ids = json.data.map((r) => r.id)
      // Owed and not paid: listed, whether or not the cost has been booked. Paid, cancelled or free: not.
      expect(ids).toEqual(expect.arrayContaining([unpaid.id, booked.id, costOnlyInLegacyColumn.id]))
      expect(ids).not.toContain(paidTheOldWay.id)
      expect(ids).not.toContain(cancelled.id)
      expect(ids).not.toContain(noCost.id)
      // The row carries what the screen needs to name the bill.
      const row = json.data.find((r) => r.id === booked.id)
      expect(row).toMatchObject({ caseNumber: booked.caseNumber, costBookedAmount: COST })
      expect(row?.vendor?.name).toMatch(/^IT Vendor /)
      // A read is a read: nothing on the case moved.
      const after = await caseRow(tx, unpaid.id)
      expect(after.expenseReadyAt).toBeNull()
      expect(after.updatedAt).toEqual(before.updatedAt)
    })
  })

  it('reading the cases no longer stamps an old one "ready" (the 14-day fallback is gone)', async () => {
    await inSandbox(async ({ tx, patientId }) => {
      const old = await caseFor(tx, patientId, {
        createdAt: new Date(Date.now() - 20 * 24 * 60 * 60 * 1000),
      })

      const list = await send('GET', `/cases?q=${encodeURIComponent(old.caseNumber)}`)
      const toPay = await send<ListAnswer>('GET', '/cases/expense-ready')

      expect(list.status).toBe(200)
      expect(toPay.status).toBe(200)
      expect(toPay.json.data.map((r) => r.id)).toContain(old.id)
      expect((await caseRow(tx, old.id)).expenseReadyAt).toBeNull()
    })
  })

  // ── Fix round 1 (the task review) ───────────────────────────────────────────────────────────────

  // C1: once the lab is paid the books follow the payment. `clear-expense` trues the booked amount up
  // to what was PAID, which can differ from the case's cost; an ordinary edit that re-targeted it to
  // the cost would undo the true-up and leave a debit on 2150 that nobody can clear.
  it('once the lab is paid, an ordinary edit changes nothing on the books (the true-up is not undone)', async () => {
    await inSandbox(async ({ tx, userId, patientId }) => {
      const lc = await caseFor(tx, patientId)
      await bookLabCaseCost(tx, lc.id, userId)
      // The lab is paid 450.00 for a case that costs 400.00: the booking is trued up to what was paid.
      const paid = await send<ClearAnswer>('POST', `/cases/${lc.id}/clear-expense`, {
        amount: 45000,
        paymentMethod: 'cash',
      })
      expect(paid.status, JSON.stringify(paid.json)).toBe(200)
      const expenseId = paid.json.data.expense.id
      const books = async () => ({
        nets: await nets(tx, lc.caseNumber, [expenseId]),
        entries: (await labCostEntries(tx, lc.caseNumber)).length,
        booked: (await caseRow(tx, lc.id)).costBookedAmount,
      })
      const settled = await books()
      expect(settled.nets['2150']).toBe(0)
      expect(settled.nets['5210']).toBe(45000)
      expect(settled.entries).toBe(2)
      expect(settled.booked).toBe(45000)

      for (const edit of [
        { status: 'received' },
        // The Edit-case form sends the units on every save, changed or not.
        { units: [{ label: '#11', cost: COST }] },
        { labCost: 42000 },
        // A cost edited to the exact amount paid has nothing to follow either.
        { labCost: 45000 },
        { status: 'sent', units: [{ label: '#11', cost: 45000 }] },
      ]) {
        const { status } = await send('PATCH', `/cases/${lc.id}`, edit)
        expect(status, JSON.stringify(edit)).toBe(200)
        expect(await books(), JSON.stringify(edit)).toEqual(settled)
        // The audit row says why the books did not move.
        expect(vi.mocked(createAuditLog).mock.lastCall?.[1], JSON.stringify(edit)).toMatchObject({
          action: 'update',
          changes: { costAccrual: { action: 'none', reason: 'paid' } },
        })
      }
    })
  })

  // I1: the payment is the only "paid" signal the case has (`externalExpenseId`, no foreign key). A
  // payment deleted on the Expenses page used to leave the case pointing at nothing: hidden from the
  // list of bills to pay and "already cleared", while 2150 showed the debt again.
  it('deleting the lab payment on the Expenses page gives the case back', async () => {
    await inSandbox(async ({ tx, userId, patientId }) => {
      const lc = await caseFor(tx, patientId)
      await bookLabCaseCost(tx, lc.id, userId)
      const paid = await send<ClearAnswer>('POST', `/cases/${lc.id}/clear-expense`, {
        paymentMethod: 'cash',
      })
      expect(paid.status, JSON.stringify(paid.json)).toBe(200)
      const expenseId = paid.json.data.expense.id

      const removed = await send('DELETE', `/api/expenses/${expenseId}`)

      expect(removed.status, JSON.stringify(removed.json)).toBe(200)
      // The case is unpaid again: the link is gone, the booking stands, and it is back on the list.
      const row = await caseRow(tx, lc.id)
      expect(row.externalExpenseId).toBeNull()
      expect(row.costBookedAt).not.toBeNull()
      expect(row.costBookedAmount).toBe(COST)
      const list = await send<ListAnswer>('GET', '/cases/expense-ready')
      expect(list.json.data.map((r) => r.id)).toContain(lc.id)
      // The debt shows on 2150 again (the payment is reversed, the cost is still booked) ...
      const owed = await nets(tx, lc.caseNumber, [expenseId])
      expect(owed['2150']).toBe(-COST)
      expect(owed['5210']).toBe(COST)
      // ... and the lab can be paid again.
      const again = await send<ClearAnswer>('POST', `/cases/${lc.id}/clear-expense`, {
        paymentMethod: 'cash',
      })
      expect(again.status, JSON.stringify(again.json)).toBe(200)
      const settled = await nets(tx, lc.caseNumber, [expenseId, again.json.data.expense.id])
      expect(settled['2150']).toBe(0)
      expect(settled['5210']).toBe(COST)
    })
  })

  it('deleting an expense that is not the payment of the case leaves the case paid', async () => {
    await inSandbox(async ({ tx, userId, patientId }) => {
      const lc = await caseFor(tx, patientId)
      await bookLabCaseCost(tx, lc.id, userId)
      const paid = await send<ClearAnswer>('POST', `/cases/${lc.id}/clear-expense`, {
        paymentMethod: 'cash',
      })
      expect(paid.status, JSON.stringify(paid.json)).toBe(200)
      // One that names the case without being the payment it was paid with, and one that names nothing.
      const [stray] = await tx
        .insert(expenses)
        .values({
          category: 'lab_work',
          amount: 1000,
          status: 'paid',
          paymentMethod: 'cash',
          linkedEntityType: 'lab_case',
          linkedEntityId: lc.id,
          createdById: userId,
        })
        .returning({ id: expenses.id })
      const [plain] = await tx
        .insert(expenses)
        .values({
          category: 'it_other',
          amount: 500,
          status: 'paid',
          paymentMethod: 'cash',
          createdById: userId,
        })
        .returning({ id: expenses.id })

      expect((await send('DELETE', `/api/expenses/${stray.id}`)).status).toBe(200)
      expect((await send('DELETE', `/api/expenses/${plain.id}`)).status).toBe(200)

      expect((await caseRow(tx, lc.id)).externalExpenseId).toBe(paid.json.data.expense.id)
    })
  })

  // M1 / M5: what a closed month stopped is said in the words of what was being done.
  it('a cancel in a closed month answers with a warning that the cost is still on the books, and nothing is half-done', async () => {
    await inSandbox(async ({ tx, userId, patientId }) => {
      const lc = await caseFor(tx, patientId)
      await bookLabCaseCost(tx, lc.id, userId)
      const before = await nets(tx, lc.caseNumber)
      await closeTodaysMonth(tx)

      const { status, json } = await send('PATCH', `/cases/${lc.id}`, { status: 'cancelled' })

      expect(status, JSON.stringify(json)).toBe(200)
      expect(json.warning).toMatch(/cancelled/i)
      expect(json.warning).toMatch(/still on the books/i)
      expect(json.warning).not.toMatch(/could not be booked/i)
      // The cancellation is saved; the books did not move.
      const row = await caseRow(tx, lc.id)
      expect(row.status).toBe('cancelled')
      expect(row.costBookedAt).not.toBeNull()
      expect(row.costBookedAmount).toBe(COST)
      expect(await nets(tx, lc.caseNumber)).toEqual(before)
      expect(await labCostEntries(tx, lc.caseNumber)).toHaveLength(1)

      // Once the month is open, saving the cancellation again takes the cost back.
      await reopenTodaysMonth(tx)
      const retry = await send('PATCH', `/cases/${lc.id}`, { status: 'cancelled' })
      expect(retry.status).toBe(200)
      expect(retry.json.warning).toBeUndefined()
      const totals = await nets(tx, lc.caseNumber)
      expect(totals['2150']).toBe(0)
      expect(totals['5210']).toBe(0)
      expect((await caseRow(tx, lc.id)).costBookedAt).toBeNull()
    })
  })

  it('an edit of the cost in a closed month says the change could not be booked, and the next edit books the whole difference', async () => {
    await inSandbox(async ({ tx, userId, patientId }) => {
      const lc = await caseFor(tx, patientId)
      await bookLabCaseCost(tx, lc.id, userId)
      await closeTodaysMonth(tx)

      const { status, json } = await send('PATCH', `/cases/${lc.id}`, { labCost: 45000 })

      expect(status, JSON.stringify(json)).toBe(200)
      expect(json.warning).toMatch(/change to the lab's cost could not be booked/i)
      const saved = await caseRow(tx, lc.id)
      expect(saved.labCost).toBe(45000)
      expect(saved.costBookedAmount).toBe(COST)

      await reopenTodaysMonth(tx)
      const next = await send('PATCH', `/cases/${lc.id}`, { labCost: 45000 })
      expect(next.status).toBe(200)
      expect(next.json.warning).toBeUndefined()
      expect((await caseRow(tx, lc.id)).costBookedAmount).toBe(45000)
      expect(await nets(tx, lc.caseNumber)).toMatchObject({ '5210': 45000, '2150': -45000 })
    })
  })

  it('an order in a closed month succeeds, books nothing and says so', async () => {
    await inSandbox(async ({ tx, patientId }) => {
      const { vendorId, serviceId } = await offering(tx)
      await closeTodaysMonth(tx)

      // No patient charge, so no invoice is made: only the lab's cost is in question.
      const { status, json } = await send<CaseAnswer>('POST', '/cases', {
        vendorId,
        serviceId,
        domain: 'internal',
        patientId,
        units: [{ label: '#11', cost: COST }],
        patientCharge: 0,
      })

      expect(status, JSON.stringify(json)).toBe(200)
      expect(json.warning).toMatch(/could not be booked/i)
      expect(json.warning).toMatch(/closed/i)
      expect((await caseRow(tx, json.data.id)).costBookedAt).toBeNull()
      expect(await entryLines(tx, 'lab_case_cost', json.data.id)).toBeNull()
    })
  })

  // M5: the guards around the books in the PATCH and the DELETE.
  it('a sync that throws does not fail the edit: the case is saved, the failure is logged, the next edit books it', async () => {
    await inSandbox(async ({ tx, patientId }) => {
      const lc = await caseFor(tx, patientId)
      vi.mocked(syncLabCaseCostAfterEdit).mockRejectedValueOnce(new Error('the books are down'))

      const { status, json } = await send('PATCH', `/cases/${lc.id}`, {
        notes: 'Shade A2',
        labCost: 41000,
      })

      expect(status, JSON.stringify(json)).toBe(200)
      expect(logError).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({ context: expect.stringContaining('cost accrual') })
      )
      const saved = await caseRow(tx, lc.id)
      expect(saved.notes).toBe('Shade A2')
      expect(saved.labCost).toBe(41000)
      expect(saved.costBookedAt).toBeNull()

      const next = await send('PATCH', `/cases/${lc.id}`, { labCost: 41000 })
      expect(next.status).toBe(200)
      expect((await caseRow(tx, lc.id)).costBookedAmount).toBe(41000)
    })
  })

  it('DELETE of a paid case whose cost cannot be taken back leaves the payment as it was (one transaction)', async () => {
    await inSandbox(async ({ tx, userId, patientId }) => {
      // The lab was paid on a day in another, open month; today's month is the one that is closed, so
      // the payment can be reversed in its own month but the cost cannot be taken back today.
      const paidOn = '2001-02-10T10:00:00.000Z'
      await getOrCreatePeriodFor(tx, new Date(paidOn))
      const lc = await caseFor(tx, patientId)
      await bookLabCaseCost(tx, lc.id, userId)
      const paid = await send<ClearAnswer>('POST', `/cases/${lc.id}/clear-expense`, {
        paymentMethod: 'cash',
        date: paidOn,
      })
      expect(paid.status, JSON.stringify(paid.json)).toBe(200)
      const expenseId = paid.json.data.expense.id
      expect(await entryLines(tx, 'expense', expenseId)).not.toBeNull()
      const before = await nets(tx, lc.caseNumber, [expenseId])
      await closeTodaysMonth(tx)

      const { status, json } = await send('DELETE', `/cases/${lc.id}`)

      expect(status, JSON.stringify(json)).toBe(409)
      expect(String(json.error)).toMatch(/closed/i)
      // Nothing changed: the case, the payment and its entry are as they were, and the reversal of the
      // payment that was made on the way was rolled back with the rest.
      expect((await caseRow(tx, lc.id)).externalExpenseId).toBe(expenseId)
      expect(await tx.select().from(expenses).where(eq(expenses.id, expenseId))).toHaveLength(1)
      expect(await nets(tx, lc.caseNumber, [expenseId])).toEqual(before)
      const { rows } = await tx.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM journal_entries
        WHERE reverses_entry_id IN (
          SELECT id FROM journal_entries WHERE source_doc_type = 'expense' AND source_doc_id = ${expenseId})`)
      expect(rows[0].n).toBe(0)
    })
  })
})
