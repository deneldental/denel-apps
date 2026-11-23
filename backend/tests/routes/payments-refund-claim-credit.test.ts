/**
 * Task 8.18 (P2-81a) — the refund routes and the credit read know that credit from an unpaid insurance
 * claim is not refundable.
 *
 * `integration/refund-claim-credit.test.ts` proves the rule against the real database (the refund itself,
 * and the list). This file proves what the HTTP doors say about it, with no database:
 *
 *   POST /api/payments/refund                 answers 400 with the sentence when a refund reaches into the
 *                                             held-back credit (a `PaymentInputError`, nothing written)
 *   GET  /api/payments/patient/:id/credit     keeps `depositBalance` = the WALLET (Receive Payment and the
 *                                             ledger's Wallet card pay invoices with it, which claim credit
 *                                             may do) and ADDS `refundableBalance` and `heldBack`
 *   GET  /api/payments/patients-with-credit   hands the list through, `heldBack` included
 *
 * `getCurrentUser` / `checkPermission` are mocked, the payment service is mocked, and the held-back reader
 * is a stand-in; the pure sum (`refundableOf`, `heldBackOf`) and the sentence are the real ones.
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
    NODE_ENV: 'development',
  },
  validateBackendEnv: vi.fn(),
}))

/** The `patient_balances` row the credit read takes the receivable from. */
let balanceRows: Array<{ arBalance: number }> = [{ arBalance: 1200 }]
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => ({
    select: vi.fn(() => ({
      from: vi.fn(() => ({ where: vi.fn(() => ({ limit: vi.fn(async () => balanceRows) })) })),
    })),
  })),
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(), recordDiffAudit: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/ledger-service', () => ({
  writeTimeline: vi.fn(),
  getWalletBalance: vi.fn(),
}))
vi.mock('../../src/lib/payment-service', () => ({
  createDraftPayment: vi.fn(),
  postPayment: vi.fn(),
  postRefund: vi.fn(),
  reversePayment: vi.fn(),
  recordLegacyPayment: vi.fn(),
  getPatientsWithCredit: vi.fn(),
  applyCreditToInvoice: vi.fn(),
}))
vi.mock('../../src/lib/visit-invoice', () => ({
  invoiceAndPay: vi.fn(),
  visitInvoiceLinesSchema: { safeParse: vi.fn() },
  VisitAlreadyInvoicedError: class VisitAlreadyInvoicedError extends Error {},
}))
vi.mock('../../src/lib/branding', () => ({ getBranding: vi.fn().mockResolvedValue({}) }))
vi.mock('../../src/lib/ledger-utils', () => ({ recalculatePlanBalances: vi.fn() }))
vi.mock('../../src/lib/refundable-credit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/refundable-credit')>()),
  claimCreditHeldBack: vi.fn(),
}))

// ── Imports ───────────────────────────────────────────────────────────────────

import { getWalletBalance } from '../../src/lib/ledger-service'
import { getPatientsWithCredit, postRefund } from '../../src/lib/payment-service'
import { PaymentInputError } from '../../src/lib/payment-sources'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { claimCreditHeldBack, claimCreditNotRefundable } from '../../src/lib/refundable-credit'
import { paymentsApp } from '../../src/routes/payments'

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockCheckPermission = vi.mocked(checkPermission)
const mockPostRefund = vi.mocked(postRefund)
const mockWallet = vi.mocked(getWalletBalance)
const mockHeldBack = vi.mocked(claimCreditHeldBack)
const mockList = vi.mocked(getPatientsWithCredit)

// ── Helpers ───────────────────────────────────────────────────────────────────

const PATIENT = '0b8f6f0e-5b6a-4c1e-9d0a-5d6c5a0c1d11'

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/payments', paymentsApp)
  return app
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
  balanceRows = [{ arBalance: 1200 }]
})
afterEach(() => vi.clearAllMocks())

const refund = (amount: number) =>
  makeApp().request('/api/payments/refund', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ patientId: PATIENT, amount, method: 'cash' }),
  })

const creditRead = () => makeApp().request(`/api/payments/patient/${PATIENT}/credit`)

// ── POST /refund ──────────────────────────────────────────────────────────────

