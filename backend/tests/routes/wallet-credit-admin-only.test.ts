/**
 * Final review R1 / F3 — `POST /api/wallet/patient/:patientId/credit` is an Administrator's door.
 *
 * It adds any amount to any patient's wallet and writes the wallet's rows ONLY: no journal entry, no
 * payment, no cash. Since Task 8.2 the wallet is the refundable figure and `POST /api/payments/refund`
 * (`payments:create`, which the receptionist holds) pays cash out of it, so a receptionist could credit a
 * wallet GHS 500 and refund GHS 500 in cash: cash out, nothing in. No screen of any app calls the door.
 * It now answers anyone but an Administrator 403 `ADMINISTRATOR_ONLY` before it reads the body, and the
 * body must hold a positive whole number of pesewas no larger than a payment can be.
 *
 * DB-free: the session and the permission are mocked (the administrator rule itself, `isAdminUser`, is
 * the real one) and so is the ledger service that writes the wallet; the test follows what the route
 * asks of it.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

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

vi.mock('../../src/lib/rbac', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/rbac')>()
  return { ...actual, getCurrentUser: vi.fn(), checkPermission: vi.fn() }
})
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => ({})) }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/ledger-service', () => ({
  autoSettleInvoices: vi.fn(),
  creditWallet: vi.fn(),
  getOrCreateWallet: vi.fn(),
  writeTimeline: vi.fn(),
}))

// ── Imports ───────────────────────────────────────────────────────────────────

import { creditWallet, writeTimeline } from '../../src/lib/ledger-service'
import { MAX_PAYMENT_AMOUNT } from '../../src/lib/payment-sources'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { walletApp } from '../../src/routes/wallet'

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockCheckPermission = vi.mocked(checkPermission)
const mockCreditWallet = vi.mocked(creditWallet)
const mockWriteTimeline = vi.mocked(writeTimeline)

// ── Helpers ───────────────────────────────────────────────────────────────────

const PATIENT = '5b0a3f64-7c51-4a7e-9d63-0a3f2c1e8d10'

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/wallet', walletApp)
  return app
}

const credit = (body: unknown, raw = false) =>
  makeApp().request(`/api/wallet/patient/${PATIENT}/credit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw ? (body as string) : JSON.stringify(body),
  })

type Answer = { success?: boolean; error?: string; code?: string; data?: unknown }
const answer = async (res: Response) => (await res.json()) as Answer

const as = (roleId: string) =>
  mockGetCurrentUser.mockResolvedValue({
    id: `u-${roleId}`,
    email: `${roleId}@denel.test`,
    name: roleId,
    role: 'user',
    roleId,
  } as never)

const nothingCredited = () => {
  expect(mockCreditWallet).not.toHaveBeenCalled()
  expect(mockWriteTimeline).not.toHaveBeenCalled()
}

const ADMIN_ONLY = {
  error: 'Only an Administrator can add credit to a patient wallet by hand.',
  code: 'ADMINISTRATOR_ONLY',
}

beforeEach(() => {
  mockCheckPermission.mockResolvedValue(true)
  mockCreditWallet.mockResolvedValue({
    wallet: { id: 'w-1', creditBalance: 5000 },
    transaction: { id: 'wt-1' },
  } as never)
})

afterEach(() => {
  vi.clearAllMocks()
})

// ── Who may call it ───────────────────────────────────────────────────────────

describe('who may add credit to a wallet by hand', () => {
  it('no session is a 401', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    expect((await credit({ amount: 5000 })).status).toBe(401)
    nothingCredited()
  })

  it('a caller without payments:create is refused as before', async () => {
    as('admin')
    mockCheckPermission.mockResolvedValue(false)
    expect((await credit({ amount: 5000 })).status).toBe(403)
    nothingCredited()
  })

  it('a receptionist, who holds payments:create, is told it is an Administrator-only door and nothing is credited', async () => {
    for (const roleId of ['receptionist', 'doctor', 'hr_admin', 'staff', 'lab_technician']) {
      as(roleId)
      const res = await credit({ amount: 5000 })
      expect(res.status, roleId).toBe(403)
      expect(await answer(res), roleId).toEqual(ADMIN_ONLY)
    }
    nothingCredited()
  })

  it('the refusal comes before the body is read: a bad body from a non-administrator is a 403, not a 400', async () => {
    as('receptionist')
    for (const body of [{ amount: -1 }, { amount: 'lots' }, {}]) {
      const res = await credit(body)
      expect(res.status).toBe(403)
      expect(await answer(res)).toEqual(ADMIN_ONLY)
    }
    expect((await credit('{ not json', true)).status).toBe(403)
    nothingCredited()
  })

  it('an Administrator can add credit: the wallet is credited as an adjustment and the timeline says so', async () => {
    as('admin')
    const res = await credit({ amount: 5000, description: 'Goodwill after the broken crown' })

    expect(res.status).toBe(200)
    const body = await answer(res)
    expect(body.success).toBe(true)
    expect(mockCreditWallet).toHaveBeenCalledTimes(1)
    expect(mockCreditWallet).toHaveBeenCalledWith(
      expect.anything(),
      PATIENT,
      5000,
      'adjustment',
      null,
      'Goodwill after the broken crown',
      'u-admin'
    )
    expect(mockWriteTimeline).toHaveBeenCalledWith(
      expect.anything(),
      PATIENT,
      'wallet_credit',
      'Wallet credited — GHS 50.00',
      expect.objectContaining({ amount: 5000, createdById: 'u-admin' })
    )
  })

  it('no description, or one that is not text, is filed under the standard words', async () => {
    as('admin')
    for (const description of [undefined, '', '   ', 42, { a: 1 }]) {
      mockCreditWallet.mockClear()
      expect((await credit({ amount: 5000, description })).status).toBe(200)
      expect(mockCreditWallet.mock.calls[0][5]).toBe('Manual credit adjustment')
    }
  })
})

// ── What it may add ───────────────────────────────────────────────────────────

describe('what an Administrator may add', () => {
  const SENTENCE =
    'amount must be a whole number of pesewas, at least 1 and at most 2147483647 (GHS 21,474,836.47)'

  it.each([
    ['a fraction of a pesewa', { amount: 50.5 }],
    ['zero', { amount: 0 }],
    ['a negative amount', { amount: -5000 }],
    ['a number written as text', { amount: '5000' }],
    ['more than a payment can be', { amount: MAX_PAYMENT_AMOUNT + 1 }],
    ['no amount', {}],
    ['an amount that is null', { amount: null }],
    ['an amount that is a list', { amount: [5000] }],
    ['an amount that is true', { amount: true }],
  ])('%s is a 400 with a sentence and nothing is credited', async (_what, body) => {
    as('admin')
    const res = await credit(body)

    expect(res.status).toBe(400)
    expect(await answer(res)).toEqual({ error: SENTENCE })
    nothingCredited()
  })

  it('a body that is not JSON, or is JSON null, is a 400 too', async () => {
    as('admin')
    for (const [text, raw] of [
      ['{ not json', true],
      ['null', true],
      ['5000', true],
      ['', true],
    ] as const) {
      const res = await credit(text, raw)
      expect(res.status, text).toBe(400)
      expect((await answer(res)).error, text).toBe(SENTENCE)
    }
    nothingCredited()
  })

  it('the smallest and the largest amount are accepted', async () => {
    as('admin')
    expect((await credit({ amount: 1 })).status).toBe(200)
    expect((await credit({ amount: MAX_PAYMENT_AMOUNT })).status).toBe(200)
    expect(mockCreditWallet.mock.calls.map((c) => c[2])).toEqual([1, MAX_PAYMENT_AMOUNT])
  })
})
