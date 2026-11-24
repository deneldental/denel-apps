/**
 * Task 8.21-C fix round 1 — the confirm link's token is not in any answer, and "sent" is true: real driver.
 *
 * A visit's `confirmationToken` is the bearer credential of the patient's confirm link (`/c/:token`): whoever
 * holds it can confirm or cancel the visit through the public routes. No screen reads it, yet seven staff
 * answers and the patient app's list carried the whole appointment row:
 *
 *   GET   /api/appointments                       (the Overview, the calendar and the list view)
 *   GET   /api/appointments/:id
 *   PATCH /api/appointments/:id                   (the row after the write)
 *   PATCH /api/appointment-workflow/:id/transition
 *   POST  /api/appointment-workflow/:id/check-in  (`data.appointment`)
 *   GET   /api/dashboard/upcoming-appointments
 *   GET   /api/medical-records/pending            (the nested `appointment`)
 *   GET   /api/patient-portal/appointments        (the patient app)
 *
 * Each now leaves the token out and keeps `confirmationSentAt` (the Activities card's "Sent 10:15" reads it).
 * This file sends a row WITH a token through each read and looks at what is SENT.
 *
 * The second half runs `POST /api/appointment-workflow/:id/send-confirmation` on the real driver: the "sent"
 * stamp is written only after a text went out, a refused or thrown text puts the old token and answer back in
 * one compare-and-set update, and a second person's later press is not undone (the DB-free twin, with every
 * outcome, is `tests/routes/appointment-send-confirmation-outcomes.test.ts`).
 *
 * Each test runs in a `withRollback` sandbox and the routes are handed the sandbox (the `getDb` stand-in
 * below): nothing is committed. The senders and Google Calendar are mocked.
 *
 *   cd backend && node ../.superpowers/sdd/production-walkthrough-plan/db-serial.cjs -- node scripts/dev-local.mjs vitest run tests/integration/appointment-answers-omit-token.test.ts
 */
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn(async () => null),
  syncAppointmentCreated: vi.fn(async () => null),
  syncAppointmentDeleted: vi.fn(async () => null),
  syncAppointmentUpdated: vi.fn(async () => null),
}))
// The patient app's session lookup: the route under test only needs to know who is asking.
vi.mock('../../src/routes/patient-auth', () => ({ getSessionPatient: vi.fn() }))

