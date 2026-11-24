/**
 * HTTP-level tests for /api/appointment-workflow routes.
 *
 * Covers auth/permission gating, and the terminal-status guard on
 * PATCH /:id/transition (C3 in project-docs/patient-records-and-scheduling-audit.md):
 * before this fix, any action could be applied to any appointment regardless
 * of its current status, so a completed/cancelled/no_show appointment could
 * be freely re-checked-in, re-completed, or reopened in any order.
 *
 * And the confirmation-link text POST /:id/send-confirmation sends: every placeholder filled, in
 * either spelling a store may hold, with the clinic's Short name (Task 4.4).
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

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
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn().mockResolvedValue(null),
  syncAppointmentUpdated: vi.fn().mockResolvedValue(null),
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn().mockResolvedValue({ success: true }) }))
// Checking in queues the doctor's note; that service has its own tests.
vi.mock('../../src/lib/pending-medical-record-service', () => ({
  ensurePendingMedicalRecord: vi.fn().mockResolvedValue({}),
}))

import { SMS_TEMPLATE_REGISTRY } from '@denel/utils'
import { getTableName } from 'drizzle-orm'
import { getDb } from '../../src/db'
import { logError } from '../../src/lib/logger'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { sendSMS } from '../../src/lib/sms'
import { REDACTED_TOKEN_MARKER } from '../../src/lib/sms-redaction'
import { appointmentWorkflowApp } from '../../src/routes/appointment-workflow'
import { inServerZone } from '../unit/_server-zone'

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockCheckPermission = vi.mocked(checkPermission)
const mockGetDb = vi.mocked(getDb)

const CSRF = 'f'.repeat(64)

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/appointment-workflow', appointmentWorkflowApp)
  return app
}

function csrfHeaders() {
  return {
    cookie: `csrf_token=${CSRF}`,
    'x-csrf-token': CSRF,
    'content-type': 'application/json',
  }
}

const adminUser = {
  id: 'u-admin',
  email: 'admin@deneldental.com',
  name: 'Admin',
  role: 'user',
  roleId: 'admin',
}

/**
 * A database double for the transition handler, which reads the visit through a
 * locked `select … for('update')` inside a transaction and writes with
 * `update … returning`. A visit's `date` is today unless a test says otherwise.
 */
function findFirstReturning(
  row: Record<string, unknown> | undefined,
  /** Every `set(…)` the handler made, when a test wants to see what was written. */
  writes?: Array<Record<string, unknown>>
) {
  const rows = row
    ? [{ id: 'appt-1', patientId: 'p-1', doctorId: 'd-1', date: new Date(), ...row }]
    : []
  const tx = {
    select: () => ({ from: () => ({ where: () => ({ for: async () => rows }) }) }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        writes?.push(values)
        return { where: () => ({ returning: async () => rows }) }
      },
    }),
  }
  mockGetDb.mockReturnValue({
    query: { appointments: { findFirst: vi.fn().mockResolvedValue(row) } },
    transaction: async (callback: (t: typeof tx) => unknown) => callback(tx),
  } as unknown as ReturnType<typeof getDb>)
}

afterEach(() => vi.clearAllMocks())

describe('PATCH /api/appointment-workflow/:id/transition', () => {
  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/appointment-workflow/appt-1/transition', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ action: 'check-in' }),
    })
    expect(res.status).toBe(401)
  })

  it('returns 403 when lacking APPOINTMENTS:update permission', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/appointment-workflow/appt-1/transition', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ action: 'check-in' }),
    })
    expect(res.status).toBe(403)
  })

  it('returns 400 for an unrecognized action', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/appointment-workflow/appt-1/transition', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ action: 'teleport' }),
    })
    expect(res.status).toBe(400)
  })

  it('returns 404 when the appointment does not exist', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    findFirstReturning(undefined)
    const res = await makeApp().request('/api/appointment-workflow/appt-missing/transition', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ action: 'check-in' }),
    })
    expect(res.status).toBe(404)
  })

  // The core regression pin.
  it.each([
    'completed',
    'cancelled',
    'no_show',
  ])('returns 409 for any action on a terminal %s appointment', async (terminalStatus) => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    findFirstReturning({
      status: terminalStatus,
      requiresEstimate: false,
      estimateStatus: null,
      notes: null,
    })
    const res = await makeApp().request('/api/appointment-workflow/appt-1/transition', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ action: 'check-in' }),
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { code: string }
    expect(body.code).toBe('APPOINTMENT_TERMINAL')
  })

  it('does not reject a transition on a non-terminal appointment', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    findFirstReturning({
      status: 'scheduled',
      requiresEstimate: false,
      estimateStatus: null,
      notes: null,
    })
    const res = await makeApp().request('/api/appointment-workflow/appt-1/transition', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ action: 'check-in' }),
    })
    expect(res.status).not.toBe(409)
  })
})

