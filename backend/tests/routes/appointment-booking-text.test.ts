/**
 * Booking an appointment with "Send SMS notification" ticked (batch B2, 3-3).
 *
 * The create route answered `smsSent: true` before anything was sent, and sent nothing at all when
 * no `on_booking` reminder stage exists — the state of every new system, which seeds only the
 * 24-hour reminder. The receptionist was told "SMS sent." and the patient got nothing. Now:
 *   - ticked and no `on_booking` stage: the shipped `appointment:scheduled` text goes out (the
 *     stored template if one is active, else the registry's), to the patient or a child's guardian;
 *   - the answer says what happened: `smsSent: true` only after the send returned success, else
 *     `smsSent: false` with a plain sentence in `smsError`;
 *   - the booking is never failed by the text: a failed or slow send is an answer, not an error. The
 *     route waits for the send at most 8 seconds.
 */

import { SMS_TEMPLATE_REGISTRY } from '@denel/utils'
import { getTableName } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  patient: null as Record<string, unknown> | null,
  /** The active `on_booking` stages found for the booking: `{ id, template: { messageTemplate } }`. */
  stages: [] as Array<Record<string, unknown>>,
  /** The stored `appointment:scheduled` template text, or null for none. */
  stored: null as string | null,
  /** What the route inserted into `appointments` (the past-time tests check it stays empty). */
  inserts: [] as unknown[],
}))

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
vi.mock('../../src/db', () => ({ getDb: vi.fn() }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn() }))
vi.mock('../../src/lib/branding', () => ({
  getBranding: vi.fn(async () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' })),
}))
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn().mockResolvedValue(null),
  syncAppointmentCreated: vi.fn().mockResolvedValue(null),
  syncAppointmentDeleted: vi.fn().mockResolvedValue(null),
  syncAppointmentUpdated: vi.fn().mockResolvedValue(null),
}))
vi.mock('../../src/lib/validate-date', () => ({
  rejectPastAppointmentDate: vi.fn().mockReturnValue(null),
  isPastAppointmentDate: vi.fn().mockReturnValue(false),
}))
vi.mock('../../src/lib/doctor-availability', () => ({
  checkDoctorAvailable: vi.fn(async () => null),
}))

import { getDb } from '../../src/db'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { sendSMS } from '../../src/lib/sms'
import { appointmentsApp } from '../../src/routes/appointments'
import { inServerZone } from '../unit/_server-zone'

const app = new Hono<HonoEnv>()
app.route('/api/appointments', appointmentsApp)

const USER = { id: 'u-1', email: 'u@x.test', name: 'U', role: null, roleId: 'receptionist' }
// A fixed instant: the booking text reads "Tue, 3 Nov at 10:30 am" on every machine (3-4).
const WHEN = new Date('2099-11-03T10:30:00Z')
const CREATED = {
  id: 'appt-1',
  patientId: 'p-1',
  doctorId: 'd-1',
  date: WHEN,
  status: 'scheduled',
  type: 'consultation',
}
const PATIENT = {
  id: 'p-1',
  name: 'Ama Mensah',
  phone: '0240000001',
  isChild: false,
  guardianPhone: null,
}
const SHIPPED =
  'Dear Ama Mensah, your appointment has been scheduled for Tue, 3 Nov at 10:30 am. Please arrive 30 minutes before time'
const NO_PHONE = 'This patient has no phone number.'
const FAILED = 'The text could not be sent.'

function fakeDb() {
  return {
    insert: () => ({
      values: (values: unknown) => {
        state.inserts.push(values)
        return { returning: async () => [CREATED] }
      },
    }),
    // appointment_types (no type row: the default stages apply) and reminder_templates (the stored text).
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () =>
            getTableName(table as never) === 'reminder_templates' && state.stored !== null
              ? [{ messageTemplate: state.stored }]
              : [],
        }),
      }),
    }),
    query: {
      patients: { findFirst: vi.fn(async () => state.patient) },
      appointmentTypeReminders: { findMany: vi.fn(async () => state.stages) },
    },
  } as unknown as ReturnType<typeof getDb>
}

/** `extra` is the rest of the request body: `{ sendSMS: true }` by default, `{}` for a box never sent. */
function book(extra: { sendSMS?: boolean } = { sendSMS: true }) {
  return app.request('/api/appointments', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      data: {
        patientId: '11111111-1111-4111-8111-111111111111',
        doctorId: '22222222-2222-4222-8222-222222222222',
        date: WHEN.toISOString(),
        status: 'scheduled',
        type: 'consultation',
      },
      ...extra,
    }),
  })
}

