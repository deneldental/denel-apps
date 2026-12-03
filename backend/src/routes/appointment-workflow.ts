/**
 * Appointment workflow routes — Phase 1.5
 *
 * Handles:
 * - Status transitions (check-in, in-chair, complete, no-show)
 * - Confirmation token generation + SMS dispatch
 * - Public confirmation landing endpoint (no auth — token-based)
 */

import { clinicDayAndTime, firstNameOf, SMS_TEMPLATE_REGISTRY, textAudience } from '@denel/utils'
import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { type DB, getDb } from '../db'
import { appointments, patients } from '../db/schema'
import { CheckInError, checkInAppointment } from '../lib/appointment-checkin'
import { appointmentForAnswer } from '../lib/appointment-doctor'
import {
  canChangeStatus,
  estimateFieldsOnCompletion,
  isPreArrivalStatus,
  NO_SHOW_TOO_EARLY,
  noShowTooEarly,
  pastDayDecision,
  TERMINAL_APPOINTMENT_STATUSES,
} from '../lib/appointment-status'
import { createAuditLog } from '../lib/audit'
import { doctorDisplayName } from '../lib/doctor-name'
import { enrichAppointment, syncAppointmentUpdated } from '../lib/google-calendar'
import { logError } from '../lib/logger'
import { ACTIONS, MODULES } from '../lib/modules'
import { contactPhoneOf } from '../lib/patient-contact'
import { sendPaymentReceiptSms } from '../lib/payment-receipt-sms'
import { ensurePendingMedicalRecord } from '../lib/pending-medical-record-service'
import { portalLink } from '../lib/public-urls'
import { createRateLimiter, requireClientIp } from '../lib/rate-limiter'
import { checkPermission, getCurrentUser } from '../lib/rbac'
import { denyUnless } from '../lib/route-access'
import { sendSMS } from '../lib/sms'
import { REDACTED_TOKEN_MARKER } from '../lib/sms-redaction'
import { clinicNameForSms, renderSms, resolveSmsTemplate } from '../lib/sms-templates'
import type { HonoEnv } from '../lib/types'
import { isPastAppointmentDate } from '../lib/validate-date'
import { visitInvoiceLineSchema, visitPaidTotalOf } from '../lib/visit-invoice'
import { appendVisitNote, noteAuthor, visitNoteLine } from '../lib/visit-note'

const appointmentWorkflowApp = new Hono<HonoEnv>()

/** `noteLabel` heads the line a note adds to the visit (`lib/visit-note.ts`): "No-show: <note> (Sarah, 10 Nov 18:42)". */
const STATUS_TRANSITIONS: Record<
  string,
  { status: string; timestampField?: string; noteLabel: string }
> = {
  'check-in': { status: 'checked_in', timestampField: 'checkedInAt', noteLabel: 'Checked in' },
  seat: { status: 'in_chair', timestampField: 'inChairAt', noteLabel: 'Seated' },
  complete: { status: 'completed', timestampField: 'completedAt', noteLabel: 'Completed' },
  'no-show': { status: 'no_show', noteLabel: 'No-show' },
  cancel: { status: 'cancelled', noteLabel: 'Cancelled' },
}

