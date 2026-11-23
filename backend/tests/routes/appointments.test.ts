/**
 * HTTP-level tests for /api/appointments routes.
 *
 * Covers:
 *  - Auth enforcement: 401 for every endpoint when unauthenticated
 *  - Permission gating: 403 when authenticated without APPOINTMENTS permission
 *  - Input validation: 400 for invalid query params and malformed bodies
 *  - Date validation: past-appointment dates rejected
 *  - Error safety: 500 responses never expose error.message/details
 */
import { SMS_TEMPLATE_REGISTRY } from '@denel/utils'
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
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

vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => ({})) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn().mockResolvedValue({ success: true }),
}))
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn().mockResolvedValue(null),
  syncAppointmentCreated: vi.fn().mockResolvedValue(null),
  syncAppointmentDeleted: vi.fn().mockResolvedValue(null),
  syncAppointmentUpdated: vi.fn().mockResolvedValue(null),
}))
vi.mock('../../src/lib/validate-date', () => ({
  rejectPastAppointmentDate: vi.fn().mockReturnValue(null), // null = no error
}))
// Checking in queues the doctor's note; that service has its own tests.
vi.mock('../../src/lib/pending-medical-record-service', () => ({
  ensurePendingMedicalRecord: vi.fn().mockResolvedValue({}),
}))
// The block-time and clash check has its own tests; the time-of-day rules below ask only whether a
// moved booking is refused for being in the past.
vi.mock('../../src/lib/doctor-availability', () => ({
  checkDoctorAvailable: vi.fn(async () => null),
}))

// ── Imports ───────────────────────────────────────────────────────────────────

import { getDb } from '../../src/db'
import { PRE_ARRIVAL_APPOINTMENT_STATUSES } from '../../src/lib/appointment-status'
import { createAuditLog } from '../../src/lib/audit'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { sendSMS } from '../../src/lib/sms'
import { appointmentsApp } from '../../src/routes/appointments'
import { inServerZone } from '../unit/_server-zone'

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockCheckPermission = vi.mocked(checkPermission)
const mockGetDb = vi.mocked(getDb)

// ── Helpers ───────────────────────────────────────────────────────────────────

const CSRF = 'e'.repeat(64)

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/appointments', appointmentsApp)
  return app
}

function csrfHeaders(extra: Record<string, string> = {}) {
  return {
    cookie: `csrf_token=${CSRF}`,
    'x-csrf-token': CSRF,
    'content-type': 'application/json',
    ...extra,
  }
}

const adminUser = {
  id: 'u-admin',
  email: 'admin@framada.app',
  name: 'Admin',
  role: 'user',
  roleId: 'admin',
}

const labUser = {
  id: 'u-lab',
  email: 'lab@framada.app',
  name: 'Lab Tech',
  role: 'user',
  roleId: 'lab_technician',
}

// ── GET /api/appointments/upcoming-alerts ─────────────────────────────────────

describe('GET /api/appointments/upcoming-alerts', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/appointments/upcoming-alerts')
    expect(res.status).toBe(401)
    const body = (await res.json()) as any
    expect(body.error).toMatch(/not authenticated/i)
    expect(body.details).toBeUndefined()
  })

  it('returns 403 when lacking APPOINTMENTS:read permission', async () => {
    mockGetCurrentUser.mockResolvedValue(labUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/appointments/upcoming-alerts')
    expect(res.status).toBe(403)
  })

  it('clamps the minutes param to 1–120 range', async () => {
    // The route clamps to Math.max(1, Math.min(120, N)) — any numeric value
    // must not produce a 400 or crash the route.
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)

    // minutes = 0 → clamps to 1
    const r0 = await makeApp().request('/api/appointments/upcoming-alerts?minutes=0')
    expect(r0.status).not.toBe(400)

    // minutes = 99999 → clamps to 120
    const rMax = await makeApp().request('/api/appointments/upcoming-alerts?minutes=99999')
    expect(rMax.status).not.toBe(400)

    // minutes = -5 → clamps to 1
    const rNeg = await makeApp().request('/api/appointments/upcoming-alerts?minutes=-5')
    expect(rNeg.status).not.toBe(400)
  })

  // Final review R2: the bell asked for `scheduled` only, so a visit the patient had confirmed on the
  // reminder link (`confirmed`) and a visit that was moved (`rescheduled`) never rang it — for exactly
  // the patients the reminder worked on. It asks for every visit that has not started.
  it('asks for every visit that has not started, and for no other', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const findMany = vi.fn(async (_args: unknown) => [])
    mockGetDb.mockReturnValueOnce({ query: { appointments: { findMany } } } as never)

    const res = await makeApp().request('/api/appointments/upcoming-alerts')

    expect(res.status).toBe(200)
    const { where } = findMany.mock.calls[0][0] as { where: Parameters<PgDialect['sqlToQuery']>[0] }
    const { params } = new PgDialect().sqlToQuery(where)
    for (const status of PRE_ARRIVAL_APPOINTMENT_STATUSES) expect(params, status).toContain(status)
    for (const status of ['confirmed', 'rescheduled']) expect(params, status).toContain(status)
    for (const status of ['checked_in', 'in_chair', 'completed', 'cancelled', 'no_show'])
      expect(params, status).not.toContain(status)
  })
})

// ── GET /api/appointments (list) ──────────────────────────────────────────────

describe('GET /api/appointments', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/appointments')
    expect(res.status).toBe(401)
  })

  it('returns 403 when authenticated but lacking APPOINTMENTS:read', async () => {
    mockGetCurrentUser.mockResolvedValue(labUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/appointments')
    expect(res.status).toBe(403)
  })
})