async function booked(extra: { sendSMS?: boolean } = { sendSMS: true }) {
  const res = await book(extra)
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

function sentMessages(): string[] {
  return vi.mocked(sendSMS).mock.calls.flatMap(([recipients]) => recipients.map((r) => r.message))
}

/**
 * Lets the request run up to the send without touching a timer (fake timers are installed in the
 * test that needs them, and `vi.waitFor` would move their clock): everything the route does before
 * the send is a chain of promises.
 */
async function untilSent(): Promise<void> {
  for (let i = 0; i < 2_000 && vi.mocked(sendSMS).mock.calls.length === 0; i++) {
    await Promise.resolve()
  }
  expect(sendSMS).toHaveBeenCalled()
}

beforeEach(() => {
  vi.clearAllMocks()
  state.patient = PATIENT
  state.stages = []
  state.stored = null
  state.inserts = []
  vi.stubEnv('APPOINTMENT_SMS', '')
  vi.mocked(getDb).mockReturnValue(fakeDb())
  vi.mocked(getCurrentUser).mockResolvedValue(USER as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
  vi.mocked(sendSMS).mockResolvedValue({ success: true })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('POST /api/appointments — the booking text (3-3)', () => {
  it('with no on_booking stage, sends the shipped "scheduled" text and says it was sent', async () => {
    const { status, body } = await booked()

    expect(status).toBe(200)
    expect(body).toMatchObject({ success: true, data: { id: 'appt-1' }, smsSent: true })
    expect(body.smsError).toBeUndefined()
    expect(sendSMS).toHaveBeenCalledTimes(1)
    const [recipients, from, type, sentBy] = vi.mocked(sendSMS).mock.calls[0]
    expect(recipients).toEqual([{ phone: '0240000001', message: SHIPPED, patientId: 'p-1' }])
    // The sender is left to sendSMS (Integrations → Hubtel), as every other text does.
    expect(from).toBeUndefined()
    expect(type).toBe('appointment')
    expect(sentBy).toBe('u-1')
  })

  it('uses the stored "Appointment — Scheduled/Updated" template when one is active', async () => {
    state.stored = 'Hi {Patientname}, you are booked for {date} at {time}.'

    await booked()

    expect(sentMessages()).toEqual(['Hi Ama Mensah, you are booked for Tue, 3 Nov at 10:30 am.'])
  })

  it('writes the clinic day and time, whatever zone the server runs in', async () => {
    await inServerZone('Etc/GMT+12', () => booked())

    expect(sentMessages()).toEqual([SHIPPED])
  })

  it("texts a child's guardian, not the child", async () => {
    state.patient = { ...PATIENT, phone: null, isChild: true, guardianPhone: '0200000002' }

    const { body } = await booked()

    expect(body.smsSent).toBe(true)
    expect(vi.mocked(sendSMS).mock.calls[0][0][0].phone).toBe('0200000002')
  })

  // Task 8.9 (P2-25): the text goes to the guardian, so it is addressed to the guardian and says
  // whom the appointment is for. It used to say "Dear Kojo Mensah, your appointment ..." to a parent.
  it("a child's booking text greets the guardian and names the child", async () => {
    state.patient = {
      ...PATIENT,
      name: 'Kojo Mensah',
      phone: null,
      isChild: true,
      guardianName: 'Abena Mensimah',
      guardianPhone: '0200000002',
    }

    await booked()

    expect(vi.mocked(sendSMS).mock.calls[0][0]).toEqual([
      {
        phone: '0200000002',
        message:
          'Dear Abena Mensimah, your appointment for Kojo has been scheduled for Tue, 3 Nov at 10:30 am. Please arrive 30 minutes before time',
        patientId: 'p-1',
      },
    ])
  })

  it("a child with a guardian number and no guardian name is greeted as 'Parent/Guardian'", async () => {
    state.patient = {
      ...PATIENT,
      name: 'Kojo Mensah',
      phone: null,
      isChild: true,
      guardianName: null,
      guardianPhone: '0200000002',
    }

    await booked()

    expect(sentMessages()).toEqual([
      'Dear Parent/Guardian, your appointment for Kojo has been scheduled for Tue, 3 Nov at 10:30 am. Please arrive 30 minutes before time',
    ])
  })

  it('a child with a phone of their own and no guardian number is addressed as themselves', async () => {
    state.patient = {
      ...PATIENT,
      name: 'Kojo Mensah',
      phone: '0240000009',
      isChild: true,
      guardianName: 'Abena Mensimah',
      guardianPhone: null,
    }

    await booked()

    expect(vi.mocked(sendSMS).mock.calls[0][0][0].phone).toBe('0240000009')
    expect(sentMessages()).toEqual([
      'Dear Kojo Mensah, your appointment has been scheduled for Tue, 3 Nov at 10:30 am. Please arrive 30 minutes before time',
    ])
  })

  it('says so, in a sentence, when the patient has no phone number — and sends nothing', async () => {
    state.patient = { ...PATIENT, phone: null }

    const { status, body } = await booked()

    expect(status).toBe(200)
    expect(body).toMatchObject({ success: true, data: { id: 'appt-1' }, smsSent: false })
    expect(body.smsError).toBe(NO_PHONE)
    expect(sendSMS).not.toHaveBeenCalled()
  })

  it('a child with no guardian number has no phone number either', async () => {
    state.patient = { ...PATIENT, phone: null, isChild: true, guardianPhone: null }

    const { body } = await booked()

    expect(body).toMatchObject({ smsSent: false, smsError: NO_PHONE })
  })

  it('a send that fails is "not sent", and the booking still stands', async () => {
    vi.mocked(sendSMS).mockResolvedValue({ success: false, error: 'Hubtel API error' })

    const { status, body } = await booked()

    expect(status).toBe(200)
    expect(body).toMatchObject({ success: true, data: { id: 'appt-1' }, smsSent: false })
    expect(body.smsError).toBe(FAILED)
    // The reason for the log is not shown to the receptionist.
    expect(JSON.stringify(body)).not.toContain('Hubtel')
  })

  it('a send that throws is "not sent" too — it never fails the booking', async () => {
    vi.mocked(sendSMS).mockRejectedValue(new Error('connection reset'))

    const { status, body } = await booked()

    expect(status).toBe(200)
    expect(body).toMatchObject({ smsSent: false, smsError: FAILED, data: { id: 'appt-1' } })
    expect(JSON.stringify(body)).not.toContain('connection reset')
  })

  it('does not answer before the send has returned', async () => {
    let finish: (value: { success: boolean }) => void = () => undefined
    vi.mocked(sendSMS).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      })
    )

    let answered = false
    const pending = booked().then((r) => {
      answered = true
      return r
    })
    await vi.waitFor(() => expect(sendSMS).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(answered).toBe(false)

    finish({ success: true })
    const { body } = await pending
    expect(body.smsSent).toBe(true)
  })

  // Final review R2-2: "still being sent" is NOT a failure. It used to ride in `smsError`, and the
  // sheet put "The text was not sent:" in front of it: "not sent: still being sent", for a text that
  // then went out. It is its own flag, with no error beside it.
  it('waits 8 seconds for a slow send, then answers that it is still being sent (not as an error)', async () => {
    vi.useFakeTimers()
    vi.mocked(sendSMS).mockReturnValue(new Promise(() => undefined))

    let answered = false
    const pending = booked().then((r) => {
      answered = true
      return r
    })
    await untilSent()
    await vi.advanceTimersByTimeAsync(7_999)
    expect(answered).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    const { status, body } = await pending

    expect(status).toBe(200)
    expect(body).toMatchObject({
      success: true,
      data: { id: 'appt-1' },
      smsSent: false,
      smsPending: true,
    })
    expect(body.smsError).toBeUndefined()
  })

  it('a box that is not ticked sends nothing and says nothing about a text', async () => {
    for (const extra of [{ sendSMS: false }, {}]) {
      const { body } = await booked(extra)
      expect(body.smsSent, JSON.stringify(extra)).toBe(false)
      expect(body.smsError, JSON.stringify(extra)).toBeUndefined()
    }
    expect(sendSMS).not.toHaveBeenCalled()
  })
})

describe('POST /api/appointments — when an on_booking stage applies', () => {
  const STAGE = (messageTemplate: string) => ({
    id: 'stage-1',
    template: { messageTemplate },
  })

  it("sends the stage's text instead of the shipped one, and says it was sent", async () => {
    state.stages = [STAGE('Hello {firstName}, your visit is on {date} at {time}. - {clinicName}')]

    const { body } = await booked()

    expect(sentMessages()).toEqual([
      'Hello Ama, your visit is on Tue, 3 Nov at 10:30 am. - Smile Dental',
    ])
    expect(body.smsSent).toBe(true)
  })

  it('a stage whose text still has a detail nobody fills sends nothing: "not sent"', async () => {
    state.stages = [STAGE('Confirm with {doctor}: {url}')]

    const { status, body } = await booked()

    expect(status).toBe(200)
    expect(sendSMS).not.toHaveBeenCalled()
    expect(body).toMatchObject({ smsSent: false, smsError: FAILED })
  })

  it('several stages: it is sent only when every text went out', async () => {
    state.stages = [STAGE('First {firstName}'), STAGE('Second {firstName}')]
    vi.mocked(sendSMS)
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, error: 'rejected' })

    const { body } = await booked()

    expect(sentMessages()).toEqual(['First Ama', 'Second Ama'])
    expect(body).toMatchObject({ smsSent: false, smsError: FAILED })
  })

  it('a stage whose template is gone falls back to the shipped text', async () => {
    state.stages = [{ id: 'stage-2', template: null }]

    const { body } = await booked()

    expect(sentMessages()).toEqual([SHIPPED])
    expect(body.smsSent).toBe(true)
  })

  // Task 8.9 (P2-25): the stage's text is the shipped reminder, which a stage fills from the free-form
  // set alone; for a child that set says who the reader is and whom the visit is for.
  it("a stage's shipped reminder, for a child, greets the guardian and names the child", async () => {
    state.stages = [STAGE(SMS_TEMPLATE_REGISTRY['appointment:reminder'].defaultText)]
    state.patient = {
      ...PATIENT,
      name: 'Kojo Mensah',
      phone: null,
      isChild: true,
      guardianName: 'Abena Mensimah',
      guardianPhone: '0200000002',
    }

    await booked()

    expect(sentMessages()).toEqual([
      'Hello Abena Mensimah, this is a reminder of your dental appointment for Kojo on Tue, 3 Nov at 10:30 am. Please call us if you need to reschedule.',
    ])
  })

  it('the same stage text, for an adult, reads exactly as before', async () => {
    state.stages = [STAGE(SMS_TEMPLATE_REGISTRY['appointment:reminder'].defaultText)]

    await booked()

    expect(sentMessages()).toEqual([
      'Hello Ama Mensah, this is a reminder of your dental appointment on Tue, 3 Nov at 10:30 am. Please call us if you need to reschedule.',
    ])
  })
})

