/**
 * The message of a recare plan and of a scheduled reminder is checked when it is saved (batch B2, 3-8).
 *
 * Both were stored as sent and sent later with the free-form set only, so `Hi {name}` reached the
 * patient with `{name}` in it (and `{{name}}` with the braces doubled). Now POST and PATCH refuse a
 * text the scheduler cannot fill, a template it cannot fill, and a text over 1000 characters (the
 * templates route's limit, checked first), each with a sentence a person can read. A PATCH looks
 * only at what it changes: switching a plan off or renaming a reminder is never refused over a text
 * that was saved before.
 */

import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  /** reminder_templates rows by id. */
  templates: new Map<string, { id: string; name: string; messageTemplate: string }>(),
  /** The stored recare plan / scheduled reminder a PATCH finds. */
  existing: null as Record<string, unknown> | null,
  inserted: [] as Array<Record<string, unknown>>,
  updated: [] as Array<Record<string, unknown>>,
  /** The patient a scheduled reminder is for (Task 8.9), or null for none. */
  patient: null as { id: string; name: string } | null,
  /** The patient's pre-arrival appointments, soonest first (all of them: the read keeps the ones after the moment it asks for). */
  upcoming: [] as Array<{ date: Date }>,
  /** The moment each appointments read asked for visits AFTER (the reference of `nextAppointmentOf`), in order. */
  asked: [] as Date[],
  /** Every table the route read, in order. */
  reads: [] as string[],
}))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
  },
  validateBackendEnv: vi.fn(),
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(), recordDiffAudit: vi.fn() }))
vi.mock('../../src/lib/activity-completions-service', () => ({ recordCompletion: vi.fn() }))
vi.mock('../../src/lib/route-access', () => ({ denyUnless: vi.fn(async () => null) }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => {
    const rows = (table: unknown, condition: unknown) => {
      const name = getTableName(table as never)
      state.reads.push(name)
      if (name === 'patients') return state.patient ? [state.patient] : []
      if (name === 'appointments') {
        // `nextAppointmentOf`'s own condition is `date > $2`: only the visits after the moment asked for.
        const after = new Date(String(new PgDialect().sqlToQuery(condition as never).params[1]))
        state.asked.push(after)
        return state.upcoming.filter((visit) => visit.date.getTime() > after.getTime())
      }
      if (name === 'reminder_templates') {
        // The one id the route asked for: the first parameter of its WHERE.
        const [id] = new PgDialect().sqlToQuery(condition as never).params
        const found = state.templates.get(String(id))
        return found ? [found] : []
      }
      return state.existing ? [state.existing] : []
    }
    return {
      select: () => ({
        from: (table: unknown) => ({
          // `where` is awaited as it is (recare) or followed by `.limit()` (the rest).
          where: (condition: unknown) =>
            Object.assign([...rows(table, condition)], {
              limit: async () => rows(table, condition),
              // The next-appointment read: `.orderBy(…).limit(1)`.
              orderBy: () => ({ limit: async () => rows(table, condition) }),
            }),
        }),
      }),
      insert: () => ({
        values: (row: Record<string, unknown>) => {
          state.inserted.push(row)
          return { returning: async () => [{ id: 'new-1', scopeType: 'patient', ...row }] }
        },
      }),
      update: () => ({
        set: (row: Record<string, unknown>) => ({
          where: () => ({
            returning: async () => {
              state.updated.push(row)
              return [{ ...state.existing, ...row }]
            },
          }),
        }),
      }),
    }
  }),
}))

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { recareApp } from '../../src/routes/recare'
import { scheduledRemindersApp } from '../../src/routes/scheduled-reminders'

const app = new Hono<HonoEnv>()
app.route('/api/recare', recareApp)
app.route('/api/scheduled-reminders', scheduledRemindersApp)

const USER = { id: 'u-1', email: 'u@x.test', name: 'U', role: null, roleId: 'admin' }
const CAN_USE =
  'The details it can use are {firstName}, {patientName}, {clinicName}, {date}, {time}, {recipientName}, {recipientFirstName} and {forPatient}.'