// ─── PATCH /api/appointment-workflow/:id/transition ──────────────────────────
// Body: { action: 'check-in' | 'seat' | 'complete' | 'no-show' | 'cancel' }
appointmentWorkflowApp.patch('/:id/transition', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (
    !(await checkPermission(c, user.id, MODULES.APPOINTMENTS as string, ACTIONS.UPDATE as string))
  ) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const id = c.req.param('id')
  const body = await c.req.json()
  const action = body.action as string
  const incomingNote = typeof body.notes === 'string' ? body.notes.trim() : ''

  const transition = STATUS_TRANSITIONS[action]
  if (!transition) return c.json({ error: `Invalid action: ${action}` }, 400)

  const db = getDb(process.env.DATABASE_URL!)
  const now = new Date()
  const overrideReason = typeof body.overrideReason === 'string' ? body.overrideReason.trim() : ''

  // The check, the write and (on check-in) the doctor's note are one transaction
  // on a locked row. A second request for the same visit waits for the first and
  // then sees the result, so the status machine cannot be raced past (F19).
  type Outcome =
    | {
        ok: true
        updated: typeof appointments.$inferSelect
        updates: Record<string, unknown>
        pastReason: string | null
      }
    | { ok: false; status: 400 | 403 | 404 | 409; body: { error: string; code: string } }

  let outcome: Outcome
  try {
    outcome = await db.transaction(async (rawTx): Promise<Outcome> => {
      const [current] = await rawTx
        .select()
        .from(appointments)
        .where(eq(appointments.id, id))
        .for('update')
      if (!current) {
        return {
          ok: false,
          status: 404,
          body: { error: 'Appointment not found', code: 'APPOINTMENT_NOT_FOUND' },
        }
      }
      if (TERMINAL_APPOINTMENT_STATUSES.has(current.status)) {
        return {
          ok: false,
          status: 409,
          body: {
            error: `This appointment is already ${current.status.replace('_', ' ')} and can't be changed further.`,
            code: 'APPOINTMENT_TERMINAL',
          },
        }
      }
      if (!canChangeStatus(current.status, transition.status)) {
        return {
          ok: false,
          status: 409,
          body: {
            error: `A ${current.status.replace('_', ' ')} appointment can't be moved to ${transition.status.replace('_', ' ')}.`,
            code: 'APPOINTMENT_INVALID_TRANSITION',
          },
        }
      }

      // A no-show waits for the visit to start (P2-45). Cancelling or checking in a future visit is fine.
      if (transition.status === 'no_show' && noShowTooEarly(new Date(current.date), now)) {
        return { ok: false, status: 409, body: { ...NO_SHOW_TOO_EARLY } }
      }

      // A visit from a previous day: admin with a reason, or yesterday's close-out (D6).
      const decision = pastDayDecision({
        appointmentDate: new Date(current.date),
        now,
        isAdmin: user.roleId === 'admin',
        targetStatus: transition.status,
        statusOnly: true,
      })
      if (decision === 'locked') {
        return {
          ok: false,
          status: 403,
          body: { error: 'Past appointments are read-only', code: 'APPOINTMENT_PAST_LOCKED' },
        }
      }
      if (decision === 'needs_reason' && overrideReason.length < 3) {
        return {
          ok: false,
          status: 400,
          body: {
            error: 'Changing a past appointment requires a reason (3+ chars)',
            code: 'OVERRIDE_REASON_REQUIRED',
          },
        }
      }

      const updates: Record<string, unknown> = { status: transition.status, updatedAt: now }
      if (transition.timestampField) updates[transition.timestampField] = now

      // Estimate routing (0168): a requires-estimate visit enters the doctor's
      // Activity queue on check-in (awaiting_estimate) rather than reception-direct.
      if (
        transition.status === 'checked_in' &&
        current.requiresEstimate &&
        !current.estimateStatus
      ) {
        updates.estimateStatus = 'awaiting_estimate'
      }

      // A visit completed while its estimate was still awaited goes back to reception-direct, so it
      // is not left "Needs estimate" on the Done list with nothing to press (P2-68).
      if (transition.status === 'completed') {
        Object.assign(updates, estimateFieldsOnCompletion(current))
      }

      // Append a note when provided (e.g. no-show "last response from patient"): one line a person
      // reads, with who wrote it and when (P2-29), not a raw ISO string.
      if (incomingNote) {
        const line = visitNoteLine({
          label: transition.noteLabel,
          text: incomingNote,
          by: noteAuthor(user.name),
          at: now,
        })
        updates.notes = appendVisitNote(current.notes, line)
      }

      const [updated] = await rawTx
        .update(appointments)
        .set(updates)
        .where(eq(appointments.id, id))
        .returning()

      // A booked patient who arrives is the doctor's next to-do (F18).
      if (transition.status === 'checked_in') {
        await ensurePendingMedicalRecord(rawTx as unknown as DB, {
          patientId: current.patientId,
          doctorId: current.doctorId,
          appointmentId: current.id,
        })
      }

      return {
        ok: true,
        updated,
        updates,
        pastReason: decision === 'needs_reason' ? overrideReason : null,
      }
    })
  } catch (error) {
    logError(error, { route: 'appointment-workflow.transition' })
    return c.json({ error: 'Failed to transition', code: 'WORKFLOW_TRANSITION_FAILED' }, 500)
  }

  if (!outcome.ok) return c.json(outcome.body, outcome.status)
  const { updated, updates, pastReason } = outcome

  await createAuditLog(db, {
    userId: user.id,
    action: 'update',
    module: 'appointments',
    entityId: id,
    entityName: `Appointment transition → ${transition.status}`,
    changes: updates,
    reason: pastReason ? `[PAST-EDIT] ${pastReason}` : null,
  })

  // Sync status change to Google Calendar — sync helper deletes the event
  // if the new status is cancelled / no_show, patches it otherwise.
  enrichAppointment(updated)
    .then((enriched) => syncAppointmentUpdated(enriched))
    .catch((err) => logError(err, { route: 'appointment-workflow.transition.sync' }))

  // The confirm link's token is the patient's bearer credential and no screen reads it: left out of the answer.
  return c.json({ success: true, data: appointmentForAnswer(updated) })
})

