/**
 * Final-fix V-1 (final review R2 #1) — the 24-hour and 2-hour reminder stages text a MOVED visit too.
 *
 * The stage sender asked only for `scheduled` and `confirmed` visits, but the portal gives every moved
 * visit the status `rescheduled`: reception moves Ama's Tuesday visit to Thursday, and on Wednesday the
 * stage window held it while the query skipped it, so she got neither text. The stage asks for every
 * visit the patient has not arrived for now (`PRE_ARRIVAL_APPOINTMENT_STATUSES`: scheduled, confirmed,
 * rescheduled and the two legacy statuses booked and unconfirmed) and still not for one that has begun
 * or is over.
 *
 * Runs the real function against a real Postgres, in a `withRollback` sandbox (nothing is committed; the
 * sender is a mock, so no text leaves the machine). Each test first switches off every stage the database
 * already holds (rolled back with the rest), so only the stage it creates sends; the visits are looked up
 * by their own ids, whatever else the database holds in the window.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/scheduler-stage-statuses.test.ts
 */
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'
import {
  appointmentTypeReminderSends,
  appointmentTypeReminders,
  patients,
  reminderTemplates,
} from '../../src/db/schema'

vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
}))

import { processAppointmentTypeReminders } from '../../src/lib/scheduler'
import { sendSMS } from '../../src/lib/sms'
import { makeAppointment, makeDoctor, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

const mockSendSMS = vi.mocked(sendSMS)

const HOUR = 60 * 60 * 1000

/** A patient with a phone: only a patient with a number is ever a candidate for a text. */
async function makePatientWithPhone(tx: DB, label: string): Promise<string> {
  const id = await makePatient(tx, `IT Stage ${label} ${randomUUID().slice(0, 6)}`)
  await tx.update(patients).set({ phone: '+233241234567' }).where(eq(patients.id, id))
  return id
}

/** The patient ids the sender was handed, over every call. */
function texted(): string[] {
  return mockSendSMS.mock.calls.flatMap(([recipients]) =>
    recipients.flatMap((r) => (r.patientId ? [r.patientId] : []))
  )
}

/** The default 24-hour stage, on a template that fills with what the patient row holds. */
async function makeStage(tx: DB, offsetHours: number): Promise<string> {
  const [template] = await tx
    .insert(reminderTemplates)
    .values({
      name: `IT stage status ${randomUUID().slice(0, 8)}`,
      messageTemplate: 'Hi {patientName}, see you {date} at {time}',
    })
    .returning()
  const [policy] = await tx
    .insert(appointmentTypeReminders)
    .values({
      appointmentTypeId: null, // the default stage: it applies to every type with no stage of its own
      triggerType: 'before_appointment',
      offsetHours,
      templateId: template.id,
      isActive: true,
    })
    .returning()
  return policy.id
}

// Every status a visit can hold, and whether the stage texts it.
const TEXTED = ['scheduled', 'confirmed', 'rescheduled', 'booked', 'unconfirmed']
const NOT_TEXTED = ['checked_in', 'in_chair', 'completed', 'cancelled', 'no_show']

describe.skipIf(noDb)('the reminder stages and a moved visit [final-fix V-1]', () => {
  afterEach(() => vi.clearAllMocks())

  it('texts a rescheduled visit in the window once, like a scheduled or confirmed one, and not a visit that has begun or is over', async () => {
    await withRollback(async (tx) => {
      await tx.update(appointmentTypeReminders).set({ isActive: false })
      const doctorId = await makeDoctor(tx)
      const policyId = await makeStage(tx, 24)
      const now = new Date()
      // Inside the [now + 24 h - 15 min, now + 24 h] window the stage looks at.
      const date = new Date(now.getTime() + 24 * HOUR - 5 * 60 * 1000)

      const visits = new Map<string, { patientId: string; appointmentId: string }>()
      for (const status of [...TEXTED, ...NOT_TEXTED]) {
        const patientId = await makePatientWithPhone(tx, status)
        const appointmentId = await makeAppointment(tx, { patientId, doctorId, status, date })
        visits.set(status, { patientId, appointmentId })
      }

      await processAppointmentTypeReminders(tx, now)

      const sentTo = texted()
      for (const status of TEXTED) {
        const { patientId } = visits.get(status) ?? { patientId: '' }
        expect(
          sentTo.filter((id) => id === patientId),
          status
        ).toHaveLength(1)
      }
      for (const status of NOT_TEXTED) {
        const { patientId } = visits.get(status) ?? { patientId: '' }
        expect(sentTo, status).not.toContain(patientId)
      }

      // Recorded as sent for the five texted visits and for no other of these.
      const sends = await tx
        .select({ appointmentId: appointmentTypeReminderSends.appointmentId })
        .from(appointmentTypeReminderSends)
        .where(eq(appointmentTypeReminderSends.policyId, policyId))
      const sentIds = new Set(sends.map((s) => s.appointmentId))
      for (const status of TEXTED) {
        expect(sentIds.has(visits.get(status)?.appointmentId ?? ''), status).toBe(true)
      }
      for (const status of NOT_TEXTED) {
        expect(sentIds.has(visits.get(status)?.appointmentId ?? ''), status).toBe(false)
      }
    })
  })

  it('a second pass over the same window does not text the moved visit again', async () => {
    await withRollback(async (tx) => {
      await tx.update(appointmentTypeReminders).set({ isActive: false })
      const doctorId = await makeDoctor(tx)
      await makeStage(tx, 24)
      const now = new Date()
      const patientId = await makePatientWithPhone(tx, 'moved')
      await makeAppointment(tx, {
        patientId,
        doctorId,
        status: 'rescheduled',
        date: new Date(now.getTime() + 24 * HOUR - 5 * 60 * 1000),
      })

      await processAppointmentTypeReminders(tx, now)
      await processAppointmentTypeReminders(tx, now)

      expect(texted().filter((id) => id === patientId)).toHaveLength(1)
    })
  })

  it('the 2-hour stage texts a moved visit too', async () => {
    await withRollback(async (tx) => {
      await tx.update(appointmentTypeReminders).set({ isActive: false })
      const doctorId = await makeDoctor(tx)
      await makeStage(tx, 2)
      const now = new Date()
      const moved = await makePatientWithPhone(tx, 'moved')
      const attended = await makePatientWithPhone(tx, 'attended')
      const date = new Date(now.getTime() + 2 * HOUR - 5 * 60 * 1000)
      await makeAppointment(tx, { patientId: moved, doctorId, status: 'rescheduled', date })
      await makeAppointment(tx, { patientId: attended, doctorId, status: 'checked_in', date })

      await processAppointmentTypeReminders(tx, now)

      expect(texted()).toContain(moved)
      expect(texted()).not.toContain(attended)
    })
  })
})
