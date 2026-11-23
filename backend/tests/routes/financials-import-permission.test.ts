/**
 * Task 8.18 (P2-84) — Financial Records' CSV import asks the Financial Records permission.
 *
 * `POST /api/financials/import` is the Financial Records page's door: it posts income and expense rows to the
 * books from a file. It asked `payments:create`, which the receptionist holds (`bundle_payments_only`), so
 * reception could post a whole file of income and expenses. It now asks `financial_records:create`.
 * `financial_records` is the PARENT of `payments` in `MODULE_HIERARCHY`, so a holder of the parent (the
 * administrator, a finance role) still passes, and a holder of only `payments:create` no longer does.
 * Nothing else in the route changed (the row checks, the amount reader, the `lab_work` refusal: their own
 * tests are `financials-import-amount` and `financials-import-pay-out-method`).
 *
 * DB-free: `lib/rbac` is mocked so the test can see WHICH module and action the route asks about, and answer
 * for each; the database is a small fake that answers the category list and records what is inserted.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Fake DB ───────────────────────────────────────────────────────────────────

const inserted: Array<Record<string, unknown>> = []

function fakeDb() {
  return {
    select: vi.fn(() => ({ from: vi.fn(async () => [{ name: 'Supplies' }]) })),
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

const mockCheckPermission = vi.mocked(checkPermission)

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/financials', financialsApp)
  return app
}

/** One import, sent the way the portal sends it: a multipart form with the file. */
async function importCsv() {
  const csv = [
    'Type,Category,Amount,Date,Description,Method',
    'expense,Supplies,50.00,2026-11-01,gloves,cash',
    'income,Payment,100.00,2026-11-02,a fee,cash',
  ].join('\n')
  const form = new FormData()
  form.append('file', new File([csv], 'records.csv', { type: 'text/csv' }))
  return makeApp().request('/api/financials/import', { method: 'POST', body: form })
}

/** The caller holds exactly these module:action pairs (the parent module is NOT expanded here). */
const holds = (...pairs: string[]) =>
  mockCheckPermission.mockImplementation(async (_c, _userId, module, action) =>
    pairs.includes(`${module}:${action}`)
  )

const nothingWritten = () => {
  expect(inserted).toEqual([])
  expect(postJournalEntry).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'u-1',
    email: 'u@denel.test',
    name: 'Someone',
    role: 'user',
    roleId: 'receptionist',
  } as never)
})
afterEach(() => {
  vi.clearAllMocks()
  inserted.length = 0
})

// ── The permission ────────────────────────────────────────────────────────────

describe('POST /api/financials/import — the permission it asks', () => {
  it('asks financial_records:create, and only that', async () => {
    holds('financial_records:create')

    const res = await importCsv()

    expect(res.status).toBe(200)
    expect(mockCheckPermission).toHaveBeenCalledTimes(1)
    expect(mockCheckPermission).toHaveBeenCalledWith(
      expect.anything(),
      'u-1',
      'financial_records',
      'create'
    )
  })

  it('refuses a caller who holds only payments:create (the receptionist): 403 and nothing is written', async () => {
    holds('payments:create', 'payments:read')

    const res = await importCsv()

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Unauthorized' })
    nothingWritten()
  })

  it('refuses a caller who holds financial_records:read but not :create', async () => {
    holds('financial_records:read')

    const res = await importCsv()

    expect(res.status).toBe(403)
    nothingWritten()
  })

  it('lets a holder of financial_records:create import: both rows reach the books', async () => {
    holds('financial_records:create')

    const res = await importCsv()

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, message: 'Imported 2 records' })
    expect(inserted.some((r) => r.category === 'Supplies')).toBe(true)
    expect(postJournalEntry).toHaveBeenCalledTimes(1)
  })

  it('refuses everyone when the permission check says no, and writes nothing', async () => {
    mockCheckPermission.mockResolvedValue(false)

    const res = await importCsv()

    expect(res.status).toBe(403)
    nothingWritten()
  })

  it('answers 401 without asking anything when nobody is signed in', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(null)

    const res = await importCsv()

    expect(res.status).toBe(401)
    expect(mockCheckPermission).not.toHaveBeenCalled()
    nothingWritten()
  })
})