// ─── POST /api/appointment-workflow/:id/check-in ─────────────────────────────
// Check a patient in: the payment (if any), the status change and the doctor's
// note in ONE transaction. See lib/appointment-checkin.ts.
// Body: exactly one of
//   { payment: { amount, method, lines, description?, sendNotification? } }
//   { noPaymentReason: string }
//   { paymentRecordedElsewhere: true }   — plan or insurance, already linked to this visit
// plus { overrideReason } when an admin changes a visit from a previous day.
// A payment names the services it is for (`lines`, required): the server prices them, issues an
// invoice and pays it in the same transaction (Task 8.1). `payment.amount` is a check value — it must
// equal what the services come to — and `treatments` is ignored.
const CHECKIN_MODE_MESSAGE =
  'Give exactly one of payment, noPaymentReason or paymentRecordedElsewhere'

const checkInSchema = z
  .object({
    payment: z
      .object({
        amount: z.number().positive(),
        method: z.string().trim().min(1),
        // Optional HERE so that a body without it gets the check-in's own sentence (below), not a
        // generic validation error; the value is parsed by the same schema as every other caller's.
        lines: z.array(visitInvoiceLineSchema).optional(),
        description: z.string().nullish(),
        treatments: z.array(z.unknown()).optional(),
        sendNotification: z.boolean().optional(),
        transactionId: z.string().nullish(),
        externalReference: z.string().nullish(),
        paymentDate: z.coerce.date().optional(),
      })
      .optional(),
    noPaymentReason: z.string().trim().min(3).optional(),
    paymentRecordedElsewhere: z.literal(true).optional(),
    overrideReason: z.string().optional(),
  })
  .refine(
    (v) =>
      [v.payment, v.noPaymentReason, v.paymentRecordedElsewhere].filter((m) => m !== undefined)
        .length === 1,
    { message: CHECKIN_MODE_MESSAGE }
  )