const TEMPLATE_OK = '22222222-2222-4222-8222-222222222222'
const TEMPLATE_LINK = '33333333-3333-4333-8333-333333333333'
const TEMPLATE_MISSING = '44444444-4444-4444-8444-444444444444'

async function call(method: string, path: string, body: unknown) {
  const res = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

const RECARE = {
  patientId: '11111111-1111-4111-8111-111111111111',
  scopeType: 'patient',
  durationValue: 6,
  durationUnit: 'months',
  recurrence: 'one_time',
}
const REMINDER = {
  name: 'Check-up nudge',
  type: 'patient_specific',
  triggerType: 'on_date',
  scheduledAt: '2099-01-01T09:00:00.000Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  state.templates = new Map([
    [
      TEMPLATE_OK,
      {
        id: TEMPLATE_OK,
        name: 'Appointment — Reminder',
        messageTemplate: 'Hi {firstName}, {date}',
      },
    ],
    [
      TEMPLATE_LINK,
      {
        id: TEMPLATE_LINK,
        name: 'Appointment — Confirmation link',
        messageTemplate: 'Hi {patientName}, with {doctor}. Confirm or cancel: {url}',
      },
    ],
  ])
  state.existing = null
  state.inserted = []
  state.updated = []
  state.patient = null
  state.upcoming = []
  state.asked = []
  state.reads = []
  vi.mocked(getCurrentUser).mockResolvedValue(USER as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})

describe('POST /api/recare — the message', () => {
  it('refuses a detail the scheduler cannot fill, with a sentence, and stores nothing', async () => {
    const { status, body } = await call('POST', '/api/recare', {
      ...RECARE,
      customMessage: 'Hi {name}, it is time for your check-up at {clinicName}',
    })

    expect(status).toBe(400)
    expect(body.error).toBe(`{name} is not a detail this text can use. ${CAN_USE}`)
    expect(state.inserted).toEqual([])
  })

  it('refuses {{name}} as typed', async () => {
    const { status, body } = await call('POST', '/api/recare', {
      ...RECARE,
      customMessage: 'Hi {{name}}',
    })

    expect(status).toBe(400)
    expect(body.error).toBe(`{{name}} is not a detail this text can use. ${CAN_USE}`)
  })

  it('stores a clean text exactly as written', async () => {
    const { status } = await call('POST', '/api/recare', {
      ...RECARE,
      customMessage: 'Hi {firstName}, it is time for your check-up at {clinicName}.',
    })

    expect(status).toBe(201)
    expect(state.inserted[0].customMessage).toBe(
      'Hi {firstName}, it is time for your check-up at {clinicName}.'
    )
  })

  it('no message, or none that is text, is the default reminder', async () => {
    expect((await call('POST', '/api/recare', RECARE)).status).toBe(201)
    expect(state.inserted[0].customMessage).toBeNull()

    const bad = await call('POST', '/api/recare', { ...RECARE, customMessage: 42 })
    expect(bad.status).toBe(400)
  })

  it('refuses more than 1000 characters before reading them', async () => {
    const { status, body } = await call('POST', '/api/recare', {
      ...RECARE,
      customMessage: `${'x'.repeat(1001)} {unknown}`,
    })

    expect(status).toBe(400)
    expect(body.error).toBe('The message is too long: at most 1000 characters.')
    expect(state.inserted).toEqual([])
  })

  it('refuses a template a reminder cannot fill, and names why', async () => {
    const { status, body } = await call('POST', '/api/recare', {
      ...RECARE,
      templateId: TEMPLATE_LINK,
    })

    expect(status).toBe(400)
    expect(body.error).toBe(
      'The template "Appointment — Confirmation link" needs {doctor} and {url}, which a reminder cannot fill. Choose another template.'
    )
    expect(state.inserted).toEqual([])
  })

  it('accepts a template a reminder can fill, and says so for one that does not exist', async () => {
    expect((await call('POST', '/api/recare', { ...RECARE, templateId: TEMPLATE_OK })).status).toBe(
      201
    )
    expect(state.inserted[0].templateId).toBe(TEMPLATE_OK)

    state.inserted = []
    const missing = await call('POST', '/api/recare', { ...RECARE, templateId: TEMPLATE_MISSING })
    expect(missing.status).toBe(400)
    expect(missing.body.error).toBe('That template does not exist. Choose another template.')
    expect(state.inserted).toEqual([])
  })
})