import { appointments, patients, pendingMedicalRecords } from '../../src/db/schema'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { sendSMS } from '../../src/lib/sms'
import type { HonoEnv } from '../../src/lib/types'
import { appointmentWorkflowApp } from '../../src/routes/appointment-workflow'
import { appointmentsApp } from '../../src/routes/appointments'
import { dashboardApp } from '../../src/routes/dashboard'
import { medicalRecordsApp } from '../../src/routes/medical-records'
import { getSessionPatient } from '../../src/routes/patient-auth'
import { patientPortalApp } from '../../src/routes/patient-portal'
import { anyUserId, makeDoctor, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

/** The credential: unmistakable, so a leak anywhere in an answer's text is found. */
const TOKEN = `tok-${randomUUID()}`
const SENT_AT = new Date('2026-11-24T10:15:00.000Z')

const CSRF = 'e'.repeat(64)
const WRITE_HEADERS = {
  cookie: `csrf_token=${CSRF}`,
  'x-csrf-token': CSRF,
  'content-type': 'application/json',
}

type Json = Record<string, unknown>

/** Call a route of any of the apps and read the answer's JSON. */
async function call(method: string, path: string, body?: unknown) {
  const app = new Hono<HonoEnv>()
  app.route('/api/appointments', appointmentsApp)
  app.route('/api/appointment-workflow', appointmentWorkflowApp)
  app.route('/api/dashboard', dashboardApp)
  app.route('/api/medical-records', medicalRecordsApp)
  app.route('/api/patient-portal', patientPortalApp)
  const init: RequestInit = { method }
  if (method !== 'GET') {
    init.headers = WRITE_HEADERS
    if (body !== undefined) init.body = JSON.stringify(body)
  }
  const res = await app.request(path, init)
  const text = await res.text()
  return { status: res.status, text, json: JSON.parse(text) as { data: unknown } & Json }
}

/** A visit of a fresh patient and doctor that already has a confirm link and a send stamp. */
async function visitWithLink(tx: DB, over: Partial<typeof appointments.$inferInsert> = {}) {
  const patientId = await makePatient(tx, 'IT Token Patient')
  // A number to text (the sender is mocked: nothing is sent).
  await tx.update(patients).set({ phone: '0240000999' }).where(eq(patients.id, patientId))
  const doctorId = await makeDoctor(tx)
  const [row] = await tx
    .insert(appointments)
    .values({
      patientId,
      doctorId,
      date: new Date(),
      durationMinutes: 30,
      status: 'scheduled',
      type: 'consultation',
      confirmationToken: TOKEN,
      confirmationSentAt: SENT_AT,
      ...over,
    })
    .returning()
  return { patientId, doctorId, id: row.id }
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

/** The answer holds no token, as a key or as text, and still holds the stamp. */
function expectNoToken(row: Json | undefined, text: string, id: string) {
  expect(row, 'the visit is in the answer').toBeDefined()
  expect(row?.id).toBe(id)
  expect(row).not.toHaveProperty('confirmationToken')
  expect(text).not.toContain(TOKEN)
  expect(text).not.toContain('confirmationToken')
}

const stampOf = (row: Json | undefined) => row?.confirmationSentAt

describe.skipIf(noDb)(
  'no answer about a visit carries the confirm link token (real database)',
  () => {
    afterEach(() => {
      sandbox.db = null
      vi.clearAllMocks()
    })

    it('GET /api/appointments: the list leaves the token out and keeps the stamp', async () => {
      await inSandbox(async (tx) => {
        const { patientId, id } = await visitWithLink(tx)

        const { status, text, json } = await call('GET', `/api/appointments?patientId=${patientId}`)

        expect(status).toBe(200)
        const rows = json.data as Json[]
        expect(rows).toHaveLength(1)
        expectNoToken(rows[0], text, id)
        expect(stampOf(rows[0])).toBe(SENT_AT.toISOString())
        // Nothing else of the row was narrowed: the card and the calendar read these.
        expect(rows[0]).toMatchObject({ status: 'scheduled', type: 'consultation' })
        expect(rows[0].patient).toMatchObject({ id: patientId })
      })
    })

    it('GET /api/appointments/:id: the visit leaves the token out and keeps the stamp', async () => {
      await inSandbox(async (tx) => {
        const { id } = await visitWithLink(tx)

        const { status, text, json } = await call('GET', `/api/appointments/${id}`)

        expect(status).toBe(200)
        expectNoToken(json.data as Json, text, id)
        expect(stampOf(json.data as Json)).toBe(SENT_AT.toISOString())
      })
    })

    it('PATCH /api/appointments/:id: the row after the write leaves the token out', async () => {
      await inSandbox(async (tx) => {
        const { id } = await visitWithLink(tx, { date: new Date(Date.now() + 2 * 86_400_000) })

        const { status, text, json } = await call('PATCH', `/api/appointments/${id}`, {
          data: { notes: 'IT note' },
        })

        expect(status, text).toBe(200)
        expectNoToken(json.data as Json, text, id)
        expect((json.data as Json).notes).toBe('IT note')
        expect(stampOf(json.data as Json)).toBe(SENT_AT.toISOString())
        // The write itself did not touch the link: the token is still the one the patient holds.
        const [stored] = await tx.select().from(appointments).where(eq(appointments.id, id))
        expect(stored.confirmationToken).toBe(TOKEN)
      })
    })

    it('PATCH /api/appointment-workflow/:id/transition: the updated row leaves the token out', async () => {
      await inSandbox(async (tx) => {
        const { id } = await visitWithLink(tx)

        const { status, text, json } = await call(
          'PATCH',
          `/api/appointment-workflow/${id}/transition`,
          { action: 'check-in' }
        )

        expect(status, text).toBe(200)
        expectNoToken(json.data as Json, text, id)
        expect((json.data as Json).status).toBe('checked_in')
        expect(stampOf(json.data as Json)).toBe(SENT_AT.toISOString())
      })
    })

    it('POST /api/appointment-workflow/:id/check-in: the appointment in the answer leaves the token out', async () => {
      await inSandbox(async (tx) => {
        const { id } = await visitWithLink(tx)

        const { status, text, json } = await call(
          'POST',
          `/api/appointment-workflow/${id}/check-in`,
          { noPaymentReason: 'IT: paid at the till last week' }
        )

        expect(status, text).toBe(200)
        const appointment = (json.data as { appointment: Json }).appointment
        expectNoToken(appointment, text, id)
        expect(appointment.status).toBe('checked_in')
      })
    })

    it('POST /api/appointment-workflow/:id/check-in: a visit that is already here (the early return) leaves it out too', async () => {
      await inSandbox(async (tx) => {
        const { id } = await visitWithLink(tx, { status: 'checked_in' })

        const { status, text, json } = await call(
          'POST',
          `/api/appointment-workflow/${id}/check-in`,
          { noPaymentReason: 'IT: a second press' }
        )

        expect(status, text).toBe(200)
        expect((json.data as { alreadyCheckedIn: boolean }).alreadyCheckedIn).toBe(true)
        expectNoToken((json.data as { appointment: Json }).appointment, text, id)
      })
    })

    it('GET /api/dashboard/upcoming-appointments: the visit leaves the token out and keeps the stamp', async () => {
      await inSandbox(async (tx) => {
        const { id } = await visitWithLink(tx)

        const { status, text, json } = await call(
          'GET',
          '/api/dashboard/upcoming-appointments?limit=500'
        )

        expect(status, text).toBe(200)
        const rows = json.data as Json[]
        const row = rows.find((r) => r.id === id)
        expectNoToken(row, JSON.stringify(row), id)
        expect(stampOf(row)).toBe(SENT_AT.toISOString())
        // Whatever else the walk database holds, no row of the list carries a token.
        for (const r of rows) expect(r).not.toHaveProperty('confirmationToken')
        expect(text).not.toContain(TOKEN)
      })
    })

    it('GET /api/medical-records/pending: the nested appointment leaves the token out and keeps the stamp', async () => {
      await inSandbox(async (tx) => {
        const { patientId, doctorId, id } = await visitWithLink(tx)
        await tx.insert(pendingMedicalRecords).values({
          patientId,
          doctorId,
          appointmentId: id,
          status: 'pending',
        })

        const { status, text, json } = await call(
          'GET',
          `/api/medical-records/pending?doctorId=${doctorId}`
        )

        expect(status, text).toBe(200)
        const rows = json.data as Array<{ appointmentId: string; appointment: Json | null }>
        expect(rows).toHaveLength(1)
        expectNoToken(rows[0].appointment ?? undefined, text, id)
        expect(stampOf(rows[0].appointment ?? undefined)).toBe(SENT_AT.toISOString())
      })
    })

    it('GET /api/patient-portal/appointments: the patient app’s list leaves the token out', async () => {
      await inSandbox(async (tx) => {
        const { patientId, id } = await visitWithLink(tx)
        vi.mocked(getSessionPatient).mockResolvedValue({ patient: { id: patientId } } as never)

        const { status, text, json } = await call('GET', '/api/patient-portal/appointments')

        expect(status, text).toBe(200)
        const rows = json.data as Json[]
        expect(rows).toHaveLength(1)
        expectNoToken(rows[0], text, id)
      })
    })
  }
)

describe.skipIf(noDb)('send-confirmation on the real driver: "sent" is true', () => {
  const OLD = 'old-token-the-patient-holds'
  const OLD_SENT = new Date('2026-11-20T09:00:00.000Z')
  const OLD_ANSWERED = new Date('2026-11-20T09:30:00.000Z')

  beforeEach(() => vi.stubEnv('PORTAL_URL', 'https://portal.example.test'))
  afterEach(() => {
    vi.unstubAllEnvs()
    sandbox.db = null
    vi.clearAllMocks()
  })

  const visit = (tx: DB) =>
    visitWithLink(tx, {
      date: new Date(Date.now() + 2 * 86_400_000),
      confirmationToken: OLD,
      confirmationSentAt: OLD_SENT,
      confirmationResponse: 'yes',
      confirmationRespondedAt: OLD_ANSWERED,
    })
  const read = async (tx: DB, id: string) =>
    (await tx.select().from(appointments).where(eq(appointments.id, id)))[0]

  it('a text that went out: the new token, no earlier answer, the stamp of this send', async () => {
    await inSandbox(async (tx) => {
      const { id } = await visit(tx)
      vi.mocked(sendSMS).mockResolvedValue({ success: true } as never)

      const { status, json } = await call(
        'POST',
        `/api/appointment-workflow/${id}/send-confirmation`
      )

      expect(status).toBe(200)
      expect(json).toMatchObject({ success: true, smsSent: true })
      const stored = await read(tx, id)
      expect(stored.confirmationToken).not.toBe(OLD)
      expect(stored.confirmationResponse).toBeNull()
      expect(stored.confirmationRespondedAt).toBeNull()
      expect(stored.confirmationSentAt?.getTime()).toBeGreaterThan(OLD_SENT.getTime())
    })
  })

  it.each([
    ['refused', () => ({ success: false, error: 'The provider is down' })],
    [
      'held back',
      () => ({ success: false, error: 'The text still contains {url}; it was not sent' }),
    ],
    [
      'thrown',
      () => {
        throw new Error('Hubtel credentials not configured')
      },
    ],
  ])('a text that is %s: the stamp, the token and the answer are as they were', async (_what, outcome) => {
    await inSandbox(async (tx) => {
      const { id } = await visit(tx)
      vi.mocked(sendSMS).mockImplementation((async () => outcome()) as never)

      const { status, json } = await call(
        'POST',
        `/api/appointment-workflow/${id}/send-confirmation`
      )

      expect(status).toBe(200)
      expect(json).toMatchObject({ success: false, smsSent: false })
      expect(typeof json.smsError).toBe('string')
      const stored = await read(tx, id)
      expect(stored.confirmationToken).toBe(OLD)
      expect(stored.confirmationResponse).toBe('yes')
      expect(stored.confirmationRespondedAt?.getTime()).toBe(OLD_ANSWERED.getTime())
      expect(stored.confirmationSentAt?.getTime()).toBe(OLD_SENT.getTime())
    })
  })

  it('a second person’s later press is not undone by the first one’s failure', async () => {
    await inSandbox(async (tx) => {
      const { id } = await visit(tx)
      vi.mocked(sendSMS).mockImplementation((async () => {
        // While the first text is with the provider, a second person presses Send and rotates the token.
        await tx
          .update(appointments)
          .set({ confirmationToken: 'the-second-persons-token', confirmationResponse: null })
          .where(eq(appointments.id, id))
        return { success: false, error: 'The provider is down' }
      }) as never)

      const { status } = await call('POST', `/api/appointment-workflow/${id}/send-confirmation`)

      expect(status).toBe(200)
      const stored = await read(tx, id)
      // The compare-and-set found a token it did not write, and wrote nothing.
      expect(stored.confirmationToken).toBe('the-second-persons-token')
      expect(stored.confirmationResponse).toBeNull()
      expect(stored.confirmationSentAt?.getTime()).toBe(OLD_SENT.getTime())
    })
  })
})
