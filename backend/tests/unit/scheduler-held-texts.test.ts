/**
 * The scheduler's senders hold back a text that still has a placeholder in it, and reach a child
 * through the guardian (batch B1: 3-1, 3-5, 3-6).
 *
 * 3-1 — the walk database's 24-hour stage sent the confirmation-link text ("… with {doctor}. Confirm
 * or cancel: {url}") to real phones, because a stage fills only the free-form set and nothing
 * stopped a text with braces left in it. Each sender now checks BEFORE it sends: the stage is
 * skipped, the error names the placeholders (never the patient), no `appointment_type_reminder_sends`
 * row is written — so the stage sends once its text is fixed — and a queued reminder is left as it is.
 *
 * 3-5 — a child has no phone of their own (the Edit sheet clears it); the reminders read only
 * `patients.phone`, so a child's guardian never got one.
 *
 * 3-6 — the birthday text is marketing: a patient who opted out (`doNotContact`) is not texted.
 *
 * The scheduler runs for real against a fake database that answers by table. The 24-hour window
 * query itself, and the sends-table dedupe, are covered against a real Postgres by
 * tests/integration/appointment-type-reminder-sends.test.ts.
 */
import { SMS_TEMPLATE_REGISTRY } from '@denel/utils'
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ db: null as unknown }))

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
vi.mock('../../src/lib/settings-store', () => ({
  getCrmPolicies: vi.fn(async () => ({
    quietHoursEnabled: false,
    quietHoursStart: '20:00',
    quietHoursEnd: '08:00',
  })),
}))
vi.mock('../../src/lib/credential-expiry', () => ({ runCredentialExpiryCheck: vi.fn() }))

import { PRE_ARRIVAL_APPOINTMENT_STATUSES } from '../../src/lib/appointment-status'
import { logger } from '../../src/lib/logger'
import {
  handleOnDate,
  processAppointmentTypeReminders,
  runScheduler,
} from '../../src/lib/scheduler'
import { sendSMS } from '../../src/lib/sms'

interface Recorded {
  /** Every select: its table, its select list and the condition of each `where(…)` it was given. */
  selects: Array<{ table: string; fields: unknown; wheres: unknown[] }>
  updates: Array<{ table: string; values: unknown; where: unknown }>
  inserts: Array<{ table: string; rows: unknown[] }>
  /**
   * Everything asked of the database or the sender, in order: `update:<the keys it sets>`,
   * `insert:<table>`, `send` (the sender's mock writes it when a test installs `recordSends`).
   */
  steps: string[]
}

/**
 * A database that answers `select … from <table>` with the next answer queued for that table (the
 * last one repeats), however the query goes on, and records every select list, update and insert.
 *
 * An update is awaitable AND has `.returning()`: that is the claim's read-back (Task 8.9). `claims`
 * is what each `.returning()` answers, in order (the last one repeats): a row = this tick won the
 * claim, none = another tick already had it. The default is a won claim.
 */
