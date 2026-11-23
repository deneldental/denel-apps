import {
  clinicDayAndTime,
  SMS_TEMPLATE_REGISTRY,
  type TextAudienceInput,
  textAudience,
} from '@denel/utils'
import { and, eq, isNull } from 'drizzle-orm'
import { appointmentTypeReminders, patients } from '../db/schema'
import { resolveAppointmentTypeId } from './appointment-type-matching'
import { logError } from './logger'
import { contactPhoneOf } from './patient-contact'
import { sendSMS } from './sms'
import {
  clinicNameForSms,
  completeTexts,
  freeFormSmsVars,
  renderSms,
  resolveSmsTemplate,
} from './sms-templates'

/** How long a booking waits for its text before it answers (batch B2, 3-3). */
export const BOOKING_TEXT_WAIT_MS = 8_000

/** The sentences a booking answers with when its text did not go out; a person reads them. */
export const BOOKING_TEXT_ERRORS = {
  noPhone: 'This patient has no phone number.',
  failed: 'The text could not be sent.',
} as const

/**
 * What a booking can say about its text: sent, why not, or — a send still running when the wait
 * ended — `smsPending`. A text still on its way is not a failure, so it carries no `smsError`
 * (final review R2-2): the screen says it is still being sent, not that it was not sent.
 */
export type BookingTextResult =
  | { smsSent: true }
  | { smsSent: false; smsError: string }
  | { smsSent: false; smsPending: true }

/**
 * The "your appointment has been scheduled" text: the stored `appointment:scheduled` template when
 * one is active, else the registry's shipped one, with the patient's name and the day and time as
 * every patient text writes them (the clinic's locale and zone, no seconds). `rescheduled` says
 * "rescheduled" for a visit that was moved. The patient is the row's own fields: the text is
 * addressed to whoever owns the number it goes to, so a child's reads "Dear <guardian>, your
 * appointment for <child> ..." (`textAudience`, Task 8.9).
 */
export async function scheduledAppointmentText(
  db: Parameters<typeof resolveSmsTemplate>[0],
  visit: { patient: TextAudienceInput; date: Date; rescheduled?: boolean }
): Promise<string> {
  let template: string = await resolveSmsTemplate(
    db,
    'appointment:scheduled',
    process.env.APPOINTMENT_SMS || SMS_TEMPLATE_REGISTRY['appointment:scheduled'].defaultText
  )
  if (visit.rescheduled) template = template.replace('scheduled', 'rescheduled')
  return renderSms(template, {
    patientName: visit.patient.name || 'Patient',
    ...textAudience(visit.patient),
    ...clinicDayAndTime(visit.date),
  })
}

/**
 * Texts the patient about a new booking, and says what happened.
 *
 * The receptionist ticked "Send SMS notification". Each active `on_booking` reminder stage for the
 * appointment's type (or the default stage) sends its own text; with none that has a text — the state
 * of every new system, which is seeded with a 24-hour reminder only — the shipped "scheduled" text
 * goes out instead, so the box never does nothing. A child is texted at the guardian's number.
 *
 * The answer is true: `smsSent` only once every text has been handed to the provider and accepted;
 * otherwise a plain sentence says why (no phone number, not sent), or `smsPending` says the send is
 * still running. It waits for the
 * sends at most `BOOKING_TEXT_WAIT_MS`, and it never throws — the booking stands whatever happens to
 * the text. A text that still holds a detail nobody fills is held back, not sent (batch B1, 3-1).
 */