appointmentWorkflowApp.post('/:id/check-in', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (
    !(await checkPermission(c, user.id, MODULES.APPOINTMENTS as string, ACTIONS.UPDATE as string))
  ) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const parsed = checkInSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    // The answer is the first problem in its own words, as on the other two routes that take lines (a
    // bad line says which rule it broke); the whole list rides along as `issues`. Only the "which of the
    // three" rule carries `CHECKIN_PAYMENT_MODE_REQUIRED`: a bad line is not a missing payment mode.
    const [first] = parsed.error.issues
    return c.json(
      {
        error: first?.message ?? 'Invalid check-in request',
        ...(first?.message === CHECKIN_MODE_MESSAGE
          ? { code: 'CHECKIN_PAYMENT_MODE_REQUIRED' }
          : {}),
        issues: parsed.error.issues,
      },
      400
    )
  }
  const body = parsed.data

  // Taking money is a payments action, not an appointments one.
  if (
    body.payment &&
    !(await checkPermission(c, user.id, MODULES.PAYMENTS as string, ACTIONS.CREATE as string))
  ) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  // Nothing says what the money is for (a stale browser tab, or a caller that never heard of `lines`):
  // no invoice can be raised, and the fee must not become a deposit. Refused before anything is read.
  const payment = body.payment && { ...body.payment, lines: body.payment.lines ?? [] }
  if (payment && payment.lines.length === 0) {
    return c.json(
      {
        error:
          'Name the services this payment is for: the check-in raises an invoice for them and pays it.',
        code: 'CHECKIN_PAYMENT_NEEDS_SERVICES',
      },
      400
    )
  }

  const id = c.req.param('id')
  const db = getDb(process.env.DATABASE_URL!)

  let result: Awaited<ReturnType<typeof checkInAppointment>>
  try {
    result = await checkInAppointment(db, {
      appointmentId: id,
      user: { id: user.id, roleId: user.roleId, name: user.name },
      payment,
      noPaymentReason: body.noPaymentReason,
      paymentRecordedElsewhere: body.paymentRecordedElsewhere,
      overrideReason: body.overrideReason,
    })
  } catch (error) {
    if (error instanceof CheckInError) return c.json(error.body, error.httpStatus)
    logError(error, { route: 'appointment-workflow.check-in', appointmentId: id })
    return c.json({ error: 'Failed to check in', code: 'CHECKIN_FAILED' }, 500)
  }

  // Everything below happens AFTER the commit and may not undo it.
  let smsError: string | undefined
  if (!result.alreadyCheckedIn) {
    c.set('skipAudit', true)
    await createAuditLog(db, {
      userId: user.id,
      action: 'update',
      module: 'appointments',
      entityId: id,
      entityName: 'Appointment check-in',
      changes: {
        status: 'checked_in',
        paymentId: result.payment?.id ?? null,
        invoiceId: result.invoice?.id ?? null,
        mode: body.payment ? 'payment' : body.noPaymentReason ? 'no_payment' : 'recorded_elsewhere',
        noPaymentReason: body.noPaymentReason ?? null,
      },
      reason: result.pastDayReason ? `[PAST-EDIT] ${result.pastDayReason}` : null,
    })

    enrichAppointment(result.appointment)
      .then((enriched) => syncAppointmentUpdated(enriched))
      .catch((err) => logError(err, { route: 'appointment-workflow.check-in.sync' }))

    if (result.payment && body.payment?.sendNotification) {
      const [patient] = await db
        .select()
        .from(patients)
        .where(eq(patients.id, result.appointment.patientId))
        .limit(1)
      if (patient) {
        const sms = await sendPaymentReceiptSms(db, {
          patient,
          // What was posted, which the check already made equal to the cashier's total.
          amount: result.payment.amount,
          balance: null,
          description: body.payment.description,
          userId: user.id,
        })
        smsError = sms.error
      }
    }
  }

  return c.json({
    success: true,
    data: {
      appointment: appointmentForAnswer(result.appointment),
      payment: result.payment,
      // The paid invoice the payment settled, so the screen and the receipt can say which.
      invoice: result.invoice && {
        id: result.invoice.id,
        invoiceNumber: result.invoice.invoiceNumber,
        status: result.invoice.status,
        total: result.invoice.total,
        balance: result.invoice.balance,
      },
      alreadyCheckedIn: result.alreadyCheckedIn,
    },
    ...(smsError ? { smsError } : {}),
  })
})

// ─── GET /api/appointment-workflow/:id/paid-total ────────────────────────────
// What was received for a visit, in pesewas: its posted, incoming, non-wallet payments (the figure the
// day's list reports as `visitPaidTotal`). Read by the two cancel dialogs, which warn that cancelling a
// visit does not return what was paid for it. Read-only.
appointmentWorkflowApp.get('/:id/paid-total', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  const denied = await denyUnless(c, user.id, {
    apps: ['portal'],
    anyOf: [[MODULES.PAYMENTS, ACTIONS.READ]],
  })
  if (denied) return denied

  const id = c.req.param('id')
  if (!z.string().uuid().safeParse(id).success) return c.json({ error: 'Not found' }, 404)

  try {
    const db = getDb(process.env.DATABASE_URL as string)
    return c.json({ success: true, data: { paidTotal: await visitPaidTotalOf(db, id) } })
  } catch (error) {
    logError(error, { route: 'appointment-workflow.paid-total', appointmentId: id })
    return c.json({ error: 'Failed to read what was paid for this visit' }, 500)
  }
})

/**
 * What `POST /:id/send-confirmation` answers (409) for a visit that has begun, ended or been cancelled
 * (final-fix V-15). The link's own page refuses such a visit (`alreadyActed`), so a text for it would give
 * the patient a link that does nothing; the portal hides the button, the server now says no as well.
 */
const CONFIRMATION_NOT_UPCOMING = {
  error:
    'A confirmation link can only be sent for a visit that is still to come; this one has already started, ended or been cancelled.',
  code: 'APPOINTMENT_NOT_UPCOMING',
} as const

/** What a person is told when the confirmation text could not be sent at all (the provider call threw). */
const CONFIRMATION_TEXT_FAILED = 'The confirmation text could not be sent.'

