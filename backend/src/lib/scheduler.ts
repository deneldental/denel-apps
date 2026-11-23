/**
 * Scheduled reminders cron runner.
 *
 * Runs every 15 minutes (the `scheduler-tick` cron job, at :00 :15 :30 :45). For each active
 * scheduled_reminder row, determines whether it should fire based on triggerType, sends SMS to the
 * relevant patients, and stamps lastRunAt to prevent double-firing.
 *
 * Trigger types:
 *  - before_appointment  Find upcoming appointments within triggerOffsetHours,
 *                        send a personalised SMS to each patient.
 *  - on_date             Fire once, on the first tick at or after scheduledAt (never before it: up to
 *                        15 minutes late). A patient's reminder is CLAIMED first — one UPDATE …
 *                        RETURNING stamps lastRunAt while the row is still pending and has not run
 *                        since its time — and only the tick that won the claim sends it, so it goes out
 *                        at most once, even if two ticks (or two processes) overlap or one crashes.
 *                        Its {date} and {time} are the patient's NEXT appointment, looked up when it is
 *                        sent; none to name = failed once, not sent and not retried.
 *  - recurring           Fire if the current time matches the cron hour/minute
 *                        window and lastRunAt is from a previous day.
 */

import {
  clinicDayAndTime,
  isWithinQuietHours,
  textUsesAppointment,
  unfilledPlaceholders,
} from '@denel/utils'
import { and, eq, gte, inArray, isNull, lt, lte, or } from 'drizzle-orm'
import { env } from '../config/env'
import { getDb } from '../db'
import {
  appointments,
  appointmentTypeReminderSends,
  appointmentTypeReminders,
  patients,
  scheduledReminders,
  smsMessages,
} from '../db/schema'
import { PRE_ARRIVAL_APPOINTMENT_STATUSES } from './appointment-status'
import {
  excludesAppointmentTypeNames,
  matchesAppointmentTypeName,
  resolveAppointmentTypeNames,
} from './appointment-type-matching'
import { filterContactable } from './comms-consent'
import { runCredentialExpiryCheck } from './credential-expiry'
import { logger } from './logger'
import { nextAppointmentOf } from './next-appointment'
import { birthdayOnWhere } from './patient-birthday'
import { contactPhoneOf } from './patient-contact'
import { getCrmPolicies } from './settings-store'
import { sendSMS } from './sms'
import {
  clinicNameForSms,
  completeTexts,
  freeFormSmsVars,
  renderSms,
  unfilledTextError,
} from './sms-templates'

const TICK_MS = 15 * 60 * 1000 // 15 minutes

// ── Template values ───────────────────────────────────────────────────────────
// Every text sent here has a template with no key, so each fills the same
// free-form set (SMS_TEMPLATE_REGISTRY in @denel/utils): firstName, patientName,
// clinicName, date, time, appointmentDate, appointmentTime. The day and time are
// written by clinicDayAndTime (@denel/utils), the one form every patient text uses. Who the text
// is for comes from the patient row too (freeFormSmsVars → textAudience): a child's text goes to
// the guardian's number, so recipientName / recipientFirstName / forPatient name the guardian and
// the child (Task 8.9).
//
// Batch B1: a text that still holds a placeholder after the fill (`{doctor}`, `{url}`)
// is held, not sent (completeTexts) — before the send, so nothing is recorded as sent. What
// happens next depends on the sender (final review R2-4):
//  - a queued patient reminder and today's birthdays retry on every tick, so they go out once
//    their text is fixed (a held patient reminder is not claimed: the claim is what ends the
//    retries, and it comes after the hold — Task 8.9);
//  - a before-appointment STAGE does not retry the appointments it held: an appointment is inside
//    the stage's 15-minute window for one tick, so after the template is fixed only the
//    appointments whose window comes later get a reminder. The stage's sender therefore writes
//    the failed row in the SMS log for each held recipient (recordHeldStageTexts), so Failed SMS
//    shows who was not reminded.
// A child is texted at the guardian's number (contactPhoneOf).

