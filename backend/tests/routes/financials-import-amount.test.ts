/**
 * Follow-up M-8 — the Amount cell of Financial Records' CSV import is read strictly.
 *
 * `POST /api/financials/import` read the cell with `parseFloat`, which stops at the first character that
 * is not part of a number: "1,234.50" (how a spreadsheet writes a thousand) became 1, "12 GHS" became 12,
 * "1.234,50" became 1.234 and "12.345" was rounded without a word. The file is human-facing cedis, so the
 * cell is now read by the one strict reader the three CSV doors share (`lib/csv-amount.ts`): a plain
 * amount with at most two decimals, optionally with Anglo thousands commas, and nothing else. A cell that
 * is anything else is listed against its row, the cell quoted, and the file is refused whole, as it already
 * was for any other bad row. What a valid cell is worth is unchanged (cedis times 100, rounded), and so is
 * a zero where the import allowed one. An amount a payment cannot hold is listed too, instead of reaching
 * the database part-way through the file.
 *
 * DB-free: lib/rbac, the books' posting and the journal are mocked; the database is a small fake that
 * answers the category list and records what is inserted.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Fake DB ───────────────────────────────────────────────────────────────────

const CATEGORIES = [{ name: 'Supplies' }, { name: 'Rent' }]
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

/** A cell with a comma is quoted, as a spreadsheet writes it. */
const cell = (amount: string) => (amount.includes(',') ? `"${amount}"` : amount)

/** An expense row in Supplies paid in cash, with the Amount cell as given. */
const expense = (amount: string, day = '01') =>
  `expense,Supplies,${cell(amount)},2026-11-${day},gloves,cash`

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

describe('POST /api/financials/import: the Amount cell', () => {
  it('reads the thousands separator of a spreadsheet: "1,234.50" is 123450 pesewas, not 1', async () => {
    const { status, json } = await importCsv([
      expense('1,234.50', '01'),
      expense('1,234', '02'),
      expense('12,345,678.90', '03'),
      expense('.5', '04'),
      expense('50', '05'),
      expense('19.99', '06'),
    ])

    expect(status).toBe(200)
    expect(json).toEqual({ success: true, message: 'Imported 6 records' })
    expect(inserted.map((r) => r.amount)).toEqual([123450, 123400, 1234567890, 50, 5000, 1999])
  })

  it('reads an income row the same way: the journal and the payment carry 123450', async () => {
    const { status } = await importCsv(['income,Payment,"1,234.50",2026-11-01,a fee,cash'])

    expect(status).toBe(200)
    expect(postJournalEntry).toHaveBeenCalledTimes(1)
    const lines = vi.mocked(postJournalEntry).mock.calls[0][1].lines
    expect(lines.map((l) => l.debit ?? l.credit)).toEqual([123450, 123450])
    expect(inserted).toEqual([
      expect.objectContaining({ amount: 123450, unallocatedAmount: 123450 }),
    ])
  })

  it('lists a cell that is not a plain amount against its row, the cell quoted, and imports nothing', async () => {
    const { status, json } = await importCsv([
      expense('50.00', '01'),
      expense('12 GHS', '02'),
      expense('1.234,50', '03'),
      expense('12.345', '04'),
      expense('abc', '05'),
      expense('-5', '06'),
      expense('+5', '07'),
      expense('1e3', '08'),
      expense('', '09'),
      expense('GHS 12', '10'),
    ])

    expect(status).toBe(400)
    expect(json.success).toBe(false)
    // Row 1 is the header, so the first data row is row 2 (and it is fine).
    expect(json.errors).toEqual([
      'Row 3: Invalid Amount "12 GHS"',
      'Row 4: Invalid Amount "1.234,50"',
      'Row 5: Invalid Amount "12.345"',
      'Row 6: Invalid Amount "abc"',
      'Row 7: Invalid Amount "-5"',
      'Row 8: Invalid Amount "+5"',
      'Row 9: Invalid Amount "1e3"',
      'Row 10: Invalid Amount ""',
      'Row 11: Invalid Amount "GHS 12"',
    ])
    // A file with a bad row is refused whole, as it was for any other bad row: nothing was written.
    expect(inserted).toHaveLength(0)
    expect(postJournalEntry).not.toHaveBeenCalled()
  })

  it('lists an amount a payment cannot hold, instead of failing in the database part-way through', async () => {
    const { status, json } = await importCsv([expense('50.00', '01'), expense('99999999999', '02')])

    expect(status).toBe(400)
    expect(json.errors).toEqual(['Row 3: Amount "99999999999" is larger than GHS 21,474,836.47'])
    expect(inserted).toHaveLength(0)
  })

  it('still takes a zero, as it did, and a plain amount as it did', async () => {
    const { status, json } = await importCsv([
      expense('0', '01'),
      expense('0.00', '02'),
      expense('12.50', '03'),
    ])

    expect(status).toBe(200)
    expect(json.success).toBe(true)
    expect(inserted.map((r) => r.amount)).toEqual([0, 0, 1250])
  })

  it('keeps its other row checks: the type and the category are still refused in their own words', async () => {
    const { status, json } = await importCsv([
      'refund,Supplies,10.00,2026-11-01,x,cash',
      'expense,Mystery,10.00,2026-11-02,x,cash',
    ])

    expect(status).toBe(400)
    expect(json.errors).toEqual(['Row 2: Invalid Type', "Row 3: Invalid Category 'Mystery'"])
  })
})