// ── GET /api/appointments/:id ─────────────────────────────────────────────────

describe('GET /api/appointments/:id', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/appointments/appt-001')
    expect(res.status).toBe(401)
  })

  it('returns 403 when lacking read permission', async () => {
    mockGetCurrentUser.mockResolvedValue(labUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/appointments/appt-001')
    expect(res.status).toBe(403)
  })
})

// ── POST /api/appointments (create) ───────────────────────────────────────────

describe('POST /api/appointments', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/appointments', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({
        patientId: 'pat-001',
        date: new Date(Date.now() + 86400000).toISOString(),
        type: 'consultation',
      }),
    })
    expect(res.status).toBe(401)
  })

  it('returns 403 when lacking APPOINTMENTS:create permission', async () => {
    mockGetCurrentUser.mockResolvedValue(labUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/appointments', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({
        patientId: 'pat-001',
        date: new Date(Date.now() + 86400000).toISOString(),
        type: 'consultation',
      }),
    })
    expect(res.status).toBe(403)
  })

  it('should return 400 when body is missing required fields', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/appointments', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ data: { type: 'consultation' } }), // missing patientId, doctorId, date, status
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as any
    expect(body.error).toMatch(/invalid request body/i)
    expect(body.issues).toBeDefined()
  })

  it('does not return 200 when body is missing required fields', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/appointments', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ type: 'consultation' }), // missing patientId + date
    })
    // Route lacks validation — reaches DB mock which throws → 500
    // Must never succeed with a 200 on an invalid body
    expect(res.status).not.toBe(200)
    if (res.status === 500) {
      const body = (await res.json()) as any
      expect(body.details).toBeUndefined()
      expect(body.stack).toBeUndefined()
    }
  })

  it('does not return 200 when body is not valid JSON', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/appointments', {
      method: 'POST',
      headers: csrfHeaders(),
      body: 'this-is-not-json',
    })
    // c.req.json() throws SyntaxError → catch block returns safe 500
    expect(res.status).not.toBe(200)
    if (res.status === 500) {
      const body = (await res.json()) as any
      expect(body.details).toBeUndefined()
    }
  })
})

// ── PATCH /api/appointments/:id ───────────────────────────────────────────────

describe('PATCH /api/appointments/:id', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/appointments/appt-001', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ status: 'checked_in' }),
    })
    expect(res.status).toBe(401)
  })

  it('returns 403 when lacking APPOINTMENTS:update permission', async () => {
    mockGetCurrentUser.mockResolvedValue(labUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/appointments/appt-001', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ status: 'checked_in' }),
    })
    expect(res.status).toBe(403)
  })

  // D4 — a flat body (no `{ data: {...} }` envelope) used to leave `updateData`
  // undefined and throw on `updateData.date`, surfacing as 500 APPT_UPDATE_FAILED.
  it('returns 400 with issues for a flat body (missing the data envelope)', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/appointments/appt-001', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ status: 'checked_in' }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as any
    expect(body.error).toBe('Invalid request body')
    expect(Array.isArray(body.issues)).toBe(true)
  })

  it('returns 400 when the body is not JSON at all', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/appointments/appt-001', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: 'this-is-not-json',
    })
    expect(res.status).toBe(400)
  })

  it('returns 400 when the data envelope has no fields to update', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/appointments/appt-001', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ data: {} }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as any
    expect(body.code).toBe('APPT_UPDATE_EMPTY')
  })

  // A currently-valid enveloped request must still pass validation. The mocked
  // db is `{}`, so it fails later — the point is that it is NOT a 400.
  it('accepts a valid { data, sendSMS } envelope (no validation failure)', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/appointments/appt-001', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ data: { status: 'checked_in' }, sendSMS: false }),
    })
    expect(res.status).not.toBe(400)
  })

  // C3 — a terminal appointment (completed/cancelled/no_show) used to accept
  // any further status change with no guard at all. Pin the fix: rejecting a
  // status change with 409 before the past-appointment lock or block-time
  // check ever run.
  function findFirstReturning(row: Record<string, unknown>) {
    mockGetDb.mockReturnValue({
      query: { appointments: { findFirst: vi.fn().mockResolvedValue(row) } },
    } as unknown as ReturnType<typeof getDb>)
  }

  it.each([
    'completed',
    'cancelled',
    'no_show',
  ])('returns 409 when trying to change status away from a terminal %s appointment', async (terminalStatus) => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    findFirstReturning({
      id: 'appt-001',
      status: terminalStatus,
      date: new Date('2020-01-01'), // irrelevant here — the terminal check runs first
    })
    const res = await makeApp().request('/api/appointments/appt-001', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ data: { status: 'checked_in' }, sendSMS: false }),
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { code: string }
    expect(body.code).toBe('APPOINTMENT_TERMINAL')
  })

  it('does not block a non-status edit to a terminal appointment', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    findFirstReturning({
      id: 'appt-001',
      status: 'completed',
      date: new Date(), // today — avoids the separate past-appointment lock
    })
    const res = await makeApp().request('/api/appointments/appt-001', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ data: { notes: 'fixed a typo' }, sendSMS: false }),
    })
    expect(res.status).not.toBe(409)
  })

  it('still allows a real transition between two non-terminal statuses', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    findFirstReturning({ id: 'appt-001', status: 'scheduled', date: new Date() })
    const res = await makeApp().request('/api/appointments/appt-001', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ data: { status: 'checked_in' }, sendSMS: false }),
    })
    expect(res.status).not.toBe(409)
  })
})

// ── DELETE /api/appointments/:id ──────────────────────────────────────────────