// ── Minimal cron matcher (hour + minute only) ─────────────────────────────────
// Supports `M H * * *` where M and H can be a number or `*`.
// Returns true if the current hour:minute is within the 15-min tick window.

function cronShouldFireNow(expr: string, now: Date): boolean {
  const parts = expr.trim().split(/\s+/)
  if (parts.length < 2) return false
  const [minutePart, hourPart] = parts

  const h = now.getHours()
  const m = now.getMinutes()

  const hourMatch = hourPart === '*' || Number(hourPart) === h
  // minute matches if within the 15-min window (0–14, 15–29, 30–44, 45–59)
  const minuteMatch = minutePart === '*' || Number(minutePart) === m

  return hourMatch && minuteMatch
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

// ── Core runner ───────────────────────────────────────────────────────────────

async function runScheduler(): Promise<void> {
  const db = getDb(env.DATABASE_URL)
  const now = new Date()

  let reminders: (typeof scheduledReminders.$inferSelect)[]
  try {
    reminders = await db
      .select()
      .from(scheduledReminders)
      .where(eq(scheduledReminders.isActive, true))
  } catch (err) {
    logger.error({ err }, '[scheduler] Failed to fetch scheduled reminders')
    return
  }

  // Quiet hours (Settings → CRM → Automations) hold every queued send —
  // birthday, follow-up, recare, custom — until the first tick after the
  // window; appointment reminders and credential checks below are not held
  // (settings-domain-audit S5-B).
  let holdQueued = false
  try {
    const policies = await getCrmPolicies(db)
    holdQueued =
      policies.quietHoursEnabled &&
      isWithinQuietHours(now, policies.quietHoursStart, policies.quietHoursEnd)
  } catch (err) {
    logger.error({ err }, '[scheduler] could not read CRM policies — not holding sends')
  }

  if (holdQueued) {
    if (reminders.length > 0)
      logger.info({ held: reminders.length }, '[scheduler] quiet hours — queued sends held')
  } else {
    for (const reminder of reminders) {
      try {
        await processReminder(db, reminder, now)
      } catch (err) {
        logger.error({ err, reminderId: reminder.id }, '[scheduler] Error processing reminder')
      }
    }
  }

  // Independent track — Appointment Type Reminders
  try {
    await processAppointmentTypeReminders(db, now)
  } catch (err) {
    logger.error({ err }, '[scheduler] appointment type reminders check failed')
  }

  // Independent track — credential expiry reminders. Idempotent within a
  // ~20h dedupe window so safe to call on every tick.
  try {
    await runCredentialExpiryCheck(db, now)
  } catch (err) {
    logger.error({ err }, '[scheduler] credential expiry check failed')
  }
}

async function processReminder(
  db: ReturnType<typeof getDb>,
  reminder: typeof scheduledReminders.$inferSelect,
  now: Date
): Promise<void> {
  // §13.2 — marketing sends are queued with requiresConfirmation=true and held
  // here until a staff member confirms them (sets confirmedAt). Transactional
  // reminders leave requiresConfirmation=false and dispatch as before.
  if (reminder.requiresConfirmation && !reminder.confirmedAt) return

  switch (reminder.triggerType) {
    case 'on_date':
      await handleOnDate(db, reminder, now)
      break
    case 'recurring':
      await handleRecurring(db, reminder, now)
      break
    default:
      logger.warn(
        { reminderId: reminder.id, triggerType: reminder.triggerType },
        '[scheduler] Unknown triggerType'
      )
  }
}

// ── before_appointment (Appointment Types) ──────────────────────────────────

export async function processAppointmentTypeReminders(
  db: ReturnType<typeof getDb>,
  now: Date
): Promise<void> {
  const policies = await db.query.appointmentTypeReminders.findMany({
    where: and(
      eq(appointmentTypeReminders.triggerType, 'before_appointment'),
      eq(appointmentTypeReminders.isActive, true)
    ),
    with: { template: true },
  })

  if (policies.length === 0) return

  // H3 — duplicate sends are prevented by `appointment_type_reminder_sends`
  // (one row per appointment+policy actually sent), not by assuming the
  // scheduler never runs twice against the same window. See below.

  // Policies are keyed by `appointment_types.id`, but `appointments.type` stores
  // the type NAME — see appointment-type-matching.ts. Translate once for the
  // whole pass rather than per policy.
  const policyTypeIds = policies
    .map((p) => p.appointmentTypeId)
    .filter((id): id is string => Boolean(id))
  const namesById = await resolveAppointmentTypeNames(db, policyTypeIds)
  const configuredNames = Array.from(namesById.values())
  // Read once per pass, and only when a stage has someone to text.
  let clinicName: string | undefined

  for (const policy of policies) {
    const offsetHours = policy.offsetHours
    if (!offsetHours || offsetHours <= 0 || !policy.template) continue

    // Window: appointments whose date falls within [now + offset - 15min, now + offset]
    const windowEnd = new Date(now.getTime() + offsetHours * 60 * 60 * 1000)
    const windowStart = new Date(windowEnd.getTime() - TICK_MS)

    // Default policies apply where type is not explicitly configured
    let typeCondition
    if (policy.appointmentTypeId) {
      const typeName = namesById.get(policy.appointmentTypeId)
      // The type was deleted out from under the policy (the FK cascades, so this
      // is belt-and-braces). Matching nothing beats matching everything.
      if (!typeName) continue
      typeCondition = matchesAppointmentTypeName(typeName)
    } else {
      // Find all types that HAVE explicit rules, and exclude them.
      typeCondition = excludesAppointmentTypeNames(configuredNames)
    }

    // Every visit the patient has not arrived for, not only `scheduled` and `confirmed`: the portal gives
    // a MOVED visit the status `rescheduled`, and it still happens (final-fix V-1). The same set
    // `nextAppointmentOf` and the confirmation page read, the two legacy statuses included.
    const conditions: any[] = [
      gte(appointments.date, windowStart),
      lte(appointments.date, windowEnd),
      inArray(appointments.status, [...PRE_ARRIVAL_APPOINTMENT_STATUSES]),
    ]
    if (typeCondition) conditions.push(typeCondition)

    const upcoming = await db
      .select({
        appointmentId: appointments.id,
        appointmentDate: appointments.date,
        patientId: patients.id,
        patientName: patients.name,
        patientPhone: patients.phone,
        patientIsChild: patients.isChild,
        patientGuardianName: patients.guardianName,
        patientGuardianPhone: patients.guardianPhone,
      })
      .from(appointments)
      .innerJoin(patients, eq(appointments.patientId, patients.id))
      .where(and(...conditions))

    if (upcoming.length === 0) continue

    // H3 — skip any appointment this exact policy has already sent to. This
    // is what makes a manual re-run, or two overlapping ticks, safe: without
    // it, every appointment still inside the window gets a second SMS.
    const alreadySent = await db
      .select({ appointmentId: appointmentTypeReminderSends.appointmentId })
      .from(appointmentTypeReminderSends)
      .where(
        and(
          eq(appointmentTypeReminderSends.policyId, policy.id),
          inArray(
            appointmentTypeReminderSends.appointmentId,
            upcoming.map((r) => r.appointmentId)
          )
        )
      )
    const alreadySentIds = new Set(alreadySent.map((r) => r.appointmentId))
    const candidates = upcoming.filter((r) => !alreadySentIds.has(r.appointmentId))
    if (candidates.length === 0) continue

    clinicName ??= await clinicNameForSms()
    const stageClinicName = clinicName
    const stageTemplate = policy.template.messageTemplate
    const texts = candidates.flatMap((r) => {
      const phone = contactPhoneOf({
        phone: r.patientPhone,
        isChild: r.patientIsChild,
        guardianPhone: r.patientGuardianPhone,
      })
      if (!phone) return []
      return [
        {
          phone,
          message: renderSms(
            stageTemplate,
            freeFormSmsVars({
              patientName: r.patientName,
              isChild: r.patientIsChild,
              guardianName: r.patientGuardianName,
              guardianPhone: r.patientGuardianPhone,
              clinicName: stageClinicName,
              ...clinicDayAndTime(r.appointmentDate),
            })
          ),
          patientId: r.patientId,
          appointmentId: r.appointmentId,
        },
      ]
    })

    // A stage whose text still holds a placeholder nobody fills (the walk database's 24-hour stage
    // on the confirmation-link text: `{doctor}`, `{url}`) sends nothing and records no send (batch
    // B1, 3-1). Those appointments are NOT retried once the template is fixed — their window passes
    // while it is broken, only later appointments go out — so each held recipient gets a failed row
    // in the SMS log (final review R2-4).
    const recipients = completeTexts(texts, { policyId: policy.id })
    await recordHeldStageTexts(
      db,
      texts.filter((t) => !recipients.includes(t))
    )
    if (recipients.length === 0) continue

    const smsResult = await sendSMS(recipients, undefined, 'appointment')
    if (!smsResult.success) {
      logger.error(
        { policyId: policy.id, error: smsResult.error },
        '[scheduler] before_appointment SMS failed'
      )
      continue
    }

    // Record exactly the appointments actually sent to, so a later tick or a
    // manual re-run skips them — not one `sendSMS` itself held back. `onConflictDoNothing`
    // makes this safe even if two scheduler runs raced past the `alreadySent` check above at
    // the same instant — the unique index is the real guarantee, this query is just the fast path.
    const notSent = new Set((smsResult.failed ?? []).map((f) => f.patientId))
    const sentTo = recipients.filter((r) => !notSent.has(r.patientId))
    if (sentTo.length === 0) continue
    await db
      .insert(appointmentTypeReminderSends)
      .values(sentTo.map((r) => ({ appointmentId: r.appointmentId, policyId: policy.id })))
      .onConflictDoNothing()

    logger.info(
      { policyId: policy.id, sentCount: sentTo.length },
      '[scheduler] before_appointment reminder sent'
    )
  }
}

/**
 * The failed row `sendSMS` writes for a text it holds back (the same sentence, the intended phone,
 * type `appointment`), written by a stage sender that held the text itself before calling it
 * (final review R2-4). Once per recipient: a text already in the log for that number and wording
 * (a manual re-run over the same window) is not written again. A failed write never fails the pass.
 */
async function recordHeldStageTexts(
  db: ReturnType<typeof getDb>,
  held: ReadonlyArray<{ phone: string; message: string; patientId?: string }>
): Promise<void> {
  if (held.length === 0) return
  try {
    const known = await db
      .select({ recipient: smsMessages.recipient, content: smsMessages.content })
      .from(smsMessages)
      .where(
        and(
          eq(smsMessages.type, 'appointment'),
          inArray(
            smsMessages.recipient,
            held.map((h) => h.phone)
          ),
          inArray(
            smsMessages.content,
            held.map((h) => h.message)
          )
        )
      )
    const seen = new Set(known.map((k) => JSON.stringify([k.recipient, k.content])))
    const rows = held
      .filter((h) => !seen.has(JSON.stringify([h.phone, h.message])))
      .map((h) => ({
        batchId: 'FAILED',
        messageId: 'FAILED',
        recipient: h.phone,
        content: h.message,
        type: 'appointment',
        status: `failed: ${unfilledTextError(unfilledPlaceholders(h.message))}`,
        patientId: h.patientId ?? null,
      }))
    if (rows.length > 0) await db.insert(smsMessages).values(rows)
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      '[scheduler] could not write the failed rows of the held stage texts'
    )
  }
}

