/**
 * Final review R1 / F4 — Ledger Adjustments records an amount in PESEWAS, and says what it was given.
 *
 * `expenses.amount` and `payments.amount` are integer pesewas (migration 0209), and the JSON doors of this
 * route take pesewas: `POST /expense` (its own audit text divides by 100, its tests post `5000`), as do
 * `/one-time` and `/plan-installment`, whose screen already converts what was typed. Three things did not
 * hold up:
 *
 *   - the single expense form sent `parseFloat(typed GHS)` unconverted, so 500.00 was recorded as GHS 5.00
 *     and 12.34 reached an integer column as a fraction (a 500) — the form now converts once, and this door
 *     refuses a fraction of a pesewa with a sentence, as `POST /api/expenses` does;
 *   - the expense CSV import (`/expense-bulk`) stored the cell as it was typed. The file is human-facing
 *     cedis (its template says 500.00), so each row is converted `Math.round(cedis * 100)` as Financial
 *     Records' import does, and a row that is not a positive number, rounds to nothing or is larger than a
 *     payment can be is LISTED and left out: it used to throw mid-loop, after the rows before it were
 *     inserted and posted. The cell is read WHOLE by the strict reader of `lib/csv-amount.ts` (follow-up
 *     M-8): "1,234.50" is 123450, while "12 GHS", "1.234,50" and "12.345" are no amount (`parseFloat` read
 *     them as 12, 1.234 and 12.345, and "1,234.50" as 1);
 *   - the payments CSV import (`/payment-bulk`, found while looking at the page's other amounts) had the
 *     same defect: its template says 500.00 and its legacy and monthly formats are cedis, and it stored the
 *     cell as pesewas (so 500.00 became GHS 5.00). It converts the same way, and its duplicate check and
 *     its message use the converted figure.
 *
 * DB-free: lib/rbac, the audit trail, the books' posting and the file storage are mocked; the database is a
 * small fake that records what the route writes.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Fake DB ───────────────────────────────────────────────────────────────────

const insertedExpenses: Array<Record<string, unknown>> = []
const insertedPayments: Array<Record<string, unknown>> = []
/** The patients a name lookup finds, and what the duplicate check finds. */
let patientRows: Array<{ id: string; name: string }> = [{ id: 'pat-1', name: 'John Doe' }]
let duplicateRows: Array<{ id: string }> = []

function fakeDb() {
  return {
    query: {
      // `requireAdmin` asks the database for the caller's role.
      user: { findFirst: vi.fn(async () => ({ id: 'u-admin', roleId: 'admin' })) },
      patients: { findFirst: vi.fn(async () => patientRows[0] ?? null) },
      paymentPlans: { findFirst: vi.fn(async () => ({ id: 'plan-1' })) },
    },
    select: vi.fn(() => ({ from: vi.fn(() => ({ where: vi.fn(async () => patientRows) })) })),
    execute: vi.fn(async () => ({ rows: duplicateRows })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((row: Record<string, unknown>) => {
        const into = table === expensesTable ? insertedExpenses : insertedPayments
        into.push(row)
        return { returning: vi.fn(async () => [{ id: `row-${into.length}`, ...row }]) }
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

import { expenses as expensesTable } from '../../src/db/schema'
import { createAuditLog } from '../../src/lib/audit'
import { getCurrentUser } from '../../src/lib/rbac'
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
  errors?: string[]
  data?: { message?: string; errors?: string[] }
}

const postExpense = (body: Record<string, unknown>) =>
  makeApp().request('/api/ledger-adjustments/expense', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ category: 'Supplies', amount: 5000, date: '2026-11-01', ...body }),
  })

const csvUpload = (path: string, header: string, rows: string[]) => {
  const form = new FormData()
  form.append('csv', new File([[header, ...rows].join('\n')], 'import.csv', { type: 'text/csv' }))
  return makeApp().request(`/api/ledger-adjustments/${path}`, { method: 'POST', body: form })
}

const importExpenses = (rows: string[]) =>
  csvUpload('expense-bulk', 'Date,Amount,Category,Description,PaidTo,Method,Attachment', rows)

const importPayments = (rows: string[]) =>
  csvUpload(
    'payment-bulk',
    'PatientName,PatientPhone,Type,Amount,Method,Date,Description,Reason',
    rows
  )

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
  insertedExpenses.length = 0
  insertedPayments.length = 0
  patientRows = [{ id: 'pat-1', name: 'John Doe' }]
  duplicateRows = []
})