function fakeDb(
  answers: Record<string, unknown[][]>,
  policies: unknown[] = [],
  claims: unknown[][] = [[{ id: 'r-1' }]]
): { db: unknown; rec: Recorded } {
  const rec: Recorded = { selects: [], updates: [], inserts: [], steps: [] }
  const answer = (data: unknown[], wheres: unknown[]) => {
    const query: Record<string, unknown> = {
      where: (condition: unknown) => {
        wheres.push(condition)
        return query
      },
      limit: () => query,
      orderBy: () => query,
      innerJoin: () => query,
      // biome-ignore lint/suspicious/noThenProperty: a fake Drizzle query — awaitable as well as chainable.
      then: (res: (v: unknown[]) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve(data).then(res, rej),
    }
    return query
  }
  const db = {
    select: (fields?: unknown) => ({
      from: (table: unknown) => {
        const name = getTableName(table as never)
        const entry = { table: name, fields, wheres: [] as unknown[] }
        rec.selects.push(entry)
        const queue = answers[name] ?? [[]]
        return answer(queue.length > 1 ? (queue.shift() as unknown[]) : queue[0], entry.wheres)
      },
    }),
    update: (table: unknown) => ({
      set: (values: unknown) => ({
        where: (where: unknown) => {
          rec.updates.push({ table: getTableName(table as never), values, where })
          rec.steps.push(
            `update:${Object.keys(values as object)
              .sort()
              .join(',')}`
          )
          const done = Promise.resolve(undefined)
          return Object.assign(done, {
            returning: async () => (claims.length > 1 ? (claims.shift() as unknown[]) : claims[0]),
          })
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: (rows: unknown) => {
        const entry = {
          table: getTableName(table as never),
          rows: Array.isArray(rows) ? rows : [rows],
        }
        rec.inserts.push(entry)
        rec.steps.push(`insert:${entry.table}`)
        const done = Promise.resolve(undefined)
        return Object.assign(done, { onConflictDoNothing: () => done })
      },
    }),
    query: { appointmentTypeReminders: { findMany: async () => policies } },
  }
  return { db, rec }
}

function sent(): Array<{ phone: string; message: string; patientId?: string }> {
  return vi.mocked(sendSMS).mock.calls.flatMap(([recipients]) => recipients)
}

afterEach(() => {
  vi.clearAllMocks()
  state.db = null
})

const CONFIRM_LINK = SMS_TEMPLATE_REGISTRY['appointment:confirm_link'].defaultText
const REMINDER = SMS_TEMPLATE_REGISTRY['appointment:reminder'].defaultText

/** What the 24-hour stage's window query returns (the select list below must name these keys). */
const ADULT_ROW = {
  appointmentId: 'a-1',
  appointmentDate: new Date('2026-11-03T10:30:00Z'),
  patientId: 'p-1',
  patientName: 'Ama Mensah',
  patientPhone: '0240000001',
  patientIsChild: false,
  patientGuardianName: null,
  patientGuardianPhone: null,
}
const CHILD_ROW = {
  ...ADULT_ROW,
  appointmentId: 'a-2',
  patientId: 'p-2',
  patientName: 'Kofi Mensah',
  patientPhone: null,
  patientIsChild: true,
  patientGuardianName: 'Abena Mensimah',
  patientGuardianPhone: '0200000002',
}

function stage(messageTemplate: string) {
  return [
    {
      id: 'stage-1',
      triggerType: 'before_appointment',
      offsetHours: 24,
      appointmentTypeId: null,
      isActive: true,
      template: { messageTemplate },
    },
  ]
}

describe('the 24-hour stage holds back a text with a placeholder left in it (3-1)', () => {
  it('the confirmation-link text: nothing is sent, nothing is recorded as sent, and the log says why', async () => {
    const { db, rec } = fakeDb({ appointments: [[ADULT_ROW]] }, stage(CONFIRM_LINK))

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    expect(sendSMS).not.toHaveBeenCalled()
    expect(rec.inserts.filter((i) => i.table === 'appointment_type_reminder_sends')).toEqual([])
    expect(logger.error).toHaveBeenCalledTimes(1)
    const logged = JSON.stringify(vi.mocked(logger.error).mock.calls)
    expect(logged).toContain('stage-1')
    expect(logged).toContain('{doctor} and {url}')
    // Which stage and which details — never the patient.
    expect(logged).not.toContain('Ama')
    expect(logged).not.toContain('0240000001')
    expect(logged).not.toContain('p-1')
  })

  it('once the stage has a text it can fill, the next tick sends it and records the send', async () => {
    const now = new Date('2026-11-02T10:30:00Z')
    const first = fakeDb({ appointments: [[ADULT_ROW]] }, stage(CONFIRM_LINK))
    await processAppointmentTypeReminders(first.db as never, now)
    expect(sendSMS).not.toHaveBeenCalled()

    const second = fakeDb({ appointments: [[ADULT_ROW]] }, stage(REMINDER))
    await processAppointmentTypeReminders(second.db as never, now)

    expect(sent()).toEqual([
      {
        phone: '0240000001',
        message:
          'Hello Ama Mensah, this is a reminder of your dental appointment on Tue, 3 Nov at 10:30 am. Please call us if you need to reschedule.',
        patientId: 'p-1',
        appointmentId: 'a-1',
      },
    ])
    expect(second.rec.inserts).toEqual([
      {
        table: 'appointment_type_reminder_sends',
        rows: [{ appointmentId: 'a-1', policyId: 'stage-1' }],
      },
    ])
  })

  it('a patient whose own name leaves a placeholder in the text is held; the others are sent and recorded', async () => {
    const odd = { ...ADULT_ROW, appointmentId: 'a-9', patientId: 'p-9', patientName: '{url}' }
    const { db, rec } = fakeDb({ appointments: [[odd, CHILD_ROW]] }, stage('Hi {patientName}'))

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    expect(sent().map((r) => [r.phone, r.message])).toEqual([['0200000002', 'Hi Kofi Mensah']])
    // Recorded as sent: only the one that went out (the held one is in the SMS log instead, R2-4).
    expect(rec.inserts.filter((i) => i.table === 'appointment_type_reminder_sends')).toEqual([
      {
        table: 'appointment_type_reminder_sends',
        rows: [{ appointmentId: 'a-2', policyId: 'stage-1' }],
      },
    ])
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).toContain('{url}')
  })

  it('what the sender could not send is not recorded as sent either', async () => {
    vi.mocked(sendSMS).mockResolvedValueOnce({
      success: true,
      failed: [{ phone: '0240000001', patientId: 'p-1', error: 'The text still contains {x}' }],
    } as never)
    const { db, rec } = fakeDb({ appointments: [[ADULT_ROW, CHILD_ROW]] }, stage(REMINDER))

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    expect(rec.inserts[0].rows).toEqual([{ appointmentId: 'a-2', policyId: 'stage-1' }])
  })
})

// Final review R2-4: a held before-appointment stage is NOT retried for the appointments it held:
// an appointment is inside its stage's 15-minute window for one tick, so after the template is
// fixed only LATER appointments get a reminder. The hold left nothing but a server log line, so the
// clinic could not see which patients were never reminded. The stage's sender now writes the failed
// row in the SMS log (the same row and sentence `sendSMS` writes for a held text), once per
// recipient. Patient reminders and birthdays do retry, so they write no row (one per tick).
describe('a held stage text leaves a failed row in the SMS log (R2-4)', () => {
  const smsRows = (rec: Recorded) =>
    rec.inserts.filter((i) => i.table === 'sms_messages').flatMap((i) => i.rows)

  /** What the confirmation-link text reads like for ADULT_ROW, with the two details nobody fills. */
  const HELD_CONTENT =
    'Hi Ama Mensah, reminder: appointment at Smile Dental on Tue, 3 Nov at 10:30 am with {doctor}. Confirm or cancel: {url}'

  it('one failed row per held recipient, with the intended phone and the sentence the log shows', async () => {
    const { db, rec } = fakeDb({ appointments: [[ADULT_ROW, CHILD_ROW]] }, stage(CONFIRM_LINK))

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    const rows = smsRows(rec) as Array<Record<string, unknown>>
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => [r.recipient, r.patientId])).toEqual([
      ['0240000001', 'p-1'],
      ['0200000002', 'p-2'],
    ])
    for (const row of rows) {
      expect(row).toMatchObject({
        batchId: 'FAILED',
        messageId: 'FAILED',
        type: 'appointment',
        status: 'failed: The text still contains {doctor} and {url}; it was not sent',
      })
      expect(String(row.content)).toContain('{doctor}')
    }
    expect(rows[0].content).toBe(HELD_CONTENT)
    expect(sendSMS).not.toHaveBeenCalled()
  })

  it('a recipient whose text was held is written; the ones that were sent are not', async () => {
    const odd = { ...ADULT_ROW, appointmentId: 'a-9', patientId: 'p-9', patientName: '{url}' }
    const { db, rec } = fakeDb({ appointments: [[odd, CHILD_ROW]] }, stage('Hi {patientName}'))

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    expect((smsRows(rec) as Array<Record<string, unknown>>).map((r) => r.patientId)).toEqual([
      'p-9',
    ])
    expect(sent().map((r) => r.patientId)).toEqual(['p-2'])
  })

  it('a second pass over the same window (a manual re-run) writes no second row for the same text', async () => {
    const already = [{ recipient: '0240000001', content: HELD_CONTENT }]
    const { db, rec } = fakeDb(
      { appointments: [[ADULT_ROW, CHILD_ROW]], sms_messages: [already] },
      stage(CONFIRM_LINK)
    )

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    // Ama's text is in the log already; Kofi's guardian's is new.
    expect((smsRows(rec) as Array<Record<string, unknown>>).map((r) => r.recipient)).toEqual([
      '0200000002',
    ])
  })

  it('a write that fails does not break the pass', async () => {
    const { db } = fakeDb({ appointments: [[ADULT_ROW, CHILD_ROW]] }, stage(CONFIRM_LINK))
    const original = (db as { insert: (t: unknown) => unknown }).insert
    ;(db as { insert: (t: unknown) => unknown }).insert = (table: unknown) => {
      if (getTableName(table as never) === 'sms_messages') {
        return { values: () => Promise.reject(new Error('database down')) }
      }
      return original(table)
    }

    await expect(
      processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))
    ).resolves.toBeUndefined()
  })

  it('the log line still names the stage and the details, never the patient', async () => {
    const { db } = fakeDb({ appointments: [[ADULT_ROW]] }, stage(CONFIRM_LINK))

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    const logged = JSON.stringify(vi.mocked(logger.error).mock.calls)
    expect(logged).toContain('stage-1')
    expect(logged).not.toContain('Ama')
    expect(logged).not.toContain('0240000001')
  })

  it('a patient reminder or a birthday that is held writes NO row: they retry every tick', async () => {
    const reminder = fakeDb({
      scheduled_reminders: [
        [queued({ type: 'patient_specific', patientId: 'p-1', messageTemplate: 'Hi {doctor}' })],
      ],
      patients: [
        [
          {
            id: 'p-1',
            name: 'Ama Mensah',
            phone: '0240000001',
            isChild: false,
            guardianPhone: null,
          },
        ],
      ],
    })
    state.db = reminder.db
    await runScheduler()
    expect(smsRows(reminder.rec)).toEqual([])

    const birthdayRun = fakeDb({
      scheduled_reminders: [
        [queued({ type: 'birthday', messageTemplate: 'Happy birthday {name}!' })],
      ],
      patients: [
        [
          {
            id: 'p-1',
            name: 'Ama Mensah',
            phone: '0240000001',
            isChild: false,
            guardianPhone: null,
          },
        ],
      ],
    })
    state.db = birthdayRun.db
    await runScheduler()
    expect(smsRows(birthdayRun.rec)).toEqual([])
  })
})