// ── A no-show waits for the visit to start; the notes read as sentences (Task 8.8) ───────────────
//
// P2-45: "Mark no-show" was accepted for an appointment that had not started yet. P2-29: the note a
// no-show or a cancel appends carried a raw ISO string (`[no_show 2026-11-10T18:42:07.123Z]: …`); it now
// reads `No-show: <note> (Sarah, 10 Nov 18:42)`. Only the clock is faked, so the cases are exact.

describe('PATCH /api/appointment-workflow/:id/transition — no-show, cancel and their notes', () => {
  const NOW = new Date('2026-11-10T18:42:00.000Z')
  const hours = (n: number) => new Date(NOW.getTime() + n * 60 * 60 * 1000)
  const sarah = {
    id: 'u-sarah',
    email: 'sarah@deneldental.com',
    name: 'Sarah Mensah',
    role: 'user',
    roleId: 'receptionist',
  }
  const visit = (over: Record<string, unknown> = {}) => ({
    status: 'scheduled',
    requiresEstimate: false,
    estimateStatus: null,
    notes: null,
    ...over,
  })
  const transition = (body: Record<string, unknown>) =>
    makeApp().request('/api/appointment-workflow/appt-1/transition', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify(body),
    })

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
  })
  afterEach(() => vi.useRealTimers())

  it('no-show an hour ahead → 409, nothing written', async () => {
    const writes: Array<Record<string, unknown>> = []
    findFirstReturning(visit({ date: hours(1) }), writes)

    const res = await transition({ action: 'no-show' })

    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({
      error: "This appointment hasn't started yet, so it can't be marked as a no-show.",
      code: 'APPOINTMENT_NOT_STARTED',
    })
    expect(writes).toHaveLength(0)
  })

  it('no-show an hour ago → 200', async () => {
    const writes: Array<Record<string, unknown>> = []
    findFirstReturning(visit({ date: hours(-1) }), writes)

    const res = await transition({ action: 'no-show' })

    expect(res.status).toBe(200)
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ status: 'no_show' })
  })

  it('cancel on a future visit is still 200', async () => {
    const writes: Array<Record<string, unknown>> = []
    findFirstReturning(visit({ date: hours(5) }), writes)

    const res = await transition({ action: 'cancel' })

    expect(res.status).toBe(200)
    expect(writes[0]).toMatchObject({ status: 'cancelled' })
  })

  it('check-in of a future visit is still 200 (the rule is for no-shows only)', async () => {
    findFirstReturning(visit({ date: hours(5) }))

    expect((await transition({ action: 'check-in' })).status).toBe(200)
  })

  it("a no-show note reads 'No-show: <note> (Sarah, 10 Nov 18:42)' and a cancel note 'Cancelled: <note> (…)'", async () => {
    mockGetCurrentUser.mockResolvedValue(sarah)

    const noShow: Array<Record<string, unknown>> = []
    findFirstReturning(visit({ date: hours(-2) }), noShow)
    expect(
      (await transition({ action: 'no-show', notes: 'patient called to cancel' })).status
    ).toBe(200)
    expect(noShow[0].notes).toBe('No-show: patient called to cancel (Sarah, 10 Nov 18:42)')

    const cancelled: Array<Record<string, unknown>> = []
    findFirstReturning(visit({ date: hours(3) }), cancelled)
    expect((await transition({ action: 'cancel', notes: 'moved abroad' })).status).toBe(200)
    expect(cancelled[0].notes).toBe('Cancelled: moved abroad (Sarah, 10 Nov 18:42)')
    // No raw timestamp, no square-bracket tag.
    for (const note of [noShow[0].notes, cancelled[0].notes] as string[]) {
      expect(note).not.toMatch(/\d{4}-\d{2}-\d{2}T/)
      expect(note).not.toMatch(/[[\]]/)
    }
  })

  it('a note is added after the notes the visit already has, on a new line', async () => {
    mockGetCurrentUser.mockResolvedValue(sarah)
    const writes: Array<Record<string, unknown>> = []
    findFirstReturning(visit({ date: hours(-1), notes: 'Booked by phone' }), writes)

    await transition({ action: 'no-show', notes: 'no answer' })

    expect(writes[0].notes).toBe('Booked by phone\nNo-show: no answer (Sarah, 10 Nov 18:42)')
  })

  it.each([
    ['check-in', 'Checked in', 'scheduled'],
    ['seat', 'Seated', 'checked_in'],
    ['complete', 'Completed', 'in_chair'],
  ])('a note sent with %s reads "%s: <note> (Sarah, …)" the same way', async (action, label, from) => {
    mockGetCurrentUser.mockResolvedValue(sarah)
    const writes: Array<Record<string, unknown>> = []
    findFirstReturning(visit({ status: from, date: hours(-1) }), writes)

    const res = await transition({ action, notes: 'a short note' })

    expect(res.status).toBe(200)
    expect(writes[0].notes).toBe(`${label}: a short note (Sarah, 10 Nov 18:42)`)
  })

  it('no note, no line: a transition without one leaves the notes alone', async () => {
    const writes: Array<Record<string, unknown>> = []
    findFirstReturning(visit({ date: hours(-1) }), writes)

    await transition({ action: 'no-show' })

    expect(writes[0]).not.toHaveProperty('notes')
  })
})