describe('DELETE /api/appointments/:id', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/appointments/appt-001', {
      method: 'DELETE',
      headers: csrfHeaders(),
    })
    expect(res.status).toBe(401)
  })

  it('returns 403 when lacking APPOINTMENTS:delete permission', async () => {
    mockGetCurrentUser.mockResolvedValue(labUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/appointments/appt-001', {
      method: 'DELETE',
      headers: csrfHeaders(),
    })
    expect(res.status).toBe(403)
  })
})

// ── Website bookings (public-facing appointment slot endpoint) ────────────────

describe('GET /api/appointments/website-bookings', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/appointments/website-bookings')
    expect(res.status).toBe(401)
  })
})

// ── Error safety ──────────────────────────────────────────────────────────────

describe('Appointments error response safety', () => {
  afterEach(() => vi.clearAllMocks())

  it('500 responses from appointment routes never include details or stack', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/appointments')
    if (res.status === 500) {
      const body = (await res.json()) as any
      expect(body.details).toBeUndefined()
      expect(body.stack).toBeUndefined()
      expect(typeof body.error).toBe('string')
    }
  })
})

// ── The "appointment scheduled" text (walk problems P1-12 / P1-13) ────────────

describe('PATCH /api/appointments/:id — the appointment text', () => {
  const visit = {
    id: 'appt-001',
    patientId: 'p-1',
    doctorId: 'd-1',
    status: 'scheduled',
    // Never a past visit; a fixed instant, so the text below is one literal on every machine.
    date: new Date('2099-11-03T10:30:00Z'),
    durationMinutes: 30,
    chairId: null,
    requiresEstimate: false,
    estimateStatus: null,
    checkedInAt: null,
    patient: {
      id: 'p-1',
      name: 'Ama Mensah',
      phone: '0240000001',
      isChild: false,
      guardianPhone: null,
    },
  }
  // The day and time as every patient text writes them (batch B1, 3-4): pinned to the clinic's
  // locale and zone, no seconds — not `toLocaleDateString()`, which reads 11/3/2099 on a US server.
  const EXPECTED =
    'Dear Ama Mensah, your appointment has been scheduled for Tue, 3 Nov at 10:30 am. Please arrive 30 minutes before time'

  /** The visit read, the update, and the template read, which answers `stored` (`null` = none). */
  function visitDb(stored: string | null) {
    const tx = {
      update: () => ({ set: () => ({ where: () => ({ returning: async () => [visit] }) }) }),
    }
    const templateRows = stored === null ? [] : [{ messageTemplate: stored }]
    return {
      query: { appointments: { findFirst: vi.fn().mockResolvedValue(visit) } },
      transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
      select: () => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: async () =>
              getTableName(table as never) === 'reminder_templates' ? templateRows : [],
          }),
        }),
      }),
    } as unknown as ReturnType<typeof getDb>
  }

  async function saveWithText(stored: string | null): Promise<string> {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    mockGetDb.mockReturnValue(visitDb(stored))
    const res = await makeApp().request('/api/appointments/appt-001', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ data: { notes: 'Bring your X-rays' }, sendSMS: true }),
    })
    expect(res.status).toBe(200)
    expect(sendSMS).toHaveBeenCalledTimes(1)
    return vi.mocked(sendSMS).mock.calls[0][0][0].message
  }

  beforeEach(() => vi.stubEnv('APPOINTMENT_SMS', ''))
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
    mockGetDb.mockReturnValue({} as never)
  })

  it('the shipped text, spelled one way, fills every placeholder', async () => {
    expect(await saveWithText(SMS_TEMPLATE_REGISTRY['appointment:scheduled'].defaultText)).toBe(
      EXPECTED
    )
  })

  it('a text stored in the first spelling still fills', async () => {
    expect(
      await saveWithText(
        'Dear {Patientname}, your appointment has been scheduled for {date} at {time}. Please arrive 30 minutes before time'
      )
    ).toBe(EXPECTED)
  })

  it('with nothing stored it sends the shipped text', async () => {
    expect(await saveWithText(null)).toBe(EXPECTED)
  })

  it('writes the clinic day and time whatever zone the server runs in', async () => {
    expect(await inServerZone('Etc/GMT+12', () => saveWithText(null))).toBe(EXPECTED)
  })

  // Final review R2-3: the create route answers "no phone number"; the update route said nothing,
  // so a receptionist who ticked "Send SMS" on a reschedule believed the patient was told.
  it('a ticked "Send SMS" for a patient with no usable number answers why, and sends nothing', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const noNumber = { ...visit.patient, phone: '   ', isChild: true, guardianPhone: null }
    const db = visitDb(null) as unknown as { query: { appointments: { findFirst: unknown } } }
    db.query.appointments.findFirst = vi.fn().mockResolvedValue({ ...visit, patient: noNumber })
    mockGetDb.mockReturnValue(db as never)

    const res = await makeApp().request('/api/appointments/appt-001', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ data: { notes: 'Bring your X-rays' }, sendSMS: true }),
    })

    expect(res.status).toBe(200)
    const body = (await res.json()) as { smsSent: boolean; smsError?: string }
    expect(body).toMatchObject({ success: true, smsSent: false })
    expect(body.smsError).toBe('This patient has no phone number.')
    expect(sendSMS).not.toHaveBeenCalled()
  })

  it('an unticked box says nothing about a text', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    mockGetDb.mockReturnValue(visitDb(null))

    const res = await makeApp().request('/api/appointments/appt-001', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ data: { notes: 'Bring your X-rays' }, sendSMS: false }),
    })

    const body = (await res.json()) as { smsSent: boolean; smsError?: string }
    expect(body.smsSent).toBe(false)
    expect(body.smsError).toBeUndefined()
  })

  it("texts a child's guardian, not the child", async () => {
    const child = { ...visit.patient, phone: null, isChild: true, guardianPhone: '0200000002' }
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const visitOfChild = { ...visit, patient: child }
    const db = visitDb(null) as unknown as { query: { appointments: { findFirst: unknown } } }
    db.query.appointments.findFirst = vi.fn().mockResolvedValue(visitOfChild)
    mockGetDb.mockReturnValue(db as never)

    const res = await makeApp().request('/api/appointments/appt-001', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ data: { notes: 'Bring your X-rays' }, sendSMS: true }),
    })

    expect(res.status).toBe(200)
    expect(vi.mocked(sendSMS).mock.calls[0][0][0].phone).toBe('0200000002')
  })

  // Task 8.9 (P2-25): the guardian is addressed, and the text says whom the visit is for — on the
  // scheduled text and on the "rescheduled" wording made from it.
  describe('a child (Task 8.9)', () => {
    const child = {
      ...visit.patient,
      name: 'Kojo Mensah',
      phone: null,
      isChild: true,
      guardianName: 'Abena Mensimah',
      guardianPhone: '0200000002',
    }

    async function save(data: Record<string, unknown>, stored: string | null = null) {
      mockGetCurrentUser.mockResolvedValue(adminUser)
      mockCheckPermission.mockResolvedValue(true)
      const db = visitDb(stored) as unknown as { query: { appointments: { findFirst: unknown } } }
      db.query.appointments.findFirst = vi.fn().mockResolvedValue({ ...visit, patient: child })
      mockGetDb.mockReturnValue(db as never)
      const res = await makeApp().request('/api/appointments/appt-001', {
        method: 'PATCH',
        headers: csrfHeaders(),
        body: JSON.stringify({ data, sendSMS: true }),
      })
      expect(res.status).toBe(200)
      expect(sendSMS).toHaveBeenCalledTimes(1)
      return vi.mocked(sendSMS).mock.calls[0][0][0]
    }

    it('the scheduled text greets the guardian and names the child', async () => {
      const sent = await save({ notes: 'Bring your X-rays' })

      expect(sent.phone).toBe('0200000002')
      expect(sent.message).toBe(
        'Dear Abena Mensimah, your appointment for Kojo has been scheduled for Tue, 3 Nov at 10:30 am. Please arrive 30 minutes before time'
      )
    })

    it('a reschedule says "rescheduled" and still names the child', async () => {
      const sent = await save({ status: 'rescheduled' })

      expect(sent.message).toBe(
        'Dear Abena Mensimah, your appointment for Kojo has been rescheduled for Tue, 3 Nov at 10:30 am. Please arrive 30 minutes before time'
      )
    })

    it('a text stored with the old tokens still fills (it greets the child, as it was written to)', async () => {
      const sent = await save(
        { notes: 'Bring your X-rays' },
        'Dear {Patientname}, your appointment has been scheduled for {date} at {time}. Please arrive 30 minutes before time'
      )

      expect(sent.message).toBe(
        'Dear Kojo Mensah, your appointment has been scheduled for Tue, 3 Nov at 10:30 am. Please arrive 30 minutes before time'
      )
    })
  })
})

