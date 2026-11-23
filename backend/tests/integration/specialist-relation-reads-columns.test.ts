/**
 * Task 8.18, fix round 1 (the review's wide net) — two reads that used to send a whole `specialists` row now
 * send named columns, on the real database.
 *
 *   GET /api/invoices/:id/lines     (`payments:read`, so the receptionist): each line's `specialist`
 *   GET /api/patient-reminders      (`appointments:read`): a specialist-targeted reminder's `targetSpecialist`
 *
 * A `specialists` row holds the TIN, the payout method and account (a bank or mobile-money account), the
 * default commission and withholding-tax rates, the calendar id and the contact e-mail and phone. Since Task
 * 8.3 every billed line carries a specialist, and an external case's follow-up reminder is aimed at the
 * referring doctor, so the whole row reached roles that need a name. `tests/routes/invoice-lines-read-named-
 * columns.test.ts` and `patient-reminders-read-named-columns.test.ts` pin what is ASKED (DB-free); this file
 * runs the real routes against the real driver with a specialist that has every one of those filled in, and
 * looks at what is SENT.
 *
 * Each test runs in a `withRollback` sandbox and the routes are handed the sandbox (the `getDb` stand-in
 * below): nothing is committed. The senders are mocked.
 *
 *   cd backend && node ../.superpowers/sdd/production-walkthrough-plan/db-serial.cjs -- node scripts/dev-local.mjs vitest run tests/integration/specialist-relation-reads-columns.test.ts
 */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'

// The routes call `getDb(...)` themselves: while a test is inside its sandbox, hand them the transaction.
const sandbox = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../src/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/db')>()
  return { ...actual, getDb: (url: string) => (sandbox.db as DB | null) ?? actual.getDb(url) }
})
vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/audit', () => ({
  createAuditLog: vi.fn(),
  recordDiffAudit: vi.fn(),
  computeChangedFields: vi.fn(() => ({})),
  redactForAudit: vi.fn((row: unknown) => row),
  auditMiddleware: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { patientReminders, specialists } from '../../src/db/schema'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import type { HonoEnv } from '../../src/lib/types'
