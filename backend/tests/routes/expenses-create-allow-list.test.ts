/**
 * Final review R4-1 — `POST /api/expenses` builds the new row from an ALLOW-LIST, not from the raw body.
 *
 * The route read the whole request body and handed it to `db.insert(expenses).values(data)`. After the
 * server's own overrides (the GL account, the petty-cash fields, the review policy) a caller holding
 * `expenses:create` (the receptionist) still controlled `dailyReportId`, `createdById`, `confirmedById` /
 * `confirmedAt` / `confirmationNote` / `confirmationProofUrl`, `paidAt`, `deferred*`, `linkedEntity*` and
 * `id`, and the audit row stored the forged body. The scenario: a receptionist posts an expense with
 * yesterday's SUBMITTED report as its `dailyReportId`; it now sits under a locked report, and the next edit
 * or delete of any expense of that report recalculates and rewrites the frozen total. The PATCH has had its
 * allow-list from the start (`updateExpenseSchema`); the POST now has its own.
 *
 * The keys it takes are the ones the screens send (the Add expense sheet and its CSV import: `category`,
 * `amount`, `date`, `description`, `paidTo`, `paymentMethod`, `attachmentUrl` and, for a petty-cash
 * category, `pettyRefId`). The server stamps `createdById` (the caller) and `status` (`paid`: any other
 * status hides an expense from the books). Any other key is dropped without a word: a tab that is a
 * release behind may send one.
 *
 * DB-free: lib/rbac, the audit trail and the books' posting are mocked; the database is a small fake that
 * answers by table and records what the route writes.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Fake DB ───────────────────────────────────────────────────────────────────

/** The category row the petty-cash lookup finds (null = no such category). */
let categoryRow: Record<string, unknown> | null = null
/** The staff row a petty-cash staff reference finds. */
let staffRow: Record<string, unknown> | null = null
const inserted: Array<Record<string, unknown>> = []

function fakeDb() {
  return {
    select: vi.fn(() => ({
      from: vi.fn((table: unknown) => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => {
            if (table === expenseCategoriesTable) return categoryRow ? [categoryRow] : []
            if (table === staffTable) return staffRow ? [staffRow] : []
            return []
          }),
        })),
      })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn((row: Record<string, unknown>) => {
        inserted.push(row)
        return { returning: vi.fn(async () => [{ id: 'exp-new', ...row }]) }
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
// The books are not under test; the rule that judges a method or a category is, and the GL bucket the
// server derives from the category (a distinctive id, so a forged one cannot be mistaken for it).
vi.mock('../../src/lib/expense-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/expense-service')>()),
  ensureExpensePosted: vi.fn(async () => ({ posted: true })),
  expenseIsPosted: vi.fn(async () => false),
  resolveExpenseAccountId: vi.fn(async () => 'acct-from-category'),
}))

// ── Imports ───────────────────────────────────────────────────────────────────

import {
  expenseCategories as expenseCategoriesTable,
  staff as staffTable,
} from '../../src/db/schema'
import { createAuditLog } from '../../src/lib/audit'
import { PAY_OUT_METHOD_SENTENCE } from '../../src/lib/expense-service'
import { applyPettyCashReviewPolicy, PettyCashPolicyError } from '../../src/lib/petty-cash-policy'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { expensesApp } from '../../src/routes/expenses'

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockCheckPermission = vi.mocked(checkPermission)
const mockPolicy = vi.mocked(applyPettyCashReviewPolicy)

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/expenses', expensesApp)
  return app
}