export async function handleOnBookingReminders(
  db: any,
  appointment: any,
  userId: string
): Promise<BookingTextResult> {
  try {
    const apptDate = new Date(appointment.date)

    // 1. Fetch the applicable reminder policies.
    // `appointment.type` is a type NAME; policies are keyed by the type's UUID —
    // see appointment-type-matching.ts. A name with no matching type (website
    // bookings store a service name) resolves to null and falls through to the
    // default policy below, which is the same outcome as an unconfigured type.
    const appointmentTypeId = await resolveAppointmentTypeId(db, appointment.type)

    let policies = appointmentTypeId
      ? await db.query.appointmentTypeReminders.findMany({
          where: and(
            eq(appointmentTypeReminders.appointmentTypeId, appointmentTypeId),
            eq(appointmentTypeReminders.triggerType, 'on_booking'),
            eq(appointmentTypeReminders.isActive, true)
          ),
          with: { template: true },
        })
      : []

    // If none found for the specific type, fallback to default (null)
    if (policies.length === 0) {
      policies = await db.query.appointmentTypeReminders.findMany({
        where: and(
          isNull(appointmentTypeReminders.appointmentTypeId),
          eq(appointmentTypeReminders.triggerType, 'on_booking'),
          eq(appointmentTypeReminders.isActive, true)
        ),
        with: { template: true },
      })
    }

    // 2. Who to text: the patient, or a child's guardian (batch B1, 3-5).
    const patient = appointment.patientId
      ? await db.query.patients.findFirst({ where: eq(patients.id, appointment.patientId) })
      : null
    if (!patient) return { smsSent: false, smsError: BOOKING_TEXT_ERRORS.failed }
    const contactPhone = contactPhoneOf(patient)
    if (!contactPhone) return { smsSent: false, smsError: BOOKING_TEXT_ERRORS.noPhone }

    // 3. The texts. A template with no key: the free-form set of SMS_TEMPLATE_REGISTRY, the day and
    // time written the way every patient text writes them (3-4).
    const stages = policies.filter((policy: { template?: unknown }) => policy.template)
    const messages: string[] = []
    if (stages.length > 0) {
      const vars = freeFormSmsVars({
        patientName: patient.name || 'Patient',
        isChild: patient.isChild,
        guardianName: patient.guardianName,
        guardianPhone: patient.guardianPhone,
        clinicName: await clinicNameForSms(),
        ...clinicDayAndTime(apptDate),
      })
      for (const policy of stages) {
        const message = renderSms(policy.template.messageTemplate, vars)
        // A stage whose text still holds a placeholder nobody fills sends nothing (3-1).
        if (completeTexts([{ message }], { policyId: policy.id }).length === 0) continue
        messages.push(message)
      }
    } else {
      const message = await scheduledAppointmentText(db, { patient, date: apptDate })
      if (completeTexts([{ message }], { key: 'appointment:scheduled' }).length > 0) {
        messages.push(message)
      }
    }
    if (messages.length === 0) return { smsSent: false, smsError: BOOKING_TEXT_ERRORS.failed }

    // 4. Send, and wait for the answer — but not for ever. A send that is still running when the
    // wait ends carries on in the background; its outcome is in the SMS log.
    const sends = messages.map(async (message): Promise<boolean> => {
      try {
        const result = await sendSMS(
          [{ phone: contactPhone, message, patientId: patient.id }],
          undefined,
          'appointment',
          userId
        )
        return result?.success === true
      } catch (err) {
        logError(err, { context: 'handleOnBookingReminders sendSMS' })
        return false
      }
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const stillSending = new Promise<'pending'>((resolve) => {
      timer = setTimeout(() => resolve('pending'), BOOKING_TEXT_WAIT_MS)
    })
    try {
      const outcome = await Promise.race([Promise.all(sends), stillSending])
      if (outcome === 'pending') return { smsSent: false, smsPending: true }
      return outcome.every(Boolean)
        ? { smsSent: true }
        : { smsSent: false, smsError: BOOKING_TEXT_ERRORS.failed }
    } finally {
      clearTimeout(timer)
    }
  } catch (err) {
    logError(err, { context: 'handleOnBookingReminders' })
    return { smsSent: false, smsError: BOOKING_TEXT_ERRORS.failed }
  }
}