// ── A booking for a time that has already passed (Task 8.8, P2-04) ──────────────
//
// Only the DAY was checked, so a booking for 9 AM, eight and a half hours earlier, was accepted. A new
// booking may now be at most five minutes in the past (the form seeds "now"). A visit that is already
// here (`checked_in`: the requires-estimate walk-in posts `date: new Date()` from the browser) is
// recorded as it happens and is never time-checked. The clock is fixed so the cases are exact.

describe('POST /api/appointments — a time that has already passed (P2-04)', () => {
  const NOW = new Date('2026-11-12T10:00:00.000Z')
  const minutesFromNow = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)
  const TIME_PAST = {
    error: 'That time has already passed. Choose a time from now on.',
    code: 'APPOINTMENT_TIME_PAST',
  }

  /** Only the clock is faked: the route and the fake database run on ordinary promises. */
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })

  function bookAt(date: Date, status = 'scheduled') {
    return app.request('/api/appointments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        data: {
          patientId: '11111111-1111-4111-8111-111111111111',
          doctorId: '22222222-2222-4222-8222-222222222222',
          date: date.toISOString(),
          status,
          type: 'consultation',
        },
      }),
    })
  }

  it('a scheduled booking 2 hours ago is refused 400 APPOINTMENT_TIME_PAST and inserts nothing', async () => {
    const res = await bookAt(minutesFromNow(-120))

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject(TIME_PAST)
    expect(state.inserts).toHaveLength(0)
  })

  it('a confirmed booking in the past is refused too', async () => {
    const res = await bookAt(minutesFromNow(-120), 'confirmed')

    expect(res.status).toBe(400)
    expect(((await res.json()) as { code: string }).code).toBe('APPOINTMENT_TIME_PAST')
    expect(state.inserts).toHaveLength(0)
  })

  it('a booking 2 minutes ago is accepted', async () => {
    const res = await bookAt(minutesFromNow(-2))

    expect(res.status).toBe(200)
    expect(((await res.json()) as { success: boolean }).success).toBe(true)
    expect(state.inserts).toHaveLength(1)
  })

  it('the grace is five minutes: 4 are accepted, 6 are not', async () => {
    expect((await bookAt(minutesFromNow(-4))).status).toBe(200)
    expect((await bookAt(minutesFromNow(-6))).status).toBe(400)
    expect(state.inserts).toHaveLength(1)
  })

  it('a later time today is accepted', async () => {
    expect((await bookAt(minutesFromNow(90))).status).toBe(200)
  })

  it('a checked_in booking at now is accepted', async () => {
    const res = await bookAt(NOW, 'checked_in')

    expect(res.status).toBe(200)
    expect(state.inserts).toHaveLength(1)
  })

  it('a checked_in booking is never time-checked, even one whose time is long gone', async () => {
    // The walk-in sheet posts the moment it was opened; a sheet left open for an hour still records
    // the person who is standing at the desk.
    const res = await bookAt(minutesFromNow(-60), 'checked_in')

    expect(res.status).toBe(200)
    expect(state.inserts).toHaveLength(1)
  })
})