describe('PATCH /api/recare/:id — the message', () => {
  beforeEach(() => {
    state.existing = {
      id: 'plan-1',
      scopeType: 'patient',
      status: 'pending',
      customMessage: 'Old {name} text',
      templateId: TEMPLATE_LINK,
      durationValue: 6,
      durationUnit: 'months',
      recurrence: 'one_time',
    }
  })

  it('refuses a new text with a detail it cannot fill, and changes nothing', async () => {
    const { status, body } = await call('PATCH', '/api/recare/plan-1', {
      customMessage: 'Hi {patient}',
    })

    expect(status).toBe(400)
    expect(body.error).toBe(`{patient} is not a detail this text can use. ${CAN_USE}`)
    expect(state.updated).toEqual([])
  })

  it('refuses a new template a reminder cannot fill', async () => {
    state.existing = { ...state.existing, templateId: TEMPLATE_OK }

    const { status, body } = await call('PATCH', '/api/recare/plan-1', {
      templateId: TEMPLATE_LINK,
    })

    expect(status).toBe(400)
    expect(String(body.error)).toContain('needs {doctor} and {url}')
    expect(state.updated).toEqual([])
  })

  it('refuses more than 1000 characters', async () => {
    const { status, body } = await call('PATCH', '/api/recare/plan-1', {
      customMessage: 'y'.repeat(1001),
    })

    expect(status).toBe(400)
    expect(body.error).toBe('The message is too long: at most 1000 characters.')
  })

  it('looks only at what it changes: switching the plan off is never refused over an old text', async () => {
    const { status } = await call('PATCH', '/api/recare/plan-1', { isActive: false })

    expect(status).toBe(200)
    expect(state.updated[0]).toMatchObject({ isActive: false })
  })

  it('a stored text or template sent back as it is is not refused', async () => {
    const { status } = await call('PATCH', '/api/recare/plan-1', {
      customMessage: 'Old {name} text',
      templateId: TEMPLATE_LINK,
      notes: 'called twice',
    })

    expect(status).toBe(200)
  })

  it('clearing the message or the template is allowed', async () => {
    const { status } = await call('PATCH', '/api/recare/plan-1', {
      customMessage: null,
      templateId: null,
    })

    expect(status).toBe(200)
    expect(state.updated[0]).toMatchObject({ customMessage: null, templateId: null })
  })

  it('a clean new text is saved', async () => {
    const { status } = await call('PATCH', '/api/recare/plan-1', {
      customMessage: 'Hi {firstName}, time for a check-up.',
    })

    expect(status).toBe(200)
    expect(state.updated[0].customMessage).toBe('Hi {firstName}, time for a check-up.')
  })
})

describe('POST /api/scheduled-reminders — the message', () => {
  it('refuses a detail the scheduler cannot fill, and stores nothing', async () => {
    const { status, body } = await call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      messageTemplate: 'Hi {name}, it is time for your check-up at {clinicName}',
    })

    expect(status).toBe(400)
    expect(body.error).toBe(`{name} is not a detail this text can use. ${CAN_USE}`)
    expect(state.inserted).toEqual([])
  })

  it('refuses {{name}} as typed', async () => {
    const { status, body } = await call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      messageTemplate: 'Hi {{name}}',
    })

    expect(status).toBe(400)
    expect(body.error).toBe(`{{name}} is not a detail this text can use. ${CAN_USE}`)
  })

  it('refuses more than 1000 characters before reading them', async () => {
    const { status, body } = await call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      messageTemplate: `${'z'.repeat(1001)} {unknown}`,
    })

    expect(status).toBe(400)
    expect(body.error).toBe('The message is too long: at most 1000 characters.')
  })

  it('stores a clean text as written', async () => {
    const { status } = await call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      messageTemplate: 'Hi {firstName}, see you {date} at {time}.',
    })

    expect(status).toBe(200)
    expect(state.inserted[0].messageTemplate).toBe('Hi {firstName}, see you {date} at {time}.')
  })

  it('refuses a template a reminder cannot fill, and one that does not exist', async () => {
    const link = await call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      messageTemplate: 'Hi {firstName}',
      templateId: TEMPLATE_LINK,
    })
    expect(link.status).toBe(400)
    expect(String(link.body.error)).toContain('needs {doctor} and {url}')

    const missing = await call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      messageTemplate: 'Hi {firstName}',
      templateId: TEMPLATE_MISSING,
    })
    expect(missing.status).toBe(400)
    expect(missing.body.error).toBe('That template does not exist. Choose another template.')
    expect(state.inserted).toEqual([])
  })

  it('accepts a template a reminder can fill', async () => {
    const { status } = await call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      messageTemplate: 'Hi {firstName}',
      templateId: TEMPLATE_OK,
    })

    expect(status).toBe(200)
    expect(state.inserted[0].templateId).toBe(TEMPLATE_OK)
  })
})