// ─── POST /api/appointment-workflow/:id/send-confirmation ───────────────────
// Generates/rotates a confirmation token and sends a reminder SMS with the confirmation URL.
appointmentWorkflowApp.post('/:id/send-confirmation', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (
    !(await checkPermission(c, user.id, MODULES.APPOINTMENTS as string, ACTIONS.UPDATE as string))
  ) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const id = c.req.param('id')
  const db = getDb(process.env.DATABASE_URL!)

  // A doctor is a staff login OR a specialist (a doctor made by Add specialist has no login): load both,
  // so the text names him as the appointment list does (Task 8.9, P2-06).
  const appt = await db.query.appointments.findFirst({
    where: eq(appointments.id, id),
    with: { patient: true, doctor: { with: { user: true, specialist: { with: { user: true } } } } },
  })
  if (!appt) return c.json({ error: 'Appointment not found' }, 404)

  // Only a visit still to come is texted a link: before a token is rotated, the text's template or the
  // clinic's name is read, or anything is sent (final-fix V-15).
  if (!isPreArrivalStatus(appt.status)) return c.json(CONFIRMATION_NOT_UPCOMING, 409)

  // Generate new token (rotate on each send)
  const token = crypto.randomUUID()
  // /c/:token is a page of the clinic portal (not of the patient app).
  const confirmationUrl = portalLink(`/c/${token}`)

  // A child is reached through the guardian (contactPhoneOf).
  const patientPhone = appt.patient ? contactPhoneOf(appt.patient) : null
  if (!patientPhone) return c.json({ error: 'Patient has no phone number' }, 400)

  const doctorName = doctorDisplayName(appt.doctor) ?? 'your doctor'
  const template = await resolveSmsTemplate(
    db,
    'appointment:confirm_link',
    SMS_TEMPLATE_REGISTRY['appointment:confirm_link'].defaultText
  )
  const patientName = appt.patient?.name || 'Patient'
  const templateVars = {
    patientName,
    // `{name}` is how this text was first shipped (migration 0173); stores may still hold it.
    name: patientName,
    // Who the text is for (Task 8.9): the link goes to a child's guardian, so the text is addressed to
    // the guardian and says whose appointment it is.
    ...textAudience(appt.patient ?? {}),
    clinicName: await clinicNameForSms(),
    // The day and time as every patient text writes them: the clinic's locale and zone, no seconds.
    ...clinicDayAndTime(appt.date),
    doctor: doctorName,
  }
  const message = renderSms(template, { ...templateVars, url: confirmationUrl })
  // The token in the link is a bearer credential (anyone holding it can confirm
  // or cancel this appointment), so the SMS log keeps the message without it.
  // Same treatment as `confirmationToken` in lib/audit.ts.
  const storedMessage = renderSms(template, {
    ...templateVars,
    url: portalLink(`/c/${REDACTED_TOKEN_MARKER}`),
  })

  // The new token goes in first, so the link resolves the moment the text lands, and the patient's earlier
  // answer is cleared (it was for the old link). Only the token and the answer: "sent" is not claimed yet.
  // The values this overwrites are in `appt`, so a text that does not go out can put them back.
  await db
    .update(appointments)
    .set({
      confirmationToken: token,
      confirmationResponse: null,
      confirmationRespondedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(appointments.id, id))

  // Send the text. A refused text, one held back for a detail nobody filled, and a throw all end the same
  // way below. No transaction is held over the call to the provider.
  let smsResult: Awaited<ReturnType<typeof sendSMS>>
  let threw = false
  try {
    smsResult = await sendSMS(
      [{ phone: patientPhone, message, storedMessage, patientId: appt.patient?.id }],
      undefined,
      'appointment',
      user.id
    )
  } catch (sendError) {
    threw = true
    // The detail goes to the log; the browser is told a sentence, in the shape of any refused text.
    logError(sendError, {
      route: 'appointment-workflow.send-confirmation',
      userId: user.id,
      appointmentId: id,
    })
    smsResult = { success: false, error: CONFIRMATION_TEXT_FAILED }
  }

  if (smsResult.success) {
    // Only now is the visit "sent": the Activities card's marker and the confirmations-sent count read this.
    // The text is already out, so a stamp that cannot be written is logged and changes nothing for the patient.
    try {
      await db
        .update(appointments)
        .set({ confirmationSentAt: new Date(), updatedAt: new Date() })
        .where(eq(appointments.id, id))
    } catch (stampError) {
      logError(stampError, {
        route: 'appointment-workflow.send-confirmation.stamp',
        userId: user.id,
        appointmentId: id,
      })
    }
  } else {
    // The text did not go out, so nothing about the visit's confirmation may have changed: the link the patient
    // already holds works again and their earlier answer stands. One compare-and-set write: it lands only while
    // the row still holds the token written above, so a second person's later press (which rotated the token
    // again, and whose text may be on its way) is not undone.
    try {
      await db
        .update(appointments)
        .set({
          confirmationToken: appt.confirmationToken,
          confirmationResponse: appt.confirmationResponse,
          confirmationRespondedAt: appt.confirmationRespondedAt,
          updatedAt: new Date(),
        })
        .where(and(eq(appointments.id, id), eq(appointments.confirmationToken, token)))
    } catch (restoreError) {
      logError(restoreError, {
        route: 'appointment-workflow.send-confirmation.restore',
        userId: user.id,
        appointmentId: id,
      })
    }
  }

  await createAuditLog(db, {
    userId: user.id,
    action: 'update',
    module: 'appointments',
    entityId: id,
    entityName: `Confirmation SMS ${smsResult.success ? 'sent' : 'FAILED'} to ${appt.patient?.name}`,
    changes: {
      // Only for a text that went out (the stamp is written only then).
      ...(smsResult.success ? { confirmationSentAt: new Date().toISOString() } : {}),
      smsSent: smsResult.success,
      smsError: smsResult.success ? null : (smsResult.error ?? 'unknown'),
    },
  })

  if (!smsResult.success && !threw) {
    // The visit, never the recipient's number: the log is not a place for a patient's phone (V-15). (A throw
    // was logged with its error where it was caught.)
    logError(smsResult.error, {
      route: 'appointment-workflow.send-confirmation',
      userId: user.id,
      appointmentId: id,
    })
  }

  // The link is given back only when it is the live one: after a text that did not go out it was withdrawn.
  return c.json({
    success: smsResult.success,
    smsSent: smsResult.success,
    smsError: smsResult.success ? undefined : String(smsResult.error ?? 'SMS provider error'),
    ...(smsResult.success ? { confirmationUrl } : {}),
  })
})

