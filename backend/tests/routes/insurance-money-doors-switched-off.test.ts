/**
 * Follow-up M-11 (final review 2, R7-1) — the Insurance money doors are closed to everyone but an
 * Administrator while Insurance is switched off.
 *
 * `POST /api/insurance/reconciliation` needs only `insurance:create`, which the receptionist holds. It
 * credits ANY patient's wallet by any `chargedAmount` (a wallet row of source `insurance`, and DR 1210 /
 * CR 2200), and a wallet credit is refundable cash through `POST /api/payments/refund`: the twin of the
 * manual credit door that fix M-3 closed. Its PATCH posts the insurer's payment and write-off, and its
 * DELETE reverses the books and takes the wallet credit back. The Module Visibility switch ("Insurance
 * hidden by default", migration 0245) shut only the screens.
 *
 * Until the clinic switches Insurance on (`clinic_settings.module_visibility` no longer says
 * `insurance: false`), those three handlers answer 403 `MODULE_SWITCHED_OFF` to a caller who is not an
 * Administrator: after the permission check, before the body is read, and nothing is written. An
 * Administrator is never refused. The reads, the companies routes and the price lists are not gated, and
 * the claims routes (a separate file) move no money: a guard at the end keeps it so.
 *
 * DB-free: the session and the permission are mocked (the administrator rule, `isAdminUser`, is the real
 * one, and so is the reader of Module Visibility); the books' postings are mocked; the database is a small
 * fake that answers by table and records every write.
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getTableName } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Fake DB ───────────────────────────────────────────────────────────────────

type Write = { op: 'insert' | 'update' | 'delete'; table: string; values?: Record<string, unknown> }
const writes: Write[] = []

/** What `clinic_settings` holds for `module_visibility` (no row at all = an empty list). */
let settingsRows: Array<{ value: unknown }> = []
const company = { id: 'co-1', name: 'Acme Health' }
let wallet = { id: 'w-1', patientId: 'pat-1', creditBalance: 0 }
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
    query: { insuranceReconciliation: { findMany: vi.fn(async () => []) } },
    select: vi.fn(() => ({
      from: vi.fn((table: unknown) => ({
        where: vi.fn(() => ({ limit: vi.fn(async () => rowsOf(nameOf(table))) })),
        orderBy: vi.fn(async () => rowsOf(nameOf(table))),
      })),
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
        // The `.where(...)` is awaited as it is (the wallet), or asked for `.returning()` (the entry).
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

const send = (method: string, path: string, body?: string | Record<string, unknown>) =>
  makeApp().request(`/api/insurance${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })

/** The entry a receptionist could post for ANY patient: GHS 500.00 of wallet credit. */
const NEW_ENTRY = {
  companyId: 'co-1',
  patientId: 'pat-1',
  cardNumber: 'CARD-1',
  treatmentSourceType: 'appointment',
  treatmentSourceId: 'appt-1',
  chargedAmount: 50000,
}

/** The three doors, each with a request that would succeed for a caller who is let in. */
const DOORS = [
  { name: 'POST /reconciliation', call: () => send('POST', '/reconciliation', NEW_ENTRY) },
  {
    name: 'PATCH /reconciliation/:id',
    call: () => send('PATCH', '/reconciliation/rec-1', { insurerPaidAmount: 20000 }),
  },
  { name: 'DELETE /reconciliation/:id', call: () => send('DELETE', '/reconciliation/rec-1') },
] as const

const SENTENCE = 'Insurance is switched off for the clinic. Ask an administrator.'
const OFF = [{ value: { insurance: false } }]

const nothingWritten = () => {
  expect(writes).toEqual([])
  expect(postInsuranceReceivable).not.toHaveBeenCalled()
  expect(postInsurancePayment).not.toHaveBeenCalled()
  expect(postInsuranceShortfall).not.toHaveBeenCalled()
  expect(reverseInsuranceGL).not.toHaveBeenCalled()
  expect(createAuditLog).not.toHaveBeenCalled()
}

beforeEach(() => {
  mockCheckPermission.mockResolvedValue(true)
  // The wallet holds the credit the entry gave, so a delete is not refused as "already spent".
  wallet = { id: 'w-1', patientId: 'pat-1', creditBalance: 50000 }
  settingsRows = OFF
  asRole('receptionist')
})

afterEach(() => {
  vi.clearAllMocks()
  writes.length = 0
  settingsRows = []
})

// ── The gate ──────────────────────────────────────────────────────────────────

describe('while Insurance is switched off', () => {
  it.each(
    DOORS
  )('$name refuses a receptionist, with the sentence and the code, and writes nothing', async ({
    call,
  }) => {
    const res = await call()

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: SENTENCE, code: 'MODULE_SWITCHED_OFF' })
    nothingWritten()
  })

  it('refuses before it reads the body: a body that is not JSON is a 403, not a 500', async () => {
    for (const [method, path] of [
      ['POST', '/reconciliation'],
      ['PATCH', '/reconciliation/rec-1'],
    ] as const) {
      const res = await send(method, path, '{ not json')
      expect(res.status, `${method} ${path}`).toBe(403)
      expect(((await res.json()) as { code?: string }).code).toBe('MODULE_SWITCHED_OFF')
    }
    nothingWritten()
  })

  it('refuses every caller who is not an Administrator, whatever the role', async () => {
    for (const roleId of ['receptionist', 'doctor', 'hr_admin', 'staff', 'lab_technician']) {
      asRole(roleId)
      for (const door of DOORS) {
        const res = await door.call()
        expect(res.status, `${roleId} ${door.name}`).toBe(403)
        expect(((await res.json()) as { code?: string }).code, `${roleId} ${door.name}`).toBe(
          'MODULE_SWITCHED_OFF'
        )
      }
    }
    nothingWritten()
  })

  it('never refuses an Administrator: the entry is recorded, paid and deleted as before', async () => {
    asRole('admin')

    const created = await DOORS[0].call()
    expect(created.status).toBe(200)
    // The wallet is credited by what the entry says, with the books' receivable posted beside it.
    expect(writes).toContainEqual(
      expect.objectContaining({
        op: 'insert',
        table: 'wallet_transactions',
        values: expect.objectContaining({ type: 'credit', sourceType: 'insurance', amount: 50000 }),
      })
    )
    expect(writes).toContainEqual(
      expect.objectContaining({ op: 'insert', table: 'insurance_reconciliation_entries' })
    )
    expect(postInsuranceReceivable).toHaveBeenCalledTimes(1)

    const paid = await DOORS[1].call()
    expect(paid.status).toBe(200)
    expect(postInsurancePayment).toHaveBeenCalledTimes(1)
    expect(postInsuranceShortfall).toHaveBeenCalledTimes(1)

    const deleted = await DOORS[2].call()
    expect(deleted.status).toBe(200)
    expect(reverseInsuranceGL).toHaveBeenCalledTimes(1)
    expect(writes).toContainEqual({ op: 'delete', table: 'insurance_reconciliation_entries' })
  })

  it('asks the permission first: a caller without insurance access is told Unauthorized, with no code', async () => {
    mockCheckPermission.mockResolvedValue(false)

    for (const door of DOORS) {
      const res = await door.call()
      expect(res.status, door.name).toBe(403)
      expect(await res.json(), door.name).toEqual({ error: 'Unauthorized' })
    }
    nothingWritten()
  })
})

// ── Not off ───────────────────────────────────────────────────────────────────

describe('when Insurance is not switched off', () => {
  /** Each is a setting that does NOT say `insurance: false`, in the shapes a clinic can end up with. */
  const NOT_OFF: Array<[string, Array<{ value: unknown }>]> = [
    ['the flag is true', [{ value: { insurance: true } }]],
    ['no row was ever saved', []],
    ['the key is missing', [{ value: { labs: false } }]],
    ['the object is empty', [{ value: {} }]],
    ['the value is a string', [{ value: 'insurance' }]],
    ['the value is a list', [{ value: [false] }]],
    ['the value is null', [{ value: null }]],
    ['the flag is the text "false"', [{ value: { insurance: 'false' } }]],
    ['the flag is 0', [{ value: { insurance: 0 } }]],
  ]

  it.each(NOT_OFF)('a receptionist is not refused by the switch when %s', async (_what, rows) => {
    settingsRows = rows

    const created = await DOORS[0].call()
    expect(created.status).toBe(200)
    expect(writes.some((w) => w.table === 'wallet_transactions')).toBe(true)

    // Recording what the insurer paid is Administrator-only whatever the switch says (Task 8.18, P2-81b,
    // insurance-reconcile-admin-only.test.ts): the switch no longer refuses her, the Administrator rule does,
    // and a PATCH that carries only notes goes through.
    const paid = await DOORS[1].call()
    expect(paid.status).toBe(403)
    expect(((await paid.json()) as { code?: string }).code).toBe('ADMINISTRATOR_ONLY')
    expect((await send('PATCH', '/reconciliation/rec-1', { notes: 'a note' })).status).toBe(200)
    expect((await DOORS[2].call()).status).toBe(200)
  })
})

// ── What stays open ───────────────────────────────────────────────────────────

describe('what the switch does not close', () => {
  it('lets a receptionist read the entries and the companies, and use the companies routes, while it is off', async () => {
    expect((await send('GET', '/reconciliation')).status).toBe(200)
    expect((await send('GET', '/reconciliation/patient/pat-1')).status).toBe(200)
    expect((await send('GET', '/companies')).status).toBe(200)
    expect((await send('GET', '/companies/co-1')).status).toBe(200)

    // The companies list is read by other screens, and the companies routes move no money.
    const added = await send('POST', '/companies', { name: 'Metro Health' })
    expect(added.status).toBe(200)
    expect(writes).toEqual([
      expect.objectContaining({ op: 'insert', table: 'insurance_companies' }),
    ])
  })
})

// ── The claims routes move no money ───────────────────────────────────────────

describe('the claims routes', () => {
  it('neither credit a wallet nor post to the books, so none of them needs the gate', () => {
    const source = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../../src/routes/insurance-claims.ts'),
      'utf8'
    )
    const imports = [...source.matchAll(/^import[\s\S]*?from '([^']+)'/gm)].map((m) => m[1])

    // Nothing from the layers that move money: the wallet and ledger helpers, the books, the payments.
    for (const lib of [
      'ledger-service',
      'gl-service',
      'insurance-gl-service',
      'payment-service',
      'expense-service',
      'finance-service',
    ]) {
      expect(
        imports.filter((i) => i.endsWith(lib)),
        lib
      ).toEqual([])
    }
    // …and none of the tables a credit or a payment is written to.
    const schemaImport = source.match(/import \{([^}]*)\} from '\.\.\/db\/schema'/)?.[1] ?? ''
    for (const table of ['patientWallets', 'walletTransactions', 'payments', 'journalEntries']) {
      expect(schemaImport, table).not.toContain(table)
    }
  })
})