describe('PATCH /api/scheduled-reminders/:id — the message', () => {
  beforeEach(() => {
    state.existing = {
      id: 'rem-1',
      name: 'Check-up nudge',
      messageTemplate: 'Old {name} text',
      templateId: null,
      isActive: true,
    }
  })

  it('refuses a new text with a detail it cannot fill, and changes nothing', async () => {
    const { status, body } = await call('PATCH', '/api/scheduled-reminders/rem-1', {
      messageTemplate: 'Hi {patient}',
    })

    expect(status).toBe(400)
    expect(body.error).toBe(`{patient} is not a detail this text can use. ${CAN_USE}`)
    expect(state.updated).toEqual([])
  })

  it('refuses a new template a reminder cannot fill', async () => {
    const { status, body } = await call('PATCH', '/api/scheduled-reminders/rem-1', {
      templateId: TEMPLATE_LINK,
    })

    expect(status).toBe(400)
    expect(String(body.error)).toContain('needs {doctor} and {url}')
  })

  it('refuses more than 1000 characters', async () => {
    const { status } = await call('PATCH', '/api/scheduled-reminders/rem-1', {
      messageTemplate: 'q'.repeat(1001),
    })

    expect(status).toBe(400)
  })

  it('looks only at what it changes: renaming or switching off is never refused', async () => {
    const { status } = await call('PATCH', '/api/scheduled-reminders/rem-1', {
      name: 'Renamed',
      isActive: false,
    })

    expect(status).toBe(200)
  })

  it('the text sent back as it is, while editing something else, is not refused', async () => {
    const { status } = await call('PATCH', '/api/scheduled-reminders/rem-1', {
      name: 'Renamed',
      messageTemplate: 'Old {name} text',
    })

    expect(status).toBe(200)
  })

  it('a clean new text is saved', async () => {
    const { status } = await call('PATCH', '/api/scheduled-reminders/rem-1', {
      messageTemplate: 'Hi {firstName}!',
    })

    expect(status).toBe(200)
    expect(state.updated[0].messageTemplate).toBe('Hi {firstName}!')
  })
})

