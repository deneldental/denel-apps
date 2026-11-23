/**
 * Task 8.18 (P2-81b) — only an Administrator records what the insurer paid.
 *
 * `PATCH /api/insurance/reconciliation/:id` with an `insurerPaidAmount` is the call that sets `reconciledAt`,
 * posts the insurer's payment and writes off the shortfall to the books. It is also what makes the claim's
 * wallet credit REFUNDABLE (`lib/refundable-credit.ts`: credit from a claim the insurer has not paid is held
 * back until `reconciledAt` is set). The receptionist holds `insurance:update`, so without this rule she
 * could record a payment the insurer never made and release the credit for a refund herself.
 *
 * A caller who is not an Administrator and whose body carries `insurerPaidAmount` (any value, `0` and `null`
 * included: the handler records a payment for every key that is not `undefined`) is answered 403
 * `ADMINISTRATOR_ONLY`, after the permission check and the Module Visibility gate, and BEFORE anything is
 * read (the entry) or written. A PATCH that carries only `notes` stays open to every `insurance:update`
 * holder, and POST (raising a claim) and DELETE keep the rules they had.
 *
 * DB-free: the session and the permission are mocked (`isAdminUser` is the real rule, and so is the reader
 * of Module Visibility); the books' postings are mocked; the database is a small fake that answers by table
 * and records every read and write.
 */
import { getTableName } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Fake DB ───────────────────────────────────────────────────────────────────

type Write = { op: 'insert' | 'update' | 'delete'; table: string; values?: Record<string, unknown> }
const writes: Write[] = []
/** The tables the handler read (`select().from(...)`), in order. */
const reads: string[] = []

/** What `clinic_settings` holds for `module_visibility` (no row at all = an empty list). */
let settingsRows: Array<{ value: unknown }> = []
const company = { id: 'co-1', name: 'Acme Health' }
const wallet = { id: 'w-1', patientId: 'pat-1', creditBalance: 50000 }
const reconciliation = {
  id: 'rec-1',
  companyId: 'co-1',
  patientId: 'pat-1',
  chargedAmount: 50000,
  insurerPaidAmount: null as number | null,
  walletTransactionId: 'wt-1',
}

const nameOf = (table: unknown) => getTableName(table as never)

function rowsOf(table: string): unknown[] {
  switch (table) {
    case 'clinic_settings':
      return settingsRows
    case 'insurance_companies':
      return [company]
    case 'patient_wallets':
      return [wallet]
    case 'insurance_reconciliation_entries':
      return [reconciliation]
    default:
      return []
  }
}

function fakeDb() {
  return {
    select: vi.fn(() => ({
      from: vi.fn((table: unknown) => {
        reads.push(nameOf(table))
        return {
          where: vi.fn(() => ({ limit: vi.fn(async () => rowsOf(nameOf(table))) })),
          orderBy: vi.fn(async () => rowsOf(nameOf(table))),
        }
      }),
    })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((values: Record<string, unknown>) => {
        writes.push({ op: 'insert', table: nameOf(table), values })
        return { returning: vi.fn(async () => [{ id: `${nameOf(table)}-new`, ...values }]) }
      }),
    })),
    update: vi.fn((table: unknown) => ({
      set: vi.fn((values: Record<string, unknown>) => {
        writes.push({ op: 'update', table: nameOf(table), values })
        return {
          where: vi.fn(() =>
            Object.assign(Promise.resolve(undefined), {
              returning: vi.fn(async () => [{ ...reconciliation, ...values }]),
            })
          ),
        }
      }),
    })),
    delete: vi.fn((table: unknown) => ({
      where: vi.fn(async () => {
        writes.push({ op: 'delete', table: nameOf(table) })
      }),
    })),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(fakeDb())),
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

vi.mock('../../src/lib/rbac', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/rbac')>()
  return { ...actual, getCurrentUser: vi.fn(), checkPermission: vi.fn() }
})
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => fakeDb()) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/insurance-gl-service', () => ({
  postInsuranceReceivable: vi.fn(async () => ({ posted: true })),
  postInsurancePayment: vi.fn(async () => ({ posted: true })),
  postInsuranceShortfall: vi.fn(async () => ({ posted: true })),
  reverseInsuranceGL: vi.fn(async () => undefined),
}))

// ── Imports ───────────────────────────────────────────────────────────────────