// ── A booking moved into the past, and a no-show too soon (Task 8.8, P2-04 / P2-45) ─────────────
//
// A booking may be at most five minutes in the past. On an edit the rule applies only when the visit's
// time REALLY moves (to the minute: the edit form re-sends `date` on every save, with its seconds
// dropped, and a walk-in's stored date has seconds) and only while the patient has not arrived. A
// no-show waits for the visit to start. The clock is fixed so the cases are exact.

describe('PATCH /api/appointments/:id — the time of a booking (P2-04) and a no-show too soon (P2-45)', () => {
  const NOW = new Date('2026-11-12T10:00:00.000Z')
  const at = (time: string) => new Date(`2026-11-12T${time}Z`)
  const patient = {
    id: 'p-1',
    name: 'Ama Mensah',
    phone: '0240000001',
    isChild: false,
    guardianPhone: null,
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
    mockGetDb.mockReturnValue({} as never)
  })

  /** The visit as stored, and a transaction that would write it (`transaction` records that it was asked). */
  function visitInDb(over: Record<string, unknown>) {
    const row = {
      id: 'appt-001',
      patientId: 'p-1',
      doctorId: 'd-1',
      status: 'scheduled',
      date: at('11:00:00.000'),
      durationMinutes: 30,
      chairId: null,
      requiresEstimate: false,
      estimateStatus: null,
      checkedInAt: null,
      ...over,
    }
    const tx = {
      update: () => ({ set: () => ({ where: () => ({ returning: async () => [row] }) }) }),
      // A real move of a pre-arrival visit empties its reminder ledger in the same transaction (P2-97).
      delete: () => ({ where: () => ({ returning: async () => [] }) }),
    }
    const transaction = vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx))
    mockGetDb.mockReturnValue({
      query: { appointments: { findFirst: vi.fn().mockResolvedValue({ ...row, patient }) } },
      transaction,
    } as unknown as ReturnType<typeof getDb>)
    return { transaction }
  }

  const patch = (data: Record<string, unknown>) =>
    makeApp().request('/api/appointments/appt-001', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ data, sendSMS: false }),
    })

  it('moving a scheduled visit to an earlier time today is refused', async () => {
    const { transaction } = visitInDb({ status: 'scheduled', date: at('11:00:00.000') })

    const res = await patch({ date: at('08:00:00.000').toISOString() })

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({
      error: 'That time has already passed. Choose a time from now on.',
      code: 'APPOINTMENT_TIME_PAST',
    })
    expect(transaction).not.toHaveBeenCalled()
  })

  it('re-sending the same date with new notes is accepted', async () => {
    // A late patient who has not arrived: the visit's time is two hours gone and unchanged.
    const stored = at('08:00:00.000')
    const { transaction } = visitInDb({ status: 'scheduled', date: stored })

    const res = await patch({ date: stored.toISOString(), notes: 'Bring your X-rays' })

    expect(res.status).toBe(200)
    expect(transaction).toHaveBeenCalledTimes(1)
  })

  it('re-sending the date to the minute (the stored one has seconds) is not a move', async () => {
    // A walk-in is stored at 08:15:37.123; the edit form sends the same minute with the seconds dropped.
    const { transaction } = visitInDb({ status: 'scheduled', date: at('08:15:37.123') })

    const res = await patch({
      date: at('08:15:00.000').toISOString(),
      notes: 'Prefers the afternoon',
    })

    expect(res.status).toBe(200)
    expect(transaction).toHaveBeenCalledTimes(1)
  })

  it('a checked_in visit that moves is not time-checked', async () => {
    const { transaction } = visitInDb({ status: 'checked_in', date: at('11:00:00.000') })

    const res = await patch({ date: at('08:00:00.000').toISOString() })

    expect(res.status).toBe(200)
    expect(transaction).toHaveBeenCalledTimes(1)
  })

  it('a visit moved to a later time, or to a moment just inside the grace, is accepted', async () => {
    visitInDb({ status: 'scheduled', date: at('11:00:00.000') })
    expect((await patch({ date: at('15:30:00.000').toISOString() })).status).toBe(200)

    visitInDb({ status: 'scheduled', date: at('11:00:00.000') })
    expect((await patch({ date: at('09:56:00.000').toISOString() })).status).toBe(200)
  })

  it('a status the edit sends is read too: moved into the past while still scheduled is refused', async () => {
    visitInDb({ status: 'scheduled', date: at('11:00:00.000') })

    const res = await patch({ date: at('08:00:00.000').toISOString(), status: 'scheduled' })

    expect(res.status).toBe(400)
    expect(((await res.json()) as { code: string }).code).toBe('APPOINTMENT_TIME_PAST')
  })

  it('PATCH status no_show on a future visit is 409 APPOINTMENT_NOT_STARTED', async () => {
    const { transaction } = visitInDb({ status: 'scheduled', date: at('11:00:00.000') })

    const res = await patch({ status: 'no_show' })

    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({
      error: "This appointment hasn't started yet, so it can't be marked as a no-show.",
      code: 'APPOINTMENT_NOT_STARTED',
    })
    expect(transaction).not.toHaveBeenCalled()
  })

  it('PATCH status no_show on a visit that has started is accepted', async () => {
    const { transaction } = visitInDb({ status: 'scheduled', date: at('09:00:00.000') })

    const res = await patch({ status: 'no_show' })

    expect(res.status).toBe(200)
    expect(transaction).toHaveBeenCalledTimes(1)
  })
})