// Task 8.9 (P2-37): a reminder whose text names a date or a time is filled with the patient's NEXT
// appointment when it is sent, so it cannot be scheduled for a patient who has none. The scheduler
// would have failed it at its time; the form says so now, with a sentence, and nothing is stored.
describe('POST /api/scheduled-reminders — a text that names an appointment (Task 8.9)', () => {
  const PATIENT_ID = '11111111-1111-4111-8111-111111111111'
  const NO_APPOINTMENT =
    'Ama Mensah has no upcoming appointment, so a reminder that mentions one cannot be scheduled. Book the visit first, or choose another text.'

  beforeEach(() => {
    state.patient = { id: PATIENT_ID, name: 'Ama Mensah' }
  })

  it('a date/time text for a patient with no upcoming appointment → 400 with the sentence', async () => {
    const { status, body } = await call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      patientId: PATIENT_ID,
      messageTemplate: 'Hi {firstName}, see you {date} at {time}.',
    })

    expect(status).toBe(400)
    expect(body.error).toBe(NO_APPOINTMENT)
    expect(state.inserted).toEqual([])
  })

  it('…the older names count too, whatever their capitals', async () => {
    for (const messageTemplate of ['On {appointmentDate}', 'At {AppointmentTime}', '{DATE}']) {
      const { status, body } = await call('POST', '/api/scheduled-reminders', {
        ...REMINDER,
        patientId: PATIENT_ID,
        messageTemplate,
      })
      expect(status, messageTemplate).toBe(400)
      expect(body.error, messageTemplate).toBe(NO_APPOINTMENT)
    }
  })

  it('…also when only the chosen template names a date', async () => {
    const { status, body } = await call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      patientId: PATIENT_ID,
      templateId: TEMPLATE_OK,
      messageTemplate: 'Hello {firstName}',
    })

    expect(status).toBe(400)
    expect(body.error).toBe(NO_APPOINTMENT)
  })

  it('…with one → accepted', async () => {
    state.upcoming = [{ date: new Date('2099-11-03T10:30:00Z') }]

    const { status } = await call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      patientId: PATIENT_ID,
      messageTemplate: 'Hi {firstName}, see you {date} at {time}.',
    })

    expect(status).toBe(200)
    expect(state.inserted).toHaveLength(1)
    expect(state.inserted[0].patientId).toBe(PATIENT_ID)
  })

  it('a text that names no date or time needs no appointment, and none is looked for', async () => {
    const { status } = await call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      patientId: PATIENT_ID,
      messageTemplate: 'Happy birthday {firstName}, from {clinicName}!',
    })

    expect(status).toBe(200)
    expect(state.reads).not.toContain('appointments')
  })

  it('no patient → no check', async () => {
    const { status } = await call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      messageTemplate: 'Hi {firstName}, see you {date} at {time}.',
    })

    expect(status).toBe(200)
    expect(state.inserted).toHaveLength(1)
    expect(state.reads).not.toContain('appointments')
    expect(state.reads).not.toContain('patients')
  })

  it('a patient id that is not one is left to the insert, as before (no extra read, no new answer)', async () => {
    const { status } = await call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      patientId: 'not-a-uuid',
      messageTemplate: 'see you {date}',
    })

    expect(status).toBe(200)
    expect(state.reads).not.toContain('patients')
  })

  it('a patient who is not there is not an appointment problem either (the insert says so)', async () => {
    state.patient = null

    const { status } = await call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      patientId: PATIENT_ID,
      messageTemplate: 'see you {date}',
    })

    expect(status).toBe(200)
  })

  it('a text the scheduler cannot fill is still refused first, with its own sentence', async () => {
    const { status, body } = await call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      patientId: PATIENT_ID,
      messageTemplate: 'Hi {name}, see you {date}',
    })

    expect(status).toBe(400)
    expect(body.error).toBe(`{name} is not a detail this text can use. ${CAN_USE}`)
  })
})

