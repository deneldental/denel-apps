/**
 * Regression test for H3 — `processAppointmentTypeReminders` had no
 * idempotency guard at all; its own comment admitted "this could double-fire
 * if the scheduler is rerun manually within 15 mins." See
 * project-docs/patient-records-and-scheduling-audit.md, H3.
 *
 * Exercises the real function against a real Postgres — the window query and
 * the `appointment_type_reminder_sends` unique-index dedupe both need a real
 * DB, not a mock. Each test first switches off every stage the database
 * already holds (rolled back with the rest), so only the stage it creates
 * sends — a new system ships a 24-hour stage of its own (migration 0236).
 */
import { randomUUID } from 'node:crypto'
import { SMS_TEMPLATE_REGISTRY } from '@denel/utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'
import {
  appointments,
  appointmentTypeReminderSends,
  appointmentTypeReminders,
  patients,
  reminderTemplates,
} from '../../src/db/schema'

vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
}))

import { eq } from 'drizzle-orm'
import { processAppointmentTypeReminders } from '../../src/lib/scheduler'
import { sendSMS } from '../../src/lib/sms'
import { makeDoctor, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

const mockSendSMS = vi.mocked(sendSMS)

/** A patient with a phone — `makePatient` doesn't set one, and only patients
 *  with a phone are ever candidates for an SMS reminder. */
async function makePatientWithPhone(tx: DB): Promise<string> {
  const id = await makePatient(tx, 'Reminder IT Patient')
  await tx.update(patients).set({ phone: '+233241234567' }).where(eq(patients.id, id))
  return id
}

async function makeReminderPolicy(
  tx: DB,
  offsetHours: number
): Promise<{ policyId: string; templateId: string }> {
  const [template] = await tx
    .insert(reminderTemplates)
    .values({
      name: `IT template ${randomUUID().slice(0, 8)}`,
      messageTemplate: 'Hi {patientName}',
    })
    .returning()
  const [policy] = await tx
    .insert(appointmentTypeReminders)
    .values({
      appointmentTypeId: null, // default policy — applies to every unconfigured type
      triggerType: 'before_appointment',
      offsetHours,
      templateId: template.id,
      isActive: true,
    })
    .returning()
  return { policyId: policy.id, templateId: template.id }
}

async function makeUpcomingAppointment(
  tx: DB,
  patientId: string,
  doctorId: string,
  offsetHours: number
): Promise<string> {
  const [row] = await tx
    .insert(appointments)
    .values({
      patientId,
      doctorId,
      // Inside the [now + offset - 15min, now + offset] window the function computes.
      date: new Date(Date.now() + offsetHours * 60 * 60 * 1000 - 5 * 60 * 1000),
      status: 'scheduled',
      type: 'consultation',
    })
    .returning()
  return row.id
}

describe.skipIf(noDb)('processAppointmentTypeReminders [H3]', () => {
  afterEach(() => vi.clearAllMocks())

  it('sends once and records the send', async () => {
    await withRollback(async (tx) => {
      await tx.update(appointmentTypeReminders).set({ isActive: false })
      const patientId = await makePatientWithPhone(tx)
      const doctorId = await makeDoctor(tx)
      const { policyId } = await makeReminderPolicy(tx, 24)
      const appointmentId = await makeUpcomingAppointment(tx, patientId, doctorId, 24)

      await processAppointmentTypeReminders(tx, new Date())

      expect(mockSendSMS).toHaveBeenCalledTimes(1)
      const sends = await tx
        .select()
        .from(appointmentTypeReminderSends)
        .where(eq(appointmentTypeReminderSends.appointmentId, appointmentId))
      expect(sends).toHaveLength(1)
      expect(sends[0].policyId).toBe(policyId)
    })
  })

  it('does not send a second time on a re-run against the same window', async () => {
    await withRollback(async (tx) => {
      await tx.update(appointmentTypeReminders).set({ isActive: false })
      const patientId = await makePatientWithPhone(tx)
      const doctorId = await makeDoctor(tx)
      await makeReminderPolicy(tx, 24)
      await makeUpcomingAppointment(tx, patientId, doctorId, 24)

      const now = new Date()
      await processAppointmentTypeReminders(tx, now)
      expect(mockSendSMS).toHaveBeenCalledTimes(1)

      // The exact scenario the original code's comment admitted: the scheduler
      // is rerun (manually, or an overlapping tick) against the same window.
      await processAppointmentTypeReminders(tx, now)
      expect(mockSendSMS).toHaveBeenCalledTimes(1)
    })
  })

  it('still sends to a different appointment under the same policy', async () => {
    await withRollback(async (tx) => {
      await tx.update(appointmentTypeReminders).set({ isActive: false })
      const doctorId = await makeDoctor(tx)
      const { policyId } = await makeReminderPolicy(tx, 24)

      const patientA = await makePatientWithPhone(tx)
      const apptA = await makeUpcomingAppointment(tx, patientA, doctorId, 24)
      const now = new Date()
      await processAppointmentTypeReminders(tx, now)
      expect(mockSendSMS).toHaveBeenCalledTimes(1)

      // A second, different appointment under the same policy in the same
      // tick must still go out — the dedupe is per-appointment, not per-policy.
      const patientB = await makePatientWithPhone(tx)
      const apptB = await makeUpcomingAppointment(tx, patientB, doctorId, 24)
      await processAppointmentTypeReminders(tx, now)
      expect(mockSendSMS).toHaveBeenCalledTimes(2)

      const sends = await tx
        .select({ appointmentId: appointmentTypeReminderSends.appointmentId })
        .from(appointmentTypeReminderSends)
        .where(eq(appointmentTypeReminderSends.policyId, policyId))
      const sentIds = sends.map((s) => s.appointmentId)
      expect(sentIds).toContain(apptA)
      expect(sentIds).toContain(apptB)
    })
  })

  // Task 4.4 (P1-12 / P1-13): a stage's template has no key, so it fills the whole free-form set
  // whatever the spelling — it used to fill only {patientName} {appointmentDate} {appointmentTime}.
  it('a template written with {Patientname} {date} {time} {appointmentDate} sends with every placeholder filled', async () => {
    await withRollback(async (tx) => {
      await tx.update(appointmentTypeReminders).set({ isActive: false })
      const patientId = await makePatientWithPhone(tx)
      const doctorId = await makeDoctor(tx)
      const [template] = await tx
        .insert(reminderTemplates)
        .values({
          name: `IT template ${randomUUID().slice(0, 8)}`,
          messageTemplate: 'Hi {Patientname}, see you {date} at {time} ({appointmentDate})',
        })
        .returning()
      await tx.insert(appointmentTypeReminders).values({
        appointmentTypeId: null,
        triggerType: 'before_appointment',
        offsetHours: 24,
        templateId: template.id,
        isActive: true,
      })
      await makeUpcomingAppointment(tx, patientId, doctorId, 24)

      await processAppointmentTypeReminders(tx, new Date())

      expect(mockSendSMS).toHaveBeenCalledTimes(1)
      // Any of the walk's own appointments in the same window are texted (by the mock) too.
      const [recipients] = mockSendSMS.mock.calls[0]
      const message = recipients.find((r) => r.patientId === patientId)?.message ?? ''
      expect(message).toMatch(/^Hi Reminder IT Patient, see you .+ at .+ \(.+\)$/)
      expect(message).not.toMatch(/[{}]/)
    })
  })
})

// Batch B1 (3-1, 3-5), against the real window query and the real sends table. The walk database's
// 24-hour stage sat on the confirmation-link text ("… with {doctor}. Confirm or cancel: {url}") and
// texted the braces to real phones; a child has no phone of their own, so the guardian never got one.
describe.skipIf(noDb)('processAppointmentTypeReminders — held texts and guardians [B1]', () => {
  afterEach(() => vi.clearAllMocks())

  it('a stage on the confirmation-link text sends nothing and records no send; once its text is fixed the next tick sends', async () => {
    await withRollback(async (tx) => {
      await tx.update(appointmentTypeReminders).set({ isActive: false })
      const patientId = await makePatientWithPhone(tx)
      const doctorId = await makeDoctor(tx)
      const [template] = await tx
        .insert(reminderTemplates)
        .values({
          name: `IT held template ${randomUUID().slice(0, 8)}`,
          messageTemplate: SMS_TEMPLATE_REGISTRY['appointment:confirm_link'].defaultText,
        })
        .returning()
      await tx.insert(appointmentTypeReminders).values({
        appointmentTypeId: null,
        triggerType: 'before_appointment',
        offsetHours: 24,
        templateId: template.id,
        isActive: true,
      })
      const appointmentId = await makeUpcomingAppointment(tx, patientId, doctorId, 24)
      const now = new Date()

      await processAppointmentTypeReminders(tx, now)

      expect(mockSendSMS).not.toHaveBeenCalled()
      const held = await tx
        .select()
        .from(appointmentTypeReminderSends)
        .where(eq(appointmentTypeReminderSends.appointmentId, appointmentId))
      expect(held).toHaveLength(0)

      // The admin fixes the template; the stage was never marked as done, so it sends now.
      await tx
        .update(reminderTemplates)
        .set({ messageTemplate: 'Hi {patientName}, see you {date} at {time}' })
        .where(eq(reminderTemplates.id, template.id))
      await processAppointmentTypeReminders(tx, now)

      expect(mockSendSMS).toHaveBeenCalledTimes(1)
      const [recipients] = mockSendSMS.mock.calls[0]
      const message = recipients.find((r) => r.patientId === patientId)?.message ?? ''
      expect(message).toMatch(/^Hi Reminder IT Patient, see you .+ at .+$/)
      expect(message).not.toMatch(/[{}]/)
      const sent = await tx
        .select()
        .from(appointmentTypeReminderSends)
        .where(eq(appointmentTypeReminderSends.appointmentId, appointmentId))
      expect(sent).toHaveLength(1)
    })
  })

  it("texts a child at the guardian's number — the child has none of their own", async () => {
    await withRollback(async (tx) => {
      await tx.update(appointmentTypeReminders).set({ isActive: false })
      const patientId = await makePatient(tx, 'Guardian IT Child')
      await tx
        .update(patients)
        .set({ isChild: true, phone: null, guardianPhone: '+233241234570' })
        .where(eq(patients.id, patientId))
      const doctorId = await makeDoctor(tx)
      const { policyId } = await makeReminderPolicy(tx, 24)
      const appointmentId = await makeUpcomingAppointment(tx, patientId, doctorId, 24)

      await processAppointmentTypeReminders(tx, new Date())

      expect(mockSendSMS).toHaveBeenCalledTimes(1)
      const [recipients] = mockSendSMS.mock.calls[0]
      expect(recipients.find((r) => r.patientId === patientId)?.phone).toBe('+233241234570')
      const sends = await tx
        .select()
        .from(appointmentTypeReminderSends)
        .where(eq(appointmentTypeReminderSends.appointmentId, appointmentId))
      expect(sends.map((r) => r.policyId)).toEqual([policyId])
    })
  })
})
