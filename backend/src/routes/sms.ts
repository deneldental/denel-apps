import { and, eq, gte, inArray, like, or, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { env } from '../config/env'
import { getDb } from '../db'
import { appointments, appointmentTypes, smsMessages } from '../db/schema'
import { appointmentTypeLabel } from '../lib/appointment-type-label'
import { createAuditLog } from '../lib/audit'
import {
  contactablePatientsWhere,
  EVERYONE_LEFT_OUT_MESSAGE,
  filterContactable,
} from '../lib/comms-consent'
import { recordCommsCost } from '../lib/comms-cost'
import { logError } from '../lib/logger'
import { ACTIONS, MODULES } from '../lib/modules'
import { isRealBirthDate } from '../lib/patient-birthday'
import { contactPhoneOf } from '../lib/patient-contact'
import { checkPermission, getCurrentUser } from '../lib/rbac'
import { getHubtelCredentials, sendSMS as sendSMSUtil } from '../lib/sms'
import { isRedactedSmsContent } from '../lib/sms-redaction'
import type { HonoEnv } from '../lib/types'

const smsApp = new Hono<HonoEnv>()

const MODULE = MODULES.MESSAGING

/** Hubtel refuses a sender name longer than this (the same limit Integrations → Hubtel enforces). */
const SENDER_NAME_MAX_CHARS = 11

/** SMS log page size. The screens show the newest messages; the rest is bounded, not dumped. */
const MESSAGES_DEFAULT_LIMIT = 200
const MESSAGES_MAX_LIMIT = 500

function wholeNumber(raw: string | undefined): number | null {
  return raw !== undefined && /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : null
}

/** `?limit=&offset=` with safe fallbacks: a bad value means the default, never an error or an unbounded read. */
function pageParams(limitRaw: string | undefined, offsetRaw: string | undefined) {
  const requested = wholeNumber(limitRaw)
  const limit =
    requested !== null && requested >= 1
      ? Math.min(requested, MESSAGES_MAX_LIMIT)
      : MESSAGES_DEFAULT_LIMIT
  return { limit, offset: wholeNumber(offsetRaw) ?? 0 }
}

smsApp.get('/upcoming-birthdays', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  try {
    const db = getDb(process.env.DATABASE_URL!)
    // A patient who opted out of messages (doNotContact), or is archived, is not offered for a
    // birthday text (3-6, Task 8.12).
    const allPatients = await db.query.patients.findMany({
      columns: { id: true, name: true, phone: true, dob: true, isChild: true, guardianPhone: true },
      where: contactablePatientsWhere(),
    })

    const today = new Date()
    const BIRTHDAY_LOOKUP_DAYS = 30
    const upcomingBirthdays = []

    for (let i = 0; i < BIRTHDAY_LOOKUP_DAYS; i++) {
      const checkDate = new Date(today)
      checkDate.setDate(today.getDate() + i)
      const checkMonth = checkDate.getMonth() + 1
      const checkDay = checkDate.getDate()
      const checkYear = checkDate.getFullYear()

      const patientsWithBirthday = allPatients
        .filter((patient) => {
          // No date, or the placeholder (the year 1900 or earlier), is no birthday: the JavaScript form of
          // the rule `birthdayOnWhere` states in SQL (final-fix V-11).
          if (!isRealBirthDate(patient.dob)) return false
          const dob = new Date(patient.dob)
          return dob.getMonth() + 1 === checkMonth && dob.getDate() === checkDay
        })
        .map((patient) => {
          const dob = new Date(patient.dob!)
          return {
            patientId: patient.id,
            patientName: patient.name || 'Unknown',
            phone: contactPhoneOf(patient),
            dateOfBirth: patient.dob,
            birthdayDate: `${checkYear}-${String(checkMonth).padStart(2, '0')}-${String(checkDay).padStart(2, '0')}`,
            daysUntil: i,
            age: checkYear - dob.getFullYear(),
          }
        })

      upcomingBirthdays.push(...patientsWithBirthday)
    }

    upcomingBirthdays.sort((a, b) => a.daysUntil - b.daysUntil)
    return c.json({ success: true, data: upcomingBirthdays })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed to fetch upcoming birthdays' }, 500)
  }
})

