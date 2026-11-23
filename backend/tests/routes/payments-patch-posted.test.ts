/**
 * Final review R1 / F6 — a posted payment keeps its method and its date.
 *
 * `PATCH /api/payments/:id` (`payments:update`, which the receptionist holds) used to set `method` and
 * `paymentDate` on ANY payment without touching its journal entry. Since Task 8.5 those two columns decide
 * whether a payment is money received (`method <> 'wallet'`) and on which day (`COALESCE(payment_date,
 * created day)`): changing a posted cash payment to `wallet` removed it from every received figure and the
 * till while the books still showed cash, and moving its date shifted it between days after a daily report
 * had been submitted. No screen calls the route.
 *
 * Now the payment is read first: past `draft` (posted, reversed), a request that CHANGES the method or the
 * payment day is a 409 `PAYMENT_ALREADY_POSTED` and nothing is written. A value sent back as it already is
 * is no change (the day is compared as YYYY-MM-DD, whatever the caller wrote it as), and a note, a
 * reference, a transaction id and the text-message flag stay editable on any status. A draft keeps every edit.
 *
 * DB-free: lib/rbac, the audit trail and the services are mocked; the database is a small fake that holds
 * one payment and records what the route writes.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Fake DB ───────────────────────────────────────────────────────────────────

/** The stored payment the route finds (null = none). */
let stored: Record<string, unknown> | null = null
/** Whether the UPDATE's own WHERE still matches a row (false = the payment was posted since the read). */
let updateMatches = true
const updates: Array<Record<string, unknown>> = []
/** The WHERE of each UPDATE, rendered as the SQL and parameters it would send (so a test can read it). */
const updateWheres: Array<{ sql: string; params: unknown[] }> = []

function fakeDb() {
  return {
    select: vi.fn(() => ({
      from: vi.fn((table: unknown) => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => {
            if (table === paymentsTable) return stored ? [stored] : []
            if (table === patientsTable) return [{ id: 'pat-1', name: 'Ama Mensah' }]
            return []
          }),
        })),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn((row: Record<string, unknown>) => {
        updates.push(row)
        return {
          where: vi.fn((condition: unknown) => {
            updateWheres.push(new PgDialect().sqlToQuery(condition as never))
            return {
              returning: vi.fn(async () =>
                stored && updateMatches ? [{ ...stored, ...row }] : []
              ),
            }
          }),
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
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(), recordDiffAudit: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/ledger-service', () => ({ writeTimeline: vi.fn() }))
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
// A draft's new method is judged by the rule `createDraftPayment` uses (a method nobody set up is refused,
// D23) and gets the GL account of that method: the two lookups are the ledger's, so they are stubbed here.
vi.mock('../../src/lib/channel-accounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/channel-accounts')>()),
  unknownPaymentMethods: vi.fn(async () => []),
  resolveChannelAccountId: vi.fn(async () => 'acct-new'),
}))

// ── Imports ───────────────────────────────────────────────────────────────────

import { patients as patientsTable, payments as paymentsTable } from '../../src/db/schema'
import { createAuditLog } from '../../src/lib/audit'
import { resolveChannelAccountId, unknownPaymentMethods } from '../../src/lib/channel-accounts'
import { recalculatePlanBalances } from '../../src/lib/ledger-utils'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { paymentsApp } from '../../src/routes/payments'

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockCheckPermission = vi.mocked(checkPermission)
const mockUnknownMethods = vi.mocked(unknownPaymentMethods)
const mockResolveAccount = vi.mocked(resolveChannelAccountId)

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/payments', paymentsApp)
  return app
}

