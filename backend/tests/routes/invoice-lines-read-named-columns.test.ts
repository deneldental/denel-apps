/**
 * Task 8.18, fix round 1 (the review's wide net) — `GET /api/invoices/:id/lines` names the columns of the
 * specialist and the revenue account it sends.
 *
 * The read loaded `with: { revenueAccount: true, specialist: true }`, so every `payments:read` holder (the
 * receptionist) was sent the WHOLE `specialists` row of each line's doctor: the TIN, the payout method and
 * account (a bank or mobile-money account), the commission and withholding-tax rates, the calendar id and
 * the contact e-mail and phone. Since Task 8.3 every billed line carries a specialist. The portal's
 * `InvoiceLine` type says `specialist?: { id, name }` and `revenueAccount?: { id, code, name }`, and no
 * screen reads more: the composer shows `revenueAccount.code`, the invoice slip, the ledger's plan lines
 * and Receive Payment read only the line's own columns. The read now asks for exactly those columns.
 *
 * DB-free: `getDb` hands back a stand-in that records the options the read was given, so the test looks at
 * WHAT WAS ASKED (the columns), as the lab-case and patient-app tests do;
 * `integration/specialist-relation-reads-columns.test.ts` runs the real route against the real driver.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'development',
  },
  validateBackendEnv: vi.fn(),
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn() }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(), recordDiffAudit: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/db-locks', () => ({ lockInvoice: vi.fn() }))
vi.mock('../../src/lib/invoice-service', () => ({
  computeLine: vi.fn(),
  recomputeInvoiceTotals: vi.fn(),
  issueInvoice: vi.fn(),
  voidInvoice: vi.fn(),
}))
vi.mock('../../src/lib/ledger-service', () => ({
  writeTimeline: vi.fn(),
  getWalletBalance: vi.fn(),
}))
vi.mock('../../src/lib/payment-service', () => ({ applyCreditToInvoice: vi.fn() }))
vi.mock('../../src/lib/archive', () => ({ verifyAdminPassword: vi.fn() }))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))

import { getDb } from '../../src/db'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import {
  INVOICE_LINE_ACCOUNT_COLUMNS,
  INVOICE_LINE_SPECIALIST_COLUMNS,
  invoicesApp,
} from '../../src/routes/invoices'

// ── Fake DB ───────────────────────────────────────────────────────────────────

type ReadOptions = {
  with?: { specialist?: unknown; revenueAccount?: unknown }
  [key: string]: unknown
}

/** The options every `invoiceLines` read was given, in order. */
const asked: ReadOptions[] = []

/** A line as a driver would hand it back: its own columns, plus the relations it was asked to load. */
const LINE = {
  id: 'line-1',
  invoiceId: 'inv-1',
  lineNumber: 1,
  description: 'Crown',
  quantity: 1,
  unitPrice: 90000,
  lineTotal: 90000,
  revenueAccountId: 'acc-1',
  specialistId: 'sp-1',
  revenueAccount: { id: 'acc-1', code: '4120', name: 'Restorative Revenue' },
  specialist: { id: 'sp-1', name: 'Dr. Ama Boateng' },
}

function fakeDb() {
  return {
    query: {
      invoiceLines: {
        findMany: vi.fn(async (options: ReadOptions) => {
          asked.push(options)
          return [LINE]
        }),
      },
    },
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/invoices', invoicesApp)
  return app
}

const readLines = () => buildApp().request('/api/invoices/inv-1/lines')

/** Every key of a `specialists` row that a line read must never send (no screen shows them there). */
const SPECIALIST_KEYS_NOT_SENT = [
  'specialty',
  'profileImage',
  'contactEmail',
  'contactPhone',
  'tin',
  'registrationNumber',
  'specialistType',
  'userId',
  'gcalCalendarId',
  'defaultCommissionRate',
  'withholdingTaxRate',
  'payoutMethod',
  'payoutAccountDetails',
  'isActive',
  'staffId',
  'createdAt',
  'updatedAt',
]
/** …and of an `accounts` row: the screen shows the code. */
const ACCOUNT_KEYS_NOT_SENT = [
  'type',
  'subtype',
  'parentId',
  'isControl',
  'controlPartyType',
  'normalBalance',
  'isActive',
  'description',
  'createdAt',
  'updatedAt',
]

beforeEach(() => {
  vi.mocked(getCurrentUser).mockResolvedValue({ id: 'u-rec', roleId: 'receptionist' } as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
  vi.mocked(getDb).mockImplementation(() => fakeDb() as never)
})
afterEach(() => {
  vi.clearAllMocks()
  asked.length = 0
})

// ── The allowed columns ───────────────────────────────────────────────────────

describe('the columns an invoice line read carries', () => {
  it('are exactly what the screens read: the specialist’s id and name, the account’s id, code and name', () => {
    expect(Object.keys(INVOICE_LINE_SPECIALIST_COLUMNS).sort()).toEqual(['id', 'name'])
    expect(Object.keys(INVOICE_LINE_ACCOUNT_COLUMNS).sort()).toEqual(['code', 'id', 'name'])
    for (const value of [
      ...Object.values(INVOICE_LINE_SPECIALIST_COLUMNS),
      ...Object.values(INVOICE_LINE_ACCOUNT_COLUMNS),
    ]) {
      expect(value).toBe(true)
    }
  })

  it('leave out the TIN, the payout account, the rates and everything else no line screen shows', () => {
    for (const key of SPECIALIST_KEYS_NOT_SENT) {
      expect(INVOICE_LINE_SPECIALIST_COLUMNS, `specialist.${key}`).not.toHaveProperty(key)
    }
    for (const key of ACCOUNT_KEYS_NOT_SENT) {
      expect(INVOICE_LINE_ACCOUNT_COLUMNS, `account.${key}`).not.toHaveProperty(key)
    }
  })
})

// ── The read ──────────────────────────────────────────────────────────────────

describe('GET /api/invoices/:id/lines', () => {
  it('asks for named specialist and account columns, never the whole rows', async () => {
    const res = await readLines()

    expect(res.status).toBe(200)
    expect(asked).toHaveLength(1)
    expect(asked[0].with?.specialist).toEqual({ columns: INVOICE_LINE_SPECIALIST_COLUMNS })
    expect(asked[0].with?.revenueAccount).toEqual({ columns: INVOICE_LINE_ACCOUNT_COLUMNS })
    // `true` (the whole row) is what the read used to ask for.
    expect(asked[0].with?.specialist).not.toBe(true)
    expect(asked[0].with?.revenueAccount).not.toBe(true)
  })

  it('does not narrow the line itself, and still reads this invoice’s lines in order', async () => {
    await readLines()

    // The line's own columns are what every screen reads: no `columns` at the top of the query.
    expect(asked[0]).not.toHaveProperty('columns')
    expect(asked[0].where).toBeDefined()
    expect(asked[0].orderBy).toBeDefined()
  })

  it('answers the lines as the screens read them', async () => {
    const res = await readLines()

    expect(await res.json()).toEqual({ success: true, data: [LINE] })
  })

  it('is still refused without payments:read, and reads nothing', async () => {
    vi.mocked(checkPermission).mockResolvedValue(false)

    const res = await readLines()

    expect(res.status).toBe(403)
    expect(asked).toEqual([])
  })

  it('answers 401 when nobody is signed in, and reads nothing', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(null)

    const res = await readLines()

    expect(res.status).toBe(401)
    expect(asked).toEqual([])
  })
})
