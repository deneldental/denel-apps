/**
 * Task 8.1 — a manual invoice takes its number inside its transaction.
 *
 * `generateInvoiceNumber` reads the highest number and adds one, so two invoices raised at the same
 * moment would take the same number and one would die on the unique key. It now holds a transaction
 * lock (`pg_advisory_xact_lock`) while it reads; the lock belongs to the transaction, so it only
 * protects a caller that hands it a TRANSACTION handle and inserts the row on that same handle.
 * `POST /api/invoices` used to ask for the number on the pool and insert afterwards: the lock was
 * released the moment it was taken. It now does both in one transaction.
 *
 * Pinned here with the database replaced by a double that tells the pool from a transaction (the
 * lock itself is proved against a real database by visit-invoice.test.ts, "two invoices issued in
 * parallel get different numbers").
 */
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
vi.mock('../../src/lib/ledger-service', () => ({
  writeTimeline: vi.fn(),
  generateInvoiceNumber: vi.fn(async () => 'INV-2026-00042'),
}))
vi.mock('../../src/lib/invoice-service', () => ({
  computeLine: vi.fn(),
  issueInvoice: vi.fn(),
  voidInvoice: vi.fn(),
}))
vi.mock('../../src/lib/payment-service', () => ({
  applyCreditToInvoice: vi.fn(),
  createDraftPayment: vi.fn(),
  postPayment: vi.fn(),
  postRefund: vi.fn(),
  reversePayment: vi.fn(),
  recordLegacyPayment: vi.fn(),
  getPatientsWithCredit: vi.fn(),
}))
vi.mock('../../src/lib/archive', () => ({ verifyAdminPassword: vi.fn() }))

import { getDb } from '../../src/db'
import { generateInvoiceNumber } from '../../src/lib/ledger-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { invoicesApp } from '../../src/routes/invoices'

const PATIENT = '11111111-1111-4111-8111-111111111111'

/** A pool and a transaction that tell on each other: the invoice must go in through the transaction. */
function makeDatabase() {
  const inserted: Array<{ via: 'pool' | 'transaction'; values: Record<string, unknown> }> = []
  const insertVia = (via: 'pool' | 'transaction') => () => ({
    values: (values: Record<string, unknown>) => {
      inserted.push({ via, values })
      return { returning: async () => [{ id: 'inv-1', ...values }] }
    },
  })
  const tx = { insert: vi.fn(insertVia('transaction')) }
  const pool = {
    insert: vi.fn(insertVia('pool')),
    transaction: vi.fn(async (fn: (handle: typeof tx) => Promise<unknown>) => fn(tx)),
  }
  return { pool, tx, inserted }
}

afterEach(() => vi.clearAllMocks())

describe('POST /api/invoices — the number is taken inside the invoice’s transaction', () => {
  it('a manual invoice takes its number inside its transaction', async () => {
    const { pool, tx, inserted } = makeDatabase()
    vi.mocked(getDb).mockReturnValue(pool as never)
    vi.mocked(getCurrentUser).mockResolvedValue({
      id: 'user-1',
      email: 'finance@deneldental.com',
      name: 'Finance',
      role: 'user',
      roleId: 'admin',
    } as never)
    vi.mocked(checkPermission).mockResolvedValue(true)
    const app = new Hono<HonoEnv>()
    app.route('/api/invoices', invoicesApp)

    const res = await app.request('/api/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ patientId: PATIENT, type: 'one_time' }),
    })
    const body = (await res.json()) as { success?: boolean; data?: { invoiceNumber: string } }

    expect(res.status, JSON.stringify(body)).toBe(200)
    expect(body.data?.invoiceNumber).toBe('INV-2026-00042')

    // One transaction; the number was asked for with ITS handle (not the pool's), so the lock is held
    // until the invoice is committed, and the row went in on that same handle.
    expect(pool.transaction).toHaveBeenCalledTimes(1)
    expect(generateInvoiceNumber).toHaveBeenCalledTimes(1)
    expect(vi.mocked(generateInvoiceNumber).mock.calls[0][0]).toBe(tx)
    expect(inserted).toHaveLength(1)
    expect(inserted[0].via).toBe('transaction')
    expect(inserted[0].values).toMatchObject({
      invoiceNumber: 'INV-2026-00042',
      patientId: PATIENT,
      status: 'draft',
    })
  })
})