import { createAuditLog } from '../../src/lib/audit'
import {
  postInsurancePayment,
  postInsuranceReceivable,
  postInsuranceShortfall,
  reverseInsuranceGL,
} from '../../src/lib/insurance-gl-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { insuranceApp } from '../../src/routes/insurance'

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockCheckPermission = vi.mocked(checkPermission)

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/insurance', insuranceApp)
  return app
}

const asRole = (roleId: string) =>
  mockGetCurrentUser.mockResolvedValue({
    id: `u-${roleId}`,
    email: `${roleId}@denel.test`,
    name: roleId,
    role: 'user',
    roleId,
  } as never)

const send = (method: string, path: string, body?: Record<string, unknown>) =>
  makeApp().request(`/api/insurance${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const patchEntry = (body: Record<string, unknown>) => send('PATCH', '/reconciliation/rec-1', body)

const SENTENCE = 'Only an administrator can record what the insurer paid.'
const ADMIN_ONLY = { error: SENTENCE, code: 'ADMINISTRATOR_ONLY' }
const SWITCHED_OFF = {
  error: 'Insurance is switched off for the clinic. Ask an administrator.',
  code: 'MODULE_SWITCHED_OFF',
}

/** Nothing was read from the entries, written, posted to the books or audited. */
const untouched = () => {
  expect(reads).not.toContain('insurance_reconciliation_entries')
  expect(writes).toEqual([])
  expect(postInsurancePayment).not.toHaveBeenCalled()
  expect(postInsuranceShortfall).not.toHaveBeenCalled()
  expect(createAuditLog).not.toHaveBeenCalled()
}

beforeEach(() => {
  mockCheckPermission.mockResolvedValue(true)
  // Insurance is switched ON: the clinic uses it, so the only gate here is the Administrator rule.
  settingsRows = [{ value: { insurance: true } }]
  asRole('receptionist')
})

afterEach(() => {
  vi.clearAllMocks()
  writes.length = 0
  reads.length = 0
  settingsRows = []
})

// ── The rule ──────────────────────────────────────────────────────────────────

describe('PATCH /api/insurance/reconciliation/:id — recording what the insurer paid', () => {
  it('refuses a receptionist who sends insurerPaidAmount: 403, the sentence and the code, nothing read or written', async () => {
    const res = await patchEntry({ insurerPaidAmount: 50000 })

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual(ADMIN_ONLY)
    untouched()
  })

  it.each([
    ['zero (a full write-off)', 0],
    ['null (read as a payment of zero)', null],
    ['a number typed as text', '20000'],
    ['more than was charged', 99_999_999],
    ['a negative figure', -1],
  ])('refuses whatever the figure is: %s', async (_what, insurerPaidAmount) => {
    const res = await patchEntry({ insurerPaidAmount, notes: 'seen by reception' })

    // The rule is the handler's own: any key that is not `undefined` records a payment. And it comes
    // before the figure is judged, so a bad figure is the Administrator rule's 403, not a 400.
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual(ADMIN_ONLY)
    untouched()
  })

  it('asks before it looks the entry up: an entry that does not exist is a 403 for a receptionist, not a 404', async () => {
    const res = await send('PATCH', '/reconciliation/no-such-entry', { insurerPaidAmount: 100 })

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual(ADMIN_ONLY)
    untouched()
  })

  it('refuses every caller who is not an Administrator, whatever the role', async () => {
    for (const roleId of ['receptionist', 'doctor', 'hr_admin', 'staff', 'lab_technician']) {
      asRole(roleId)
      const res = await patchEntry({ insurerPaidAmount: 50000 })
      expect(res.status, roleId).toBe(403)
      expect(await res.json(), roleId).toEqual(ADMIN_ONLY)
    }
    untouched()
  })

  it('lets an Administrator record the insurer’s payment: the entry is settled and the books follow', async () => {
    asRole('admin')

    const res = await patchEntry({ insurerPaidAmount: 20000 })

    expect(res.status).toBe(200)
    const update = writes.find(
      (w) => w.op === 'update' && w.table === 'insurance_reconciliation_entries'
    )
    expect(update?.values).toMatchObject({ insurerPaidAmount: 20000 })
    // `reconciledAt` is what releases the claim's credit for a refund.
    expect(update?.values?.reconciledAt).toBeInstanceOf(Date)
    expect(postInsurancePayment).toHaveBeenCalledTimes(1)
    // GHS 300.00 of the GHS 500.00 charged was not paid: the shortfall is written off.
    expect(postInsuranceShortfall).toHaveBeenCalledTimes(1)
    expect(createAuditLog).toHaveBeenCalledTimes(1)
  })

  it('a PATCH that carries only notes stays open to a receptionist and settles nothing', async () => {
    const res = await patchEntry({ notes: 'Called the insurer; waiting for the remittance.' })

    expect(res.status).toBe(200)
    const update = writes.find(
      (w) => w.op === 'update' && w.table === 'insurance_reconciliation_entries'
    )
    expect(update?.values).toMatchObject({
      notes: 'Called the insurer; waiting for the remittance.',
    })
    // No payment recorded: the claim's credit stays held back.
    expect(update?.values).not.toHaveProperty('insurerPaidAmount')
    expect(update?.values).not.toHaveProperty('reconciledAt')
    expect(postInsurancePayment).not.toHaveBeenCalled()
    expect(postInsuranceShortfall).not.toHaveBeenCalled()
  })

  it('an Administrator may also send only notes', async () => {
    asRole('admin')

    const res = await patchEntry({ notes: 'note' })

    expect(res.status).toBe(200)
    expect(postInsurancePayment).not.toHaveBeenCalled()
  })

  it('asks the permission first: a caller without insurance:update is told Unauthorized, with no code', async () => {
    mockCheckPermission.mockResolvedValue(false)

    const res = await patchEntry({ insurerPaidAmount: 50000 })

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Unauthorized' })
    untouched()
  })
})

// ── Order: the Module Visibility gate still comes first ───────────────────────

describe('while Insurance is switched off', () => {
  it('a receptionist who sends insurerPaidAmount is still told the module is off, not that she is not an Administrator', async () => {
    settingsRows = [{ value: { insurance: false } }]

    const res = await patchEntry({ insurerPaidAmount: 50000 })

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual(SWITCHED_OFF)
    untouched()
  })

  it('an Administrator is let through whatever the switch says', async () => {
    settingsRows = [{ value: { insurance: false } }]
    asRole('admin')

    const res = await patchEntry({ insurerPaidAmount: 20000 })

    expect(res.status).toBe(200)
    expect(postInsurancePayment).toHaveBeenCalledTimes(1)
  })
})

// ── What did not change ───────────────────────────────────────────────────────

describe('the other two reconciliation doors keep the rules they had', () => {
  it('a receptionist may still raise a claim (POST) and delete one (DELETE) while Insurance is on', async () => {
    const created = await send('POST', '/reconciliation', {
      companyId: 'co-1',
      patientId: 'pat-1',
      cardNumber: 'CARD-1',
      treatmentSourceType: 'invoice',
      treatmentSourceId: 'inv-1',
      chargedAmount: 50000,
    })
    expect(created.status).toBe(200)
    expect(postInsuranceReceivable).toHaveBeenCalledTimes(1)

    const deleted = await send('DELETE', '/reconciliation/rec-1')
    expect(deleted.status).toBe(200)
    expect(reverseInsuranceGL).toHaveBeenCalledTimes(1)
  })

  it('a claim raised this way is the shape the refund rule holds back: it credited the wallet and is not reconciled', async () => {
    await send('POST', '/reconciliation', {
      companyId: 'co-1',
      patientId: 'pat-1',
      cardNumber: 'CARD-1',
      treatmentSourceType: 'invoice',
      treatmentSourceId: 'inv-1',
      chargedAmount: 50000,
    })

    // `lib/refundable-credit.ts` holds back the claims with `walletTransactionId` set and `reconciledAt`
    // empty: a fresh entry has the first (it points at its wallet credit row) and not the second.
    const credit = writes.find((w) => w.op === 'insert' && w.table === 'wallet_transactions')
    const entry = writes.find(
      (w) => w.op === 'insert' && w.table === 'insurance_reconciliation_entries'
    )
    expect(credit?.values).toMatchObject({ type: 'credit', sourceType: 'insurance', amount: 50000 })
    expect(entry?.values?.walletTransactionId).toBe('wallet_transactions-new')
    expect(entry?.values).not.toHaveProperty('reconciledAt')
    expect(entry?.values).not.toHaveProperty('insurerPaidAmount')
  })
})
