/**
 * Task 8.21-B, B-3 (register P2-163) — `POST /api/worklist/:id/route` does not send a visit that already has an
 * invoice back to the doctor for an estimate (DB-free).
 *
 * After Create invoice (Yaw Amponsah, INV-2026-00010 part paid, the visit `invoiced`) reception's row still drew
 * "Send to doctor for an estimate"; pressing it answered 200, put the visit back to `awaiting_estimate`, took
 * View invoice / Collect Payment / View Ledger off the row (the GHS 150 still owed could not be collected from
 * Activity) and gave the doctor Create estimate again, which would bill the visit a second time.
 *
 * Now `requiresEstimate: true` runs in a transaction on the visit's locked row, as `POST /:id/invoice` does,
 * and answers 409 VISIT_ALREADY_INVOICED naming the invoice when the visit has one that is not void (the
 * invoices of a visit never include a void one) or written off; `requiresEstimate: false` (the doctor's Skip)
 * is untouched. The same rules run against a real Postgres in tests/integration/worklist-route-invoiced-visit.test.ts.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'
import type { HonoEnv } from '../../src/lib/types'

const testDb = vi.hoisted(() => ({ current: null as unknown }))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
  isSelfHealEnabled: () => false,
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => testDb.current) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(), recordDiffAudit: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
  getHubtelCredentials: vi.fn(async () => null),
}))
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn(async () => null),
  syncAppointmentCreated: vi.fn(async () => null),
  syncAppointmentDeleted: vi.fn(async () => null),
  syncAppointmentUpdated: vi.fn(async () => null),
}))
vi.mock('../../src/lib/doctor-identity', () => ({
  resolveDoctorIdForUser: vi.fn(async () => 'doc-1'),
  resolveDoctorForUser: vi.fn(async () => ({ id: 'doc-1', specialty: null, via: 'direct' })),
  resolveLoginUserIdForDoctor: vi.fn(async () => 'u-doctor'),
}))
// The real visit helpers, in spies: the test sees whether and in what order the route asks them.
vi.mock('../../src/lib/visit-invoice', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/visit-invoice')>()
  return {
    ...real,
    lockVisit: vi.fn(real.lockVisit),
    invoicesOfVisit: vi.fn(real.invoicesOfVisit),
  }
})

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { invoicesOfVisit, lockVisit } from '../../src/lib/visit-invoice'
import { worklistApp } from '../../src/routes/worklist'
import { fakeDb, resetSeen, seen, sqlOf, valuesOf } from './_archived-recording-db'

const app = new Hono<HonoEnv>().route('/api/worklist', worklistApp)

const CSRF = 'd'.repeat(64)
const csrf = {
  cookie: `csrf_token=${CSRF}`,
  'x-csrf-token': CSRF,
  'content-type': 'application/json',
}

const VISIT_ID = '33333333-3333-4333-8333-333333333333'

const visitRow = (over: Record<string, unknown> = {}) => ({
  id: VISIT_ID,
  patientId: 'patient-1',
  status: 'checked_in',
  requiresEstimate: false,
  estimateStatus: 'invoiced',
  ...over,
})

const invoice = (status: string, invoiceNumber = 'INV-2026-00010') => ({
  id: `inv-${invoiceNumber}`,
  invoiceNumber,
  status,
})

let transactions = 0

/** What the database holds: the visit (null = none) and the invoices `invoicesOfVisit` finds for it. */
function holds(opts: { visit?: Record<string, unknown> | null; invoices?: unknown[] } = {}) {
  seen.answers['select:appointments'] = opts.visit === null ? [] : [visitRow(opts.visit)]
  seen.answers['select:invoices'] = opts.invoices ?? []
  seen.answers['query:appointments.findFirst'] =
    opts.visit === null ? undefined : visitRow(opts.visit)
}

beforeEach(() => {
  resetSeen()
  transactions = 0
  const db = fakeDb()
  const original = db.transaction.bind(db)
  ;(db as unknown as { transaction: unknown }).transaction = async (
    fn: (tx: unknown) => unknown
  ) => {
    transactions += 1
    return original(fn as never)
  }
  testDb.current = db as DB
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'u-reception',
    email: 'reception@deneldental.com',
    name: 'Reception',
    role: null,
    roleId: 'receptionist',
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})
afterEach(() => vi.clearAllMocks())

const route = (requiresEstimate: boolean | undefined) =>
  app.request(`/api/worklist/${VISIT_ID}/route`, {
    method: 'POST',
    headers: csrf,
    body: JSON.stringify(requiresEstimate === undefined ? {} : { requiresEstimate }),
  })

const updatesOfVisit = () => seen.reads.filter((r) => r.via === 'update:appointments')
const deletesOfInvoices = () => seen.reads.filter((r) => r.via === 'delete:invoices')