import { invoicesApp } from '../../src/routes/invoices'
import { patientRemindersApp } from '../../src/routes/patient-reminders'
import { accountIdByCode, anyUserId, makeDraftInvoice, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

const SECRET = {
  tin: `TIN-${randomUUID().slice(0, 8)}`,
  account: `ACCT-${randomUUID().slice(0, 10)}`,
  email: `${randomUUID().slice(0, 8)}@doctor.test`,
  phone: '0551000999',
  calendar: `cal-${randomUUID().slice(0, 8)}@group.calendar.test`,
}

/** The keys of a `specialists` row that must never be in either answer. */
const SPECIALIST_KEYS_NOT_SENT = [
  'tin',
  'payoutMethod',
  'payoutAccountDetails',
  'defaultCommissionRate',
  'withholdingTaxRate',
  'gcalCalendarId',
  'contactEmail',
  'contactPhone',
  'registrationNumber',
  'specialty',
]

type Related = Record<string, unknown> | null

/** Call a route of either app and read the answer's JSON. */
async function get(path: string) {
  const app = new Hono<HonoEnv>()
  app.route('/api/invoices', invoicesApp)
  app.route('/api/patient-reminders', patientRemindersApp)
  const res = await app.request(path)
  const text = await res.text()
  return { status: res.status, text, json: JSON.parse(text) as { data: unknown } }
}

/** A specialist with every sensitive column filled in. */
async function specialistWithSecrets(tx: DB) {
  const [specialist] = await tx
    .insert(specialists)
    .values({
      name: 'IT Dr Secret',
      contactEmail: SECRET.email,
      contactPhone: SECRET.phone,
      tin: SECRET.tin,
      registrationNumber: 'REG-IT-1',
      specialistType: 'external',
      gcalCalendarId: SECRET.calendar,
      defaultCommissionRate: 12.5,
      withholdingTaxRate: 7.5,
      payoutMethod: 'bank',
      payoutAccountDetails: { bank: 'Acme Bank', accountNumber: SECRET.account },
    })
    .returning()
  return specialist
}

/** Run a test in the sandbox as a signed-in receptionist who holds the permissions the routes ask. */
async function inSandbox(fn: (tx: DB) => Promise<void>): Promise<void> {
  await withRollback(async (tx) => {
    sandbox.db = tx
    try {
      vi.mocked(getCurrentUser).mockResolvedValue({
        id: await anyUserId(tx),
        email: 'reception@denel.test',
        name: 'Reception',
        role: 'user',
        roleId: 'receptionist',
      } as never)
      vi.mocked(checkPermission).mockResolvedValue(true)
      await fn(tx)
    } finally {
      sandbox.db = null
    }
  })
}

const keys = (value: unknown) => Object.keys(value as object).sort()

/** None of the secrets, and none of the sensitive keys, is anywhere in the answer's text. */
function expectNothingSensitive(text: string) {
  for (const secret of [...Object.values(SECRET), 'Acme Bank']) {
    expect(text, secret).not.toContain(secret)
  }
  for (const key of SPECIALIST_KEYS_NOT_SENT) {
    expect(text, key).not.toContain(`"${key}"`)
  }
}

describe.skipIf(noDb)(
  'reads that carried a whole specialists row send named columns (real database)',
  () => {
    afterEach(() => {
      sandbox.db = null
      vi.clearAllMocks()
    })

    it('GET /api/invoices/:id/lines: the specialist is its id and name, the account its id, code and name', async () => {
      await inSandbox(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx, 'IT Lines Patient')
        const specialist = await specialistWithSecrets(tx)
        const { invoiceId, invoiceLineId } = await makeDraftInvoice(tx, {
          patientId,
          userId,
          amount: 90000,
          revenueAccountId: await accountIdByCode(tx, '4100'),
          specialistId: specialist.id,
          commissionRate: 10,
        })

        const { status, text, json } = await get(`/api/invoices/${invoiceId}/lines`)

        expect(status).toBe(200)
        const lines = json.data as Array<{
          id: string
          specialist: Related
          revenueAccount: Related
        }>
        expect(lines).toHaveLength(1)
        const line = lines[0]
        expect(line.id).toBe(invoiceLineId)
        expect(keys(line.specialist)).toEqual(['id', 'name'])
        expect(line.specialist).toEqual({ id: specialist.id, name: 'IT Dr Secret' })
        expect(keys(line.revenueAccount)).toEqual(['code', 'id', 'name'])
        expect(line.revenueAccount).toMatchObject({ code: '4100' })
        expectNothingSensitive(text)
        // The line's own columns are not narrowed.
        expect(line).toMatchObject({
          description: 'IT line',
          lineTotal: 90000,
          specialistId: specialist.id,
          commissionRate: 10,
        })
      })
    })

    it('GET /api/invoices/:id/lines: a line with no specialist still reads, with a null specialist', async () => {
      await inSandbox(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx, 'IT Lines No Doctor')
        const { invoiceId } = await makeDraftInvoice(tx, {
          patientId,
          userId,
          amount: 5000,
          revenueAccountId: await accountIdByCode(tx, '4100'),
        })

        const { status, json } = await get(`/api/invoices/${invoiceId}/lines`)

        expect(status).toBe(200)
        expect((json.data as Array<{ specialist: Related }>)[0].specialist).toBeNull()
      })
    })

    it('GET /api/patient-reminders: a specialist-targeted reminder carries the specialist’s id and name only', async () => {
      await inSandbox(async (tx) => {
        const userId = await anyUserId(tx)
        const specialist = await specialistWithSecrets(tx)
        const [reminder] = await tx
          .insert(patientReminders)
          .values({
            patientId: null,
            targetType: 'specialist',
            targetSpecialistId: specialist.id,
            title: 'IT reminder for the referring doctor',
            // Long ago, so it is on the first page of a list that is oldest first.
            reminderDate: new Date('1999-01-01T08:00:00.000Z'),
            status: 'pending',
            createdById: userId,
          })
          .returning()

        const { status, text, json } = await get(
          '/api/patient-reminders?dueBefore=2000-01-01T00:00:00.000Z&limit=500'
        )

        expect(status).toBe(200)
        const rows = json.data as Array<{ id: string; targetSpecialist: Related; patient: Related }>
        const row = rows.find((r) => r.id === reminder.id)
        expect(row, 'the new reminder is on the page').toBeDefined()
        expect(keys(row?.targetSpecialist)).toEqual(['id', 'name'])
        expect(row?.targetSpecialist).toEqual({ id: specialist.id, name: 'IT Dr Secret' })
        // Whatever else the walk database holds, no reminder carries more than the named columns.
        for (const r of rows) {
          if (r.targetSpecialist) expect(keys(r.targetSpecialist)).toEqual(['id', 'name'])
        }
        expectNothingSensitive(JSON.stringify(rows.filter((r) => r.id === reminder.id)))
        expect(text).toContain('IT reminder for the referring doctor')
      })
    })

    it('GET /api/patient-reminders: a patient-targeted reminder still carries its patient row, as before', async () => {
      await inSandbox(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx, 'IT Reminder Patient')
        const [reminder] = await tx
          .insert(patientReminders)
          .values({
            patientId,
            targetType: 'patient',
            title: 'IT reminder for a patient',
            reminderDate: new Date('1999-01-02T08:00:00.000Z'),
            status: 'pending',
            createdById: userId,
          })
          .returning()

        const { status, json } = await get(
          '/api/patient-reminders?dueBefore=2000-01-01T00:00:00.000Z&limit=500'
        )

        expect(status).toBe(200)
        const row = (
          json.data as Array<{ id: string; patient: Related; targetSpecialist: Related }>
        ).find((r) => r.id === reminder.id)
        expect(row?.patient).toMatchObject({ id: patientId, name: 'IT Reminder Patient' })
        expect(row?.targetSpecialist).toBeNull()
      })
    })
  }
)
