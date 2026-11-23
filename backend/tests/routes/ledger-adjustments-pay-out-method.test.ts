/**
 * Task 8.11 (P2-42) — the Ledger Adjustments screen records backdated expenses through two doors of its
 * own, `POST /api/ledger-adjustments/expense` and the CSV import `/expense-bulk`. Both write an
 * `expenses` row with a method typed by a person, and `normalizeMethod` files every method it does not
 * know under Cash, so an expense "paid" by Wallet credit or Insurance would post as cash that left the
 * till. They refuse those two as `POST /api/expenses` does (`payOutMethodRefusal`): the single entry
 * answers 400, and the CSV import leaves the row out and names it, as it does any row it cannot take.
 *
 * DB-free: lib/rbac, the audit trail, the books' posting and the file storage are mocked; the database
 * is a small fake that records what the route writes. (`tests/integration/expense-bulk-attachments.test.ts`
 * runs the import against the real database.)
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Fake DB ───────────────────────────────────────────────────────────────────

const inserted: Array<Record<string, unknown>> = []

function fakeDb() {
  return {
    // `requireAdmin` asks the database for the caller's role.
    query: { user: { findFirst: vi.fn(async () => ({ id: 'u-admin', roleId: 'admin' })) } },
    insert: vi.fn(() => ({
      values: vi.fn((row: Record<string, unknown>) => {
        inserted.push(row)
        return { returning: vi.fn(async () => [{ id: `exp-${inserted.length}`, ...row }]) }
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
vi.mock('../../src/lib/ledger-utils', () => ({ recalculatePlanBalances: vi.fn() }))
vi.mock('../../src/lib/storage-router', () => ({ uploadToCategory: vi.fn() }))
vi.mock('../../src/lib/upload-validation', () => ({
  validateUpload: vi.fn(),
  uploadProfiles: { imageOrPdf: {} },
}))
vi.mock('../../src/lib/expense-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/expense-service')>()),
  ensureExpensePosted: vi.fn(async () => ({ posted: true })),
}))

// ── Imports ───────────────────────────────────────────────────────────────────

import { PAY_OUT_METHOD_SENTENCE } from '../../src/lib/expense-service'
import { getCurrentUser } from '../../src/lib/rbac'
import { uploadToCategory } from '../../src/lib/storage-router'
import { ledgerAdjustmentsApp } from '../../src/routes/ledger-adjustments'

const mockGetCurrentUser = vi.mocked(getCurrentUser)

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/ledger-adjustments', ledgerAdjustmentsApp)
  return app
}

type Answer = {
  success?: boolean
  error?: string
  code?: string
  errors?: string[]
  data?: { message?: string; errors?: string[] }
}

const postExpense = (body: Record<string, unknown>) =>
  makeApp().request('/api/ledger-adjustments/expense', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ category: 'Supplies', amount: 5000, date: '2026-11-01', ...body }),
  })

const importCsv = (rows: string[], attachments: Record<string, string> = {}) => {
  const csv = ['Date,Amount,Category,Description,PaidTo,Method,Attachment', ...rows].join('\n')
  const form = new FormData()
  form.append('csv', new File([csv], 'expenses.csv', { type: 'text/csv' }))
  for (const [name, text] of Object.entries(attachments)) {
    form.append('attachments', new File([text], name, { type: 'application/pdf' }))
  }
  return makeApp().request('/api/ledger-adjustments/expense-bulk', { method: 'POST', body: form })
}

beforeEach(() => {
  mockGetCurrentUser.mockResolvedValue({
    id: 'u-admin',
    email: 'admin@denel.test',
    name: 'Admin',
    role: 'user',
    roleId: 'admin',
  } as never)
})

afterEach(() => {
  vi.clearAllMocks()
  inserted.length = 0
})

describe('POST /api/ledger-adjustments/expense', () => {
  it('refuses wallet and insurance with the sentence, in any spelling, and writes nothing; cash is accepted', async () => {
    for (const paymentMethod of [
      'wallet',
      'insurance',
      'Wallet Credit',
      'wallet_credit',
      ' INSURANCE ',
    ]) {
      const res = await postExpense({ paymentMethod })
      expect(res.status, paymentMethod).toBe(400)
      expect((await res.json()) as Answer, paymentMethod).toEqual({
        error: PAY_OUT_METHOD_SENTENCE,
        code: 'NOT_A_PAY_OUT_METHOD',
      })
    }
    expect(inserted).toHaveLength(0)

    const cash = await postExpense({ paymentMethod: 'cash' })
    expect(cash.status).toBe(200)
    expect(inserted).toEqual([
      expect.objectContaining({ category: 'Supplies', paymentMethod: 'cash' }),
    ])
  })

  it('still takes an entry that names no method: it posts to Cash, as it always did', async () => {
    expect((await postExpense({})).status).toBe(200)
    expect(inserted).toHaveLength(1)
  })
})

describe('POST /api/ledger-adjustments/expense-bulk', () => {
  const ROW = (day: string, method: string, attachment = '') =>
    `2026-11-${day},100,Supplies,gloves,Kofi,${method},${attachment}`

  it('leaves out a row whose method is wallet or insurance, says which and why, and imports the rest', async () => {
    const res = await importCsv([
      ROW('01', 'cash'),
      ROW('02', 'Wallet'),
      ROW('03', 'insurance'),
      ROW('04', 'mobile_money'),
    ])

    expect(res.status).toBe(201)
    const body = (await res.json()) as Answer
    expect(body.data?.message).toBe('Imported 2 expenses (2 rows skipped).')
    // Row 1 is the header, so the first data row is row 2.
    expect(body.data?.errors).toEqual([
      `Row 3: ${PAY_OUT_METHOD_SENTENCE}`,
      `Row 4: ${PAY_OUT_METHOD_SENTENCE}`,
    ])
    expect(inserted.map((r) => r.paymentMethod)).toEqual(['cash', 'mobile_money'])
  })

  it('refuses the whole file when every row is refused, listing each one', async () => {
    const res = await importCsv([ROW('01', 'wallet_credit'), ROW('02', 'Insurance')])

    expect(res.status).toBe(400)
    const body = (await res.json()) as Answer
    expect(body.error).toBe('No rows were imported')
    expect(body.errors).toEqual([
      `Row 2: ${PAY_OUT_METHOD_SENTENCE}`,
      `Row 3: ${PAY_OUT_METHOD_SENTENCE}`,
    ])
    expect(inserted).toHaveLength(0)
  })

  it('stores nothing for a refused row, a receipt it names included', async () => {
    const res = await importCsv([ROW('01', 'wallet', '/receipt.pdf')], { 'receipt.pdf': 'bytes' })

    expect(res.status).toBe(400)
    expect(uploadToCategory).not.toHaveBeenCalled()
    expect(inserted).toHaveLength(0)
  })
})
