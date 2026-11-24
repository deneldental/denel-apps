import { paymentReminderText } from '@denel/utils'
import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { getDb } from '../db'
import { patients, smsMessages } from '../db/schema'
import { logError } from '../lib/logger'
import { ACTIONS, MODULES } from '../lib/modules'
import { contactPhoneOf } from '../lib/patient-contact'
import { visiblePatientsWhere } from '../lib/patient-visibility'
import {
  isCoolingDown,
  lastPaymentReminderSent,
  PAYMENT_REMINDER_TYPE,
  paymentReminderCooldownHours,
} from '../lib/payment-reminder-cooldown'
import { overdueAmountForPatient } from '../lib/plan-overdue'
import { checkPermission, getCurrentUser } from '../lib/rbac'
import { sendSMS } from '../lib/sms'
import { hubtelMessageId } from '../lib/sms-message-id'
import { clinicNameForSms } from '../lib/sms-templates'
import type { HonoEnv } from '../lib/types'

const remindersApp = new Hono<HonoEnv>()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// GET /api/reminders/payment/cooldown-status
// Returns the timestamp of the last successful payment_reminder SMS per phone,
// plus the configured cooldown window. Used by the dashboard to gate the
// "Remind" button without spamming patients. POST /payment enforces the same
// window itself (lib/payment-reminder-cooldown.ts is the one source of both).
remindersApp.get('/payment/cooldown-status', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULES.SMS as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const phonesParam = c.req.query('phones') ?? ''
  const phones = phonesParam
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  const db = getDb(process.env.DATABASE_URL!)

  // Read cooldown from settings kv (default 24 h if not set)
  const cooldownHours = await paymentReminderCooldownHours(db)

  // Build last-sent map
  const lastSentMap: Record<string, string | null> = {}
  phones.forEach((p) => {
    lastSentMap[p] = null
  })

  if (phones.length > 0) {
    try {
      const last = await lastPaymentReminderSent(db, phones)
      for (const [phone, sentAt] of last) lastSentMap[phone] = sentAt.toISOString()
    } catch (error) {
      logError(error, { route: 'reminders.cooldown-status', userId: user.id })
    }
  }

  return c.json({ success: true, data: { lastSentMap, cooldownHours } })
})