// Task 8.9, fix round 1 (review Minor 1): the scheduler fills {date} / {time} from the first visit AFTER
// THE MOMENT IT SENDS, so the check asks from the chosen send time (never earlier than now). A reminder set
// for a time after the patient's only visit used to pass here and then fail once, at its time.
describe('POST /api/scheduled-reminders — the next appointment is looked up from the chosen send time', () => {
  const PATIENT_ID = '11111111-1111-4111-8111-111111111111'
  const NO_APPOINTMENT =
    'Ama Mensah has no upcoming appointment, so a reminder that mentions one cannot be scheduled. Book the visit first, or choose another text.'
  const NOW = new Date('2026-11-10T12:00:00Z')
  const send = (extra: Record<string, unknown>) =>
    call('POST', '/api/scheduled-reminders', {
      ...REMINDER,
      patientId: PATIENT_ID,
      messageTemplate: 'Hi {firstName}, see you {date} at {time}.',
      ...extra,
    })
  /** The moments the visits were asked for after, each once. */
  const askedAfter = () => [...new Set(state.asked.map((d) => d.toISOString()))]

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    state.patient = { id: PATIENT_ID, name: 'Ama Mensah' }
  })
  afterEach(() => vi.useRealTimers())

  it('a patient whose only visit is before the chosen send time is refused', async () => {
    state.upcoming = [{ date: new Date('2026-11-12T09:00:00Z') }]

    const { status, body } = await send({ scheduledAt: '2026-11-20T09:00:00.000Z' })

    expect(status).toBe(400)
    expect(body.error).toBe(NO_APPOINTMENT)
    expect(state.inserted).toEqual([])
    expect(askedAfter()).toEqual(['2026-11-20T09:00:00.000Z'])
  })

  it('a patient with a visit after the chosen send time is accepted', async () => {
    // Two visits: the reminder goes out on the 20th, so it will name the 25th, not the 12th.
    state.upcoming = [
      { date: new Date('2026-11-12T09:00:00Z') },
      { date: new Date('2026-11-25T09:00:00Z') },
    ]

    const { status } = await send({ scheduledAt: '2026-11-20T09:00:00.000Z' })

    expect(status).toBe(200)
    expect(state.inserted).toHaveLength(1)
    expect(askedAfter()).toEqual(['2026-11-20T09:00:00.000Z'])
  })

  it('no send time = looked up from now, as before', async () => {
    state.upcoming = [{ date: new Date('2026-11-12T09:00:00Z') }]

    const accepted = await send({ scheduledAt: undefined })

    expect(accepted.status).toBe(200)
    expect(askedAfter()).toEqual([NOW.toISOString()])

    // And a visit that has already gone is not "upcoming": with only that, it is refused.
    state.inserted = []
    state.asked = []
    state.upcoming = [{ date: new Date('2026-11-01T09:00:00Z') }]
    const refused = await send({ scheduledAt: undefined })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toBe(NO_APPOINTMENT)
    expect(state.inserted).toEqual([])
  })

  it('a send time that has already gone is looked up from now, never earlier', async () => {
    // A visit between that time and now has gone too: it cannot be named.
    state.upcoming = [{ date: new Date('2026-11-05T09:00:00Z') }]

    const { status, body } = await send({ scheduledAt: '2026-11-01T09:00:00.000Z' })

    expect(status).toBe(400)
    expect(body.error).toBe(NO_APPOINTMENT)
    expect(askedAfter()).toEqual([NOW.toISOString()])
  })

  it('a send time that cannot be read is looked up from now', async () => {
    state.upcoming = [{ date: new Date('2026-11-12T09:00:00Z') }]

    const { status } = await send({ scheduledAt: 'soon' })

    expect(status).toBe(200)
    expect(askedAfter()).toEqual([NOW.toISOString()])
  })
})