// ── on_date ───────────────────────────────────────────────────────────────────

/** Why a reminder that names a date and a time was not sent: the patient has no visit to name. */
export const NO_UPCOMING_APPOINTMENT_ERROR =
  'The patient has no upcoming appointment; the reminder was not sent'

/**
 * Claim a due reminder (Task 8.9, P2-44): ONE `UPDATE … RETURNING` that decides which tick, or which
 * process, sends it. It stamps `lastRunAt` and succeeds only while the row is still active and pending
 * (or has no status) and has not run since its time (`lastRunAt` empty or before `scheduledAt`).
 * Every tick that read the row before the winner's write reached the database finds nothing here and
 * does nothing. The winner writes everything else — the text, the log row, the result — so racing
 * ticks cannot send twice or write two failed rows, and a crash after the claim leaves the row
 * claimed: it goes out at most once, never twice. The old code stamped `lastRunAt` AFTER the send,
 * and as `now`, a moment before the time the next tick still counted as due.
 */
export async function claimDueReminder(
  db: ReturnType<typeof getDb>,
  reminder: typeof scheduledReminders.$inferSelect,
  now: Date
): Promise<boolean> {
  const claimed = await db
    .update(scheduledReminders)
    .set({ lastRunAt: now, updatedAt: now })
    .where(
      and(
        eq(scheduledReminders.id, reminder.id),
        // Switched off, cancelled or answered since the tick read it: not this tick's to send.
        eq(scheduledReminders.isActive, true),
        or(isNull(scheduledReminders.status), eq(scheduledReminders.status, 'pending')),
        or(
          isNull(scheduledReminders.lastRunAt),
          lt(scheduledReminders.lastRunAt, scheduledReminders.scheduledAt)
        )
      )
    )
    .returning({ id: scheduledReminders.id })
  return claimed.length > 0
}