// ─── PUBLIC CONFIRM ENDPOINTS ────────────────────────────────────────────────
// No auth. Patients visit via SMS short URL. The token IS the credential, so
// we rate-limit aggressively per IP to deter brute-force guessing and per
// token to deter targeted hammering of a leaked link.
const publicConfirmIpLimiter = createRateLimiter({
  max: 30,
  windowMs: 5 * 60 * 1000,
})
const publicConfirmTokenLimiter = createRateLimiter({
  max: 5,
  windowMs: 10 * 60 * 1000,
})

function checkPublicConfirmLimit(c: Parameters<typeof requireClientIp>[0], token: string) {
  // No trustworthy client address means the request did not come through the
  // proxy that sets it. Refuse rather than bucket it under a shared key.
  const resolved = requireClientIp(c)
  if (!resolved.ok) return { allowed: false as const, retryAfterSec: 60 }
  const ipCheck = publicConfirmIpLimiter.check(`pub-confirm-ip:${resolved.ip}`)
  if (!ipCheck.allowed) return ipCheck
  return publicConfirmTokenLimiter.check(`pub-confirm-tok:${token}`)
}

appointmentWorkflowApp.get('/public/confirm/:token', async (c) => {
  // The answer names people and belongs to whoever holds the link: no browser or proxy keeps a copy
  // (final review R2 #4; it applies to the 404 and the 429 below as well).
  c.header('Cache-Control', 'no-store')
  const token = c.req.param('token')
  if (!token) return c.json({ error: 'Invalid token' }, 400)

  const limit = checkPublicConfirmLimit(c, token)
  if (!limit.allowed) {
    return c.json({ error: 'Too many requests', code: 'RATE_LIMITED' }, 429, {
      'Retry-After': String(limit.retryAfterSec),
    })
  }

  const db = getDb(process.env.DATABASE_URL!)
  // Only the names the page says, as columns: nothing else of the patient or the doctor is read.
  const appt = await db.query.appointments.findFirst({
    where: eq(appointments.confirmationToken, token),
    columns: { id: true, date: true, status: true, confirmationResponse: true },
    with: {
      patient: { columns: { name: true, isChild: true, guardianName: true, guardianPhone: true } },
      doctor: {
        with: {
          user: { columns: { name: true } },
          specialist: { columns: { name: true }, with: { user: { columns: { name: true } } } },
        },
      },
    },
  })

  if (!appt) return c.json({ error: 'Link not found or expired' }, 404)

  // While the visit is still to come, the page says what the SMS that carried the link already said: the
  // reader's FIRST name (the guardian's for a child, as the text is addressed), the doctor, and for a child
  // whose visit it is, the child's first name (Task 8.9, P2-03, P2-06). Nothing else, and never a surname,
  // a number or an ID: this endpoint answers anyone who holds the token (a UUID with per-IP and per-token
  // limiters), so a field added here is on a page anybody holding a link can read. A test pins the exact
  // set. A link that can no longer act (the visit is over, cancelled or begun, or its day has passed) has
  // nothing to confirm, so it names no one: the three names are null and the key set is the same
  // (Task 8.18, P2-89).
  const alreadyActed =
    !isPreArrivalStatus(appt.status) || isPastAppointmentDate(new Date(appt.date))
  const audience = !alreadyActed && appt.patient ? textAudience(appt.patient) : null
  return c.json({
    success: true,
    data: {
      date: appt.date,
      currentResponse: appt.confirmationResponse,
      alreadyActed,
      greetingName: audience?.recipientFirstName ?? null,
      aboutName: appt.patient && audience?.forPatient ? firstNameOf(appt.patient.name) : null,
      doctorName: alreadyActed ? null : doctorDisplayName(appt.doctor),
    },
  })
})