// ── A real move re-arms the reminder stages and clears the old Yes (Task 8.18: P2-97, P2-128) ───────
//
// A visit's 24-hour and 2-hour stages and the patient's answer on the reminder link belong to ONE time.
// When the date REALLY moves (to the minute, and the visit still has not been reached by the patient) the
// answer and its time are cleared in the SAME write as the date, and the visit's rows of the stage ledger
// are deleted in the same transaction, after a write that matched a row. The link and its token stay and
// `confirmationSentAt` is history. Every save that is not a move (the edit form re-sends `date` on every
// save, with its seconds dropped) leaves the answer and the ledger alone. The real database's side of this
// is tests/integration/visit-move-rearm.test.ts; the rule itself, tests/unit/visit-move.test.ts.
describe('PATCH /api/appointments/:id — a real move re-arms the reminders and clears the old Yes (P2-97, P2-128)', () => {
  const NOW = new Date('2026-11-12T10:00:00.000Z')
  const at = (time: string) => new Date(`2026-11-12T${time}Z`)
  const patient = {
    id: 'p-1',
    name: 'Ama Mensah',
    phone: '0240000001',
    isChild: false,
    guardianPhone: null,
  }
  const SENT_AT = new Date('2026-11-11T08:00:00.000Z')

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
    mockGetDb.mockReturnValue({} as never)
  })

  /**
   * The visit as stored (the patient said Yes on a link sent yesterday), and a transaction that records
   * every value it was asked to write and every table it was asked to delete from. `updateMatches: false`
   * is a conditional update that finds no row (the status changed under it).
   */
  function visitInDb(over: Record<string, unknown>, { updateMatches = true } = {}) {
    const row = {
      id: 'appt-001',
      patientId: 'p-1',
      doctorId: 'd-1',
      status: 'scheduled',
      date: at('11:00:00.000'),
      durationMinutes: 30,
      chairId: null,
      requiresEstimate: false,
      estimateStatus: null,
      checkedInAt: null,
      confirmationToken: 'tok-1',
      confirmationSentAt: SENT_AT,
      confirmationResponse: 'yes',
      confirmationRespondedAt: new Date('2026-11-11T09:00:00.000Z'),
      ...over,
    }
    const writes: Array<Record<string, unknown>> = []
    const deletedFrom: string[] = []
    /** The condition each write was given, so a test can see what it was conditional on. */
    const wheres: unknown[] = []
    const transaction = vi.fn()
    const tx = {
      update: () => ({
        set: (values: Record<string, unknown>) => {
          writes.push(values)
          return {
            where: (condition: unknown) => {
              wheres.push(condition)
              return { returning: async () => (updateMatches ? [{ ...row, ...values }] : []) }
            },
          }
        },
      }),
      delete: (table: unknown) => {
        deletedFrom.push(getTableName(table as never))
        return { where: () => ({ returning: async () => [{ id: 'send-1' }] }) }
      },
    }
    transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx))
    mockGetDb.mockReturnValue({
      query: { appointments: { findFirst: vi.fn().mockResolvedValue({ ...row, patient }) } },
      transaction,
      // The text of a ticked "Send SMS": no template of its own stored, so the shipped one is sent.
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    } as unknown as ReturnType<typeof getDb>)
    return { writes, deletedFrom, wheres, transaction }
  }

  /** The params of a write's condition: the visit's id, and the stored status when the write is conditional on it. */
  const paramsOf = (condition: unknown) => new PgDialect().sqlToQuery(condition as never).params

  const patchAs = (data: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    makeApp().request('/api/appointments/appt-001', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ data, sendSMS: false, ...extra }),
    })
  const patch = (data: Record<string, unknown>) => patchAs(data)

  const LEDGER = 'appointment_type_reminder_sends'
  const ANSWER_KEYS = ['confirmationResponse', 'confirmationRespondedAt']
  const LINK_KEYS = ['confirmationToken', 'confirmationSentAt']

  it('moving a scheduled visit to a later time clears the answer in the same write and empties its ledger', async () => {
    const { writes, deletedFrom } = visitInDb({ status: 'scheduled' })

    const res = await patch({ date: at('15:30:00.000').toISOString(), status: 'rescheduled' })

    expect(res.status).toBe(200)
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ status: 'rescheduled' })
    // The old Yes, and when it was said, go in the very write that moves the date.
    expect(writes[0]).toHaveProperty('confirmationResponse', null)
    expect(writes[0]).toHaveProperty('confirmationRespondedAt', null)
    expect(writes[0].date).toEqual(at('15:30:00.000'))
    // The link and its history are not touched.
    for (const key of LINK_KEYS) expect(writes[0], key).not.toHaveProperty(key)
    expect(deletedFrom).toEqual([LEDGER])
  })

  it('the audit row shows the cleared answer', async () => {
    visitInDb({ status: 'scheduled' })

    await patch({ date: at('15:30:00.000').toISOString(), status: 'rescheduled' })

    expect(createAuditLog).toHaveBeenCalledTimes(1)
    const [, entry] = vi.mocked(createAuditLog).mock.calls[0]
    expect(entry.changes).toMatchObject({
      confirmationResponse: null,
      confirmationRespondedAt: null,
    })
  })

  // Fix round 1 (review Important 2): a moved visit is not `confirmed`. The Edit form flips only a
  // `scheduled` visit to `rescheduled`, so a `confirmed` one moved from it kept its status while its Yes was
  // cleared, and the Overview's "unconfirmed tomorrow" list (`scheduled` / `rescheduled`) skipped it. The
  // SERVER decides, next to the rule that clears the Yes: it covers an old portal tab and every other
  // caller, and it makes the write conditional on the stored status like any status change.
  describe('a real move of a CONFIRMED visit returns it to rescheduled', () => {
    const later = () => at('15:30:00.000').toISOString()

    it.each([
      ['no status', () => ({ date: later() })],
      [
        'the status "confirmed" (the edit form re-sends it)',
        () => ({ date: later(), status: 'confirmed' }),
      ],
      [
        'the status "rescheduled" (the Reschedule dialog)',
        () => ({ date: later(), status: 'rescheduled' }),
      ],
    ])('a date moved with %s: the visit comes back rescheduled, its Yes cleared, its ledger emptied', async (_label, data) => {
      const { writes, deletedFrom } = visitInDb({ status: 'confirmed' })

      const res = await patch(data())

      expect(res.status).toBe(200)
      expect(writes).toHaveLength(1)
      expect(writes[0]).toMatchObject({ status: 'rescheduled' })
      expect(writes[0]).toHaveProperty('confirmationResponse', null)
      expect(writes[0]).toHaveProperty('confirmationRespondedAt', null)
      expect(writes[0].date).toEqual(at('15:30:00.000'))
      for (const key of LINK_KEYS) expect(writes[0], key).not.toHaveProperty(key)
      expect(deletedFrom).toEqual([LEDGER])
    })

    it('the write is conditional on the stored status, so a visit changed under it is a 409 that deletes nothing', async () => {
      // A date-only move used to be an unconditional write. It is a status change now: the stored status is
      // in the condition, and a write that finds no row (the visit was cancelled in the meantime) is the 409.
      const moved = visitInDb({ status: 'confirmed' })
      expect((await patch({ date: later() })).status).toBe(200)
      expect(paramsOf(moved.wheres[0])).toContain('confirmed')

      const lost = visitInDb({ status: 'confirmed' }, { updateMatches: false })
      const res = await patch({ date: later() })
      expect(res.status).toBe(409)
      expect(((await res.json()) as { code: string }).code).toBe('APPOINTMENT_CHANGED')
      expect(lost.deletedFrom).toEqual([])
    })

    it('the audit row shows the new status with the cleared answer', async () => {
      visitInDb({ status: 'confirmed' })

      await patch({ date: later() })

      expect(createAuditLog).toHaveBeenCalledTimes(1)
      const [, entry] = vi.mocked(createAuditLog).mock.calls[0]
      expect(entry.changes).toMatchObject({
        status: 'rescheduled',
        confirmationResponse: null,
        confirmationRespondedAt: null,
      })
    })

    it('a ticked "Send SMS" says the visit was rescheduled', async () => {
      visitInDb({ status: 'confirmed' })

      const res = await patchAs({ date: later() }, { sendSMS: true })

      expect(res.status).toBe(200)
      expect(sendSMS).toHaveBeenCalledTimes(1)
      expect(vi.mocked(sendSMS).mock.calls[0][0][0].message).toContain('has been rescheduled for')
    })

    it.each([
      ['the same date sent again', () => ({ date: at('11:00:00.000').toISOString() })],
      [
        'the date to the minute (the stored one has seconds), with the status re-sent',
        () => ({ date: at('11:00:00.000').toISOString(), status: 'confirmed' }),
      ],
      ['a note', () => ({ notes: 'Bring your X-rays' })],
      [
        'a different doctor at the same time',
        () => ({ doctorId: '8d9a1b6e-1d0c-4c5e-9f3b-2a7e5c6d4b10' }),
      ],
      [
        'a different chair at the same time',
        () => ({ chairId: '3f2b7c1a-5d4e-4b8a-9c6d-1e0f2a3b4c5d' }),
      ],
      ['the status only, repeated', () => ({ status: 'confirmed' })],
    ])('%s: a confirmed visit stays confirmed, its Yes and its ledger kept', async (_label, data) => {
      const { writes, deletedFrom, wheres } = visitInDb({
        status: 'confirmed',
        date: at('11:00:00.250'),
      })

      const res = await patch(data())

      expect(res.status).toBe(200)
      expect(writes).toHaveLength(1)
      // The status is whatever the request re-sent, never the move's: no `rescheduled`.
      expect(writes[0].status ?? 'confirmed').toBe('confirmed')
      for (const key of [...ANSWER_KEYS, ...LINK_KEYS]) {
        expect(writes[0], key).not.toHaveProperty(key)
      }
      expect(deletedFrom).toEqual([])
      // And a save that changes no status is not conditional on one.
      expect(paramsOf(wheres[0])).toEqual(['appt-001'])
    })

    it('a status the request names that is neither none nor "confirmed" is kept', async () => {
      const { writes } = visitInDb({ status: 'confirmed' })

      const res = await patch({ date: later(), status: 'scheduled' })

      expect(res.status).toBe(200)
      expect(writes[0]).toMatchObject({ status: 'scheduled' })
      // It is still a move: the old Yes goes.
      expect(writes[0]).toHaveProperty('confirmationResponse', null)
    })

    it.each([
      'scheduled',
      'rescheduled',
      'booked',
      'unconfirmed',
    ])('a %s visit moved with no status is not given one: the rule is for a confirmed visit only', async (status) => {
      const { writes, deletedFrom } = visitInDb({ status })

      const res = await patch({ date: later() })

      expect(res.status).toBe(200)
      expect(writes[0]).not.toHaveProperty('status')
      // It is a move all the same: answer and ledger go.
      expect(writes[0]).toHaveProperty('confirmationResponse', null)
      expect(deletedFrom).toEqual([LEDGER])
    })

    // The Task 8.8 past-day rule is read from the status the request ends in; a confirmed visit that is
    // moved now ends `rescheduled`, and the rule is unchanged for it.
    describe('a visit from a previous day', () => {
      const yesterday = () => new Date(NOW.getTime() - 30 * 60 * 60 * 1000)
      const receptionist = { ...adminUser, id: 'u-reception', roleId: 'receptionist' }

      it('an administrator who gives a reason moves it, and it comes back rescheduled', async () => {
        const { writes, deletedFrom } = visitInDb({ status: 'confirmed', date: yesterday() })

        const res = await patchAs(
          { date: later() },
          { overrideReason: 'Moved at the family’s request' }
        )

        expect(res.status).toBe(200)
        expect(writes[0]).toMatchObject({ status: 'rescheduled' })
        expect(deletedFrom).toEqual([LEDGER])
      })

      it('an administrator who gives no reason is still asked for one', async () => {
        const { writes } = visitInDb({ status: 'confirmed', date: yesterday() })

        const res = await patch({ date: later() })

        expect(res.status).toBe(400)
        expect(((await res.json()) as { code: string }).code).toBe('OVERRIDE_REASON_REQUIRED')
        expect(writes).toHaveLength(0)
      })

      it('a receptionist is still refused, and nothing is written', async () => {
        mockGetCurrentUser.mockResolvedValue(receptionist)
        const { transaction } = visitInDb({ status: 'confirmed', date: yesterday() })

        const res = await patch({ date: later() })

        expect(res.status).toBe(403)
        expect(((await res.json()) as { code: string }).code).toBe('APPOINTMENT_PAST_LOCKED')
        expect(transaction).not.toHaveBeenCalled()
      })
    })
  })

  it('a moved visit already marked rescheduled that moves again is a move', async () => {
    const { writes, deletedFrom } = visitInDb({ status: 'rescheduled' })

    const res = await patch({ date: at('16:00:00.000').toISOString(), status: 'rescheduled' })

    expect(res.status).toBe(200)
    expect(writes[0]).toHaveProperty('confirmationResponse', null)
    expect(deletedFrom).toEqual([LEDGER])
  })

  it.each([
    ['the same date sent again', () => ({ date: at('11:00:00.000').toISOString() })],
    [
      'the date to the minute, the stored one having seconds',
      () => ({ date: at('11:00:00.000').toISOString(), notes: 'Prefers the afternoon' }),
    ],
    ['a note', () => ({ notes: 'Bring your X-rays' })],
    ['a status that is only repeated', () => ({ status: 'scheduled' })],
    [
      'a different doctor at the same time',
      () => ({ doctorId: '8d9a1b6e-1d0c-4c5e-9f3b-2a7e5c6d4b10' }),
    ],
    [
      'a different chair at the same time',
      () => ({ chairId: '3f2b7c1a-5d4e-4b8a-9c6d-1e0f2a3b4c5d' }),
    ],
    ['a confirmation', () => ({ status: 'confirmed' })],
  ])('%s is no move: the answer and the ledger are left alone', async (_label, data) => {
    const { writes, deletedFrom } = visitInDb({ status: 'scheduled' })

    const res = await patch(data())

    expect(res.status).toBe(200)
    expect(writes).toHaveLength(1)
    for (const key of [...ANSWER_KEYS, ...LINK_KEYS]) expect(writes[0], key).not.toHaveProperty(key)
    expect(deletedFrom).toEqual([])
  })

  it('a stored date with seconds, re-sent to the minute, is no move', async () => {
    const { writes, deletedFrom } = visitInDb({
      status: 'scheduled',
      date: at('11:15:37.123'),
    })

    const res = await patch({ date: at('11:15:00.000').toISOString(), notes: 'Same time' })

    expect(res.status).toBe(200)
    for (const key of ANSWER_KEYS) expect(writes[0], key).not.toHaveProperty(key)
    expect(deletedFrom).toEqual([])
  })

  it.each([
    'checked_in',
    'in_chair',
    'completed',
    'cancelled',
  ])('a visit that ends %s is not a move even when its date changes', async (status) => {
    const { writes, deletedFrom } = visitInDb({ status })

    // `completed` and `cancelled` are terminal (a status change away from them is a 409), so the
    // edit that moves one carries no status: its resulting status is the stored one.
    const res = await patch({ date: at('15:30:00.000').toISOString() })

    expect(res.status).toBe(200)
    for (const key of [...ANSWER_KEYS, ...LINK_KEYS]) expect(writes[0], key).not.toHaveProperty(key)
    expect(deletedFrom).toEqual([])
  })

  it('a move that arrives together with a check-in is not a move: the patient is here', async () => {
    const { writes, deletedFrom } = visitInDb({ status: 'scheduled' })

    const res = await patch({ date: at('15:30:00.000').toISOString(), status: 'checked_in' })

    expect(res.status).toBe(200)
    for (const key of ANSWER_KEYS) expect(writes[0], key).not.toHaveProperty(key)
    expect(deletedFrom).toEqual([])
  })

  it('a conditional write that finds no row is a 409 and deletes nothing', async () => {
    const { deletedFrom } = visitInDb({ status: 'scheduled' }, { updateMatches: false })

    const res = await patch({ date: at('15:30:00.000').toISOString(), status: 'rescheduled' })

    expect(res.status).toBe(409)
    expect(((await res.json()) as { code: string }).code).toBe('APPOINTMENT_CHANGED')
    expect(deletedFrom).toEqual([])
  })
})