export async function handleOnDate(
  db: ReturnType<typeof getDb>,
  reminder: typeof scheduledReminders.$inferSelect,
  now: Date
): Promise<void> {
  const scheduledAt = reminder.scheduledAt
  if (!scheduledAt) return

  // Already ran after the scheduled time
  if (reminder.lastRunAt && reminder.lastRunAt >= scheduledAt) return

  // Not due yet. A reminder goes out on the first tick at or after its time, never before it: it used
  // to go out as soon as its time fell inside the NEXT tick, so a reminder set for 19:05 was sent at
  // 19:00 (P2-44). This holds for every on_date row, the birthday one and the one with no patient too.
  if (scheduledAt > now) return

  // For birthday-type reminders: find patients whose birthday is today
  if (reminder.type === 'birthday') {
    await handleBirthdayReminder(db, reminder, now)
    return
  }

  // Patient-specific reminder — send SMS directly to the linked patient
  if (reminder.patientId) {
    await handlePatientReminder(db, reminder, reminder.patientId, now)
    return
  }

  // Generic on_date with no patient: just mark as run
  await db
    .update(scheduledReminders)
    .set({ lastRunAt: now })
    .where(eq(scheduledReminders.id, reminder.id))

  logger.info(
    { reminderId: reminder.id, type: reminder.type },
    '[scheduler] on_date reminder fired'
  )
}