// ─── PUBLIC: POST /api/appointment-workflow/public/confirm/:token ─────────────
// Body: { response: 'yes' | 'no' }
appointmentWorkflowApp.post('/public/confirm/:token', async (c) => {
  const token = c.req.param('token')
  const body = await c.req.json()
  const response = body.response as string

  const limit = checkPublicConfirmLimit(c, token)
  if (!limit.allowed) {
    return c.json({ error: 'Too many requests', code: 'RATE_LIMITED' }, 429, {
      'Retry-After': String(limit.retryAfterSec),
    })
  }

  if (!['yes', 'no'].includes(response)) return c.json({ error: 'Invalid response' }, 400)

  const db = getDb(process.env.DATABASE_URL!)
  const appt = await db.query.appointments.findFirst({
    where: eq(appointments.confirmationToken, token),
  })

  if (!appt) return c.json({ error: 'Link not found or expired' }, 404)

  // Can't act on already-cancelled/completed appointments
  if (TERMINAL_APPOINTMENT_STATUSES.has(appt.status)) {
    return c.json({ error: 'This appointment cannot be modified.' }, 400)
  }

  // The link is a token anyone holding the SMS can use, so it may only do what
  // the machine allows a patient to do: confirm or cancel a visit that has not
  // started. An old link must not pull a patient who is already here back to
  // "confirmed" (re-opening check-in and a second payment) or cancel their visit
  // while it is under way (F19).
  if (isPastAppointmentDate(new Date(appt.date))) {
    return c.json({ error: 'This appointment has passed.', code: 'APPOINTMENT_PASSED' }, 400)
  }
  if (!isPreArrivalStatus(appt.status)) {
    if (response === 'no') {
      return c.json(
        {
          error: "You've already arrived. Please speak to reception to make changes.",
          code: 'APPOINTMENT_ALREADY_ARRIVED',
        },
        400
      )
    }
    // "Yes, I'm coming" from someone already here: nothing to change.
    return c.json({ success: true, response })
  }

  const updates: any = {
    confirmationResponse: response,
    confirmationRespondedAt: new Date(),
    updatedAt: new Date(),
  }
  if (response === 'yes') {
    // Already confirmed is not a move; only record the answer.
    if (appt.status !== 'confirmed') updates.status = 'confirmed'
  } else if (response === 'no') {
    updates.status = 'cancelled'
  }

  await db.update(appointments).set(updates).where(eq(appointments.id, appt.id))

  // Audit — no user context (patient-initiated via public URL)
  await createAuditLog(db, {
    userId: 'public',
    action: 'update',
    module: 'appointments',
    entityId: appt.id,
    entityName: `Patient ${response === 'yes' ? 'confirmed' : 'cancelled'} via SMS link`,
    changes: { response },
  })

  return c.json({ success: true, response })
})

export { appointmentWorkflowApp }
