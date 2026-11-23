import { and, count, desc, inArray, isNotNull, ne } from 'drizzle-orm'
import { Hono } from 'hono'
import { env } from '../config/env'
import { getDb } from '../db'
import { emailMessages, patients } from '../db/schema'
import {
  contactablePatientsWhere,
  EVERYONE_LEFT_OUT_MESSAGE,
  filterContactable,
} from '../lib/comms-consent'
import { recordCommsCost } from '../lib/comms-cost'
import { sendEmail } from '../lib/email'
import { logError } from '../lib/logger'
import { ACTIONS, MODULES } from '../lib/modules'
import { checkPermission, getCurrentUser } from '../lib/rbac'
import type { HonoEnv } from '../lib/types'

/**
 * §13.5 — book the cost of an email send as a Communications expense
 * (best-effort, non-blocking). `sent` is the count of emails the gateway
 * actually accepted; a cost-tracking failure must NEVER fail the send, so this
 * swallows everything.
 */
async function bookEmailCost(
  db: ReturnType<typeof getDb>,
  sent: number,
  userId: string
): Promise<void> {
  if (sent <= 0) return
  try {
    await recordCommsCost(db, { channel: 'email', count: sent, createdBy: userId })
  } catch (err) {
    logError(err, { context: 'email cost (non-fatal)' })
  }
}

const emailApp = new Hono<HonoEnv>()
const MODULE = MODULES.MESSAGING

// ── GET /api/email/status ─────────────────────────────────────────────────────
// Returns email send history

emailApp.get('/status', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const limit = Number(c.req.query('limit') ?? 100)
  const offset = Number(c.req.query('offset') ?? 0)

  const rows = await db
    .select()
    .from(emailMessages)
    .orderBy(desc(emailMessages.sentAt))
    .limit(limit)
    .offset(offset)

  return c.json({ success: true, data: rows })
})

// ── POST /api/email/send ──────────────────────────────────────────────────────
// Send email to one or more patients / arbitrary addresses

emailApp.post('/send', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.CREATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  if (!process.env.RESEND_API_KEY) {
    return c.json({ error: 'Email service not configured (RESEND_API_KEY missing)' }, 409)
  }

  const body = await c.req.json<{
    recipients: Array<{ to: string; subject: string; html: string; patientId?: string }>
    from?: string
    type?: 'bulk' | 'followup' | 'birthday' | 'custom'
  }>()

  if (!body.recipients?.length) {
    return c.json({ error: 'No recipients provided' }, 400)
  }

  // Validate each recipient has required fields
  for (const r of body.recipients) {
    if (!r.to || !r.subject || !r.html) {
      return c.json({ error: 'Each recipient must have to, subject, and html' }, 400)
    }
  }

  // The same rule as the text door (Task 8.12): a patient who asked not to be contacted, or is
  // archived, is left out of an e-mail the caller addressed to them, whatever the caller sends. A
  // recipient with no patientId (an ad-hoc address) is kept, and an address is not matched against
  // phone numbers. This comes AFTER every check above, so the gateway probe the portal posts
  // (`{ recipients: [] }`) answers as it always did; when the read fails nothing is sent.
  const db = getDb(env.DATABASE_URL)
  const recipients = await filterContactable(db, body.recipients)
  const skippedDoNotContact = body.recipients.length - recipients.length
  if (recipients.length === 0) {
    return c.json({ success: false, error: EVERYONE_LEFT_OUT_MESSAGE, skippedDoNotContact }, 400)
  }

  const result = await sendEmail(
    { RESEND_API_KEY: process.env.RESEND_API_KEY, DATABASE_URL: process.env.DATABASE_URL! },
    recipients,
    body.from,
    body.type ?? 'custom',
    user.id
  )

  // §13.5 — book the send cost (best-effort, on accepted emails only).
  await bookEmailCost(db, result.sent, user.id)

  return c.json({ ...result, skippedDoNotContact }, result.success ? 200 : 207)
})

// ── POST /api/email/send-bulk ─────────────────────────────────────────────────
// Send same subject + body to all patients with an email address

emailApp.post('/send-bulk', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.CREATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  if (!process.env.RESEND_API_KEY) {
    return c.json({ error: 'Email service not configured (RESEND_API_KEY missing)' }, 409)
  }

  const { subject, html, patientIds } = await c.req.json<{
    subject: string
    html: string
    patientIds?: string[] // if empty, sends to all patients with an email
  }>()

  if (!subject || !html) {
    return c.json({ error: 'subject and html are required' }, 400)
  }

  const db = getDb(process.env.DATABASE_URL!)

  // Every patient with an address, or the ids the caller listed, who may be e-mailed at all: not
  // opted out and not archived (Task 8.12: the one condition `contactablePatientsWhere()`), asked
  // of the database, not worked out over every patient in code.
  const listed = patientIds?.length ? inArray(patients.id, patientIds) : undefined
  const targetPatients = await db
    .select({ id: patients.id, email: patients.email, name: patients.name })
    .from(patients)
    .where(and(listed, contactablePatientsWhere()))

  const recipients = targetPatients
    .filter((p) => !!p.email)
    .map((p) => ({
      to: p.email!,
      subject,
      html: html.replace(/\{PatientName\}/g, p.name),
      patientId: p.id,
    }))

  // How many patients with an address the condition left out: all of them in the same scope, less
  // the ones being e-mailed (a patient with no address was never in the audience).
  const [withAddress] = await db
    .select({ total: count() })
    .from(patients)
    .where(and(listed, isNotNull(patients.email), ne(patients.email, '')))
  const skippedDoNotContact = Math.max(0, (withAddress?.total ?? 0) - recipients.length)

  if (!recipients.length) {
    // Nobody to e-mail: either no patient has an address, or every one who has one is left out.
    return skippedDoNotContact > 0
      ? c.json({ success: false, error: EVERYONE_LEFT_OUT_MESSAGE, skippedDoNotContact }, 400)
      : c.json(
          { success: false, error: 'No patients with email addresses found', skippedDoNotContact },
          400
        )
  }

  const result = await sendEmail(
    { RESEND_API_KEY: process.env.RESEND_API_KEY, DATABASE_URL: process.env.DATABASE_URL! },
    recipients,
    undefined,
    'bulk',
    user.id
  )

  // §13.5 — book the send cost (best-effort, on accepted emails only).
  await bookEmailCost(db, result.sent, user.id)

  return c.json(
    { ...result, total: recipients.length, skippedDoNotContact },
    result.success ? 200 : 207
  )
})

export { emailApp }
