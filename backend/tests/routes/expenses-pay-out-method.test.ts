/**
 * Task 8.11 — what an expense can be paid by, and where a lab bill is paid (P2-42, P2-65).
 * DB-free: lib/rbac, the audit trail and the books' posting are mocked; the database is a small
 * chainable fake that records what the route writes.
 *
 * P2-42. The Add expense form offered Wallet credit and Insurance. `normalizeMethod` files every method
 * it does not know under Cash, so an expense "paid" by either was posted as cash that left the till
 * while nothing was taken from the wallet or the insurer. `payOutMethodRefusal` (Task 8.7) already
 * refuses them for paying a lab; the expense routes now refuse them too:
 *   - POST /api/expenses has no schema (it reads the raw body), so the check is in the handler, before
 *     anything is written. The Expenses page's CSV import posts one row at a time through the same
 *     route, so a row with such a method is left out and the answer says why.
 *   - PATCH /:id refuses a method only when the request CHANGES it to one of them. The form re-sends
 *     what it loaded, so an old row that already holds `wallet` stays editable for everything else.
 *
 * P2-65 (the controller's ruling). A lab bill typed on the Expenses page expenses the cost a second
 * time (the case was booked as a liability when it was ordered), leaves account 2150 standing and
 * leaves the case in "Lab bills to pay". It is paid from the daily report, which clears the case. So an
 * expense in the `lab_work` category is refused on create and on a change TO it; one that already has
 * it (the expense the Record button made) stays editable. `clearLabCaseExpense` writes its expense
 * in-process and never goes through this route.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Fake DB ───────────────────────────────────────────────────────────────────

/** The stored expense a PATCH finds (null = none; a POST's petty-cash lookup then finds no category). */
let storedExpense: Record<string, unknown> | null = null
const inserted: Array<Record<string, unknown>> = []
const updated: Array<Record<string, unknown>> = []

function fakeDb() {
  return {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({ limit: vi.fn(async () => (storedExpense ? [storedExpense] : [])) })),
      })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn((row: Record<string, unknown>) => {
        inserted.push(row)
        return { returning: vi.fn(async () => [{ id: 'exp-new', ...row }]) }
      }),
    })),
    update: vi.fn(() => ({
      set: vi.fn((row: Record<string, unknown>) => {
        updated.push(row)
        return {
          where: vi.fn(() => ({
            returning: vi.fn(async () => [{ ...storedExpense, ...row }]),
          })),
        }
      }),
    })),
  }
}

// ── Module mocks ──────────────────────────────────────────────────────────────

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
}))

vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => fakeDb()) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/finance-service', () => ({ recalculateReportTotals: vi.fn() }))
vi.mock('../../src/lib/petty-cash-policy', () => ({
  applyPettyCashReviewPolicy: vi.fn(),
  PettyCashPolicyError: class PettyCashPolicyError extends Error {},
}))
// The books are not under test; the sentences and the rule that judges a method or a category are.
vi.mock('../../src/lib/expense-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/expense-service')>()),
  ensureExpensePosted: vi.fn(async () => ({ posted: false, reason: 'unmapped_category' })),
  expenseIsPosted: vi.fn(async () => false),
  resolveExpenseAccountId: vi.fn(async () => null),
}))

// ── Imports ───────────────────────────────────────────────────────────────────

import { createAuditLog } from '../../src/lib/audit'
import { LAB_BILL_USE_DAILY_REPORT, PAY_OUT_METHOD_SENTENCE } from '../../src/lib/expense-service'
import { checkPermission, getCurrentUser, isAdmin } from '../../src/lib/rbac'
import { expensesApp } from '../../src/routes/expenses'

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockCheckPermission = vi.mocked(checkPermission)
const mockIsAdmin = vi.mocked(isAdmin)

// ── Helpers ───────────────────────────────────────────────────────────────────

const JSON_HEADERS = { 'content-type': 'application/json' }

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/expenses', expensesApp)
  return app
}

const post = (body: unknown) =>
  makeApp().request('/api/expenses', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  })