// ── The confirmation-link text (walk problems P1-12 / P1-13 / P1-35) ──────────

describe('POST /api/appointment-workflow/:id/send-confirmation — the text', () => {
  const visit = {
    id: 'appt-1',
    // A visit still to come: a confirmation link is only sent for one (V-15, below).
    status: 'scheduled',
    date: new Date('2026-11-03T10:30:00Z'),
    patient: {
      id: 'p-1',
      name: 'Ama Mensah',
      phone: '0240000001',
      isChild: false,
      guardianPhone: null,
    },
    doctor: { user: { name: 'Dr Kofi Asante' } },
  }
  // The day and time as every patient text writes them (batch B1, 3-4): pinned to the clinic's
  // locale and zone — not `toLocaleDateString()`, which reads 11/3/2026 on a US-locale server.
  const when = 'Tue, 3 Nov at 10:30 am'
  const EXPECTED = new RegExp(
    `^Hi Ama Mensah, reminder: appointment at Smile Dental on ${when} with Dr Kofi Asante\\. Confirm or cancel: https://portal\\.example\\.test/c/[0-9a-f-]{36}$`
  )

  /**
   * The visit, Clinic Info (Short name "Smile Dental"), the token write, and the template read,
   * which answers `stored` (`null` = no template stored).
   */
  function confirmationDb(stored: string | null) {
    const rowsOf = (table: unknown) => {
      const name = getTableName(table as never)
      if (name === 'reminder_templates') return stored === null ? [] : [{ messageTemplate: stored }]
      if (name === 'clinic_settings')
        return [
          {
            key: 'integration_branding',
            value: { name: 'Smile Dental Clinic', shortName: 'Smile Dental' },
          },
        ]
      return []
    }
    mockGetDb.mockReturnValue({
      query: { appointments: { findFirst: vi.fn().mockResolvedValue(visit) } },
      select: () => ({
        from: (table: unknown) => ({ where: () => ({ limit: async () => rowsOf(table) }) }),
      }),
      update: () => ({ set: () => ({ where: async () => undefined }) }),
    } as unknown as ReturnType<typeof getDb>)
  }

  async function sendConfirmation(stored: string | null) {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    confirmationDb(stored)
    const res = await makeApp().request('/api/appointment-workflow/appt-1/send-confirmation', {
      method: 'POST',
      headers: csrfHeaders(),
    })
    expect(res.status).toBe(200)
    expect(sendSMS).toHaveBeenCalledTimes(1)
    return vi.mocked(sendSMS).mock.calls[0][0][0]
  }

  // The link is a page of the portal; a deployed backend always says where that is.
  beforeEach(() => vi.stubEnv('PORTAL_URL', 'https://portal.example.test'))
  afterEach(() => {
    vi.unstubAllEnvs()
    mockGetDb.mockReturnValue({} as never)
  })

  it('the shipped text, spelled one way, fills every placeholder and names the clinic by its Short name', async () => {
    const sent = await sendConfirmation(
      SMS_TEMPLATE_REGISTRY['appointment:confirm_link'].defaultText
    )

    expect(sent.message).toMatch(EXPECTED)
    // The copy the SMS log keeps has the link's token cut out, and no braces either.
    expect(sent.storedMessage).toBe(
      sent.message.replace(/\/c\/[0-9a-f-]{36}$/, `/c/${REDACTED_TOKEN_MARKER}`)
    )
  })

  it('a text stored in the first spelling ({name}, {ClinicName}) still fills', async () => {
    const sent = await sendConfirmation(
      'Hi {name}, reminder: appointment at {ClinicName} on {date} at {time} with {doctor}. Confirm or cancel: {url}'
    )

    expect(sent.message).toMatch(EXPECTED)
  })

  it('with nothing stored it sends the shipped text', async () => {
    expect((await sendConfirmation(null)).message).toMatch(EXPECTED)
  })

  it('writes the clinic day and time whatever zone the server runs in', async () => {
    const sent = await inServerZone('Etc/GMT+12', () => sendConfirmation(null))
    expect(sent.message).toMatch(EXPECTED)
  })

  // Task 8.12 (P2-32): archiving a patient takes them out of every outreach list, but the confirmation
  // of a visit that is already booked is transactional and goes whatever the patient is flagged as, to
  // the guardian for a child. The 24-hour stage text is the other half of this title, in
  // tests/unit/scheduler-held-texts.test.ts.
  it("a booked visit's 24-hour stage text and its confirmation text are still sent for an archived patient (transactional)", async () => {
    const row = visit as Record<string, unknown>
    const original = row.patient
    const child = {
      id: 'p-2',
      name: 'Kofi Mensah',
      phone: null,
      isChild: true,
      guardianPhone: '0200000002',
    }
    try {
      for (const [patient, phone] of [
        [{ ...visit.patient, archived: true }, '0240000001'],
        [{ ...visit.patient, archived: true, doNotContact: true }, '0240000001'],
        [{ ...child, archived: true }, '0200000002'],
      ] as const) {
        vi.mocked(sendSMS).mockClear()
        row.patient = patient

        const sent = await sendConfirmation(null)

        expect(sent.phone).toBe(phone)
      }
    } finally {
      row.patient = original
    }
  })

  // Task 8.9 (P2-06): a doctor made by Add specialist is a `doctors` row with a specialist and NO user,
  // so the sender read `doctor.user.name`, found nothing and said "with your doctor" while the appointment
  // list (which normalises the two sources) named him. The sender now loads both and names the doctor.
  describe('the doctor (Task 8.9)', () => {
    async function sendWithDoctor(doctor: unknown) {
      const row = visit as Record<string, unknown>
      const original = row.doctor
      row.doctor = doctor
      try {
        return await sendConfirmation(null)
      } finally {
        row.doctor = original
      }
    }

    it("the confirmation text names a specialist-sourced doctor ('… with Dr. Mathias Elorm.') — doctor { user: null, specialist: { name } }", async () => {
      const sent = await sendWithDoctor({
        user: null,
        specialist: { name: 'Mathias Elorm', user: null },
      })

      expect(sent.message).toMatch(/ with Dr\. Mathias Elorm\. Confirm or cancel: https:\/\//)
      expect(sent.message).not.toContain('your doctor')
    })

    it('a specialist with a login of their own is named by the login', async () => {
      const sent = await sendWithDoctor({
        user: null,
        specialist: { name: 'M. Elorm', user: { name: 'Mathias Elorm' } },
      })

      expect(sent.message).toContain(' with Dr. Mathias Elorm. Confirm or cancel: ')
    })

    it("no doctor at all → 'your doctor'", async () => {
      for (const doctor of [null, undefined, { user: null, specialist: null }]) {
        vi.mocked(sendSMS).mockClear()
        const sent = await sendWithDoctor(doctor)
        expect(sent.message, JSON.stringify(doctor)).toContain(
          ' with your doctor. Confirm or cancel: '
        )
      }
    })

    it('asks for the doctor through both of the ways a doctor is made: a login and a specialist', async () => {
      await sendWithDoctor({ user: { name: 'Kofi Asante' } })

      const db = mockGetDb.mock.results[0].value as {
        query: { appointments: { findFirst: ReturnType<typeof vi.fn> } }
      }
      expect(db.query.appointments.findFirst.mock.calls[0][0].with).toEqual({
        patient: true,
        doctor: { with: { user: true, specialist: { with: { user: true } } } },
      })
    })
  })

  it("texts a child's guardian, not the child", async () => {
    const original = { ...visit.patient }
    Object.assign(visit.patient, { phone: null, isChild: true, guardianPhone: '0200000002' })
    try {
      expect((await sendConfirmation(null)).phone).toBe('0200000002')
    } finally {
      Object.assign(visit.patient, original)
    }
  })

  // Task 8.9 (P2-25): the confirmation link goes to the guardian, so the text is addressed to the
  // guardian and says whose appointment it is. The copy the SMS log keeps says the same, link cut out.
  describe('a child (Task 8.9)', () => {
    const CHILD = {
      name: 'Kojo Mensah',
      phone: null,
      isChild: true,
      guardianName: 'Abena Mensimah',
      guardianPhone: '0200000002',
    }

    async function sendForChild(over: Record<string, unknown> = {}, stored: string | null = null) {
      const row = visit as Record<string, unknown>
      const original = row.patient
      row.patient = { ...visit.patient, ...CHILD, ...over }
      try {
        return await sendConfirmation(stored)
      } finally {
        row.patient = original
      }
    }

    it('greets the guardian and names the child', async () => {
      const sent = await sendForChild()

      expect(sent.phone).toBe('0200000002')
      expect(sent.message).toMatch(
        new RegExp(
          `^Hi Abena Mensimah, reminder: appointment for Kojo at Smile Dental on ${when} with Dr Kofi Asante\\. Confirm or cancel: https://portal\\.example\\.test/c/[0-9a-f-]{36}$`
        )
      )
      expect(sent.storedMessage).toBe(
        sent.message.replace(/\/c\/[0-9a-f-]{36}$/, `/c/${REDACTED_TOKEN_MARKER}`)
      )
    })

    it("with no guardian name it greets 'Parent/Guardian'", async () => {
      const sent = await sendForChild({ guardianName: null })

      expect(sent.message).toMatch(/^Hi Parent\/Guardian, reminder: appointment for Kojo at /)
    })

    it('a child reached on their own phone is greeted as themselves', async () => {
      const sent = await sendForChild({ phone: '0240000009', guardianPhone: null })

      expect(sent.phone).toBe('0240000009')
      expect(sent.message).toMatch(/^Hi Kojo Mensah, reminder: appointment at Smile Dental on /)
    })

    it('a text stored with the old tokens still fills ({name} is the patient)', async () => {
      const sent = await sendForChild(
        {},
        'Hi {name}, reminder: appointment at {ClinicName} on {date} at {time} with {doctor}. Confirm or cancel: {url}'
      )

      expect(sent.message).toMatch(/^Hi Kojo Mensah, reminder: appointment at Smile Dental on /)
    })
  })
})

// ── Who is texted a confirmation link: only the patient of a visit still to come (final-fix V-15) ──────
//
// The portal hides "Send reminder" for a visit that has begun, but the server never asked, so a stale tab
// or an API caller could text a confirmation link for a cancelled or completed visit; the link's own page
// then refuses a visit that is over, so the patient got a link that did nothing. The server answers 409
// with a sentence, before it rotates the token, reads the text's template or sends anything. And a text
// that fails is logged with the visit, never with the patient's number.
describe('POST /api/appointment-workflow/:id/send-confirmation — only for a visit still to come (V-15)', () => {
  const PHONE = '0240000001'
  const STILL_TO_COME = ['scheduled', 'confirmed', 'rescheduled', 'booked', 'unconfirmed']
  const NOT_TO_COME = ['cancelled', 'completed', 'no_show', 'checked_in', 'in_chair']

  /** What the handler touched, so a refusal can be shown to have touched nothing. */
  const touched = { visitWrites: 0, reads: [] as string[] }

  function visitIn(status: string) {
    return {
      id: 'appt-1',
      status,
      date: new Date('2026-11-03T10:30:00Z'),
      patient: { id: 'p-1', name: 'Ama Mensah', phone: PHONE, isChild: false, guardianPhone: null },
      doctor: { user: { name: 'Dr Kofi Asante' } },
    }
  }

  function dbFor(status: string | null) {
    touched.visitWrites = 0
    touched.reads = []
    const rowsOf = (table: unknown) => {
      const name = getTableName(table as never)
      touched.reads.push(name)
      return name === 'clinic_settings'
        ? [{ key: 'integration_branding', value: { name: 'Smile Dental Clinic' } }]
        : []
    }
    mockGetDb.mockReturnValue({
      query: {
        appointments: {
          findFirst: vi.fn().mockResolvedValue(status ? visitIn(status) : undefined),
        },
      },
      select: () => ({
        from: (table: unknown) => ({ where: () => ({ limit: async () => rowsOf(table) }) }),
      }),
      update: () => ({
        set: () => ({
          where: async () => {
            touched.visitWrites++
          },
        }),
      }),
    } as unknown as ReturnType<typeof getDb>)
  }

  async function sendFor(status: string | null) {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    dbFor(status)
    const res = await makeApp().request('/api/appointment-workflow/appt-1/send-confirmation', {
      method: 'POST',
      headers: csrfHeaders(),
    })
    return { res, json: (await res.json()) as Record<string, unknown> }
  }

  beforeEach(() => vi.stubEnv('PORTAL_URL', 'https://portal.example.test'))
  afterEach(() => {
    vi.unstubAllEnvs()
    mockGetDb.mockReturnValue({} as never)
  })

  it.each(
    NOT_TO_COME
  )('a %s visit is refused with 409 and a sentence, and nothing is sent', async (status) => {
    const { res, json } = await sendFor(status)

    expect(res.status).toBe(409)
    expect(json).toEqual({
      error:
        'A confirmation link can only be sent for a visit that is still to come; this one has already started, ended or been cancelled.',
      code: 'APPOINTMENT_NOT_UPCOMING',
    })
    expect(sendSMS).not.toHaveBeenCalled()
  })

  it.each(
    NOT_TO_COME
  )('a %s visit: no token is written, no template or branding is read, no audit row', async (status) => {
    await sendFor(status)

    expect(touched.visitWrites).toBe(0)
    // The handler stopped before it read the text's template or the clinic's name.
    expect(touched.reads).toEqual([])
    expect((await import('../../src/lib/audit')).createAuditLog).not.toHaveBeenCalled()
  })

  it.each(STILL_TO_COME)('a %s visit still sends the link, as before', async (status) => {
    const { res, json } = await sendFor(status)

    expect(res.status).toBe(200)
    expect(json).toMatchObject({ success: true, smsSent: true })
    expect(sendSMS).toHaveBeenCalledTimes(1)
    // The new token before the text, and the "sent" stamp after it (Task 8.21-C fix round 1: the stamp is no
    // longer written for a text that did not go out; the outcomes are in appointment-send-confirmation-outcomes).
    expect(touched.visitWrites).toBe(2)
  })

  it('a visit that does not exist is still a 404', async () => {
    const { res } = await sendFor(null)

    expect(res.status).toBe(404)
    expect(sendSMS).not.toHaveBeenCalled()
  })

  it("a text that fails is logged with the visit, not the patient's number", async () => {
    vi.mocked(sendSMS).mockResolvedValueOnce({
      success: false,
      error: 'The provider is down',
    } as never)

    const { res, json } = await sendFor('scheduled')

    expect(res.status).toBe(200)
    expect(json).toMatchObject({ success: false, smsSent: false })
    expect(logError).toHaveBeenCalledTimes(1)
    const [error, context] = vi.mocked(logError).mock.calls[0]
    expect(error).toBe('The provider is down')
    expect(context).toMatchObject({
      route: 'appointment-workflow.send-confirmation',
      appointmentId: 'appt-1',
    })
    expect(context).not.toHaveProperty('patientPhone')
    expect(JSON.stringify([error, context])).not.toContain(PHONE)
  })
})

// ── The page behind the reminder link (Task 8.9: P2-03, P2-06) ──────────────────────────────────────
//
// `GET /public/confirm/:token` needs no sign-in: the token in the SMS is the only credential. It used
// to answer with the date alone, and the page, which expected a first name and a doctor, said "Hi !"
// and "with your doctor". It now carries what the SMS already carries — the reader's FIRST name, the
// doctor's name and, for a child, the child's first name — and NOTHING else. The exact field set is
// pinned: a field added here is on a page anyone holding (or guessing) a link can read.
describe('GET /api/appointment-workflow/public/confirm/:token — what the page may know (Task 8.9)', () => {
  const FIELDS = [
    'alreadyActed',
    'aboutName',
    'currentResponse',
    'date',
    'doctorName',
    'greetingName',
  ].sort()
  let ipCounter = 0

  /** The row as the route reads it, with more on it than the route may let out. */
  function row(over: Record<string, unknown> = {}) {
    return {
      id: 'appt-1',
      patientId: 'p-1',
      doctorId: 'd-1',
      date: new Date('2099-11-03T10:30:00Z'),
      status: 'scheduled',
      confirmationResponse: null,
      confirmationToken: 'tok',
      notes: 'Allergic to penicillin',
      patient: {
        id: 'p-1',
        patientId: 'FD-2610-A7K3',
        name: 'Ama Mensah',
        phone: '0240000001',
        email: 'ama@example.test',
        isChild: false,
        guardianName: null,
        guardianPhone: null,
      },
      doctor: {
        id: 'd-1',
        user: null,
        specialist: { id: 's-1', name: 'Mathias Elorm', user: null },
      },
      ...over,
    }
  }

  async function lookup(appointment: unknown) {
    const findFirst = vi.fn().mockResolvedValue(appointment)
    mockGetDb.mockReturnValue({ query: { appointments: { findFirst } } } as never)
    const n = ipCounter++
    const res = await makeApp().request(`/api/appointment-workflow/public/confirm/token-${n}`, {
      headers: { 'cf-connecting-ip': `10.90.${Math.floor(n / 250)}.${(n % 250) + 1}` },
    })
    return {
      status: res.status,
      json: (await res.json()) as Record<string, unknown>,
      findFirst,
      cacheControl: res.headers.get('cache-control'),
    }
  }

  afterEach(() => mockGetDb.mockReturnValue({} as never))

  // Final review R2 #4: the answer names people (first names and the doctor) and belongs to whoever
  // holds the link, so nothing between the server and the reader keeps a copy of it.
  it('is never cached: the answer and the not-found answer both say no-store', async () => {
    const found = await lookup(row())
    expect(found.status).toBe(200)
    expect(found.cacheControl).toBe('no-store')

    const missing = await lookup(null)
    expect(missing.status).toBe(404)
    expect(missing.cacheControl).toBe('no-store')
  })

  // Final-fix V-17: the header is set before every early return, so the rate-limited answer carries it
  // too. (The 400 for an empty token is unreachable: a path with no token segment matches no route;
  // tests/routes/public-token-doors-no-store.test.ts says so and pins the sibling doors.)
  it('the rate-limited answer (429) says no-store as well', async () => {
    mockGetDb.mockReturnValue({
      query: { appointments: { findFirst: vi.fn().mockResolvedValue(null) } },
    } as never)
    let last: Response | undefined
    // Five requests per token in ten minutes: the sixth is refused.
    for (let i = 0; i < 6; i++) {
      last = await makeApp().request('/api/appointment-workflow/public/confirm/limited-token-wf', {
        headers: { 'cf-connecting-ip': '10.91.0.1' },
      })
    }

    expect(last?.status).toBe(429)
    expect(last?.headers.get('cache-control')).toBe('no-store')
  })

  it('an adult: her first name, the doctor, the date — and nothing more', async () => {
    const { status, json } = await lookup(row())

    expect(status).toBe(200)
    expect(json).toEqual({
      success: true,
      data: {
        date: '2099-11-03T10:30:00.000Z',
        currentResponse: null,
        alreadyActed: false,
        greetingName: 'Ama',
        aboutName: null,
        doctorName: 'Dr. Mathias Elorm',
      },
    })
  })

  it('returns exactly the six fields and no surname, phone, e-mail, note or ID', async () => {
    const { json } = await lookup(row())

    expect(Object.keys(json.data as object).sort()).toEqual(FIELDS)
    const text = JSON.stringify(json)
    for (const secret of [
      'Mensah',
      '0240000001',
      'ama@example.test',
      'penicillin',
      'FD-2610-A7K3',
      'p-1',
      'd-1',
      's-1',
    ])
      expect(text, secret).not.toContain(secret)
    // The doctor's name is the one other name on the page: it is there, whole.
    expect(text).toContain('Dr. Mathias Elorm')
  })

  it("a child with a guardian number: the guardian's first name, and the child's first name only", async () => {
    const { json } = await lookup(
      row({
        patient: {
          ...row().patient,
          name: 'Kojo Boateng Mensah',
          phone: null,
          isChild: true,
          guardianName: 'Mrs. Abena Mensimah',
          guardianPhone: '0200000002',
        },
      })
    )

    expect(json.data).toMatchObject({ greetingName: 'Abena', aboutName: 'Kojo' })
    const text = JSON.stringify(json)
    for (const secret of ['Boateng', 'Mensah', 'Mensimah', '0200000002'])
      expect(text, secret).not.toContain(secret)
  })

  it("a child with no guardian name is greeted 'Parent/Guardian'; on their own phone, as themselves", async () => {
    const child = { ...row().patient, name: 'Kojo Mensah', isChild: true }

    const noName = await lookup(
      row({ patient: { ...child, guardianName: null, guardianPhone: '0200000002' } })
    )
    expect(noName.json.data).toMatchObject({ greetingName: 'Parent/Guardian', aboutName: 'Kojo' })

    const own = await lookup(
      row({ patient: { ...child, guardianName: 'Abena Mensimah', guardianPhone: null } })
    )
    expect(own.json.data).toMatchObject({ greetingName: 'Kojo', aboutName: null })
  })

  it('names the doctor however the doctor was made, and says null when it cannot', async () => {
    const withLogin = await lookup(
      row({ doctor: { user: { name: 'Kofi Asante' }, specialist: null } })
    )
    expect((withLogin.json.data as Record<string, unknown>).doctorName).toBe('Dr. Kofi Asante')

    const none = await lookup(row({ doctor: null }))
    expect((none.json.data as Record<string, unknown>).doctorName).toBeNull()
  })

  it('reads only the names it needs: columns, not rows', async () => {
    const { findFirst } = await lookup(row())

    const asked = findFirst.mock.calls[0][0] as { with: Record<string, unknown>; columns?: object }
    expect(asked.with).toEqual({
      patient: { columns: { name: true, isChild: true, guardianName: true, guardianPhone: true } },
      doctor: {
        with: {
          user: { columns: { name: true } },
          specialist: { columns: { name: true }, with: { user: { columns: { name: true } } } },
        },
      },
    })
  })

  it('still says the link can no longer act once the visit is over or has begun', async () => {
    const arrived = await lookup(row({ status: 'checked_in' }))
    expect((arrived.json.data as Record<string, unknown>).alreadyActed).toBe(true)

    const past = await lookup(row({ date: new Date('2020-01-01T10:00:00Z') }))
    expect((past.json.data as Record<string, unknown>).alreadyActed).toBe(true)

    const answered = await lookup(row({ confirmationResponse: 'yes' }))
    expect((answered.json.data as Record<string, unknown>).currentResponse).toBe('yes')
  })

  // Task 8.18 (P2-89): a link that can no longer act has nothing to confirm, so it has no business naming
  // the reader, the child or the doctor to whoever still holds it. The key set does not change (the page
  // and the tests read the keys); only the three names are null, and only once `alreadyActed`.
  describe('a spent link names no one (Task 8.18, P2-89)', () => {
    const NAMES = ['greetingName', 'aboutName', 'doctorName']
    const child = {
      ...row().patient,
      name: 'Kojo Boateng Mensah',
      phone: null,
      isChild: true,
      guardianName: 'Mrs. Abena Mensimah',
      guardianPhone: '0200000002',
    }

    it.each([
      ['completed', { status: 'completed' }],
      ['cancelled', { status: 'cancelled' }],
      ['no_show', { status: 'no_show' }],
      ['checked_in', { status: 'checked_in' }],
      ['in_chair', { status: 'in_chair' }],
      ['a past date', { date: new Date('2020-01-01T10:00:00Z') }],
    ])('%s: the three names are null, the keys are the same, the rest is unchanged', async (_label, over) => {
      const { status, json, cacheControl } = await lookup(
        row({ ...over, confirmationResponse: 'yes' })
      )

      expect(status).toBe(200)
      const data = json.data as Record<string, unknown>
      expect(Object.keys(data).sort()).toEqual(FIELDS)
      for (const key of NAMES) expect(data[key], key).toBeNull()
      expect(data.alreadyActed).toBe(true)
      expect(data.currentResponse).toBe('yes')
      expect(data.date).toBe(((over as { date?: Date }).date ?? row().date).toISOString())
      // Nothing of any name is anywhere in the answer, and it is still never cached.
      for (const name of ['Ama', 'Mathias', 'Elorm', 'Dr.']) {
        expect(JSON.stringify(json), name).not.toContain(name)
      }
      expect(cacheControl).toBe('no-store')
    })

    it('a child’s spent link names neither the guardian nor the child', async () => {
      const { json } = await lookup(row({ status: 'completed', patient: child }))

      const data = json.data as Record<string, unknown>
      for (const key of NAMES) expect(data[key], key).toBeNull()
      for (const name of ['Abena', 'Mensimah', 'Kojo', 'Boateng']) {
        expect(JSON.stringify(json), name).not.toContain(name)
      }
    })

    it('the same visit, still to come, names everyone; once it is over, no one', async () => {
      const live = await lookup(row({ patient: child }))
      expect(live.json.data).toMatchObject({
        alreadyActed: false,
        greetingName: 'Abena',
        aboutName: 'Kojo',
        doctorName: 'Dr. Mathias Elorm',
      })

      const spent = await lookup(row({ patient: child, status: 'completed' }))
      expect(spent.json.data).toMatchObject({
        alreadyActed: true,
        greetingName: null,
        aboutName: null,
        doctorName: null,
      })
      expect(Object.keys(spent.json.data as object).sort()).toEqual(
        Object.keys(live.json.data as object).sort()
      )
    })

    it('a link whose visit was only moved is still live, with its names', async () => {
      // `rescheduled` and `confirmed` are visits the patient has not arrived for.
      for (const status of ['rescheduled', 'confirmed', 'scheduled']) {
        const { json } = await lookup(row({ status }))
        expect(json.data, status).toMatchObject({
          alreadyActed: false,
          greetingName: 'Ama',
          doctorName: 'Dr. Mathias Elorm',
        })
      }
    })
  })

  it('an unknown link is a 404 with no data', async () => {
    const { status, json } = await lookup(undefined)

    expect(status).toBe(404)
    expect(json).toEqual({ error: 'Link not found or expired' })
  })
})