/**
 * A due reminder for one patient. In order: read the patient; a row the SYSTEM made for a patient who
 * is now archived or opted out is claimed and closed; build the text WITHOUT writing anything (a text
 * that still holds a detail nobody fills is held and not claimed, so it goes out once its text is
 * fixed); claim it; and only then — having won — write the result and send. `{date}` / `{time}` are the
 * patient's next appointment, read only for a text that names one.
 */
async function handlePatientReminder(
  db: ReturnType<typeof getDb>,
  reminder: typeof scheduledReminders.$inferSelect,
  patientId: string,
  now: Date
): Promise<void> {
  const [patient] = await db
    .select({
      id: patients.id,
      name: patients.name,
      phone: patients.phone,
      isChild: patients.isChild,
      guardianName: patients.guardianName,
      guardianPhone: patients.guardianPhone,
      archived: patients.archived,
      doNotContact: patients.doNotContact,
    })
    .from(patients)
    .where(eq(patients.id, patientId))

  /** The result, written only by the tick that won the claim. */
  const close = (status: 'sent' | 'failed' | 'cancelled') =>
    db
      .update(scheduledReminders)
      .set({ status, updatedAt: now })
      .where(eq(scheduledReminders.id, reminder.id))

  // A row the system made — the recare batch and the CRM auto-queue write them with no author — for a
  // patient archived or opted out after it was queued is not sent. A row a staff member made is
  // explicit and is. (A reminder whose author's login was deleted reads as system-made:
  // `createdById` is ON DELETE SET NULL.)
  if (patient && !reminder.createdById && (patient.archived || patient.doNotContact)) {
    if (!(await claimDueReminder(db, reminder, now))) return
    await close('cancelled')
    logger.info(
      { reminderId: reminder.id, patientId: patient.id },
      '[scheduler] system-made reminder closed, not sent: the patient is archived or opted out'
    )
    return
  }

  // The text, built read-only.
  const contactPhone = patient ? contactPhoneOf(patient) : null
  let message = ''
  let noUpcomingAppointment = false
  if (patient && contactPhone) {
    // Only a text that names a date or a time reads the appointments.
    const usesAppointment = textUsesAppointment(reminder.messageTemplate)
    const next = usesAppointment ? await nextAppointmentOf(db, patient.id, now) : null
    noUpcomingAppointment = usesAppointment && next === null
    message = renderSms(
      reminder.messageTemplate,
      freeFormSmsVars({
        patientName: patient.name,
        isChild: patient.isChild,
        guardianName: patient.guardianName,
        guardianPhone: patient.guardianPhone,
        clinicName: await clinicNameForSms(),
        // With no upcoming appointment there is no date and no time: they stay in the text as typed.
        ...(next ? clinicDayAndTime(next) : {}),
      })
    )
    // Text still holds a placeholder nobody fills: nothing is sent and the reminder is left as it is —
    // not claimed, neither "sent" nor "failed" — so it goes out on the tick after its text is fixed.
    // Not for the no-appointment case, which is failed once below: it must not be retried every tick.
    if (
      !noUpcomingAppointment &&
      completeTexts([{ message }], { reminderId: reminder.id }).length === 0
    )
      return
  }

  // Claimed before anything is written or sent: a second tick, or a second process, loses the race.
  if (!(await claimDueReminder(db, reminder, now))) return

  if (!patient || !contactPhone) {
    logger.warn(
      { reminderId: reminder.id, patientId: reminder.patientId },
      '[scheduler] patient has no phone number'
    )
    await close('failed')
    return
  }

  if (noUpcomingAppointment) {
    await recordNoAppointmentText(db, { phone: contactPhone, message, patientId: patient.id })
    logger.warn(
      { reminderId: reminder.id, patientId: patient.id },
      '[scheduler] patient reminder not sent: the patient has no upcoming appointment'
    )
    await close('failed')
    return
  }

  let smsSent = false
  try {
    const smsResult = await sendSMS(
      [{ phone: contactPhone, message, patientId: patient.id }],
      undefined,
      'bulk'
    )
    if (smsResult.success) {
      smsSent = true
      logger.info(
        { reminderId: reminder.id, patientId: patient.id },
        '[scheduler] patient_specific reminder sent'
      )
    } else {
      logger.error(
        { reminderId: reminder.id, patientId: patient.id, error: smsResult.error },
        '[scheduler] patient_specific SMS failed — marked failed'
      )
    }
  } catch (err) {
    // After the claim a thrown error must still end in a result, or the row stays pending for ever.
    logger.error(
      {
        reminderId: reminder.id,
        patientId: patient.id,
        err: err instanceof Error ? err.message : String(err),
      },
      '[scheduler] patient_specific SMS threw — marked failed'
    )
  }
  await close(smsSent ? 'sent' : 'failed')
}