// ── POST /expense: pesewas in, whole pesewas only ─────────────────────────────

describe('POST /api/ledger-adjustments/expense', () => {
  it('takes whole pesewas as they are: 1234 is GHS 12.34', async () => {
    const res = await postExpense({ amount: 1234 })

    expect(res.status).toBe(200)
    expect(insertedExpenses).toEqual([
      expect.objectContaining({ category: 'Supplies', amount: 1234 }),
    ])
    // The audit text reads the same figure back as cedis.
    const [, entry] = vi.mocked(createAuditLog).mock.calls[0]
    expect((entry as { entityName: string }).entityName).toContain('GHS 12.34')
  })

  it('refuses a fraction of a pesewa with a sentence and writes nothing (12.34 is what the form used to send for GHS 12.34)', async () => {
    for (const amount of [12.34, '12.34', 0.5, 5000.5]) {
      const res = await postExpense({ amount })
      expect(res.status, String(amount)).toBe(400)
      expect(((await res.json()) as Answer).error, String(amount)).toBe(
        'Amount must be a whole number of pesewas (cents).'
      )
    }
    expect(insertedExpenses).toHaveLength(0)
    expect(createAuditLog).not.toHaveBeenCalled()
  })

  it('still refuses what it always refused: a missing, zero, negative or non-numeric amount', async () => {
    for (const [amount, error] of [
      [undefined, 'Missing required fields: category, amount, date'],
      [0, 'Missing required fields: category, amount, date'],
      [-100, 'Invalid amount'],
      ['abc', 'Invalid amount'],
    ] as const) {
      const res = await postExpense({ amount })
      expect(res.status, String(amount)).toBe(400)
      expect(((await res.json()) as Answer).error, String(amount)).toBe(error)
    }
    expect(insertedExpenses).toHaveLength(0)
  })
})

// ── POST /expense-bulk: the file is cedis ─────────────────────────────────────

describe('POST /api/ledger-adjustments/expense-bulk', () => {
  // A cell with a comma is quoted, as a spreadsheet writes it.
  const cell = (amount: string) => (amount.includes(',') ? `"${amount}"` : amount)
  const ROW = (day: string, amount: string) =>
    `2026-11-${day},${cell(amount)},Supplies,gloves,Kofi,cash,`

  it('turns the cedis in the file into pesewas: 500.00 is 50000 and 12.34 is 1234', async () => {
    const res = await importExpenses([ROW('01', '500.00'), ROW('02', '12.34'), ROW('03', '100')])

    expect(res.status).toBe(201)
    expect(((await res.json()) as Answer).data?.message).toBe('Imported 3 expenses.')
    expect(insertedExpenses.map((r) => r.amount)).toEqual([50000, 1234, 10000])
  })

  it('reads the thousands separator of a spreadsheet: "1,234.50" is 123450, not 1', async () => {
    const res = await importExpenses([
      ROW('01', '1,234.50'),
      ROW('02', '1,234'),
      ROW('03', '12,345,678.90'),
      ROW('04', '.5'),
    ])

    expect(res.status).toBe(201)
    expect(((await res.json()) as Answer).data?.message).toBe('Imported 4 expenses.')
    expect(insertedExpenses.map((r) => r.amount)).toEqual([123450, 123400, 1234567890, 50])
  })

  it('rounds to the nearest pesewa and never truncates (19.99 and 4.35 are not whole pesewas in floating point)', async () => {
    await importExpenses([ROW('01', '19.99'), ROW('02', '4.35')])

    // 19.99 * 100 is 1998.9999999999998 and 4.35 * 100 is 434.99999999999994 in floating point.
    expect(insertedExpenses.map((r) => r.amount)).toEqual([1999, 435])
  })

  it('lists a cell that is not a plain amount, is zero or too large, and imports the rest — nothing throws mid-loop', async () => {
    const res = await importExpenses([
      ROW('01', '500.00'),
      ROW('02', '12 GHS'),
      ROW('03', '1.234,50'),
      ROW('04', '12.345'),
      ROW('05', '0.001'),
      ROW('06', 'abc'),
      ROW('07', '-5'),
      ROW('08', '0'),
      ROW('09', '99999999999'),
      ROW('10', '12.34'),
    ])

    // The refused rows no longer abort the file: the rows around them went in.
    expect(res.status).toBe(201)
    const body = (await res.json()) as Answer
    expect(body.data?.message).toBe('Imported 2 expenses (8 rows skipped).')
    // Row 1 is the header, so the first data row is row 2.
    expect(body.data?.errors).toEqual([
      'Row 3: Invalid amount "12 GHS"',
      'Row 4: Invalid amount "1.234,50"',
      'Row 5: Invalid amount "12.345"',
      'Row 6: Invalid amount "0.001"',
      'Row 7: Invalid amount "abc"',
      'Row 8: Invalid amount "-5"',
      'Row 9: Invalid amount "0"',
      'Row 10: Amount "99999999999" is larger than GHS 21,474,836.47',
    ])
    expect(insertedExpenses.map((r) => r.amount)).toEqual([50000, 1234])
    // Each imported row was posted; none of the left-out ones was.
    expect(insertedExpenses).toHaveLength(2)
  })

  it('refuses the whole file, naming each row, when no row can be taken', async () => {
    const res = await importExpenses([ROW('01', '0.001'), ROW('02', 'abc')])

    expect(res.status).toBe(400)
    const body = (await res.json()) as Answer
    expect(body.error).toBe('No rows were imported')
    expect(body.errors).toEqual(['Row 2: Invalid amount "0.001"', 'Row 3: Invalid amount "abc"'])
    expect(insertedExpenses).toHaveLength(0)
  })
})