const patch = (body: unknown, id = 'pay-1') =>
  makeApp().request(`/api/payments/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

type Answer = { success?: boolean; error?: string; code?: string; data?: Record<string, unknown> }
const answer = async (res: Response) => (await res.json()) as Answer

const POSTED_SENTENCE =
  'A payment that has been posted keeps its method and date. Reverse it and record it again.'

/** A stored payment, posted unless the test says otherwise: cash, dated 10 November. */
const storedAs = (overrides: Record<string, unknown> = {}) => {
  stored = {
    id: 'pay-1',
    patientId: 'pat-1',
    status: 'posted',
    method: 'cash',
    paymentDate: '2026-11-10',
    paymentPlanId: null,
    description: 'Crown, first visit',
    ...overrides,
  }
}

const nothingWritten = () => {
  expect(updates).toHaveLength(0)
  expect(createAuditLog).not.toHaveBeenCalled()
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
  mockUnknownMethods.mockResolvedValue([])
  mockResolveAccount.mockResolvedValue('acct-new')
})

afterEach(() => {
  vi.clearAllMocks()
  stored = null
  updateMatches = true
  updates.length = 0
  updateWheres.length = 0
})

// ── The rule ──────────────────────────────────────────────────────────────────

describe('PATCH /api/payments/:id — a posted payment keeps its method and date', () => {
  it('a posted payment moved to another method is a 409 and nothing is written', async () => {
    storedAs({ status: 'posted', method: 'cash' })

    // `wallet` is the one that hides it from every received figure; any other change is refused alike.
    for (const method of ['wallet', 'card']) {
      const res = await patch({ method })
      expect(res.status, method).toBe(409)
      expect(await answer(res), method).toEqual({
        error: POSTED_SENTENCE,
        code: 'PAYMENT_ALREADY_POSTED',
      })
    }
    nothingWritten()
    // A posted payment never has its GL account looked up again: its entry stays as it was posted.
    expect(mockUnknownMethods).not.toHaveBeenCalled()
    expect(mockResolveAccount).not.toHaveBeenCalled()
  })

  it('a posted payment moved to another date is a 409 and nothing is written', async () => {
    storedAs({ status: 'posted', paymentDate: '2026-11-10' })

    for (const paymentDate of ['2026-11-09', '2026-11-11T00:00:00.000Z', '2025-11-10', null]) {
      const res = await patch({ paymentDate })
      expect(res.status, String(paymentDate)).toBe(409)
      expect((await answer(res)).code, String(paymentDate)).toBe('PAYMENT_ALREADY_POSTED')
    }
    // A payment with no date of its own is counted on the day it was created: giving it one moves it.
    storedAs({ status: 'posted', paymentDate: null })
    const dated = await patch({ paymentDate: '2026-11-10' })
    expect(dated.status).toBe(409)
    nothingWritten()
  })

  it('a reversed payment is refused the same way', async () => {
    storedAs({ status: 'reversed' })
    const res = await patch({ method: 'wallet' })
    expect(res.status).toBe(409)
    expect((await answer(res)).code).toBe('PAYMENT_ALREADY_POSTED')
    nothingWritten()
  })

  it('the same method and the same date sent back is no change: 200', async () => {
    storedAs({ status: 'posted', method: 'cash', paymentDate: '2026-11-10' })

    // The day is the same day whether it is a bare day or a full time on it.
    for (const paymentDate of [
      '2026-11-10',
      '2026-11-10T00:00:00.000Z',
      '2026-11-10T23:59:59+00:00',
    ]) {
      const res = await patch({ method: 'cash', paymentDate, description: 'Crown, second note' })
      expect(res.status, paymentDate).toBe(200)
      expect((await answer(res)).success).toBe(true)
    }
    expect(updates).toHaveLength(3)

    // Both missing on a payment that has no date of its own is no change either.
    storedAs({ status: 'posted', paymentDate: null })
    updates.length = 0
    expect((await patch({ paymentDate: null, description: 'again' })).status).toBe(200)
    expect(updates).toHaveLength(1)
  })

  it('a posted payment stays editable for its note, reference, transaction id and text-message flag', async () => {
    storedAs({ status: 'posted' })

    const res = await patch({
      description: 'Crown, first visit (corrected)',
      externalReference: 'SLIP-0412',
      transactionId: 'TXN-77',
      sendNotification: false,
    })

    expect(res.status).toBe(200)
    expect(updates).toEqual([
      {
        description: 'Crown, first visit (corrected)',
        externalReference: 'SLIP-0412',
        transactionId: 'TXN-77',
        sendNotification: false,
      },
    ])
    expect(createAuditLog).toHaveBeenCalledTimes(1)
    // The note is the only thing that changed: method and date are not in what was written.
    expect(updates[0]).not.toHaveProperty('method')
    expect(updates[0]).not.toHaveProperty('paymentDate')
  })

  it('a reversed payment can still be given a new note', async () => {
    storedAs({ status: 'reversed' })
    expect((await patch({ description: 'reversed: keyed twice' })).status).toBe(200)
    expect(updates).toHaveLength(1)
  })

  it('a draft keeps every edit: a new method (with its account) and a new date', async () => {
    storedAs({ status: 'draft', method: 'cash', paymentDate: '2026-11-10' })
    mockResolveAccount.mockResolvedValueOnce('acct-card')

    const res = await patch({ method: 'card', paymentDate: '2026-11-09' })

    expect(res.status).toBe(200)
    expect(updates).toEqual([
      { method: 'card', paymentDate: '2026-11-09', channelAccountId: 'acct-card' },
    ])
    expect((await answer(res)).data).toMatchObject({ method: 'card', paymentDate: '2026-11-09' })
  })

  it('a draft patched to a method nobody set up is refused with the sentence of the unknown-method rule, and nothing is written', async () => {
    storedAs({ status: 'draft', method: 'cash' })
    mockUnknownMethods.mockResolvedValueOnce(['banana'])

    const res = await patch({ method: 'banana', description: 'a note' })

    expect(res.status).toBe(400)
    // The words `createDraftPayment` uses (D23), for a method that is not set up or has been switched off.
    expect(await answer(res)).toEqual({ error: 'unknown payment method "banana"' })
    expect(mockUnknownMethods).toHaveBeenCalledWith(expect.anything(), ['banana'])
    expect(mockResolveAccount).not.toHaveBeenCalled()
    nothingWritten()
  })

  it('a draft patched to a known method gets that method’s GL account, so the books and the wallet follow one method', async () => {
    // Made as cash (its account is the cash account); patched to wallet. The post debits
    // `payment.channelAccountId` while its wallet logic follows `payment.method`: both must say wallet.
    storedAs({ status: 'draft', method: 'cash' })
    mockResolveAccount.mockResolvedValueOnce('acct-patient-deposits')

    const res = await patch({ method: 'wallet' })

    expect(res.status).toBe(200)
    expect(mockUnknownMethods).toHaveBeenCalledWith(expect.anything(), ['wallet'])
    expect(mockResolveAccount).toHaveBeenCalledWith(expect.anything(), 'wallet')
    expect(updates).toEqual([{ method: 'wallet', channelAccountId: 'acct-patient-deposits' }])
  })

  it('a draft whose method is sent back unchanged, or not sent, keeps its account and asks the ledger nothing', async () => {
    storedAs({ status: 'draft', method: 'cash' })

    expect((await patch({ method: 'cash', description: 'a note' })).status).toBe(200)
    expect((await patch({ description: 'another note' })).status).toBe(200)

    expect(mockUnknownMethods).not.toHaveBeenCalled()
    expect(mockResolveAccount).not.toHaveBeenCalled()
    expect(updates).toHaveLength(2)
    for (const written of updates) expect(written).not.toHaveProperty('channelAccountId')
  })

  it('a payment that is posted between the read and the write is refused by the write too', async () => {
    // The read saw a draft; by the time the UPDATE ran (its WHERE also asks for `draft`) it had been posted.
    storedAs({ status: 'draft', method: 'cash' })
    updateMatches = false

    const res = await patch({ method: 'wallet' })

    expect(res.status).toBe(409)
    expect((await answer(res)).code).toBe('PAYMENT_ALREADY_POSTED')
    expect(createAuditLog).not.toHaveBeenCalled()
  })

  it('a payment that does not exist is a 404, whatever the request changes', async () => {
    stored = null

    for (const body of [
      { method: 'card' },
      { description: 'a note' },
      { paymentDate: '2026-11-10' },
    ]) {
      const res = await patch(body, 'pay-missing')
      expect(res.status, JSON.stringify(body)).toBe(404)
      expect((await answer(res)).error).toBe('Payment not found')
    }
    nothingWritten()
  })

  it('what the route already refused is still refused: a key it does not know is a 400 before the payment is read', async () => {
    storedAs({ status: 'draft' })
    for (const body of [{ amount: 1 }, { status: 'posted' }, { patientId: 'pat-2' }]) {
      expect((await patch(body)).status, JSON.stringify(body)).toBe(400)
    }
    nothingWritten()
  })

  it('recalculates a plan payment’s balances after a permitted edit, and not after a refusal', async () => {
    storedAs({ status: 'posted', paymentPlanId: 'plan-1' })

    expect((await patch({ method: 'card' })).status).toBe(409)
    expect(recalculatePlanBalances).not.toHaveBeenCalled()

    expect((await patch({ description: 'a note' })).status).toBe(200)
    expect(recalculatePlanBalances).toHaveBeenCalledWith(expect.anything(), 'plan-1')
  })
})

// ── The write itself asks for a draft (follow-up M-12, final review 2, R7-8) ──────────────────────

describe('PATCH /api/payments/:id — the UPDATE asks for a draft when it moves the method or the day', () => {
  // The read above the write is not enough: a payment can be posted between the two. So the UPDATE's own
  // WHERE also says `status = 'draft'` when the request moves the method or the payment day. The fake
  // database ignores a WHERE, so these tests read it: it is rendered as the SQL the route would send.
  const askedForADraft = (where: { params: unknown[] }) => where.params.includes('draft')

  it('a request that moves the method asks the write for a draft, beside the payment’s id', async () => {
    storedAs({ status: 'draft', method: 'cash' })

    expect((await patch({ method: 'card' })).status).toBe(200)

    expect(updateWheres).toHaveLength(1)
    // The id first, then the status the row must still have: nothing else narrows or widens the write.
    expect(updateWheres[0].params).toEqual(['pay-1', 'draft'])
    expect(updateWheres[0].sql).toContain('"status"')
  })

  it('a request that moves the payment day asks the write for a draft too', async () => {
    storedAs({ status: 'draft', paymentDate: '2026-11-10' })

    expect((await patch({ paymentDate: '2026-11-09' })).status).toBe(200)

    expect(updateWheres).toHaveLength(1)
    expect(updateWheres[0].params).toEqual(['pay-1', 'draft'])
  })

  it('a request that moves both asks for a draft once', async () => {
    storedAs({ status: 'draft', method: 'cash', paymentDate: '2026-11-10' })

    expect((await patch({ method: 'card', paymentDate: '2026-11-09' })).status).toBe(200)

    expect(updateWheres[0].params).toEqual(['pay-1', 'draft'])
  })

  it('a request that only changes the note does not: it is the payment’s id alone, on any status', async () => {
    for (const status of ['draft', 'posted', 'reversed']) {
      updateWheres.length = 0
      storedAs({ status })

      const res = await patch({ description: 'a note', externalReference: 'SLIP-1' })

      expect(res.status, status).toBe(200)
      expect(updateWheres, status).toHaveLength(1)
      expect(updateWheres[0].params, status).toEqual(['pay-1'])
      expect(askedForADraft(updateWheres[0]), status).toBe(false)
    }
  })

  it('a method or day sent back as it is moves nothing, so it does not either', async () => {
    storedAs({ status: 'posted', method: 'cash', paymentDate: '2026-11-10' })

    expect(
      (await patch({ method: 'cash', paymentDate: '2026-11-10', description: 'a note' })).status
    ).toBe(200)

    expect(updateWheres).toHaveLength(1)
    expect(updateWheres[0].params).toEqual(['pay-1'])
  })

  it('a refused request never reaches the write', async () => {
    storedAs({ status: 'posted', method: 'cash' })

    expect((await patch({ method: 'card' })).status).toBe(409)

    expect(updateWheres).toHaveLength(0)
  })
})