/**
 * The failed row the SMS log shows for a reminder that names a date and a time when the patient has no
 * upcoming appointment (the same row `sendSMS` writes for a held text: the intended phone, type `bulk`,
 * what it would have said with the details nobody could fill left as typed). Written once, by the tick
 * that won the claim. A failed write never fails the pass.
 */
async function recordNoAppointmentText(
  db: ReturnType<typeof getDb>,
  row: { phone: string; message: string; patientId: string }
): Promise<void> {
  try {
    await db.insert(smsMessages).values({
      batchId: 'FAILED',
      messageId: 'FAILED',
      recipient: row.phone,
      content: row.message,
      type: 'bulk',
      status: `failed: ${NO_UPCOMING_APPOINTMENT_ERROR}`,
      patientId: row.patientId,
    })
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      '[scheduler] could not write the failed row of a reminder with no upcoming appointment'
    )
  }
}

// ── recurring ─────────────────────────────────────────────────────────────────

async function handleRecurring(
  db: ReturnType<typeof getDb>,
  reminder: typeof scheduledReminders.$inferSelect,
  now: Date
): Promise<void> {
  // Don't re-run within the same day unless cron says otherwise
  if (reminder.lastRunAt && isSameDay(reminder.lastRunAt, now)) return

  if (reminder.cronExpression && !cronShouldFireNow(reminder.cronExpression, now)) return

  if (reminder.type === 'birthday') {
    await handleBirthdayReminder(db, reminder, now)
    return
  }

  // Generic recurring: mark run
  await db
    .update(scheduledReminders)
    .set({ lastRunAt: now })
    .where(eq(scheduledReminders.id, reminder.id))

  logger.info(
    { reminderId: reminder.id, type: reminder.type },
    '[scheduler] recurring reminder fired'
  )
}