describe('the 24-hour stage reaches a child through the guardian (3-5)', () => {
  it("texts the guardian's number when the child has none of their own", async () => {
    const { db, rec } = fakeDb({ appointments: [[CHILD_ROW]] }, stage(REMINDER))

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    expect(sent().map((r) => [r.phone, r.patientId])).toEqual([['0200000002', 'p-2']])
    expect(rec.inserts[0].rows).toEqual([{ appointmentId: 'a-2', policyId: 'stage-1' }])
  })

  // Task 8.9 (P2-25): at that number the reader is the guardian, so the shipped reminder greets the
  // guardian and says whom the appointment is for; an adult's reads exactly as it did.
  it('greets the guardian and names the child; an adult is texted as before', async () => {
    const { db } = fakeDb({ appointments: [[ADULT_ROW, CHILD_ROW]] }, stage(REMINDER))

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    expect(sent().map((r) => [r.phone, r.message])).toEqual([
      [
        '0240000001',
        'Hello Ama Mensah, this is a reminder of your dental appointment on Tue, 3 Nov at 10:30 am. Please call us if you need to reschedule.',
      ],
      [
        '0200000002',
        'Hello Abena Mensimah, this is a reminder of your dental appointment for Kofi on Tue, 3 Nov at 10:30 am. Please call us if you need to reschedule.',
      ],
    ])
  })

  it("a child with a guardian number and no guardian name is greeted 'Parent/Guardian'", async () => {
    const noName = { ...CHILD_ROW, patientGuardianName: null }
    const { db } = fakeDb({ appointments: [[noName]] }, stage(REMINDER))

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    expect(sent().map((r) => r.message)).toEqual([
      'Hello Parent/Guardian, this is a reminder of your dental appointment for Kofi on Tue, 3 Nov at 10:30 am. Please call us if you need to reschedule.',
    ])
  })

  it('a child with a phone of their own and no guardian number is greeted as themselves', async () => {
    const own = { ...CHILD_ROW, patientPhone: '0240000009', patientGuardianPhone: null }
    const { db } = fakeDb({ appointments: [[own]] }, stage(REMINDER))

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    expect(sent().map((r) => [r.phone, r.message])).toEqual([
      [
        '0240000009',
        'Hello Kofi Mensah, this is a reminder of your dental appointment on Tue, 3 Nov at 10:30 am. Please call us if you need to reschedule.',
      ],
    ])
  })

  it('texts the guardian even when the child also has a phone', async () => {
    const both = { ...CHILD_ROW, patientPhone: '0240000009' }
    const { db } = fakeDb({ appointments: [[both]] }, stage(REMINDER))

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    expect(sent().map((r) => r.phone)).toEqual(['0200000002'])
  })

  it('skips a patient with nobody to text, and an adult is texted on their own phone', async () => {
    const nobody = { ...ADULT_ROW, appointmentId: 'a-7', patientPhone: null }
    const { db, rec } = fakeDb({ appointments: [[nobody, ADULT_ROW]] }, stage(REMINDER))

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    expect(sent().map((r) => r.phone)).toEqual(['0240000001'])
    expect(rec.inserts[0].rows).toEqual([{ appointmentId: 'a-1', policyId: 'stage-1' }])
  })

  it("selects the guardian's columns from the patients table", async () => {
    const { db, rec } = fakeDb({ appointments: [[]] }, stage(REMINDER))

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    const window = rec.selects.find((s) => s.table === 'appointments')
    expect(Object.keys(window?.fields as object).sort()).toEqual(Object.keys(ADULT_ROW).sort())
  })
})