// ── POST /payment-bulk: the file is cedis too ─────────────────────────────────

describe('POST /api/ledger-adjustments/payment-bulk', () => {
  // A cell with a comma is quoted, as a spreadsheet writes it.
  const cell = (amount: string) => (amount.includes(',') ? `"${amount}"` : amount)
  const ROW = (type: string, amount: string, phone = '') =>
    `John Doe,${phone},${type},${cell(amount)},cash,2026-01-15,Consultation fee,Missed entry`

  it('turns the cedis in the file into pesewas, for a one-time payment and a plan installment alike', async () => {
    const res = await importPayments([ROW('one-time', '500.00'), ROW('plan-installment', '300.50')])

    expect(res.status).toBe(201)
    expect(((await res.json()) as Answer).data?.message).toBe('Imported 2 payments.')
    expect(insertedPayments).toEqual([
      expect.objectContaining({ amount: 50000, allocatedAmount: 0, unallocatedAmount: 50000 }),
      expect.objectContaining({ amount: 30050, allocatedAmount: 30050, unallocatedAmount: 0 }),
    ])
  })

  it('reads the thousands separator of a spreadsheet: "1,234.50" is 123450, not 1', async () => {
    const res = await importPayments([
      ROW('one-time', '1,234.50'),
      ROW('plan-installment', '2,000'),
    ])

    expect(res.status).toBe(201)
    expect(((await res.json()) as Answer).data?.message).toBe('Imported 2 payments.')
    expect(insertedPayments.map((r) => r.amount)).toEqual([123450, 200000])
  })

  it('lists a cell that is not a plain amount, is zero or too large, and imports the rest', async () => {
    const res = await importPayments([
      ROW('one-time', '12 GHS'),
      ROW('one-time', '1.234,50'),
      ROW('one-time', '12.345'),
      ROW('one-time', '0.004'),
      ROW('one-time', 'abc'),
      ROW('one-time', '99999999999'),
      ROW('one-time', '120.00'),
    ])

    expect(res.status).toBe(201)
    const body = (await res.json()) as Answer
    expect(body.data?.message).toBe('Imported 1 payment, 6 errors.')
    expect(body.data?.errors).toEqual([
      'Row 2: Invalid amount "12 GHS"',
      'Row 3: Invalid amount "1.234,50"',
      'Row 4: Invalid amount "12.345"',
      'Row 5: Invalid amount "0.004"',
      'Row 6: Invalid amount "abc"',
      'Row 7: Amount "99999999999" is larger than GHS 21,474,836.47',
    ])
    expect(insertedPayments.map((r) => r.amount)).toEqual([12000])
  })

  it('names a duplicate by what it is in cedis, not a hundredth of it', async () => {
    duplicateRows = [{ id: 'pay-old' }]

    const res = await importPayments([ROW('one-time', '500.00')])

    expect(res.status).toBe(400)
    const body = (await res.json()) as Answer
    expect(body.errors).toEqual([
      'Row 2: Duplicate — John Doe already has a GHS 500.00 payment on 2026-01-15 for "Consultation fee" (id: pay-old)',
    ])
    expect(insertedPayments).toHaveLength(0)
  })
})