// ── Birthday helper ───────────────────────────────────────────────────────────

async function handleBirthdayReminder(
  db: ReturnType<typeof getDb>,
  reminder: typeof scheduledReminders.$inferSelect,
  now: Date
): Promise<void> {
  const todayMonth = now.getMonth() + 1
  const todayDay = now.getDate()

  // Patients whose dob month+day matches today. A placeholder date of birth (1900-01-01, the one an
  // online booking's patient is stored with) is no birthday: `birthdayOnWhere` leaves it out (V-10).
  const birthdayPatients = await db
    .select({
      id: patients.id,
      name: patients.name,
      phone: patients.phone,
      isChild: patients.isChild,
      guardianName: patients.guardianName,
      guardianPhone: patients.guardianPhone,
    })
    .from(patients)
    .where(birthdayOnWhere(todayMonth, todayDay))

  // A child is texted at the guardian's number (3-5).
  const withPhone = birthdayPatients.flatMap((p) => {
    const phone = contactPhoneOf(p)
    return phone ? [{ ...p, phone }] : []
  })
  const clinicName = withPhone.length > 0 ? await clinicNameForSms() : ''
  const texts = withPhone.map((p) => ({
    phone: p.phone,
    message: renderSms(
      reminder.messageTemplate,
      freeFormSmsVars({
        patientName: p.name,
        isChild: p.isChild,
        guardianName: p.guardianName,
        guardianPhone: p.guardianPhone,
        clinicName,
        ...clinicDayAndTime(now),
      })
    ),
    patientId: p.id,
  }))
  // The birthday text is marketing: a patient who opted out (doNotContact) is not texted (3-6).
  // A text that still holds a placeholder nobody fills is held, and — when that is every text —
  // the reminder is not marked as run, so it goes out once its template is fixed (3-1).
  const contactable = await filterContactable(db, texts)
  const recipients = completeTexts(contactable, { reminderId: reminder.id })
  if (contactable.length > 0 && recipients.length === 0) return

  if (recipients.length > 0) {
    const smsResult = await sendSMS(recipients, undefined, 'birthday')
    if (!smsResult.success) {
      logger.error(
        { reminderId: reminder.id, error: smsResult.error },
        '[scheduler] birthday SMS failed — lastRunAt not updated'
      )
      return
    }
  }

  await db
    .update(scheduledReminders)
    .set({ lastRunAt: now })
    .where(eq(scheduledReminders.id, reminder.id))

  logger.info(
    { reminderId: reminder.id, sentCount: recipients.length },
    '[scheduler] birthday reminder sent'
  )
}

// ── Bootstrap ─────────────────────────────────────────────────────────────────

export function startScheduler(): void {
  // Run immediately on startup, then every 15 minutes
  runScheduler().catch((err) => logger.error({ err }, '[scheduler] Initial run failed'))

  setInterval(() => {
    runScheduler().catch((err) => logger.error({ err }, '[scheduler] Tick failed'))
  }, TICK_MS)

  logger.info('[scheduler] Started — tick interval: 15 minutes')
}

export { runScheduler }