// Task 8.12 (P2-32): archiving a patient takes them out of every OUTREACH list, but a visit that is
// already booked still gets its reminder: the stage text is transactional, like the confirmation text
// (tests/routes/appointment-workflow.test.ts carries the other half of this title). The stage's window
// query joins `patients` and reads neither flag, so an archived patient's visit comes back as any
// other's. The fake cannot tell an archived patient from another, so the pin is on what the sender
// does and asks: it sends, it does not filter in code (no read of `patients` for consent) and it does
// not filter in the query (its condition and select list name neither flag). A change that put
// `filterContactable` or `contactablePatientsWhere()` on the stage fails here.
describe('a booked visit is texted whatever its patient is flagged as (Task 8.12)', () => {
  it("a booked visit's 24-hour stage text and its confirmation text are still sent for an archived patient (transactional)", async () => {
    const archivedAdult = { ...ADULT_ROW, archived: true }
    const archivedChild = { ...CHILD_ROW, archived: true } // reached through the guardian
    const optedOutAdult = {
      ...ADULT_ROW,
      appointmentId: 'a-4',
      patientId: 'p-4',
      doNotContact: true,
    }
    const { db, rec } = fakeDb(
      { appointments: [[archivedAdult, archivedChild, optedOutAdult]] },
      stage(REMINDER)
    )

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    expect(sent().map((r) => [r.phone, r.patientId])).toEqual([
      ['0240000001', 'p-1'],
      ['0200000002', 'p-2'],
      ['0240000001', 'p-4'],
    ])
    expect(rec.inserts[0].rows).toHaveLength(3)

    // Not filtered in code: no consent read, nothing selected from `patients` at all.
    expect(rec.selects.map((s) => s.table)).not.toContain('patients')
    // Not filtered in the query: its condition and its select list name neither flag.
    const window = rec.selects.find((s) => s.table === 'appointments')
    const { sql } = new PgDialect().sqlToQuery(window?.wheres[0] as never)
    expect(sql).not.toMatch(/archived|doNotContact/i)
    expect(Object.keys(window?.fields as object).join(' ')).not.toMatch(/archived|doNotContact/i)
  })
})

/** A queued reminder, as the scheduler reads it. */
function queued(over: Record<string, unknown>) {
  return {
    id: 'r-1',
    triggerType: 'on_date',
    scheduledAt: new Date(Date.now() - 60_000),
    lastRunAt: null,
    requiresConfirmation: false,
    confirmedAt: null,
    patientId: null,
    ...over,
  }
}

describe('a reminder queued for one patient (3-1, 3-5)', () => {
  const PATIENT = {
    id: 'p-1',
    name: 'Ama Mensah',
    phone: '0240000001',
    isChild: false,
    guardianPhone: null,
  }
  const CHILD = {
    id: 'p-2',
    name: 'Kofi Mensah',
    phone: null,
    isChild: true,
    guardianName: 'Abena Mensimah',
    guardianPhone: '0200000002',
  }

  it('a text with a placeholder left in it is not sent, and the reminder is left as it is', async () => {
    const { db, rec } = fakeDb({
      scheduled_reminders: [
        [queued({ type: 'patient_specific', patientId: 'p-1', messageTemplate: 'Hi {doctor}' })],
      ],
      patients: [[PATIENT]],
    })
    state.db = db

    await runScheduler()

    expect(sendSMS).not.toHaveBeenCalled()
    // Neither "sent" nor "failed": it goes out on the tick after its text is fixed.
    expect(rec.updates).toEqual([])
    const logged = JSON.stringify(vi.mocked(logger.error).mock.calls)
    expect(logged).toContain('r-1')
    expect(logged).toContain('{doctor}')
    expect(logged).not.toContain('Ama')
    expect(logged).not.toContain('0240000001')
  })

  // Task 8.9: the text uses {date}, so it is filled with the patient's next appointment, which the
  // scheduler reads (an `appointments` answer); and a send is now two writes, the claim and the result.
  it("is texted to the guardian's number for a child", async () => {
    const { db, rec } = fakeDb({
      scheduled_reminders: [
        [
          queued({
            type: 'patient_specific',
            patientId: 'p-2',
            messageTemplate: 'Hi {firstName}, see you {date}',
          }),
        ],
      ],
      patients: [[CHILD]],
      appointments: [[{ date: new Date('2099-11-03T10:30:00Z') }]],
    })
    state.db = db

    await runScheduler()

    expect(sent().map((r) => [r.phone, r.patientId])).toEqual([['0200000002', 'p-2']])
    expect(rec.updates).toEqual([
      // the claim, then the result
      expect.objectContaining({
        table: 'scheduled_reminders',
        values: expect.objectContaining({ lastRunAt: expect.any(Date) }),
      }),
      expect.objectContaining({
        table: 'scheduled_reminders',
        values: expect.objectContaining({ status: 'sent' }),
      }),
    ])
  })

  // Task 8.9 (P2-25): the text is for whoever reads the guardian's phone. These texts use no date or
  // time, so no appointment is read for them.
  it("is addressed to the guardian for a child, and names the child; an adult's is as before", async () => {
    const template = 'Dear {recipientName}, a note from {clinicName}{forPatient}.'
    for (const [patient, expected] of [
      [PATIENT, 'Dear Ama Mensah, a note from Smile Dental.'],
      [CHILD, 'Dear Abena Mensimah, a note from Smile Dental for Kofi.'],
      [
        { ...CHILD, guardianName: null },
        'Dear Parent/Guardian, a note from Smile Dental for Kofi.',
      ],
    ] as const) {
      vi.mocked(sendSMS).mockClear()
      const { db } = fakeDb({
        scheduled_reminders: [
          [queued({ type: 'patient_specific', patientId: patient.id, messageTemplate: template })],
        ],
        patients: [[patient]],
      })
      state.db = db

      await runScheduler()

      expect(
        sent().map((r) => r.message),
        JSON.stringify(patient)
      ).toEqual([expected])
    }
  })

  it("selects the guardian's columns", async () => {
    const { db, rec } = fakeDb({
      scheduled_reminders: [
        [queued({ type: 'patient_specific', patientId: 'p-1', messageTemplate: 'Hi' })],
      ],
      patients: [[PATIENT]],
    })
    state.db = db

    await runScheduler()

    // Task 8.9: `archived` and `doNotContact` too — the send-time filter for the rows the system made.
    const read = rec.selects.find((s) => s.table === 'patients')
    expect(Object.keys(read?.fields as object).sort()).toEqual(
      [
        'archived',
        'doNotContact',
        'guardianName',
        'guardianPhone',
        'id',
        'isChild',
        'name',
        'phone',
      ].sort()
    )
  })

  it('a patient with nobody to text is marked failed, as before', async () => {
    const { db, rec } = fakeDb({
      scheduled_reminders: [
        [queued({ type: 'patient_specific', patientId: 'p-1', messageTemplate: 'Hi' })],
      ],
      patients: [[{ ...PATIENT, phone: null }]],
    })
    state.db = db

    await runScheduler()

    expect(sendSMS).not.toHaveBeenCalled()
    // Task 8.9: the claim first, then the result — still failed, as before.
    expect(rec.updates).toEqual([
      expect.objectContaining({ values: expect.objectContaining({ lastRunAt: expect.any(Date) }) }),
      expect.objectContaining({ values: expect.objectContaining({ status: 'failed' }) }),
    ])
  })
})