smsApp.get('/followup-appointments', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  try {
    const db = getDb(process.env.DATABASE_URL!)
    const sevenDaysAgo = new Date()
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7)

    const completed = await db.query.appointments.findMany({
      where: and(eq(appointments.status, 'completed'), gte(appointments.date, sevenDaysAgo)),
      with: { patient: true },
      orderBy: (appointments, { desc }) => [desc(appointments.date)],
    })

    // `appointments.type` is the type's name (its slug); the text and the table say its display
    // name, read once for the whole list (3-7).
    const typeNames = [...new Set(completed.map((a) => a.type?.trim()).filter(Boolean))].map((t) =>
      (t as string).toLowerCase()
    )
    const displayNames = new Map<string, string | null>()
    if (typeNames.length > 0) {
      const types = await db
        .select({ name: appointmentTypes.name, displayName: appointmentTypes.displayName })
        .from(appointmentTypes)
        .where(inArray(sql`lower(${appointmentTypes.name})`, typeNames))
      for (const t of types) displayNames.set(t.name.toLowerCase(), t.displayName)
    }

    // A patient who opted out of messages (doNotContact), or is archived, is not offered for a
    // follow-up text (3-6, Task 8.12). The rows carry the whole patient, so it is judged in code.
    const followups = completed
      .filter((a) => !a.patient?.doNotContact && !a.patient?.archived)
      .map((a) => ({
        appointmentId: a.id,
        patientId: a.patientId,
        patientName: a.patient?.name || 'Unknown',
        phone: (a.patient ? contactPhoneOf(a.patient) : null) || null,
        appointmentDate: a.date,
        appointmentType: a.type || 'consultation',
        typeLabel: appointmentTypeLabel(a.type, displayNames),
      }))

    return c.json({ success: true, data: followups })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed to fetch followups' }, 500)
  }
})

// No balance route: Hubtel publishes no SMS-balance API (the address this used
// to call does not exist), so the portal points admins to the Hubtel dashboard.

smsApp.post('/send', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.CREATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  try {
    const { recipients, from, type } = await c.req.json()

    // Validate BEFORE accepting. The send is deferred to a background task
    // whose failures are swallowed by the catch below, so an unvalidated
    // request answered 202 "accepted" and then died silently — the caller was
    // told a batch was queued that never existed. Reject it here instead.
    if (!Array.isArray(recipients) || recipients.length === 0) {
      return c.json({ error: 'recipients must be a non-empty array' }, 400)
    }

    // A sender name Hubtel would refuse is refused here, before anything is queued: the batch below
    // is accepted with a 202 and sent later, where nobody sees Hubtel's rejection (3-15). Blank
    // means "the sender configured in Integrations".
    const sender = typeof from === 'string' ? from.trim() : ''
    if (sender.length > SENDER_NAME_MAX_CHARS) {
      return c.json(
        { error: `The sender name can be at most ${SENDER_NAME_MAX_CHARS} characters.` },
        400
      )
    }

    // This endpoint IS the outreach send — the texts people write in a Bulk-style screen — so a
    // patient who opted out (`doNotContact`, the DPA flag) or who is archived (Task 8.12) is never
    // sent one, whatever `type` says: `type` only labels the row in the SMS log (final review R2-7;
    // it used to switch the flag off for five names anyone could send). Both flags are the one
    // condition `contactablePatientsWhere()`; `skippedDoNotContact` counts both. A recipient with no
    // patientId is matched by its number against the patients who opted out, their own or a
    // guardian's. This is read before the batch is accepted, so the answer can say how many were
    // left out — and when the read fails the batch is refused, never sent unfiltered. The texts the
    // system sends itself do not come through here.
    const toSend = await filterContactable(getDb(env.DATABASE_URL), recipients, {
      matchByPhone: true,
    })
    const skippedDoNotContact = recipients.length - toSend.length
    if (toSend.length === 0) {
      return c.json({
        success: true,
        message: EVERYONE_LEFT_OUT_MESSAGE,
        status: 'skipped',
        accepted: 0,
        skippedDoNotContact,
      })
    }

    // §13.5 — Background SMS processing
    setTimeout(async () => {
      try {
        const db = getDb(process.env.DATABASE_URL!)
        const CHUNK_SIZE = 500
        const chunks = []
        for (let i = 0; i < toSend.length; i += CHUNK_SIZE) {
          chunks.push(toSend.slice(i, i + CHUNK_SIZE))
        }

        let lastBatchId = 'N/A'

        for (const chunk of chunks) {
          // The three details of Bulk SMS are filled for every text sent here: people write them in
          // a Bulk-style screen, whatever `type` labels the row (batch B2, 3-16; final review R2-7).
          const result = await sendSMSUtil(chunk, sender || undefined, type, user.id, {
            fillBulk: true,
          })
          if (result.success && Array.isArray(chunk) && chunk.length > 0) {
            lastBatchId = (result as any).batchId || lastBatchId
            try {
              await recordCommsCost(db, {
                channel: 'sms',
                count: chunk.length,
                createdBy: user.id,
                reference: (result as { batchId?: string }).batchId,
              })
            } catch (costErr) {
              logError(costErr, { context: 'sms cost (non-fatal)' })
            }
          }
        }

        await createAuditLog(db, {
          userId: user.id,
          action: 'send_sms',
          module: 'messaging',
          entityId: lastBatchId,
          entityName: `SMS to ${toSend.length} recipients`,
          changes: {
            recipientsCount: toSend.length,
            skippedDoNotContact,
            type,
            from: sender || undefined,
          },
        })
      } catch (err) {
        logError(err as Error, { context: 'Background SMS chunking failed' })
      }
    }, 0)

    return c.json(
      {
        success: true,
        message: 'SMS batch accepted',
        status: 'accepted',
        accepted: toSend.length,
        skippedDoNotContact,
      },
      202
    )
  } catch (_error: unknown) {
    return c.json({ error: 'Failed to queue SMS' }, 500)
  }
})