// ── The doctor is listed with ONE "Dr." (Task 8.9, fix round 1: review Minor 4) ────────────────────
//
// The list and the single appointment each titled the doctor with their own case-sensitive
// `startsWith('Dr. ') || startsWith('Dr ')`, so a login named "DR. kofi" came back as "Dr. DR. kofi" while
// the confirmation text and the page behind its link (`doctorDisplayName`) said "DR. kofi". All three now
// ask `withDoctorTitle`.
describe('the doctor of an appointment is listed with one "Dr."', () => {
  afterEach(() => vi.clearAllMocks())

  const listOf = async (doctors: Array<Record<string, unknown> | null>) => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    mockGetDb.mockReturnValue({
      query: {
        appointments: {
          findMany: vi
            .fn()
            .mockResolvedValue(doctors.map((doctor, i) => ({ id: `appt-${i}`, doctor }))),
        },
      },
    } as never)
    const res = await makeApp().request('/api/appointments')
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      data: Array<{ doctor: { user: { name: string } } | null }>
    }
    return body.data.map((a) => a.doctor?.user?.name ?? null)
  }

  it('a login named "DR. kofi" is listed as "DR. kofi", not "Dr. DR. kofi"', async () => {
    expect(await listOf([{ user: { name: 'DR. kofi' } }])).toEqual(['DR. kofi'])
  })

  it('a bare name gets the title; "Drew Mensah" is a name and gets it too; a titled one keeps its own', async () => {
    expect(
      await listOf([
        { user: { name: 'Kofi Boateng' } },
        { user: { name: 'Drew Mensah' } },
        { user: { name: 'Dr Ama Quaye' } },
        { user: { name: 'Dr. Kojo Aidoo' } },
      ])
    ).toEqual(['Dr. Kofi Boateng', 'Dr. Drew Mensah', 'Dr Ama Quaye', 'Dr. Kojo Aidoo'])
  })

  it('a doctor made by Add specialist is listed by the specialist, with the same rule; no name is "Unknown"', async () => {
    expect(
      await listOf([
        { user: null, specialist: { name: 'DR. mathias elorm', user: null } },
        { user: null, specialist: { name: 'Mathias Elorm', user: null } },
        { user: { name: '' } },
      ])
    ).toEqual(['DR. mathias elorm', 'Dr. Mathias Elorm', 'Dr. Unknown'])
  })

  it('the single appointment is titled the same way', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce({ id: 'appt-1', doctor: { user: { name: 'DR. kofi' } } })
      .mockResolvedValueOnce({ id: 'appt-2', doctor: { user: { name: 'Drew Mensah' } } })
    mockGetDb.mockReturnValue({ query: { appointments: { findFirst } } } as never)

    const first = await makeApp().request('/api/appointments/appt-1')
    const second = await makeApp().request('/api/appointments/appt-2')

    type One = { data: { doctor: { user: { name: string } } } }
    expect(((await first.json()) as One).data.doctor.user.name).toBe('DR. kofi')
    expect(((await second.json()) as One).data.doctor.user.name).toBe('Dr. Drew Mensah')
  })
})