const post = (body: unknown) =>
  makeApp().request('/api/expenses', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

type Answer = { error?: string; code?: string; success?: boolean; data?: Record<string, unknown> }
const answer = async (res: Response) => (await res.json()) as Answer

/** An expense as the Add expense sheet sends it: pesewas, a day as YYYY-MM-DD, the category's lookup name. */
const sheetBody = (overrides: Record<string, unknown> = {}) => ({
  category: 'supplies',
  amount: 5000,
  date: '2026-11-10',
  description: 'Gloves, size M',
  paidTo: 'Kofi Store',
  pettyRefId: null,
  paymentMethod: 'cash',
  attachmentUrl: 'https://files.example.test/receipts/gloves.pdf',
  ...overrides,
})

/** Every column a caller must NOT be able to set on a new expense, with a value that would be noticed. */
const FORGED = {
  id: '00000000-0000-4000-8000-000000000001',
  dailyReportId: '00000000-0000-4000-8000-0000000000aa',
  createdById: 'someone-else',
  createdAt: '2020-01-01T00:00:00.000Z',
  accountId: 'acct-forged',
  paidAt: '2020-01-01T00:00:00.000Z',
  status: 'pending',
  deferredReason: 'forged',
  deferredById: 'someone-else',
  linkedEntityType: 'lab_case',
  linkedEntityId: '00000000-0000-4000-8000-0000000000bb',
  confirmationStatus: 'confirmed',
  confirmedById: 'someone-else',
  confirmedAt: '2020-01-01T00:00:00.000Z',
  confirmationNote: 'forged note',
  confirmationProofUrl: 'https://forged.example.test/proof',
  pettyRefType: 'staff',
  pettyRefName: 'Forged Name',
  pettyRefContact: '0200000000',
}

/** The columns a caller (or the server, from the category) may end up setting: nothing else is ever stored. */
const ALLOWED_OR_SERVER_STAMPED = new Set([
  // from the caller
  'category',
  'amount',
  'date',
  'description',
  'paidTo',
  'paymentMethod',
  'attachmentUrl',
  'pettyRefId',
  // stamped by the server
  'createdById',
  'status',
  'accountId',
  'pettyRefType',
  'pettyRefName',
  'pettyRefContact',
  'confirmationStatus',
])

beforeEach(() => {
  mockGetCurrentUser.mockResolvedValue({
    id: 'u-rec',
    email: 'rec@denel.test',
    name: 'Receptionist',
    role: 'user',
    roleId: 'receptionist',
  } as never)
  mockCheckPermission.mockResolvedValue(true)
})

afterEach(() => {
  vi.clearAllMocks()
  categoryRow = null
  staffRow = null
  inserted.length = 0
})

// ── The allow-list ────────────────────────────────────────────────────────────

describe('POST /api/expenses — the row is built from an allow-list', () => {
  it('drops every column the caller does not own, and the server stamps the rest', async () => {
    const res = await post(sheetBody(FORGED))

    expect(res.status).toBe(200)
    expect(inserted).toHaveLength(1)
    const row = inserted[0]

    // No column outside the list reaches the insert…
    expect(Object.keys(row).filter((key) => !ALLOWED_OR_SERVER_STAMPED.has(key))).toEqual([])
    for (const key of [
      'id',
      'dailyReportId',
      'createdAt',
      'paidAt',
      'deferredReason',
      'deferredById',
      'linkedEntityType',
      'linkedEntityId',
      'confirmedById',
      'confirmedAt',
      'confirmationNote',
      'confirmationProofUrl',
    ]) {
      expect(row, key).not.toHaveProperty(key)
    }
    // …and the ones the server stamps are the server's own: the caller, `paid`, the GL bucket of the
    // category, no petty-cash snapshot (supplies is not a petty-cash category), no review status.
    expect(row.createdById).toBe('u-rec')
    expect(row.status).toBe('paid')
    expect(row.accountId).toBe('acct-from-category')
    expect(row.pettyRefType).toBeNull()
    expect(row.pettyRefName).toBeNull()
    expect(row.pettyRefContact).toBeNull()
    expect(row.confirmationStatus).toBeNull()
  })

  it('the audit row names what was stored and none of what was dropped', async () => {
    await post(sheetBody(FORGED))

    expect(createAuditLog).toHaveBeenCalledTimes(1)
    const [, entry] = vi.mocked(createAuditLog).mock.calls[0]
    const changes = (entry as { changes: Record<string, unknown> }).changes
    for (const key of [
      'id',
      'dailyReportId',
      'createdAt',
      'paidAt',
      'deferredReason',
      'deferredById',
      'linkedEntityType',
      'linkedEntityId',
      'confirmedById',
      'confirmedAt',
      'confirmationNote',
      'confirmationProofUrl',
    ]) {
      expect(changes, key).not.toHaveProperty(key)
    }
    expect(changes).toMatchObject({ category: 'supplies', amount: 5000, createdById: 'u-rec' })
    expect(JSON.stringify(changes)).not.toContain('forged')
    expect(JSON.stringify(changes)).not.toContain('someone-else')
  })

  it('an Add expense body keeps every key the screen sends', async () => {
    const res = await post(sheetBody())

    expect(res.status).toBe(200)
    expect(inserted).toEqual([
      expect.objectContaining({
        category: 'supplies',
        amount: 5000,
        // The route turns a bare day into a date, as it always did.
        date: new Date('2026-11-10'),
        description: 'Gloves, size M',
        paidTo: 'Kofi Store',
        paymentMethod: 'cash',
        attachmentUrl: 'https://files.example.test/receipts/gloves.pdf',
        createdById: 'u-rec',
        status: 'paid',
      }),
    ])
    // The answer is what it was.
    expect(await answer(res)).toMatchObject({
      success: true,
      data: { id: 'exp-new', category: 'supplies', amount: 5000 },
      glPosted: true,
    })
  })

  it('a CSV import row keeps every key its dialog sends (no petty-cash reference, a null note)', async () => {
    // Exactly what `csv-import-dialog.tsx` posts: pesewas, a bare day, no `pettyRefId`.
    const row = {
      category: 'rent',
      amount: 120000,
      date: '2026-11-01',
      description: null,
      paidTo: 'Landlord Ltd',
      paymentMethod: 'bank_transfer',
      attachmentUrl: null,
    }
    const res = await post(row)

    expect(res.status).toBe(200)
    expect(inserted[0]).toMatchObject({
      category: 'rent',
      amount: 120000,
      date: new Date('2026-11-01'),
      description: null,
      paidTo: 'Landlord Ltd',
      paymentMethod: 'bank_transfer',
      attachmentUrl: null,
      createdById: 'u-rec',
      status: 'paid',
    })
  })

  it('a petty-cash category keeps its pettyRefId, and the server snapshots the recipient and sets the review status', async () => {
    categoryRow = { isPettyCash: true, pettyRefType: 'staff' }
    staffRow = { fullName: 'Efua Boateng', phone: '0240000001' }
    const staffId = '00000000-0000-4000-8000-0000000000cc'

    const res = await post(
      sheetBody({
        category: 'errands',
        pettyRefId: staffId,
        // A caller may not mark its own disbursement as reviewed, name its own recipient or pick its own type.
        confirmationStatus: 'confirmed',
        confirmedById: 'someone-else',
        confirmedAt: '2020-01-01T00:00:00.000Z',
        pettyRefName: 'Forged Name',
        pettyRefType: 'service_provider',
      })
    )

    expect(res.status).toBe(200)
    expect(inserted[0]).toMatchObject({
      pettyRefId: staffId,
      pettyRefType: 'staff',
      pettyRefName: 'Efua Boateng',
      pettyRefContact: '0240000001',
      confirmationStatus: 'pending',
    })
    expect(inserted[0]).not.toHaveProperty('confirmedById')
    expect(inserted[0]).not.toHaveProperty('confirmedAt')
    // The policy is asked about the stamped payload, on behalf of the caller.
    expect(mockPolicy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ confirmationStatus: 'pending', pettyRefId: staffId }),
      'u-rec'
    )
  })

  it('a key it does not know, or a status that is not paid, is dropped without a word', async () => {
    const res = await post(sheetBody({ somethingNewFromANewerTab: 1, status: 'pending' }))

    expect(res.status).toBe(200)
    expect(inserted[0]).not.toHaveProperty('somethingNewFromANewerTab')
    // Anything but `paid` would hide the expense from posting and from the unposted list.
    expect(inserted[0].status).toBe('paid')
  })
})

