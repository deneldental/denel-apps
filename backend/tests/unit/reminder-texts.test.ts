/**
 * Reminder texts with no key fill the whole free-form set (walk problems P1-12 / P1-13 / P1-35).
 *
 * A reminder template is chosen by an admin, not tied to one sender, so SMS_TEMPLATE_REGISTRY
 * promises every such text the same placeholders: {firstName} {patientName} {clinicName} {date}
 * {time}, and the older {appointmentDate} {appointmentTime}. Each sender used to fill its own
 * subset — the on-booking text only {Patientname} {date} {time}, the patient reminder named the
 * clinic by its long name — so the same template read differently depending on who sent it.
 *
 * Here each sender runs for real against a fake database; the 24-hour stage sender, which needs
 * the real appointment-window query, is covered by
 * tests/integration/appointment-type-reminder-sends.test.ts.
 */
import { clinicDayAndTime, SMS_TEMPLATE_REGISTRY } from '@denel/utils'
import { getTableName } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  db: null as unknown,
}))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
  },
  validateBackendEnv: vi.fn(),
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => state.db) }))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))
vi.mock('../../src/lib/branding', () => ({
  getBranding: vi.fn(async () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' })),
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
// The scheduler's other tracks: no quiet hours, no credential checks.
vi.mock('../../src/lib/settings-store', () => ({
  getCrmPolicies: vi.fn(async () => ({
    quietHoursEnabled: false,
    quietHoursStart: '20:00',
    quietHoursEnd: '08:00',
  })),
}))
vi.mock('../../src/lib/credential-expiry', () => ({ runCredentialExpiryCheck: vi.fn() }))

import { handleOnBookingReminders } from '../../src/lib/appointment-reminders-service'
import { logger } from '../../src/lib/logger'
import { runScheduler } from '../../src/lib/scheduler'
import { sendSMS } from '../../src/lib/sms'
import { inServerZone } from './_server-zone'

const PATIENT = {
  id: 'p-1',
  name: 'Ama Mensah',
  phone: '0240000001',
  isChild: false,
  guardianPhone: null,
}

/** Every free-form placeholder, in the spellings stores hold. */
const EVERY_PLACEHOLDER =
  'Hi {Patientname} ({firstName}), {date} at {time} = {appointmentDate} {appointmentTime} - {clinicName}'

function sent(): string[] {
  return vi.mocked(sendSMS).mock.calls.flatMap(([recipients]) => recipients.map((r) => r.message))
}

afterEach(() => {
  vi.clearAllMocks()
  state.db = null
})

describe('the on-booking text', () => {
  const appointmentDate = new Date('2026-11-03T10:30:00Z')
  // One literal for a fixed instant (batch B1, 3-4): the day and time read the same on every
  // machine, and without seconds. The helper is the one every patient text uses.
  const date = 'Tue, 3 Nov'
  const time = '10:30 am'

  async function book(
    text: string,
    patient: Record<string, unknown> = PATIENT,
    appointment: Record<string, unknown> = {}
  ): Promise<string | undefined> {
    const db = {
      query: {
        appointmentTypeReminders: {
          findMany: vi.fn(async () => [{ id: 'stage-9', template: { messageTemplate: text } }]),
        },
        patients: { findFirst: vi.fn(async () => patient) },
      },
    }
    // No type: the default (every-type) on-booking policy applies.
    await handleOnBookingReminders(
      db,
      { patientId: PATIENT.id, date: appointmentDate, type: null, ...appointment },
      'u-1'
    )
    return sent()[0]
  }

  it('writes the day and time the way every patient text does', () => {
    expect(clinicDayAndTime(appointmentDate)).toEqual({ date, time })
  })

  it('fills every placeholder of the free-form set, whatever the spelling', async () => {
    expect(await book(EVERY_PLACEHOLDER)).toBe(
      `Hi Ama Mensah (Ama), ${date} at ${time} = ${date} ${time} - Smile Dental`
    )
  })

  it('sends the shipped reminder with nothing in braces', async () => {
    expect(await book(SMS_TEMPLATE_REGISTRY['appointment:reminder'].defaultText)).toBe(
      `Hello Ama Mensah, this is a reminder of your dental appointment on ${date} at ${time}. Please call us if you need to reschedule.`
    )
  })

  it('writes the clinic day, not the server one, and no seconds', async () => {
    // 00:05 on 3 Nov in Accra is still 2 Nov in a UTC-12 server.
    const text = await inServerZone('Etc/GMT+12', () =>
      book('{date} at {time}', PATIENT, { date: new Date('2026-11-03T00:05:09Z') })
    )
    expect(text).toBe('Tue, 3 Nov at 12:05 am')
  })

  // 3-1: this is the on-booking stage's own copy of the stage check.
  it('sends nothing when the text still has a placeholder in it, and says which stage', async () => {
    expect(await book('Hi {patientName}, confirm: {url}')).toBeUndefined()

    expect(sendSMS).not.toHaveBeenCalled()
    const logged = JSON.stringify(vi.mocked(logger.error).mock.calls)
    expect(logged).toContain('stage-9')
    expect(logged).toContain('{url}')
    expect(logged).not.toContain('Ama')
    expect(logged).not.toContain('0240000001')
  })

  it("texts a child's guardian", async () => {
    const child = { ...PATIENT, phone: null, isChild: true, guardianPhone: '0200000002' }
    await book('Hi {firstName}', child)

    expect(vi.mocked(sendSMS).mock.calls[0][0][0].phone).toBe('0200000002')
  })
})

/**
 * The scheduler's queue read, the patient read, the patient's next appointment (Task 8.9: a reminder's
 * `{date}` / `{time}` are looked up when it is sent) and the claim and status writes; no reminder stages.
 */
function schedulerDb(reminder: Record<string, unknown>, upcoming: Date[] = []) {
  const rows: Record<string, unknown[]> = {
    scheduled_reminders: [reminder],
    patients: [PATIENT],
    appointments: upcoming.map((date) => ({ date })),
  }
  const answer = (data: unknown[]) => {
    const query: Record<string, unknown> = {
      where: () => query,
      limit: () => query,
      orderBy: () => query,
      // biome-ignore lint/suspicious/noThenProperty: a fake Drizzle query — awaitable as well as chainable.
      then: (res: (v: unknown[]) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve(data).then(res, rej),
    }
    return query
  }
  return {
    select: () => ({ from: (table: unknown) => answer(rows[getTableName(table as never)] ?? []) }),
    // The claim reads its row back (`.returning()`): a row means this tick won it.
    update: () => ({
      set: () => ({
        where: () =>
          Object.assign(Promise.resolve(undefined), { returning: async () => [{ id: 'r-1' }] }),
      }),
    }),
    query: { appointmentTypeReminders: { findMany: async () => [] } },
  }
}

describe("the scheduler's queued texts", () => {
  it('a patient reminder fills every placeholder and names the clinic by its Short name', async () => {
    // A fixed instant in the past: the reminder is due. Its {date} and {time} are the patient's next
    // appointment (Task 8.9: the send time was what they used to be), a fixed instant too, so the day
    // and time are one literal on every machine (3-4).
    const scheduledAt = new Date('2026-10-01T10:30:00Z')
    const appointmentAt = new Date('2099-11-03T10:30:00Z')
    state.db = schedulerDb(
      {
        id: 'r-1',
        type: 'patient_specific',
        triggerType: 'on_date',
        scheduledAt,
        lastRunAt: null,
        requiresConfirmation: false,
        confirmedAt: null,
        patientId: PATIENT.id,
        messageTemplate: EVERY_PLACEHOLDER,
      },
      [appointmentAt]
    )

    await runScheduler()

    expect(clinicDayAndTime(scheduledAt)).toEqual({ date: 'Thu, 1 Oct', time: '10:30 am' })
    expect(clinicDayAndTime(appointmentAt)).toEqual({ date: 'Tue, 3 Nov', time: '10:30 am' })
    expect(sent()).toEqual([
      'Hi Ama Mensah (Ama), Tue, 3 Nov at 10:30 am = Tue, 3 Nov 10:30 am - Smile Dental',
    ])
  })

  it('a birthday reminder fills every placeholder too', async () => {
    state.db = schedulerDb({
      id: 'r-2',
      type: 'birthday',
      triggerType: 'on_date',
      scheduledAt: new Date(Date.now() - 60_000),
      lastRunAt: null,
      requiresConfirmation: false,
      confirmedAt: null,
      patientId: null,
      messageTemplate: 'Happy birthday {firstName}! From all of us at {ClinicName}. {patientName}',
    })

    await runScheduler()

    expect(sent()).toEqual(['Happy birthday Ama! From all of us at Smile Dental. Ama Mensah'])
  })
})