describe('POST /api/payments/refund — credit held back for an unpaid claim', () => {
  it('answers 400 with the sentence the service refused with, as it is', async () => {
    // GHS 50.00 deposit + GHS 30.00 unreconciled claim, asked for GHS 51.00.
    const sentence = claimCreditNotRefundable(8000, 3000)
    mockPostRefund.mockRejectedValue(new PaymentInputError(sentence))

    const res = await refund(5100)

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: sentence })
    expect(sentence).toBe(
      "GHS 30.00 of this patient's credit is held back while an insurance claim of theirs is unpaid, so only GHS 50.00 can be refunded now. The rest can be refunded once the insurer's payment is recorded."
    )
    expect(mockPostRefund).toHaveBeenCalledTimes(1)
    expect(mockPostRefund.mock.calls[0][1]).toMatchObject({ patientId: PATIENT, amount: 5100 })
  })

  it('still pays a refund the service accepts', async () => {
    mockPostRefund.mockResolvedValue({
      payment: { id: 'pay-1' },
      journalEntry: { id: 'je-1' },
    } as never)

    const res = await refund(5000)

    expect(res.status).toBe(200)
    expect(((await res.json()) as { success: boolean }).success).toBe(true)
  })
})

// ── GET /patient/:patientId/credit ────────────────────────────────────────────

type CreditAnswer = {
  success: boolean
  data: {
    depositBalance: number
    refundableBalance: number
    heldBack: number
    arBalance: number
  }
}

describe('GET /api/payments/patient/:patientId/credit', () => {
  it('carries the wallet, the refundable part and what is held back', async () => {
    mockWallet.mockResolvedValue(8000)
    mockHeldBack.mockResolvedValue(3000)

    const res = await creditRead()

    expect(res.status).toBe(200)
    const body = (await res.json()) as CreditAnswer
    // `depositBalance` stays the WALLET: Receive Payment and the invoice composer's Apply credit spend it.
    expect(body.data).toEqual({
      depositBalance: 8000,
      refundableBalance: 5000,
      heldBack: 3000,
      arBalance: 1200,
    })
    expect(mockWallet).toHaveBeenCalledTimes(1)
    expect(mockHeldBack).toHaveBeenCalledTimes(1)
    expect(mockHeldBack.mock.calls[0][1]).toBe(PATIENT)
  })

  it('a patient with no claim: everything is refundable and nothing is held back', async () => {
    mockWallet.mockResolvedValue(25050)
    mockHeldBack.mockResolvedValue(0)

    const body = (await (await creditRead()).json()) as CreditAnswer

    expect(body.data).toMatchObject({
      depositBalance: 25050,
      refundableBalance: 25050,
      heldBack: 0,
    })
  })

  it('a claim bigger than the wallet (its credit was spent): nothing is refundable, and no more than the wallet is held back', async () => {
    mockWallet.mockResolvedValue(3000)
    mockHeldBack.mockResolvedValue(5000)

    const body = (await (await creditRead()).json()) as CreditAnswer

    expect(body.data).toMatchObject({
      depositBalance: 3000,
      refundableBalance: 0,
      heldBack: 3000,
    })
  })

  it('answers 0 for a patient with no wallet and no receivable row', async () => {
    mockWallet.mockResolvedValue(0)
    mockHeldBack.mockResolvedValue(0)
    balanceRows = []

    const body = (await (await creditRead()).json()) as CreditAnswer

    expect(body.data).toEqual({
      depositBalance: 0,
      refundableBalance: 0,
      heldBack: 0,
      arBalance: 0,
    })
  })

  it('is refused without payments:read', async () => {
    mockCheckPermission.mockResolvedValue(false)

    const res = await creditRead()

    expect(res.status).toBe(403)
    expect(mockWallet).not.toHaveBeenCalled()
    expect(mockHeldBack).not.toHaveBeenCalled()
  })
})

// ── GET /patients-with-credit ─────────────────────────────────────────────────

describe('GET /api/payments/patients-with-credit', () => {
  it('hands the refundable list through, held-back figure included', async () => {
    const rows = [
      {
        patientId: PATIENT,
        name: 'Ama Mensah',
        patientCode: 'P-1',
        depositBalance: 5000,
        heldBack: 3000,
      },
    ]
    mockList.mockResolvedValue(rows)

    const res = await makeApp().request('/api/payments/patients-with-credit')

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, data: rows })
  })
})