// POST /api/reminders/payment
//
// The request names the PATIENT; the name, the number to text and the amount are read here
// (batch B2, 3-10). The body used to carry all three, and the server stated the client's figure as
// the debt without looking at the ledger. An old browser tab that still sends them is not refused
// for it — its fields are simply not used — but a request with no `patientId` is told to reload.
remindersApp.post('/payment', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULES.SMS as string, ACTIONS.CREATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const body = (await c.req.json().catch(() => null)) as { patientId?: unknown } | null
  const patientId = typeof body?.patientId === 'string' ? body.patientId.trim() : ''
  // No patient, or one that is not an id (a page from before this change): reload, not a 500 from
  // the database refusing the text as an id.
  if (!UUID.test(patientId)) return c.json({ error: 'Reload the page and try again.' }, 400)

  const db = getDb(process.env.DATABASE_URL!)

  try {
    // This door TEXTS the patient and takes the id from the body, which the archived-patient guard cannot read
    // (Task 8.20-B2a): an archived patient is found only by an Administrator, and anyone else gets the
    // answer for a patient that does not exist. The condition rides on the one read the route already makes.
    const patient = await db.query.patients.findFirst({
      where: and(eq(patients.id, patientId), visiblePatientsWhere(user)),
      columns: {
        id: true,
        name: true,
        phone: true,
        isChild: true,
        guardianName: true,
        guardianPhone: true,
      },
    })
    if (!patient) return c.json({ error: 'Patient not found' }, 404)

    // A child is reached through the guardian.
    const recipientPhone = contactPhoneOf(patient)
    if (!recipientPhone) return c.json({ error: 'This patient has no phone number.' }, 400)

    // What the ledger says, in cents — the figure the dashboard card lists.
    const owed = await overdueAmountForPatient(db, patient.id)
    if (!(owed > 0)) {
      return c.json(
        { error: 'This patient has nothing outstanding.', code: 'NOTHING_OUTSTANDING' },
        409
      )
    }

    // GSM-7 only: `formatCurrency` wrote the cedi sign, which is not in the GSM alphabet and turned
    // this one-message text into three. Every other money text says `GHS ` + the grouped figure, and
    // the dashboard's question shows this same text (paymentReminderText, @denel/utils). A child's
    // reminder goes to the guardian, so it is addressed to the guardian and says whom it is for.
    const message = paymentReminderText({
      patientName: patient.name,
      isChild: patient.isChild,
      guardianName: patient.guardianName,
      guardianPhone: patient.guardianPhone,
      amountInCents: owed,
      clinicName: await clinicNameForSms(),
    })

    // The cooldown check and the reservation happen under one lock per number: two requests at once
    // cannot both find the window empty. The check reads the same rows cooldown-status does. The
    // reservation is the log row itself, written as `sent` (only a `sent` row starts the cooldown)
    // and COMMITTED before anything is sent, so the Hubtel call does not hold a pooled connection or
    // the lock, and a bookkeeping step that fails after the text went out can no longer roll the row
    // back and let a retry text the patient twice (final review R2-8).
    const outcome = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`payment-reminder:${recipientPhone}`}))`
      )

      const hours = await paymentReminderCooldownHours(tx)
      const lastSent = (await lastPaymentReminderSent(tx, [recipientPhone])).get(recipientPhone)
      if (isCoolingDown(lastSent, hours)) {
        return { kind: 'cooling' as const, hours, lastSent: lastSent as Date }
      }

      const [row] = await tx
        .insert(smsMessages)
        .values({
          recipient: recipientPhone,
          content: message,
          type: PAYMENT_REMINDER_TYPE,
          status: 'sent',
          patientId: patient.id,
          sentById: user.id,
        })
        .returning({ id: smsMessages.id })
      return { kind: 'reserved' as const, id: row.id }
    })

    if (outcome.kind === 'cooling') {
      return c.json(
        {
          error: `A payment reminder was already sent to this patient in the last ${outcome.hours} hours.`,
          code: 'COOLDOWN',
          lastSentAt: outcome.lastSent.toISOString(),
          cooldownHours: outcome.hours,
        },
        429
      )
    }

    // The send, outside the lock. It never throws by design; if it does, that is a failed send too. The
    // reservation row above is the log row of this text (the cooldown reads it, and it is marked failed
    // below), so `sendSMS` is asked to keep none of its own: one text, one row (P2-173).
    let result: Awaited<ReturnType<typeof sendSMS>>
    try {
      result = await sendSMS(
        [{ phone: recipientPhone, message }],
        undefined,
        PAYMENT_REMINDER_TYPE,
        user.id,
        {
          skipLog: true,
        }
      )
    } catch (sendError) {
      result = {
        success: false,
        error: sendError instanceof Error ? sendError.message : 'SMS failed',
      }
    }

    if (!result.success) {
      // Release the reservation, so the patient can be reminded again; the row stays in the log as a
      // failure, as before. If this write fails too the row stays `sent` — no second text before the
      // window passes, the safe way round — and the failure is logged.
      try {
        await db.update(smsMessages).set({ status: 'failed' }).where(eq(smsMessages.id, outcome.id))
      } catch (releaseError) {
        logError(releaseError, { route: 'reminders.payment.release', userId: user.id })
      }
      logError(result.error, { route: 'reminders.payment', userId: user.id })
      return c.json({ error: 'SMS send failed', code: 'SMS_SEND_FAILED' }, 500)
    }

    // The text went out. Record the sender it went out under and the provider's id for it (this row is the
    // only record of the text, and the SMS history's Check button asks Hubtel by that id), in one update; the
    // row already counts as sent, so failing here changes nothing for the patient or the clinic.
    const messageId = hubtelMessageId(result.data)
    if (result.from || messageId) {
      try {
        await db
          .update(smsMessages)
          .set({
            ...(result.from ? { from: result.from } : {}),
            ...(messageId ? { messageId } : {}),
          })
          .where(eq(smsMessages.id, outcome.id))
      } catch (noteError) {
        logError(noteError, { route: 'reminders.payment.sender', userId: user.id })
      }
    }

    return c.json({ success: true })
  } catch (error) {
    logError(error, { route: 'reminders.payment', userId: user.id })
    return c.json({ error: 'Failed to send reminder', code: 'REMINDER_FAILED' }, 500)
  }
})

export { remindersApp }
