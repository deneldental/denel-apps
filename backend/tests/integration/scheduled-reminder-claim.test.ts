/**
 * A queued patient reminder is claimed first, sent at most once, and not before its time — against a
 * real Postgres (Task 8.9: P2-37, P2-38, P2-44).
 *
 * The unit tests (tests/unit/scheduler-held-texts.test.ts) run `handleOnDate` against a fake database
 * and prove the ORDER of its steps. What they cannot prove is the claim itself: that one
 * `UPDATE … RETURNING` on a real row lets exactly one caller through, and that the appointment the text
 * names is the right row. Here every row is made inside a transaction that is always rolled back
 * (`withRollback`), the sender is a mock (nothing is ever texted), and the clinic's name is faked. The
 * migration that rewrites stored texts (0244) is already applied to the owner's database, and nothing
 * here reads a stored template: each test writes its own text.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/scheduled-reminder-claim.test.ts
 */
import { randomUUID } from 'node:crypto'
import { SMS_TEMPLATE_REGISTRY } from '@denel/utils'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'
import {
  appointments,
  appointmentTypeReminders,
  patients,
  reminderTemplates,
  scheduledReminders,
  smsMessages,
} from '../../src/db/schema'

vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))
vi.mock('../../src/lib/branding', () => ({
  getBranding: vi.fn(async () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' })),
}))

import { nextAppointmentOf } from '../../src/lib/next-appointment'
import {
  claimDueReminder,
  handleOnDate,
  processAppointmentTypeReminders,
} from '../../src/lib/scheduler'
import { sendSMS } from '../../src/lib/sms'
import { anyUserId, makeDoctor, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

/** A fixed instant, so the day and time of every text is one literal: Tue 10 Nov 2026, noon in Accra. */
const NOW = new Date('2026-11-10T12:00:00Z')
const HOUR = 3_600_000
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR)

/** Every number is its own: a shared database may hold other patients, and the sender is a mock. */
const phoneOf = () => `02${Math.floor(10_000_000 + Math.random() * 89_999_999)}`

async function makePatientWith(
  tx: DB,
  over: Partial<typeof patients.$inferInsert> = {}
): Promise<{ id: string; phone: string }> {
  const id = await makePatient(tx, `IT Claim ${randomUUID().slice(0, 8)}`)
  const phone = phoneOf()
  await tx
    .update(patients)
    .set({ phone, ...over })
    .where(eq(patients.id, id))
  return { id, phone }
}

async function makeReminder(
  tx: DB,
  patientId: string | null,
  over: Partial<typeof scheduledReminders.$inferInsert> = {}
): Promise<typeof scheduledReminders.$inferSelect> {
  const [row] = await tx
    .insert(scheduledReminders)
    .values({
      name: 'IT reminder',
      type: 'patient_specific',
      triggerType: 'on_date',
      scheduledAt: NOW,
      messageTemplate: 'Hi {firstName}, see you {date} at {time}.',
      isActive: true,
      status: 'pending',
      patientId,
      createdById: null,
      ...over,
    })
    .returning()
  return row
}

async function book(
  tx: DB,
  patientId: string,
  doctorId: string,
  date: Date,
  status = 'scheduled'
): Promise<void> {
  await tx.insert(appointments).values({ patientId, doctorId, date, status, type: 'consultation' })
}

const reload = async (tx: DB, id: string) =>
  (await tx.select().from(scheduledReminders).where(eq(scheduledReminders.id, id)))[0]

/** Every text the mock was asked to send, to one number. */
const textsTo = (phone: string) =>
  vi
    .mocked(sendSMS)
    .mock.calls.flatMap(([recipients]) => recipients)
    .filter((r) => r.phone === phone)
    .map((r) => r.message)

describe.skipIf(noDb)('a queued patient reminder against a real database (Task 8.9)', () => {
  afterEach(() => vi.clearAllMocks())

  describe('the claim', () => {
    it('two claims on one row: the first wins, the second gets nothing; a row with lastRunAt ≥ scheduledAt is not claimed', async () => {
      await withRollback(async (tx) => {
        const { id: patientId } = await makePatientWith(tx)
        const row = await makeReminder(tx, patientId)

        // Both ticks read the row before either wrote: the same stale object.
        expect(await claimDueReminder(tx, row, NOW)).toBe(true)
        expect(await claimDueReminder(tx, row, NOW)).toBe(false)
        const claimed = await reload(tx, row.id)
        expect(claimed.lastRunAt).toEqual(NOW)
        // The claim only stamps the row; the result is the winner's to write.
        expect(claimed.status).toBe('pending')

        // A row that ran at or after its time is not claimed, whatever its status says.
        const ran = await makeReminder(tx, patientId, { lastRunAt: at(0.5) })
        expect(await claimDueReminder(tx, ran, NOW)).toBe(false)
        const ranAtItsTime = await makeReminder(tx, patientId, { lastRunAt: NOW })
        expect(await claimDueReminder(tx, ranAtItsTime, NOW)).toBe(false)
        // …one whose last run predates its time (it was put off to a new one) is.
        const putOff = await makeReminder(tx, patientId, { lastRunAt: at(-24) })
        expect(await claimDueReminder(tx, putOff, NOW)).toBe(true)
      })
    })

    it('only a pending row (or one with no status) that is still switched on is claimed', async () => {
      await withRollback(async (tx) => {
        const { id: patientId } = await makePatientWith(tx)

        for (const status of ['sent', 'failed', 'cancelled', 'dismissed']) {
          const row = await makeReminder(tx, patientId, { status })
          expect(await claimDueReminder(tx, row, NOW), status).toBe(false)
        }
        expect(
          await claimDueReminder(tx, await makeReminder(tx, patientId, { status: null }), NOW)
        ).toBe(true)
        expect(
          await claimDueReminder(tx, await makeReminder(tx, patientId, { isActive: false }), NOW)
        ).toBe(false)
      })
    })

    it('a second tick on a real row sends once: the loser finds the claim taken and writes nothing', async () => {
      await withRollback(async (tx) => {
        const { id: patientId, phone } = await makePatientWith(tx)
        await book(tx, patientId, await makeDoctor(tx), at(48))
        const row = await makeReminder(tx, patientId)

        await handleOnDate(tx, row, NOW)
        // The second tick read the row before the first wrote: it is handed the same stale row.
        await handleOnDate(tx, row, at(0.25))

        expect(textsTo(phone)).toHaveLength(1)
        const after = await reload(tx, row.id)
        expect(after.status).toBe('sent')
        expect(after.lastRunAt).toEqual(NOW)
      })
    })

    it('a reminder due in 5 minutes is not sent at the tick before it, and is at the tick after', async () => {
      await withRollback(async (tx) => {
        const { id: patientId, phone } = await makePatientWith(tx)
        await book(tx, patientId, await makeDoctor(tx), at(48))
        const row = await makeReminder(tx, patientId, { scheduledAt: at(5 / 60) })

        await handleOnDate(tx, row, NOW)

        expect(textsTo(phone)).toEqual([])
        expect((await reload(tx, row.id)).lastRunAt).toBeNull()

        await handleOnDate(tx, row, at(0.25))

        expect(textsTo(phone)).toHaveLength(1)
        expect((await reload(tx, row.id)).status).toBe('sent')
      })
    })
  })

  describe('the system-made rows and the staff-made ones', () => {
    it('a system-made row (createdById null) for an archived or do-not-contact patient is closed cancelled and sends nothing', async () => {
      await withRollback(async (tx) => {
        const doctorId = await makeDoctor(tx)
        const archived = await makePatientWith(tx, { archived: true })
        const optedOut = await makePatientWith(tx, { doNotContact: true })
        for (const { id: patientId } of [archived, optedOut]) {
          await book(tx, patientId, doctorId, at(48))
          const row = await makeReminder(tx, patientId, { createdById: null })

          await handleOnDate(tx, row, NOW)

          const after = await reload(tx, row.id)
          expect(after.status, patientId).toBe('cancelled')
          // Claimed first: a second tick cannot close it twice, or send it.
          expect(after.lastRunAt, patientId).toEqual(NOW)
        }
        expect(sendSMS).not.toHaveBeenCalled()
        const rows = await tx
          .select()
          .from(smsMessages)
          .where(eq(smsMessages.patientId, archived.id))
        expect(rows).toEqual([])
      })
    })

    it('a staff-made row for an archived patient is still sent', async () => {
      await withRollback(async (tx) => {
        const staff = await anyUserId(tx)
        const { id: patientId, phone } = await makePatientWith(tx, { archived: true })
        await book(tx, patientId, await makeDoctor(tx), at(48))
        const row = await makeReminder(tx, patientId, { createdById: staff })

        await handleOnDate(tx, row, NOW)

        expect(textsTo(phone)).toHaveLength(1)
        expect((await reload(tx, row.id)).status).toBe('sent')
      })
    })
  })

  describe("the patient's next appointment", () => {
    it('is the earliest visit after now that the patient has not yet arrived for', async () => {
      await withRollback(async (tx) => {
        const { id: patientId } = await makePatientWith(tx)
        const doctorId = await makeDoctor(tx)
        await book(tx, patientId, doctorId, at(-3)) // gone
        await book(tx, patientId, doctorId, at(2), 'cancelled')
        await book(tx, patientId, doctorId, at(3), 'no_show')
        await book(tx, patientId, doctorId, at(4), 'completed')
        await book(tx, patientId, doctorId, at(5), 'checked_in')
        await book(tx, patientId, doctorId, at(6), 'in_chair')
        await book(tx, patientId, doctorId, at(72), 'scheduled')
        await book(tx, patientId, doctorId, at(30), 'confirmed')
        await book(tx, patientId, doctorId, at(50), 'rescheduled')

        expect(await nextAppointmentOf(tx, patientId, NOW)).toEqual(at(30))
        // Nothing before it counts once it has passed.
        expect(await nextAppointmentOf(tx, patientId, at(31))).toEqual(at(50))
      })
    })

    it('is nothing for a patient with no visit to come, and never another patient’s', async () => {
      await withRollback(async (tx) => {
        const alone = await makePatientWith(tx)
        const other = await makePatientWith(tx)
        await book(tx, other.id, await makeDoctor(tx), at(24))

        expect(await nextAppointmentOf(tx, alone.id, NOW)).toBeNull()
      })
    })

    it('the text names the patient’s next appointment, not the send time', async () => {
      await withRollback(async (tx) => {
        const { id: patientId, phone } = await makePatientWith(tx)
        // Thu 12 Nov at 7:50 am; the reminder is sent on Tue 10 Nov at noon.
        await book(tx, patientId, await makeDoctor(tx), new Date('2026-11-12T07:50:00Z'))
        const row = await makeReminder(tx, patientId)

        await handleOnDate(tx, row, NOW)

        // "IT" is the first name of the fixture patient ("IT Claim …"); the day and time are the visit's.
        expect(textsTo(phone)).toEqual(['Hi IT, see you Thu, 12 Nov at 7:50 am.'])
      })
    })
  })

  describe('a patient with no upcoming appointment', () => {
    it('a date/time text is failed once, with one failed row in the SMS log, and never sent or retried', async () => {
      await withRollback(async (tx) => {
        const { id: patientId, phone } = await makePatientWith(tx)
        // Only a visit that has gone and one that was cancelled: nothing to come.
        const doctorId = await makeDoctor(tx)
        await book(tx, patientId, doctorId, at(-48))
        await book(tx, patientId, doctorId, at(48), 'cancelled')
        const row = await makeReminder(tx, patientId)

        await handleOnDate(tx, row, NOW)

        expect(textsTo(phone)).toEqual([])
        const after = await reload(tx, row.id)
        expect(after.status).toBe('failed')
        expect(after.lastRunAt).toEqual(NOW)
        const log = await tx.select().from(smsMessages).where(eq(smsMessages.patientId, patientId))
        expect(log).toHaveLength(1)
        expect(log[0]).toMatchObject({
          recipient: phone,
          type: 'bulk',
          status: 'failed: The patient has no upcoming appointment; the reminder was not sent',
          content: 'Hi IT, see you {date} at {time}.',
        })

        // The next ticks find it done: the row is not written again, nothing is sent.
        await handleOnDate(tx, after, at(0.25))
        await handleOnDate(tx, row, at(0.5))
        expect(textsTo(phone)).toEqual([])
        expect(
          await tx.select().from(smsMessages).where(eq(smsMessages.patientId, patientId))
        ).toHaveLength(1)
      })
    })

    it('a text with no date or time is sent all the same: it names no appointment', async () => {
      await withRollback(async (tx) => {
        const { id: patientId, phone } = await makePatientWith(tx)
        const row = await makeReminder(tx, patientId, {
          messageTemplate: 'Hello {firstName}, time for your check-up at {clinicName}.',
        })

        await handleOnDate(tx, row, NOW)

        expect(textsTo(phone)).toEqual(['Hello IT, time for your check-up at Smile Dental.'])
        expect((await reload(tx, row.id)).status).toBe('sent')
      })
    })

    it('a text that still holds a detail nobody fills is not claimed: it waits for its text to be fixed', async () => {
      await withRollback(async (tx) => {
        const { id: patientId, phone } = await makePatientWith(tx)
        await book(tx, patientId, await makeDoctor(tx), at(48))
        const row = await makeReminder(tx, patientId, {
          messageTemplate: 'Hi {firstName}, see {doctor} on {date}',
        })

        await handleOnDate(tx, row, NOW)

        expect(textsTo(phone)).toEqual([])
        const after = await reload(tx, row.id)
        expect(after.status).toBe('pending')
        expect(after.lastRunAt).toBeNull()
      })
    })
  })

  // Task 8.9 (P2-25): a child's text goes to the guardian's number and is addressed to the guardian.
  describe('a child', () => {
    const CHILD = {
      name: 'Kojo Mensah',
      phone: null,
      isChild: true,
      guardianName: 'Abena Mensimah',
    }

    it('the 24-hour stage text, a queued reminder and a birthday text for a child greet the guardian', async () => {
      await withRollback(async (tx) => {
        const guardianPhone = phoneOf()
        const { id: childId } = await makePatientWith(tx, {
          ...CHILD,
          guardianPhone,
          // Born on this day (UTC noon, so every zone reads it as the 10th): today is their birthday.
          dob: new Date(Date.UTC(2016, 10, 10, 12)),
        })
        const doctorId = await makeDoctor(tx)

        // 1. The 24-hour stage: a visit inside the window [now + 24 h - 15 min, now + 24 h].
        await tx.update(appointmentTypeReminders).set({ isActive: false })
        const [template] = await tx
          .insert(reminderTemplates)
          .values({
            name: `IT stage text ${randomUUID().slice(0, 8)}`,
            messageTemplate: SMS_TEMPLATE_REGISTRY['appointment:reminder'].defaultText,
          })
          .returning()
        await tx.insert(appointmentTypeReminders).values({
          appointmentTypeId: null,
          triggerType: 'before_appointment',
          offsetHours: 24,
          templateId: template.id,
          isActive: true,
        })
        await book(tx, childId, doctorId, new Date(NOW.getTime() + 24 * HOUR - 5 * 60_000))
        await processAppointmentTypeReminders(tx, NOW)

        // 2. A reminder queued for them, naming a date and a time (their next visit is the one above).
        const queued = await makeReminder(tx, childId, {
          messageTemplate:
            'Dear {recipientName}, a note about your visit{forPatient} on {date} at {time}.',
        })
        await handleOnDate(tx, queued, NOW)

        // 3. Today's birthday text.
        const birthday = await makeReminder(tx, null, {
          type: 'birthday',
          name: 'IT birthday',
          messageTemplate: 'Dear {recipientName}, happy birthday to {firstName}!',
        })
        await handleOnDate(tx, birthday, NOW)

        const sentToGuardian = textsTo(guardianPhone)
        expect(sentToGuardian).toEqual([
          'Hello Abena Mensimah, this is a reminder of your dental appointment for Kojo on Wed, 11 Nov at 11:55 am. Please call us if you need to reschedule.',
          'Dear Abena Mensimah, a note about your visit for Kojo on Wed, 11 Nov at 11:55 am.',
          'Dear Abena Mensimah, happy birthday to Kojo!',
        ])
        // Nothing was addressed to the child.
        for (const message of sentToGuardian) expect(message).not.toMatch(/Dear Kojo|Hello Kojo/)
      })
    })

    it('a child with a guardian number and no guardian name is "Parent/Guardian"', async () => {
      await withRollback(async (tx) => {
        const guardianPhone = phoneOf()
        const { id: childId } = await makePatientWith(tx, {
          ...CHILD,
          guardianName: null,
          guardianPhone,
        })
        const row = await makeReminder(tx, childId, {
          messageTemplate: 'Dear {recipientName}, a note{forPatient} from {clinicName}.',
        })

        await handleOnDate(tx, row, NOW)

        expect(textsTo(guardianPhone)).toEqual([
          'Dear Parent/Guardian, a note for Kojo from Smile Dental.',
        ])
      })
    })

    it('a child with only their own phone is addressed as themselves', async () => {
      await withRollback(async (tx) => {
        const own = phoneOf()
        const { id: childId } = await makePatientWith(tx, {
          ...CHILD,
          phone: own,
          guardianPhone: null,
        })
        const row = await makeReminder(tx, childId, {
          messageTemplate: 'Dear {recipientName}, a note{forPatient} from {clinicName}.',
        })

        await handleOnDate(tx, row, NOW)

        expect(textsTo(own)).toEqual(['Dear Kojo Mensah, a note from Smile Dental.'])
      })
    })
  })
})