const patch = (id: string, body: unknown) =>
  makeApp().request(`/api/expenses/${id}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  })

type Answer = { error?: string; code?: string; success?: boolean; data?: Record<string, unknown> }
const answer = async (res: Response) => (await res.json()) as Answer

/** An expense as the form sends it: pesewas, a day as YYYY-MM-DD, the category's lookup name. */
const expenseBody = (overrides: Record<string, unknown> = {}) => ({
  category: 'supplies',
  amount: 5000,
  date: '2026-11-10',
  description: null,
  paidTo: 'Kofi Store',
  paymentMethod: 'cash',
  attachmentUrl: null,
  ...overrides,
})

/** One row of the Expenses page's CSV import, exactly as its dialog posts it (cedis already turned into pesewas). */
const csvRow = (overrides: Record<string, unknown> = {}) =>
  expenseBody({ description: 'from the file', ...overrides })

const nothingWritten = () => {
  expect(inserted).toHaveLength(0)
  expect(updated).toHaveLength(0)
  expect(createAuditLog).not.toHaveBeenCalled()
}

const storedAs = (overrides: Record<string, unknown>) => {
  storedExpense = {
    id: 'exp-1',
    category: 'supplies',
    amount: 5000,
    date: new Date('2026-11-10T00:00:00Z'),
    paidTo: 'Kofi Store',
    paymentMethod: 'cash',
    status: 'paid',
    dailyReportId: null,
    ...overrides,
  }
}

beforeEach(() => {
  mockGetCurrentUser.mockResolvedValue({
    id: 'u-rec',
    email: 'rec@denel.test',
    name: 'Receptionist',
    role: 'user',
    roleId: 'receptionist',
  } as never)
  mockCheckPermission.mockResolvedValue(true)
  mockIsAdmin.mockResolvedValue(false)
})

afterEach(() => {
  vi.clearAllMocks()
  storedExpense = null
  inserted.length = 0
  updated.length = 0
})

// ── P2-42: the method ─────────────────────────────────────────────────────────

describe('an expense is paid by a method money leaves by', () => {
  it('an expense with method wallet is refused with the sentence; so is insurance; cash is accepted', async () => {
    // Create.
    for (const paymentMethod of ['wallet', 'insurance']) {
      const res = await post(expenseBody({ paymentMethod }))
      expect(res.status, paymentMethod).toBe(400)
      expect(await answer(res), paymentMethod).toEqual({
        error: PAY_OUT_METHOD_SENTENCE,
        code: 'NOT_A_PAY_OUT_METHOD',
      })
    }
    nothingWritten()

    const accepted = await post(expenseBody({ paymentMethod: 'cash' }))
    expect(accepted.status).toBe(200)
    expect((await answer(accepted)).success).toBe(true)
    expect(inserted).toHaveLength(1)
    expect(inserted[0]).toMatchObject({ paymentMethod: 'cash', amount: 5000 })

    // Update: the method is changed to one of them.
    inserted.length = 0
    vi.clearAllMocks()
    storedAs({ paymentMethod: 'cash' })
    for (const paymentMethod of ['wallet', 'insurance']) {
      const res = await patch('exp-1', { paymentMethod })
      expect(res.status, paymentMethod).toBe(400)
      expect(await answer(res), paymentMethod).toEqual({
        error: PAY_OUT_METHOD_SENTENCE,
        code: 'NOT_A_PAY_OUT_METHOD',
      })
    }
    nothingWritten()
    const changed = await patch('exp-1', { paymentMethod: 'bank_transfer' })
    expect(changed.status).toBe(200)
    expect(updated).toEqual([expect.objectContaining({ paymentMethod: 'bank_transfer' })])

    // CSV import: its dialog posts one row at a time through the same route, so a row that names such
    // a method is left out with the sentence, and the rows around it go in.
    updated.length = 0
    inserted.length = 0
    vi.clearAllMocks()
    storedExpense = null
    const rows = [
      csvRow({ paymentMethod: 'cash' }),
      csvRow({ paymentMethod: 'Wallet Credit' }),
      csvRow({ paymentMethod: 'Insurance' }),
      csvRow({ paymentMethod: 'mobile_money' }),
    ]
    const results = []
    for (const row of rows) results.push(await post(row))
    expect(results.map((r) => r.status)).toEqual([200, 400, 400, 200])
    expect((await answer(results[1])).error).toBe(PAY_OUT_METHOD_SENTENCE)
    expect(inserted.map((r) => r.paymentMethod)).toEqual(['cash', 'mobile_money'])
  })

  it('a PATCH that re-sends an unchanged old wallet value is not refused', async () => {
    // An old row that already says wallet: the edit form loads it and sends it back with the new note.
    storedAs({ paymentMethod: 'wallet' })

    const resent = await patch('exp-1', { paymentMethod: 'wallet', description: 'corrected note' })
    expect(resent.status).toBe(200)
    expect(updated).toEqual([
      expect.objectContaining({ paymentMethod: 'wallet', description: 'corrected note' }),
    ])

    // The same value in other capitals or spaces is the same method: nothing changed.
    updated.length = 0
    const spelled = await patch('exp-1', { paymentMethod: 'Wallet', description: 'again' })
    expect(spelled.status).toBe(200)

    // A note on its own never mentions the method.
    const noteOnly = await patch('exp-1', { description: 'only a note' })
    expect(noteOnly.status).toBe(200)

    // But moving from wallet to ANOTHER method that cannot pay is a change to one of them.
    updated.length = 0
    vi.clearAllMocks()
    const toInsurance = await patch('exp-1', { paymentMethod: 'insurance' })
    expect(toInsurance.status).toBe(400)
    expect((await answer(toInsurance)).error).toBe(PAY_OUT_METHOD_SENTENCE)
    nothingWritten()

    // And an old row that held wallet can be moved to cash.
    const toCash = await patch('exp-1', { paymentMethod: 'cash' })
    expect(toCash.status).toBe(200)
  })

  it('the match ignores case and underscores (Wallet, wallet_credit)', async () => {
    for (const paymentMethod of [
      'Wallet',
      'WALLET',
      'wallet_credit',
      'Wallet Credit',
      'wallet-credit',
      '  Insurance ',
      'INSURANCE',
    ]) {
      const res = await post(expenseBody({ paymentMethod }))
      expect(res.status, JSON.stringify(paymentMethod)).toBe(400)
      expect((await answer(res)).error, JSON.stringify(paymentMethod)).toBe(PAY_OUT_METHOD_SENTENCE)
    }
    nothingWritten()

    // Only the whole names are refused: a method an administrator added is judged as itself, and a
    // request that names no method at all is left to what the route did before (it posts to Cash).
    for (const paymentMethod of ['petty_wallet_cash', 'insurance_refund_account', 'Cash', 'MoMo']) {
      const res = await post(expenseBody({ paymentMethod }))
      expect(res.status, paymentMethod).toBe(200)
    }
    expect((await post(expenseBody({ paymentMethod: undefined }))).status).toBe(200)
  })
})

// ── P2-65: a lab bill is paid from the daily report ───────────────────────────

describe('a lab bill is not typed in as an expense', () => {
  it('an expense in category lab_work is refused with the sentence that points at the daily report (create, update to it, CSV)', async () => {
    expect(LAB_BILL_USE_DAILY_REPORT).toBe(
      'A lab bill is paid from "Lab bills to pay" on the daily report, so its cost is booked once and the case is cleared. Choose another category, or open the daily report.'
    )
    const refusal = { error: LAB_BILL_USE_DAILY_REPORT, code: 'LAB_BILL_USE_DAILY_REPORT' }

    // Create.
    const created = await post(expenseBody({ category: 'lab_work' }))
    expect(created.status).toBe(400)
    expect(await answer(created)).toEqual(refusal)
    nothingWritten()

    // Update TO it: the expense is in another category and the request moves it into lab_work.
    storedAs({ category: 'supplies' })
    const moved = await patch('exp-1', { category: 'lab_work' })
    expect(moved.status).toBe(400)
    expect(await answer(moved)).toEqual(refusal)
    nothingWritten()

    // CSV import: its rows are posted one at a time; the lab_work row is left out, the others go in.
    storedExpense = null
    const rows = [
      csvRow({ category: 'supplies' }),
      csvRow({ category: 'lab_work' }),
      csvRow({ category: 'rent' }),
    ]
    const results = []
    for (const row of rows) results.push(await post(row))
    expect(results.map((r) => r.status)).toEqual([200, 400, 200])
    expect(await answer(results[1])).toEqual(refusal)
    expect(inserted.map((r) => r.category)).toEqual(['supplies', 'rent'])

    // Categories that only look like it are fine: it is the one whole name that is refused.
    for (const category of ['lab-inventory', 'lab_inventory', 'Lab Work', 'lab_work_extra']) {
      expect((await post(expenseBody({ category }))).status, category).toBe(200)
    }
  })

  it('a PATCH that leaves an existing lab_work expense in lab_work is not refused', async () => {
    // The expense the Record button made on the daily report: category lab_work, paid in cash.
    storedAs({ category: 'lab_work', paymentMethod: 'cash' })

    const resent = await patch('exp-1', { category: 'lab_work', description: 'invoice 412' })
    expect(resent.status).toBe(200)
    expect(updated).toEqual([expect.objectContaining({ category: 'lab_work' })])

    // The same category in other capitals or spaces is the same category.
    updated.length = 0
    const spelled = await patch('exp-1', { category: 'Lab_Work', description: 'again' })
    expect(spelled.status).toBe(200)

    // Anything that does not touch the category was never judged on it.
    const noteOnly = await patch('exp-1', { description: 'only a note' })
    expect(noteOnly.status).toBe(200)

    // And an expense can be moved OUT of lab_work (the way to correct a lab bill typed before this rule).
    const out = await patch('exp-1', { category: 'supplies' })
    expect(out.status).toBe(200)
    expect(updated.at(-1)).toMatchObject({ category: 'supplies' })
  })

  it('the match ignores case and surrounding spaces (Lab_Work )', async () => {
    for (const category of ['Lab_Work ', ' LAB_WORK', ' lab_work ', 'LAB_WORK', 'Lab_Work']) {
      const res = await post(expenseBody({ category }))
      expect(res.status, JSON.stringify(category)).toBe(400)
      expect((await answer(res)).code, JSON.stringify(category)).toBe('LAB_BILL_USE_DAILY_REPORT')
    }
    nothingWritten()

    // An update INTO it is refused whatever its spelling (the schema trims, the match ignores capitals).
    storedAs({ category: 'supplies' })
    for (const category of ['Lab_Work ', 'LAB_WORK']) {
      const res = await patch('exp-1', { category })
      expect(res.status, JSON.stringify(category)).toBe(400)
    }
    nothingWritten()
  })

  it('judges the method and the category together: either refuses, and nothing is written before the answer', async () => {
    const both = await post(expenseBody({ category: 'lab_work', paymentMethod: 'wallet' }))
    expect(both.status).toBe(400)
    nothingWritten()
  })
})
