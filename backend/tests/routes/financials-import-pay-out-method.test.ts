/**
 * Task 8.11 (P2-42, P2-65) — Financial Records' CSV import is a third door for expenses.
 *
 * `POST /api/financials/import` (permission `payments:create` when this was written, so reception reached
 * it as well as an administrator; since Task 8.18 it asks `financial_records:create`, see
 * `financials-import-permission.test.ts`) reads a CSV of income and expense rows on the server. Each expense row is inserted with
 * the Method and Category the file names, so it carried the two defects the Expenses page's own form
 * had: an expense "paid" by Wallet credit or Insurance posts as cash that never left the till
 * (`normalizeMethod` files an unknown method under Cash), and an expense typed in the `lab_work`
 * category expenses a lab bill a second time (it is paid from "Lab bills to pay" on the daily report).
 * The import judges its expense rows by the same two rules as `POST /api/expenses`, and says why in its
 * own way: it already answers a file with a bad row by listing every bad row, and imports nothing.
 *
 * DB-free: lib/rbac, the books' posting and the journal are mocked; the database is a small fake that
 * answers the category list and records what is inserted.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Fake DB ───────────────────────────────────────────────────────────────────

/** The expense categories the clinic has set up (the import accepts only these). */
const CATEGORIES = [{ name: 'Supplies' }, { name: 'lab_work' }, { name: 'Rent' }]
const inserted: Array<Record<string, unknown>> = []

function fakeDb() {
  return {
    select: vi.fn(() => ({ from: vi.fn(async () => CATEGORIES) })),
    insert: vi.fn(() => ({
      values: vi.fn((row: Record<string, unknown>) => {
        inserted.push(row)
        return { returning: vi.fn(async () => [{ id: `row-${inserted.length}`, ...row }]) }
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
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/gl-service', () => ({
  postJournalEntry: vi.fn(async () => ({ id: 'je-1' })),
}))
vi.mock('../../src/lib/channel-accounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/channel-accounts')>()),
  resolveChannelAccountId: vi.fn(async () => 'acc-cash'),
  getAccountByCode: vi.fn(async () => ({ id: 'acc-revenue' })),
}))
vi.mock('../../src/lib/expense-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/expense-service')>()),
  ensureExpensePosted: vi.fn(async () => ({ posted: true })),
}))

// ── Imports ───────────────────────────────────────────────────────────────────

import { LAB_BILL_USE_DAILY_REPORT, PAY_OUT_METHOD_SENTENCE } from '../../src/lib/expense-service'
import { postJournalEntry } from '../../src/lib/gl-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { financialsApp } from '../../src/routes/financials'

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/financials', financialsApp)
  return app
}

type Answer = { success?: boolean; error?: string; errors?: string[]; message?: string }

/** One import, sent the way the portal sends it: a multipart form with the file. */
async function importCsv(rows: string[]) {
  const csv = ['Type,Category,Amount,Date,Description,Method', ...rows].join('\n')
  const form = new FormData()
  form.append('file', new File([csv], 'records.csv', { type: 'text/csv' }))
  const res = await makeApp().request('/api/financials/import', { method: 'POST', body: form })
  return { status: res.status, json: (await res.json()) as Answer }
}

beforeEach(() => {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'u-rec',
    email: 'rec@denel.test',
    name: 'Receptionist',
    role: 'user',
    roleId: 'receptionist',
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})

afterEach(() => {
  vi.clearAllMocks()
  inserted.length = 0
})

describe('POST /api/financials/import: the expense rows', () => {
  it('names each row paid by wallet or insurance, or typed as lab_work, and imports nothing from the file', async () => {
    const { status, json } = await importCsv([
      'expense,Supplies,50.00,2026-11-01,gloves,cash',
      'expense,Supplies,50.00,2026-11-02,gloves,Wallet Credit',
      'expense,lab_work,400.00,2026-11-03,a lab bill,cash',
      'expense,Supplies,20.00,2026-11-04,gloves,insurance',
      'expense,LAB_WORK,90.00,2026-11-05,another lab bill,cash',
    ])

    expect(status).toBe(400)
    expect(json.success).toBe(false)
    // Row 1 is the header, so the first data row is row 2 (and it is fine).
    expect(json.errors).toEqual([
      `Row 3: ${PAY_OUT_METHOD_SENTENCE}`,
      `Row 4: ${LAB_BILL_USE_DAILY_REPORT}`,
      `Row 5: ${PAY_OUT_METHOD_SENTENCE}`,
      `Row 6: ${LAB_BILL_USE_DAILY_REPORT}`,
    ])
    // A file with a bad row is refused whole, as it was for any other bad row: nothing was written.
    expect(inserted).toHaveLength(0)
    expect(postJournalEntry).not.toHaveBeenCalled()
  })

  it('imports a file whose expense rows are paid by a way money leaves by, in categories that are not lab_work', async () => {
    const { status, json } = await importCsv([
      'expense,Supplies,50.00,2026-11-01,gloves,cash',
      'expense,Rent,300.00,2026-11-02,november rent,Mobile Money',
      'expense,Supplies,12.50,2026-11-03,tape,',
    ])

    expect(status).toBe(200)
    expect(json).toEqual({ success: true, message: 'Imported 3 records' })
    // Amounts become pesewas; a row with no method is paid in cash, as it always was.
    expect(inserted.map((r) => [r.category, r.amount, r.paymentMethod])).toEqual([
      ['Supplies', 5000, 'cash'],
      ['Rent', 30000, 'Mobile Money'],
      ['Supplies', 1250, 'cash'],
    ])
  })

  it('does not judge an income row by the expense rules: only expenses are paid out', async () => {
    const { status, json } = await importCsv(['income,Payment,100.00,2026-11-01,a fee,cash'])

    expect(status).toBe(200)
    expect(json.success).toBe(true)
    expect(postJournalEntry).toHaveBeenCalledTimes(1)
  })

  it('still refuses a category that is not set up, in its own words, before it asks about lab_work', async () => {
    const { status, json } = await importCsv(['expense,Mystery,10.00,2026-11-01,x,cash'])

    expect(status).toBe(400)
    expect(json.errors).toEqual(["Row 2: Invalid Category 'Mystery'"])
  })
})