describe("today's birthday reminder (3-1, 3-5, 3-6)", () => {
  const ADULT = {
    id: 'p-1',
    name: 'Ama Mensah',
    phone: '0240000001',
    isChild: false,
    guardianPhone: null,
  }
  const CHILD = {
    id: 'p-2',
    name: 'Kofi Mensah',
    phone: null,
    isChild: true,
    guardianName: 'Abena Mensimah',
    guardianPhone: '0200000002',
  }
  const birthday = (messageTemplate: string) =>
    queued({ type: 'birthday', messageTemplate, patientId: null })

  it('a text with a placeholder left in it is not sent, and the reminder is not marked as run', async () => {
    const { db, rec } = fakeDb({
      scheduled_reminders: [[birthday('Happy birthday {name}!')]],
      patients: [[ADULT, CHILD]],
    })
    state.db = db

    await runScheduler()

    expect(sendSMS).not.toHaveBeenCalled()
    expect(rec.updates).toEqual([])
    const logged = JSON.stringify(vi.mocked(logger.error).mock.calls)
    expect(logged).toContain('r-1')
    expect(logged).toContain('{name}')
    expect(logged).not.toContain('Ama')
  })

  it("texts a child's guardian", async () => {
    const { db, rec } = fakeDb({
      scheduled_reminders: [[birthday('Happy birthday {firstName}!')]],
      patients: [[ADULT, CHILD]],
    })
    state.db = db

    await runScheduler()

    expect(sent().map((r) => [r.phone, r.message])).toEqual([
      ['0240000001', 'Happy birthday Ama!'],
      ['0200000002', 'Happy birthday Kofi!'],
    ])
    expect(rec.updates).toEqual([
      expect.objectContaining({
        table: 'scheduled_reminders',
        values: expect.objectContaining({ lastRunAt: expect.any(Date) }),
      }),
    ])
    const read = rec.selects.find((s) => s.table === 'patients')
    expect(Object.keys(read?.fields as object).sort()).toEqual(
      ['guardianName', 'guardianPhone', 'id', 'isChild', 'name', 'phone'].sort()
    )
  })

  // Task 8.9 (P2-25): `{firstName}` stays the patient ("Happy birthday Kofi!" is right for a parent
  // to read), and the audience details are there for a text that greets the reader.
  it("a text that greets the reader greets the child's guardian", async () => {
    const { db } = fakeDb({
      scheduled_reminders: [[birthday('Dear {recipientName}, happy birthday to {firstName}!')]],
      patients: [[ADULT, CHILD]],
    })
    state.db = db

    await runScheduler()

    expect(sent().map((r) => [r.phone, r.message])).toEqual([
      ['0240000001', 'Dear Ama Mensah, happy birthday to Ama!'],
      ['0200000002', 'Dear Abena Mensimah, happy birthday to Kofi!'],
    ])
  })

  it('does not text a patient who opted out of messages', async () => {
    // First read: the day's birthdays. Second read: of those, who may be contacted.
    const { db } = fakeDb({
      scheduled_reminders: [[birthday('Happy birthday {firstName}!')]],
      patients: [[ADULT, CHILD], [{ id: 'p-2' }]],
    })
    state.db = db

    await runScheduler()

    expect(sent().map((r) => r.patientId)).toEqual(['p-2'])
  })

  // Task 8.12 (P2-32): the read of who may be contacted is the shared one, so a patient who is
  // archived is left out of today's birthday text as one who opted out is.
  it('the read of who may be contacted asks archived = false as well as doNotContact = false', async () => {
    const { db, rec } = fakeDb({
      scheduled_reminders: [[birthday('Happy birthday {firstName}!')]],
      patients: [[ADULT, CHILD], [{ id: 'p-2' }]],
    })
    state.db = db

    await runScheduler()

    // First read: the day's birthdays. Second read: of those, who may be contacted.
    const consent = rec.selects.filter((s) => s.table === 'patients')[1]
    const { sql, params } = new PgDialect().sqlToQuery(consent.wheres[0] as never)
    expect(sql).toContain('"patients"."doNotContact" = $')
    expect(sql).toContain('"patients"."archived" = $')
    expect(params.filter((p) => p === false)).toHaveLength(2)
  })

  it('sends nobody, and still marks the reminder as run, when everyone opted out', async () => {
    const { db, rec } = fakeDb({
      scheduled_reminders: [[birthday('Happy birthday {firstName}!')]],
      patients: [[ADULT], []],
    })
    state.db = db

    await runScheduler()

    expect(sendSMS).not.toHaveBeenCalled()
    expect(rec.updates).toHaveLength(1)
  })
})