smsApp.get('/messages', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  try {
    const db = getDb(process.env.DATABASE_URL!)
    const status = c.req.query('status')
    const { limit, offset } = pageParams(c.req.query('limit'), c.req.query('offset'))

    // "failed" is any text that was not sent, whatever the reason the row gives after the colon
    // ("failed: [400] …" from Hubtel, "failed: The text still contains {url}; it was not sent").
    const whereClause = status
      ? status === 'failed'
        ? or(eq(smsMessages.status, 'failed'), like(smsMessages.status, 'failed:%'))
        : eq(smsMessages.status, status)
      : undefined

    // One extra row tells us whether another page exists without a count query.
    // Only the patient columns the screens show are joined: this log used to
    // return every patient's full record, for every message, unbounded.
    const rows = await db.query.smsMessages.findMany({
      where: whereClause,
      orderBy: (smsMessages, { desc }) => [desc(smsMessages.sentAt)],
      with: { patient: { columns: { id: true, name: true } } },
      limit: limit + 1,
      offset,
    })
    const hasMore = rows.length > limit
    return c.json({
      success: true,
      data: hasMore ? rows.slice(0, limit) : rows,
      pagination: { limit, offset, hasMore },
    })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed to fetch messages' }, 500)
  }
})

smsApp.get('/status/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const id = c.req.param('id')
  const isBatch = c.req.query('isBatch') === 'true'

  if (id.startsWith('dev_')) {
    return c.json({
      success: true,
      data: {
        messageId: id,
        status: 'Delivered',
        recipient: 'Simulated Recipient',
        sentAt: new Date().toISOString(),
      },
    })
  }

  try {
    // The same account that sent the message — see getHubtelCredentials.
    const credentials = await getHubtelCredentials()
    if (!credentials) {
      return c.json({ error: 'Hubtel not configured' }, 500)
    }

    const authHeader = btoa(`${credentials.clientId}:${credentials.clientSecret}`)
    // `id` is caller input: encoded so it stays one path segment and cannot add
    // path or query parts to the Hubtel request.
    const segment = encodeURIComponent(id)
    const endpoint = isBatch
      ? `https://sms.hubtel.com/v1/messages/batch/${segment}`
      : `https://sms.hubtel.com/v1/messages/${segment}`

    const response = await fetch(endpoint, {
      headers: { Authorization: `Basic ${authHeader}` },
    })

    if (!response.ok) {
      return c.json({ error: 'Failed to fetch status from Hubtel' }, response.status as any)
    }

    const data = await response.json()
    return c.json({ success: true, data })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed to check status' }, 500)
  }
})

smsApp.post('/retry/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  // Resending costs money (it books a ledger expense), so it needs the same
  // permission as sending.
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.CREATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const id = c.req.param('id')

  try {
    const db = getDb(process.env.DATABASE_URL!)
    const [message] = await db.select().from(smsMessages).where(eq(smsMessages.id, id)).limit(1)

    if (!message) return c.json({ error: 'Message not found' }, 404)

    // What is stored for a code or tokenised link is a stand-in, not the text
    // that was sent. Resending it would text the patient a message with the
    // secret cut out.
    if (isRedactedSmsContent(message.content)) {
      return c.json(
        {
          error: 'This message contained a one-time code or private link, so it cannot be resent.',
          code: 'SMS_REDACTED_NOT_RETRYABLE',
        },
        400
      )
    }

    const result = await sendSMSUtil(
      [
        {
          phone: message.recipient,
          message: message.content,
          patientId: message.patientId || undefined,
        },
      ],
      message.from || undefined,
      message.type as any,
      user.id
    )

    c.set('skipAudit', true)
    await createAuditLog(db, {
      userId: user.id,
      action: 'retry_sms',
      module: 'messaging',
      entityId: id,
      entityName: `SMS to ${message.recipient}`,
    })

    // §13.5 — book the cost of the retried message (best-effort, posts to GL).
    if (result.success) {
      try {
        await recordCommsCost(db, {
          channel: 'sms',
          count: 1,
          createdBy: user.id,
          reference: `retry:${id}`,
        })
      } catch (costErr) {
        logError(costErr, { context: 'sms retry cost (non-fatal)' })
      }
    }

    return c.json(result)
  } catch (_error: unknown) {
    return c.json({ error: 'Failed to retry SMS' }, 500)
  }
})

export { smsApp }