describe('sending a visit that has an invoice to the doctor for an estimate is refused', () => {
  it.each([
    'issued',
    'partially_paid',
    'paid',
    'overdue',
  ])('a %s invoice: 409 VISIT_ALREADY_INVOICED naming it, and the visit is not touched', async (status) => {
    holds({ invoices: [invoice(status, 'INV-2026-00010')] })

    const res = await route(true)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error:
        'This visit already has invoice INV-2026-00010, so it cannot go back to the doctor for an estimate.',
      code: 'VISIT_ALREADY_INVOICED',
      invoiceNumber: 'INV-2026-00010',
    })
    expect(updatesOfVisit()).toEqual([])
  })

  it('a draft estimate counts too: that visit is sent back by cancelling its estimate, not by this', async () => {
    holds({ invoices: [invoice('draft', 'INV-2026-00011')] })

    const res = await route(true)

    expect(res.status).toBe(409)
    expect(((await res.json()) as { invoiceNumber: string }).invoiceNumber).toBe('INV-2026-00011')
    expect(updatesOfVisit()).toEqual([])
  })

  it('names the newest invoice when the visit has several (they come newest first)', async () => {
    holds({ invoices: [invoice('issued', 'INV-2026-00020'), invoice('paid', 'INV-2026-00009')] })

    const res = await route(true)

    expect(res.status).toBe(409)
    expect(((await res.json()) as { invoiceNumber: string }).invoiceNumber).toBe('INV-2026-00020')
  })

  it('an invoice written off is no invoice: it does not stop the visit going to the doctor', async () => {
    holds({ invoices: [invoice('written_off')] })

    const res = await route(true)

    expect(res.status).toBe(200)
    expect(updatesOfVisit()).toHaveLength(1)
  })

  it('a written-off invoice beside a live one does not hide it', async () => {
    holds({
      invoices: [invoice('written_off', 'INV-2026-00030'), invoice('issued', 'INV-2026-00031')],
    })

    const res = await route(true)

    expect(res.status).toBe(409)
    expect(((await res.json()) as { invoiceNumber: string }).invoiceNumber).toBe('INV-2026-00031')
  })
})

describe('a visit with no invoice still goes to the doctor', () => {
  it('a checked-in visit becomes awaiting an estimate, as before', async () => {
    holds({ visit: { status: 'checked_in' }, invoices: [] })

    const res = await route(true)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, data: { requiresEstimate: true } })
    expect(valuesOf('update:appointments')).toEqual({
      requiresEstimate: true,
      estimateStatus: 'awaiting_estimate',
      updatedAt: expect.any(Date),
    })
  })

  it('a visit that has not arrived is marked as needing one, with no estimate status yet', async () => {
    holds({ visit: { status: 'scheduled', estimateStatus: null }, invoices: [] })

    const res = await route(true)

    expect(res.status).toBe(200)
    expect(valuesOf('update:appointments')).toEqual({
      requiresEstimate: true,
      estimateStatus: null,
      updatedAt: expect.any(Date),
    })
  })

  it('a visit that does not exist is a 404', async () => {
    holds({ visit: null })

    const res = await route(true)

    expect(res.status).toBe(404)
    expect(((await res.json()) as { error: string }).error).toBe('Appointment not found')
    expect(updatesOfVisit()).toEqual([])
  })
})

describe('the check is made on the visit’s locked row, in one transaction', () => {
  it('locks the visit first, then reads its invoices, in ONE transaction', async () => {
    holds({ invoices: [] })

    await route(true)

    expect(transactions).toBe(1)
    expect(vi.mocked(lockVisit).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(invoicesOfVisit).mock.invocationCallOrder[0]
    )
    expect(vi.mocked(lockVisit).mock.calls[0][0]).toBe(testDb.current)
    expect(vi.mocked(lockVisit).mock.calls[0][1]).toBe(VISIT_ID)
    expect(vi.mocked(invoicesOfVisit).mock.calls[0][1]).toBe(VISIT_ID)
  })

  it('reads the invoices of THIS visit and leaves out the void ones', async () => {
    holds({ invoices: [] })

    await route(true)

    const read = seen.reads.find((r) => r.via === 'select:invoices')
    const where = sqlOf(read?.where)
    expect(where).toContain('"invoices"."appointment_id" = $')
    expect(where).toContain('"invoices"."status" <> $')
    expect(new PgDialect().sqlToQuery(read?.where as never).params).toEqual([VISIT_ID, 'void'])
  })

  it('the update of the visit happens inside the transaction, after the check', async () => {
    holds({ invoices: [] })

    await route(true)

    const names = seen.reads.map((r) => r.via)
    expect(names.indexOf('select:appointments')).toBeLessThan(names.indexOf('select:invoices'))
    expect(names.indexOf('select:invoices')).toBeLessThan(names.indexOf('update:appointments'))
  })
})

describe('the doctor’s Skip (requiresEstimate false) is unchanged', () => {
  it('discards the draft estimates and puts the visit back to reception-direct, whatever invoices it has', async () => {
    // The only invoice rows this branch reads are the visit's DRAFTS; an issued invoice is never looked at.
    holds({ invoices: [{ id: 'draft-1' }] })

    const res = await route(false)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, data: { requiresEstimate: false } })
    expect(deletesOfInvoices()).toHaveLength(1)
    expect(valuesOf('update:appointments')).toEqual({
      requiresEstimate: false,
      estimateStatus: null,
      updatedAt: expect.any(Date),
    })
  })

  it('is not a transaction on the visit’s row and asks no invoice check', async () => {
    holds({ invoices: [] })

    await route(false)

    expect(transactions).toBe(0)
    expect(lockVisit).not.toHaveBeenCalled()
    expect(invoicesOfVisit).not.toHaveBeenCalled()
  })

  it('a body that says nothing is the Skip too (anything but true), as before', async () => {
    holds({ invoices: [] })

    const res = await route(undefined)

    expect(res.status).toBe(200)
    expect(
      ((await res.json()) as { data: { requiresEstimate: boolean } }).data.requiresEstimate
    ).toBe(false)
  })

  it('a visit that does not exist is still a 404', async () => {
    holds({ visit: null })

    const res = await route(false)

    expect(res.status).toBe(404)
    expect(updatesOfVisit()).toEqual([])
  })
})