// ── Task 8.9 (P2-37, P2-44): a queued patient reminder is claimed first, sent at most once, and not before its time ──
//
// A 19:05 reminder went out at 19:00 (anything due inside the NEXT tick was sent), and its second send
// was a race: nothing claimed the row before the text left. Now the first tick at or after the time
// sends it, one UPDATE … RETURNING claims it before anything is sent (a second tick, or a second
// process, loses it), and `{date}` / `{time}` are the patient's NEXT appointment, looked up when it is
// sent. `handleOnDate` is called directly with a fixed `now`; the claim is the first write, the result
// the second. The same scenarios run against a real Postgres in tests/integration/scheduled-reminder-claim.test.ts.
describe('a queued patient reminder: its time, its claim, its appointment (Task 8.9)', () => {
  const NOW = new Date('2026-11-10T19:00:00Z')
  const AFTER_TOMORROW = new Date('2026-11-12T07:50:00Z')
  const PATIENT = {
    id: 'p-1',
    name: 'Ama Mensah',
    phone: '0240000001',
    isChild: false,
    guardianName: null,
    guardianPhone: null,
    archived: false,
    doNotContact: false,
  }
  /** A reminder a staff member made, due exactly now, whose text names a date and a time. */
  const reminder = (over: Record<string, unknown> = {}): Parameters<typeof handleOnDate>[1] =>
    queued({
      id: 'r-1',
      type: 'patient_specific',
      patientId: 'p-1',
      scheduledAt: NOW,
      createdById: 'u-staff',
      messageTemplate: 'Hi {firstName}, see you {date} at {time}.',
      ...over,
    }) as never
  const world = (over: Record<string, unknown[][]> = {}) =>
    fakeDb({ patients: [[PATIENT]], appointments: [[{ date: AFTER_TOMORROW }]], ...over })
  const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000)

  it('a reminder due in 5 minutes is not sent at the tick before it', async () => {
    const { db, rec } = world()

    await handleOnDate(db as never, reminder({ scheduledAt: minutes(5) }), NOW)

    expect(sendSMS).not.toHaveBeenCalled()
    expect(rec.updates).toEqual([])
    // It did not even read the patient: the time has not come.
    expect(rec.selects).toEqual([])
  })

  it('a reminder due exactly now, or a minute ago, is sent on this tick', async () => {
    for (const scheduledAt of [NOW, minutes(-1), minutes(-14)]) {
      vi.mocked(sendSMS).mockClear()
      const { db } = world()

      await handleOnDate(db as never, reminder({ scheduledAt }), NOW)

      expect(sent(), String(scheduledAt)).toHaveLength(1)
    }
  })

  it('due now: claimed before sendSMS, sent once, status sent', async () => {
    const { db, rec } = world()
    vi.mocked(sendSMS).mockImplementationOnce(async () => {
      rec.steps.push('send')
      return { success: true }
    })

    await handleOnDate(db as never, reminder(), NOW)

    // The claim is the FIRST write, and it happens before the text leaves.
    expect(rec.steps).toEqual(['update:lastRunAt,updatedAt', 'send', 'update:status,updatedAt'])
    expect(sent()).toHaveLength(1)
    expect(rec.updates[0].values).toEqual({ lastRunAt: NOW, updatedAt: NOW })
    expect(rec.updates[1].values).toEqual({ status: 'sent', updatedAt: NOW })
  })

  it('two ticks on one reminder send once (the second claim returns no row)', async () => {
    // Both ticks read the row before either wrote: the same object, lastRunAt still null.
    const row = reminder()
    const first = world()
    const second = fakeDb(
      { patients: [[PATIENT]], appointments: [[{ date: AFTER_TOMORROW }]] },
      [],
      [[]]
    )

    await handleOnDate(first.db as never, row, NOW)
    await handleOnDate(second.db as never, row, NOW)

    expect(sent()).toHaveLength(1)
    // The loser wrote its claim, found nothing, and wrote nothing else: no result, no log row.
    expect(second.rec.updates).toHaveLength(1)
    expect(second.rec.inserts).toEqual([])
  })

  it('a reminder with lastRunAt >= scheduledAt is not sent again', async () => {
    for (const lastRunAt of [NOW, minutes(3)]) {
      const { db, rec } = world()

      await handleOnDate(db as never, reminder({ lastRunAt }), minutes(15))

      expect(sendSMS).not.toHaveBeenCalled()
      expect(rec.updates).toEqual([])
      expect(rec.selects).toEqual([])
    }
  })

  it('a throw from sendSMS ends in failed', async () => {
    const { db, rec } = world()
    vi.mocked(sendSMS).mockRejectedValueOnce(new Error('connection reset'))

    await expect(handleOnDate(db as never, reminder(), NOW)).resolves.toBeUndefined()

    expect(rec.updates).toHaveLength(2)
    expect(rec.updates[1].values).toEqual({ status: 'failed', updatedAt: NOW })
  })

  it('a send the provider refuses ends in failed too', async () => {
    const { db, rec } = world()
    vi.mocked(sendSMS).mockResolvedValueOnce({ success: false, error: 'rejected' } as never)

    await handleOnDate(db as never, reminder(), NOW)

    expect(rec.updates[1].values).toEqual({ status: 'failed', updatedAt: NOW })
  })

  it("the text names the patient's next appointment, not the send time", async () => {
    const { db } = world()

    await handleOnDate(db as never, reminder(), NOW)

    // Sent on Tue 10 Nov at 7:00 pm; the visit is Thu 12 Nov at 7:50 am.
    expect(sent().map((r) => r.message)).toEqual(['Hi Ama, see you Thu, 12 Nov at 7:50 am.'])
    expect(sent()[0].message).not.toContain('10 Nov')
    expect(sent()[0].message).not.toContain('7:00 pm')
  })

  it('the older names {appointmentDate} and {appointmentTime} are the appointment too', async () => {
    const { db } = world()

    await handleOnDate(
      db as never,
      reminder({ messageTemplate: 'On {AppointmentDate} at {appointmentTime}' }),
      NOW
    )

    expect(sent().map((r) => r.message)).toEqual(['On Thu, 12 Nov at 7:50 am'])
  })

  it("asks for the patient's earliest upcoming pre-arrival visit, and only the one", async () => {
    const { db, rec } = world()

    await handleOnDate(db as never, reminder(), NOW)

    const read = rec.selects.filter((s) => s.table === 'appointments')
    expect(read).toHaveLength(1)
    expect(Object.keys(read[0].fields as object)).toEqual(['date'])
  })

  it('a text without date/time never reads appointments', async () => {
    const { db, rec } = world()

    await handleOnDate(
      db as never,
      reminder({ messageTemplate: 'Hello {firstName}, from all of us at {clinicName}.' }),
      NOW
    )

    expect(rec.selects.map((s) => s.table)).toEqual(['patients'])
    expect(sent().map((r) => r.message)).toEqual(['Hello Ama, from all of us at Smile Dental.'])
  })

  it("the claim UPDATE's SQL names the status and the lastRunAt < scheduledAt conditions", async () => {
    const { db, rec } = world()

    await handleOnDate(db as never, reminder(), NOW)

    const claim = rec.updates[0]
    expect(claim.table).toBe('scheduled_reminders')
    const { sql, params } = new PgDialect().sqlToQuery(claim.where as never)
    const bare = sql.replace(/"scheduled_reminders"\./g, '')
    // This row only; still pending (or never given a status); not run since its time.
    expect(bare).toMatch(/"id" = \$\d+/)
    expect(bare).toMatch(/"isActive" = \$\d+/)
    expect(bare).toMatch(/"status" is null or "status" = \$\d+/)
    expect(bare).toMatch(/"lastRunAt" is null or "lastRunAt" < "scheduledAt"/)
    expect(params).toEqual(expect.arrayContaining(['r-1', 'pending']))
  })

  // P2-37: a reminder whose text names a date and a time, for a patient with nothing booked. It used to
  // be sent with the SEND time as the date ("see you Tue, 10 Nov at 7:00 pm" for a visit that does not
  // exist). Now it is failed once — a row in the SMS log says so — and never retried on every tick.
  describe('with no upcoming appointment', () => {
    const NO_APPOINTMENT =
      'failed: The patient has no upcoming appointment; the reminder was not sent'

    it('date/time text and no upcoming appointment: not sent, status failed, one failed SMS row — and never held for a retry on every tick', async () => {
      const { db, rec } = world({ appointments: [[]] })

      await handleOnDate(db as never, reminder(), NOW)

      expect(sendSMS).not.toHaveBeenCalled()
      // Claimed, then closed as failed: not left pending, not left as it is for the next tick.
      expect(rec.updates).toHaveLength(2)
      expect(rec.updates[0].values).toEqual({ lastRunAt: NOW, updatedAt: NOW })
      expect(rec.updates[1].values).toEqual({ status: 'failed', updatedAt: NOW })
      const rows = rec.inserts.filter((i) => i.table === 'sms_messages').flatMap((i) => i.rows)
      expect(rows).toEqual([
        expect.objectContaining({
          batchId: 'FAILED',
          messageId: 'FAILED',
          recipient: '0240000001',
          patientId: 'p-1',
          type: 'bulk',
          status: NO_APPOINTMENT,
          // What it would have said: the details nobody could fill stay as they were typed.
          content: 'Hi Ama, see you {date} at {time}.',
        }),
      ])
      // It is not the "text still holds a detail" hold: that one logs and leaves the row alone.
      expect(logger.error).not.toHaveBeenCalled()
      // And the order is the claim, then the row, then the result.
      expect(rec.steps).toEqual([
        'update:lastRunAt,updatedAt',
        'insert:sms_messages',
        'update:status,updatedAt',
      ])
    })

    it('the next tick finds it done: nothing is written again', async () => {
      const first = world({ appointments: [[]] })
      await handleOnDate(first.db as never, reminder(), NOW)
      expect(first.rec.inserts).toHaveLength(1)

      // The tick after: the row as the claim left it (lastRunAt set, status failed).
      const next = world({ appointments: [[]] })
      await handleOnDate(
        next.db as never,
        reminder({ lastRunAt: NOW, status: 'failed' }),
        minutes(15)
      )

      expect(next.rec.updates).toEqual([])
      expect(next.rec.inserts).toEqual([])
    })

    it('two ticks write one failed row, not two (only the claim winner writes)', async () => {
      const row = reminder()
      const first = world({ appointments: [[]] })
      const second = fakeDb({ patients: [[PATIENT]], appointments: [[]] }, [], [[]])

      await handleOnDate(first.db as never, row, NOW)
      await handleOnDate(second.db as never, row, NOW)

      expect(first.rec.inserts).toHaveLength(1)
      expect(second.rec.inserts).toEqual([])
    })

    it('when the text also holds a detail nobody fills, the "no upcoming appointment" failure wins', async () => {
      const { db, rec } = world({ appointments: [[]] })

      await handleOnDate(
        db as never,
        reminder({ messageTemplate: 'Hi {doctor}, see you {date}' }),
        NOW
      )

      expect(sendSMS).not.toHaveBeenCalled()
      expect(rec.updates).toHaveLength(2)
      expect(rec.updates[1].values).toMatchObject({ status: 'failed' })
      expect(rec.inserts.filter((i) => i.table === 'sms_messages')).toHaveLength(1)
    })

    it('a patient with no phone number is failed without a log row (there is nobody to write it for)', async () => {
      const { db, rec } = world({
        patients: [[{ ...PATIENT, phone: null }]],
        appointments: [[]],
      })

      await handleOnDate(db as never, reminder(), NOW)

      expect(rec.updates).toHaveLength(2)
      expect(rec.updates[1].values).toMatchObject({ status: 'failed' })
      expect(rec.inserts).toEqual([])
      // The appointment is not even looked for: the answer is "no phone" either way.
      expect(rec.selects.map((s) => s.table)).toEqual(['patients'])
    })

    it('the failed row is written for the guardian’s number when the patient is a child', async () => {
      const child = {
        ...PATIENT,
        id: 'p-2',
        name: 'Kofi Mensah',
        phone: null,
        isChild: true,
        guardianName: 'Abena Mensimah',
        guardianPhone: '0200000002',
      }
      const { db, rec } = world({ patients: [[child]], appointments: [[]] })

      await handleOnDate(db as never, reminder({ patientId: 'p-2' }), NOW)

      const rows = rec.inserts.filter((i) => i.table === 'sms_messages').flatMap((i) => i.rows)
      expect(rows).toEqual([
        expect.objectContaining({
          recipient: '0200000002',
          patientId: 'p-2',
          status: NO_APPOINTMENT,
        }),
      ])
    })

    it('a failed log write does not fail the pass, and the reminder is still closed', async () => {
      const { db, rec } = world({ appointments: [[]] })
      const original = (db as { insert: (t: unknown) => unknown }).insert
      ;(db as { insert: (t: unknown) => unknown }).insert = (table: unknown) =>
        getTableName(table as never) === 'sms_messages'
          ? { values: () => Promise.reject(new Error('database down')) }
          : original(table)

      await expect(handleOnDate(db as never, reminder(), NOW)).resolves.toBeUndefined()

      expect(rec.updates[1].values).toEqual({ status: 'failed', updatedAt: NOW })
    })
  })

  describe('a text that still holds a detail nobody fills', () => {
    it('is not claimed, not sent and not recorded: it goes out on the tick after its text is fixed', async () => {
      const { db, rec } = world()

      await handleOnDate(db as never, reminder({ messageTemplate: 'Hi {doctor}, {date}' }), NOW)

      expect(sendSMS).not.toHaveBeenCalled()
      expect(rec.updates).toEqual([])
      expect(rec.inserts).toEqual([])
      expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).toContain('{doctor}')
    })
  })

  // P2-38 / Task 8.12: a row the SYSTEM made (the recare batch and the CRM auto-queue write them with no
  // author) must not text a patient who was archived, or opted out, after it was queued. A row a staff
  // member made is explicit and is sent.
  describe('the send-time filter for rows the system made', () => {
    it('a system-made row (createdById null) for an archived patient is closed cancelled and sends nothing', async () => {
      const { db, rec } = world({ patients: [[{ ...PATIENT, archived: true }]] })

      await handleOnDate(db as never, reminder({ createdById: null }), NOW)

      expect(sendSMS).not.toHaveBeenCalled()
      expect(rec.updates).toHaveLength(2)
      expect(rec.updates[0].values).toEqual({ lastRunAt: NOW, updatedAt: NOW })
      expect(rec.updates[1].values).toEqual({ status: 'cancelled', updatedAt: NOW })
      // No appointment was read and no log row written: nothing was going to be said.
      expect(rec.selects.map((s) => s.table)).toEqual(['patients'])
      expect(rec.inserts).toEqual([])
    })

    it('…and so is one for a patient who asked not to be contacted', async () => {
      const { db, rec } = world({ patients: [[{ ...PATIENT, doNotContact: true }]] })

      await handleOnDate(db as never, reminder({ createdById: null }), NOW)

      expect(sendSMS).not.toHaveBeenCalled()
      expect(rec.updates[1].values).toEqual({ status: 'cancelled', updatedAt: NOW })
    })

    it('a staff-made row for an archived patient is still sent', async () => {
      const { db } = world({ patients: [[{ ...PATIENT, archived: true, doNotContact: true }]] })

      await handleOnDate(db as never, reminder({ createdById: 'u-staff' }), NOW)

      expect(sent()).toHaveLength(1)
    })

    it('a system-made row for an ordinary patient is sent', async () => {
      const { db } = world()

      await handleOnDate(db as never, reminder({ createdById: null }), NOW)

      expect(sent()).toHaveLength(1)
    })

    it('the closing waits for the claim: a tick that lost it writes nothing', async () => {
      const { db, rec } = fakeDb({ patients: [[{ ...PATIENT, archived: true }]] }, [], [[]])

      await handleOnDate(db as never, reminder({ createdById: null }), NOW)

      expect(rec.updates).toHaveLength(1)
    })
  })

  // The due-time rule is shared by every `on_date` row (the birthday one and the generic one too); a
  // recurring reminder is not this function's.
  describe('the other on_date reminders keep to the same time', () => {
    it('a birthday reminder due in 5 minutes waits for the tick it is due at', async () => {
      const { db, rec } = fakeDb({ patients: [[PATIENT]] })

      await handleOnDate(
        db as never,
        reminder({ type: 'birthday', patientId: null, scheduledAt: minutes(5) }),
        NOW
      )

      expect(sendSMS).not.toHaveBeenCalled()
      expect(rec.selects).toEqual([])
      expect(rec.updates).toEqual([])
    })

    it('a reminder with no patient is only marked as run, and only once it is due', async () => {
      const early = fakeDb({})
      await handleOnDate(
        early.db as never,
        reminder({
          type: 'custom',
          patientId: null,
          scheduledAt: minutes(5),
          messageTemplate: 'x',
        }),
        NOW
      )
      expect(early.rec.updates).toEqual([])

      const due = fakeDb({})
      await handleOnDate(
        due.db as never,
        reminder({ type: 'custom', patientId: null, scheduledAt: NOW, messageTemplate: 'x' }),
        NOW
      )
      expect(due.rec.updates).toEqual([
        expect.objectContaining({ values: expect.objectContaining({ lastRunAt: NOW }) }),
      ])
      expect(sendSMS).not.toHaveBeenCalled()
    })
  })
})