// Task 8.9, fix round 1 (review Minor 2): an EDIT that moves a reminder into a state the scheduler would
// fail is refused with the same sentence as a new one. Only a request that changes the text, the
// template, the patient or the time is asked; the stored row's value stands for whatever it leaves alone.
describe('PATCH /api/scheduled-reminders/:id — a text that names an appointment', () => {
  const PATIENT_ID = '11111111-1111-4111-8111-111111111111'
  const OTHER_ID = '55555555-5555-4555-8555-555555555555'
  const NO_APPOINTMENT =
    'Ama Mensah has no upcoming appointment, so a reminder that mentions one cannot be scheduled. Book the visit first, or choose another text.'
  const NOW = new Date('2026-11-10T12:00:00Z')
  const DATE_TEXT = 'Hi {firstName}, see you {date} at {time}.'
  const stored = (over: Record<string, unknown> = {}) => ({
    id: 'rem-1',
    name: 'Check-up nudge',
    messageTemplate: DATE_TEXT,
    templateId: null,
    patientId: PATIENT_ID,
    scheduledAt: new Date('2026-11-11T09:00:00Z'),
    isActive: true,
    status: 'pending',
    ...over,
  })
  const patch = (body: Record<string, unknown>) =>
    call('PATCH', '/api/scheduled-reminders/rem-1', body)
  const askedAfter = () => [...new Set(state.asked.map((d) => d.toISOString()))]

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    state.patient = { id: PATIENT_ID, name: 'Ama Mensah' }
    state.existing = stored()
  })
  afterEach(() => vi.useRealTimers())

  it('PATCH: a text that names a date, for a patient with no upcoming appointment, is refused', async () => {
    state.existing = stored({ messageTemplate: 'Hello {firstName}' })

    const { status, body } = await patch({ messageTemplate: DATE_TEXT })

    expect(status).toBe(400)
    expect(body.error).toBe(NO_APPOINTMENT)
    expect(state.updated).toEqual([])
  })

  it("PATCH: moving the time past the patient's only visit is refused", async () => {
    state.upcoming = [{ date: new Date('2026-11-15T09:00:00Z') }]

    const { status, body } = await patch({ scheduledAt: '2026-11-20T09:00:00.000Z' })

    expect(status).toBe(400)
    expect(body.error).toBe(NO_APPOINTMENT)
    expect(state.updated).toEqual([])
    expect(askedAfter()).toEqual(['2026-11-20T09:00:00.000Z'])
  })

  it('PATCH: a rename or an off switch is not refused over a stored state', async () => {
    // The stored reminder is already in the state the check refuses: a date text, a patient with no visit.
    for (const change of [
      { name: 'Renamed' },
      { isActive: false },
      { status: 'cancelled' },
      // …and what is sent back as it is is no change: the text, and the time to the millisecond.
      { name: 'Renamed', messageTemplate: DATE_TEXT },
      { name: 'Renamed', scheduledAt: '2026-11-11T09:00:00.000Z' },
    ]) {
      state.updated = []
      const { status } = await patch(change)
      expect(status, JSON.stringify(change)).toBe(200)
      expect(state.updated, JSON.stringify(change)).toHaveLength(1)
    }
    expect(state.reads).not.toContain('appointments')
  })

  it('PATCH: the same change for a patient who has a visit is accepted', async () => {
    state.upcoming = [{ date: new Date('2026-11-25T09:00:00Z') }]
    state.existing = stored({ messageTemplate: 'Hello {firstName}' })

    const text = await patch({ messageTemplate: DATE_TEXT })
    expect(text.status).toBe(200)
    expect(state.updated[0].messageTemplate).toBe(DATE_TEXT)

    state.updated = []
    state.existing = stored()
    const moved = await patch({ scheduledAt: '2026-11-20T09:00:00.000Z' })
    expect(moved.status).toBe(200)
    expect(state.updated).toHaveLength(1)
  })

  it('PATCH: choosing a template that names a date, for a patient with no visit, is refused', async () => {
    state.existing = stored({ messageTemplate: 'Hello {firstName}' })

    const { status, body } = await patch({ templateId: TEMPLATE_OK })

    expect(status).toBe(400)
    expect(body.error).toBe(NO_APPOINTMENT)
  })

  it('PATCH: a text edited away from the date is accepted, though the stored template still names one', async () => {
    // The scheduler sends the text, not the template: the link is only the name the row shows.
    state.existing = stored({ templateId: TEMPLATE_OK })

    const { status } = await patch({ messageTemplate: 'Hello {firstName}' })

    expect(status).toBe(200)
    expect(state.reads).not.toContain('appointments')
  })

  it('PATCH: moving the reminder to another patient asks about that patient', async () => {
    state.patient = { id: OTHER_ID, name: 'Kojo Boateng' }

    const { status, body } = await patch({ patientId: OTHER_ID })

    expect(status).toBe(400)
    expect(body.error).toBe(
      'Kojo Boateng has no upcoming appointment, so a reminder that mentions one cannot be scheduled. Book the visit first, or choose another text.'
    )
  })

  it('PATCH: clearing the time looks the visit up from now', async () => {
    state.upcoming = [{ date: new Date('2026-11-12T09:00:00Z') }]

    const { status } = await patch({ scheduledAt: null })

    expect(status).toBe(200)
    expect(askedAfter()).toEqual([NOW.toISOString()])
  })

  it('PATCH: a reminder with no patient has nothing to look up', async () => {
    state.existing = stored({ patientId: null, messageTemplate: 'Hello {firstName}' })

    const { status } = await patch({ messageTemplate: DATE_TEXT })

    expect(status).toBe(200)
    expect(state.reads).not.toContain('patients')
    expect(state.reads).not.toContain('appointments')
  })
})