// ── What it still refuses, as before ──────────────────────────────────────────

describe('POST /api/expenses — every refusal and answer is as it was', () => {
  it('a negative amount, a fraction of a pesewa, wallet credit and the lab_work category are refused with their sentences', async () => {
    const negative = await post(sheetBody({ amount: -1 }))
    expect(negative.status).toBe(400)
    expect((await answer(negative)).error).toBe('Amount cannot be negative.')

    const fraction = await post(sheetBody({ amount: 12.5 }))
    expect(fraction.status).toBe(400)
    expect((await answer(fraction)).error).toBe('Amount must be a whole number of pesewas (cents).')

    const wallet = await post(sheetBody({ paymentMethod: 'wallet' }))
    expect(wallet.status).toBe(400)
    expect(await answer(wallet)).toEqual({
      error: PAY_OUT_METHOD_SENTENCE,
      code: 'NOT_A_PAY_OUT_METHOD',
    })

    const lab = await post(sheetBody({ category: 'lab_work' }))
    expect(lab.status).toBe(400)
    expect((await answer(lab)).code).toBe('LAB_BILL_USE_DAILY_REPORT')

    expect(inserted).toHaveLength(0)
    expect(createAuditLog).not.toHaveBeenCalled()
  })

  it('the petty-cash IOU cap is still a 409 with its code, and nothing is written', async () => {
    categoryRow = { isPettyCash: true, pettyRefType: 'none' }
    mockPolicy.mockRejectedValueOnce(
      new PettyCashPolicyError(
        'This staff member already has 3 petty cash disbursements awaiting review'
      )
    )

    const res = await post(sheetBody({ category: 'errands' }))

    expect(res.status).toBe(409)
    expect(await answer(res)).toEqual({
      error: 'This staff member already has 3 petty cash disbursements awaiting review',
      code: 'PETTY_CASH_IOU_CAP',
    })
    expect(inserted).toHaveLength(0)
  })

  it('no session is a 401 and a caller without expenses:create is a 403', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null)
    expect((await post(sheetBody())).status).toBe(401)

    mockCheckPermission.mockResolvedValueOnce(false)
    expect((await post(sheetBody())).status).toBe(403)
    expect(inserted).toHaveLength(0)
  })
})