// Final-fix V-1 (final review R2 #1): the 24-hour and 2-hour stages asked only for `scheduled` and
// `confirmed` visits, but the portal gives every MOVED visit the status `rescheduled`. Reception moves
// Ama's Tuesday visit to Thursday; on Wednesday the stage window holds it and the query skipped it, so
// she got neither text. The stage now asks for every visit the patient has not arrived for, the set the
// rest of the round reads (`PRE_ARRIVAL_APPOINTMENT_STATUSES`: scheduled, confirmed, rescheduled and the
// two legacy statuses). The fake cannot evaluate a condition, so the SQL is read; the same rule runs
// against a real Postgres in tests/integration/scheduler-stage-statuses.test.ts.
describe('the reminder stages ask for every visit the patient has not arrived for (V-1)', () => {
  async function windowCondition() {
    const { db, rec } = fakeDb({ appointments: [[]] }, stage(REMINDER))

    await processAppointmentTypeReminders(db as never, new Date('2026-11-02T10:30:00Z'))

    const read = rec.selects.find((s) => s.table === 'appointments')
    return new PgDialect().sqlToQuery(read?.wheres[0] as never)
  }

  it('lists the whole pre-arrival set: a moved (rescheduled) visit and the two legacy statuses included', async () => {
    const { sql, params } = await windowCondition()

    expect(sql).toMatch(/"appointments"\."status" in \(/)
    expect(params).toContain('rescheduled')
    for (const status of PRE_ARRIVAL_APPOINTMENT_STATUSES) expect(params, status).toContain(status)
  })

  it('and no status of a visit that has begun or is over', async () => {
    const { params } = await windowCondition()

    for (const status of [
      'checked_in',
      'in_chair',
      'completed',
      'cancelled',
      'no_show',
      'no-show',
    ]) {
      expect(params, status).not.toContain(status)
    }
  })
})

// Final-fix V-10 (final review R2 #6): an online booking's one-time patient is stored with the
// placeholder date of birth 1900-01-01 AND a phone, so on 1 January every one of them "had a birthday"
// and was texted. The birthday sender now asks for a real date of birth too (the year after 1900,
// `lib/patient-birthday.ts`). The fake cannot evaluate a condition, so the SQL is read; the same rule
// runs against a real Postgres in tests/integration/birthday-placeholder-dob.test.ts.
describe('the birthday text skips a placeholder date of birth (V-10)', () => {
  it("the day's birthday query asks for a real date of birth: the year after 1900", async () => {
    const { db, rec } = fakeDb({
      scheduled_reminders: [
        [queued({ type: 'birthday', messageTemplate: 'Happy birthday {firstName}!' })],
      ],
      patients: [[]],
    })
    state.db = db

    await runScheduler()

    const read = rec.selects.find((s) => s.table === 'patients')
    const { sql, params } = new PgDialect().sqlToQuery(read?.wheres[0] as never)
    expect(sql).toContain('EXTRACT(YEAR FROM "patients"."dob") > $')
    expect(params).toContain(1900)
    // Still the month and the day of today, as before.
    expect(sql).toContain('EXTRACT(MONTH FROM "patients"."dob") = $')
    expect(sql).toContain('EXTRACT(DAY FROM "patients"."dob") = $')
  })
})
