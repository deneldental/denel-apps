import { bracedList, fillBulkSms, firstNameOf, unfilledPlaceholders } from '@denel/utils'
import { env, isDevEnvironment, resolvedEnvironment } from '../config/env'
import { getDb } from '../db'
import { smsMessages } from '../db/schema'
import { getBranding } from './branding'
import { getHubtelConfig, type HubtelConfig } from './integrations'
import { logError, logger } from './logger'
import { hubtelMessageId } from './sms-message-id'
import { storedSmsBody } from './sms-redaction'
import { clinicNameForSms, unfilledTextError } from './sms-templates'
import { formatPhoneNumber } from './utils/phone'

export interface SMSRecipient {
  phone: string
  message: string
  patientId?: string
  patientName?: string
  /**
   * The whole message is a credential (login/reset/registration code). The
   * recipient gets the real text; the SMS log, the logs and the dev console keep
   * only a redaction stand-in. See lib/sms-redaction.ts.
   */
  sensitive?: boolean
  /** Keep this instead of `message` — the message with only its bearer token cut out. */
  storedMessage?: string
}

/**
 * A recipient whose text was not sent. `sendSMS` lists these in its result (`failed`) beside the
 * outcome of the rest of the batch.
 */
export interface SmsRecipientFailure {
  /** The number the caller asked to text (not a dev-redirect number). */
  phone: string
  patientId?: string
  /** A sentence a person can read. */
  error: string
}

/** What `sendSMS` answers. */
export interface SendSmsResult {
  success: boolean
  /** Hubtel's answer, or `{ simulated }` / `{ stubbed }` where nothing was sent to Hubtel. */
  data?: unknown
  error?: string
  /** Hubtel's own text, when it refused the request. */
  details?: string
  /**
   * The sender name the texts went out under: the caller's, else Integrations → Hubtel's, else Clinic
   * Info's, else "Denel". A caller that keeps its own log row records this, not a guess (batch B2, 3-10).
   */
  from?: string
  /**
   * The recipients whose text was NOT sent, each with a sentence that says why — a text that still
   * had a placeholder in it (batch B1, 3-1). Absent when every recipient was handled. The others of
   * the batch are unaffected: `success` is about them.
   */
  failed?: SmsRecipientFailure[]
}

/** What a caller can ask of `sendSMS` beyond the texts themselves. */
export interface SendSmsOptions {
  /**
   * Fill Bulk SMS's three details — `{firstName}`, `{patientName}`, `{clinicName}`, written `{x}` or
   * `{{x}}` — in every text, from the recipient's `patientName` and the clinic's SMS name.
   *
   * Off unless asked (batch B2, 3-16). The senders of the system's own texts fill their details
   * themselves (`renderSms`), so a second pass over their finished text could only rewrite what the
   * text happened to say: a patient called `{firstName}` was greeted "Valued Patient", and a memo
   * title with `{clinicName}` in it was replaced. `POST /api/sms/send` asks for it, for the texts
   * people write in a Bulk-style screen, which offer these three details and no others.
   */
  fillBulk?: boolean
  /**
   * Write NO `sms_messages` row of its own, in any path (sent, simulated, refused, thrown, held back). For
   * a caller that keeps the record itself: the payment reminder writes its cooldown row (type
   * `payment_reminder`, with the patient) BEFORE it sends and marks it afterwards, so a second row from
   * here made one text read as two in the log (Task 8.21-C, P2-173). The result is unchanged. Off for every
   * other caller.
   */
  skipLog?: boolean
}

export type HubtelCredentials = { clientId: string; clientSecret: string }

/**
 * How long a Hubtel request may take before it is given up on (final review R2-8). Without a limit a
 * stalled connection held its caller — for the payment reminder, a database connection — for as
 * long as the HTTP client waits. The text may still reach the person if Hubtel accepted it late; the
 * answer says only that it could not be sent.
 */
export const HUBTEL_TIMEOUT_MS = 15_000

/** What a caller is told when Hubtel did not answer in time. */
const COULD_NOT_BE_SENT = 'The text could not be sent.'

const ASKS_CLINIC_NAME = /\{clinicName\}/i

/** Integrations keys first, the environment as the fallback. */
function credentialsFrom(hubtel: HubtelConfig | null): HubtelCredentials | null {
  const clientId = hubtel?.clientId || env.HUBTEL_CLIENT_ID
  const clientSecret = hubtel?.clientSecret || env.HUBTEL_CLIENT_SECRET
  return clientId && clientSecret ? { clientId, clientSecret } : null
}

/**
 * The Hubtel account every SMS path uses — sending, delivery-status checks and
 * the Integrations test — so they can never disagree about which one is live.
 */
export async function getHubtelCredentials(): Promise<HubtelCredentials | null> {
  return credentialsFrom(await getHubtelConfig().catch(() => null))
}

/**
 * True when this machine texts real recipients from local development: exactly
 * `true` (trimmed, any case) in SMS_DEV_SEND_TO_REAL_RECIPIENTS. Staging and
 * production always do, so it is false there. Dev tools that would text a
 * number that is not ours check it before they run.
 */
export function devTextsRealRecipients(): boolean {
  return isDevEnvironment() && env.SMS_DEV_SEND_TO_REAL_RECIPIENTS?.trim().toLowerCase() === 'true'
}

export async function sendSMS(
  recipients: SMSRecipient[],
  from?: string,
  type:
    | 'bulk'
    | 'birthday'
    | 'followup'
    | 'appointment'
    | 'task'
    | 'attendance'
    | 'memo'
    | 'payment_plan'
    // The type of the payment reminder's own log row. That route asks for no row from here (`skipLog`), so
    // nothing this function writes can start the reminder's cooldown.
    | 'payment_reminder'
    | 'test' = 'bulk',
  sentById?: string,
  options: SendSmsOptions = {}
): Promise<SendSmsResult> {
  const hubtel = await getHubtelConfig().catch(() => null)
  const credentials = credentialsFrom(hubtel)
  const DATABASE_URL = env.DATABASE_URL

  // Sender ID resolution:
  //   - Explicit non-default caller value wins
  //   - Hubtel KV senderId (admin set it explicitly)
  //   - Branding KV smsSenderId
  //   - Hardcoded fallback baked into branding's literal defaults
  // Call sites pass `undefined` and let this resolve. The legacy hardcoded
  // 'Framada' is still treated as "use configured value" so any caller that
  // predates that change (or a stored value) still picks up admin branding.
  let resolvedFrom = from
  if (!resolvedFrom || resolvedFrom === 'Framada') {
    if (hubtel?.senderId) {
      resolvedFrom = hubtel.senderId
    } else {
      const branding = await getBranding().catch(() => null)
      resolvedFrom = branding?.smsSenderId ?? 'Denel'
    }
  }
  from = resolvedFrom

  const isDev = isDevEnvironment()
  const isProd = resolvedEnvironment() === 'production'
  // Local development texts a real recipient only when SMS_DEV_SEND_TO_REAL_RECIPIENTS
  // is exactly `true`. Otherwise everything goes to SMS_REDIRECT_PHONE, and
  // without one nothing is sent at all (see below).
  const realRecipientsInDev = devTextsRealRecipients()
  const redirectPhone =
    isDev && !realRecipientsInDev ? env.SMS_REDIRECT_PHONE?.trim() || undefined : undefined

  /** This call's own `sms_messages` rows: none when the caller keeps the record itself (`skipLog`, P2-173). */
  const logRows = async (
    db: ReturnType<typeof getDb>,
    rows: typeof smsMessages.$inferInsert | Array<typeof smsMessages.$inferInsert>
  ): Promise<void> => {
    if (options.skipLog === true) return
    if (Array.isArray(rows)) await db.insert(smsMessages).values(rows)
    else await db.insert(smsMessages).values(rows)
  }

  // 1. Process recipients: variable substitution and redirectPhone.
  // The same substitutions and dev-redirect prefix apply to the text we KEEP
  // (`storedMessage`) as to the text we SEND, so the log never disagrees with
  // what the recipient was told.
  // Only when the caller asks (`fillBulk`, batch B2 3-16 — POST /api/sms/send for the texts people
  // write in a Bulk-style screen): Bulk SMS's three placeholders (BULK_SMS_PLACEHOLDERS), written
  // `{{x}}` or `{x}` — the shipped templates use single braces — whatever their capitals, filled in
  // ONE pass, so a name that looks like a placeholder is not filled again, and `$` in a value is
  // literal. `{clinicName}` is the clinic's name as every patient text says it — Clinic Info's
  // Short name — not the sender ID; read once per call, and only when a message asks for it;
  // clinicNameForSms never throws. Every other text is sent as its own sender wrote it.
  const fillBulk = options.fillBulk === true
  const asksClinicName =
    fillBulk &&
    recipients.some(
      (r) => ASKS_CLINIC_NAME.test(r.message) || ASKS_CLINIC_NAME.test(r.storedMessage ?? '')
    )
  const clinicName = asksClinicName ? await clinicNameForSms() : ''
  const fill = (text: string, r: SMSRecipient): string => {
    // The rule is fillBulkSms (@denel/utils), the same one the Bulk preview and Holidays show; the
    // first name is firstNameOf's (a title is not a name, a blank name is "Valued Patient").
    const msg = fillBulk
      ? fillBulkSms(text, {
          firstName: firstNameOf(r.patientName),
          patientName: r.patientName || 'Patient',
          clinicName,
        })
      : text
    return redirectPhone ? `[Dev redirect from ${r.phone}] ${msg}` : msg
  }
  const allResolved = recipients.map((r) => ({
    ...r,
    message: fill(r.message, r),
    storedMessage: r.storedMessage === undefined ? undefined : fill(r.storedMessage, r),
    ...(redirectPhone ? { phone: redirectPhone } : {}),
  }))
  /** What Denel keeps of an outgoing message: see lib/sms-redaction.ts. */
  const kept = (r: (typeof allResolved)[number]): string => storedSmsBody(r)

  // 1b. The last line of defence (batch B1, 3-1). A text that still holds a placeholder-shaped
  // token after every fill — `{doctor}`, `{url}`, `{{x}}`, `{ x }` — is never sent: the patient would
  // read the braces. The refusal is a failed row in the SMS log with a plain error, the result lists
  // the recipient as failed, and the other recipients of the batch go out. A one-time code or other
  // sensitive text is not looked at. Callers that build one text for a whole stage (lib/scheduler.ts)
  // check before they call, so they can leave the stage armed; this is the net for every other path.
  const resolvedRecipients: typeof allResolved = []
  const failed: SmsRecipientFailure[] = []
  const heldRows: Array<{ r: (typeof allResolved)[number]; phone: string; error: string }> = []
  const heldNames = new Set<string>()
  allResolved.forEach((r, i) => {
    const left = r.sensitive ? [] : unfilledPlaceholders(r.message)
    if (left.length === 0) {
      resolvedRecipients.push(r)
      return
    }
    for (const name of left) heldNames.add(name)
    const error = unfilledTextError(left)
    failed.push({ phone: recipients[i].phone, patientId: r.patientId, error })
    heldRows.push({ r, phone: recipients[i].phone, error })
  })
  if (heldRows.length > 0) {
    // Which placeholders, never who: the log is read by more people than the SMS log.
    logger.error(
      { type, held: heldRows.length, placeholders: bracedList([...heldNames]) },
      '[sms] a text with a placeholder left in it was not sent'
    )
    try {
      await logRows(
        getDb(DATABASE_URL),
        heldRows.map(({ r, phone, error }) => ({
          batchId: 'FAILED',
          messageId: 'FAILED',
          recipient: phone,
          content: kept(r),
          type,
          status: `failed: ${error}`,
          patientId: r.patientId ?? null,
          from,
          sentById: sentById ?? null,
        }))
      )
    } catch (dbError) {
      // The refusal stands even when the row cannot be written.
      logError(dbError as Error, { action: 'sendSMS_held_row' })
    }
    if (resolvedRecipients.length === 0) {
      return { success: false, error: failed[0].error, failed, from }
    }
  }
  /**
   * The result of the rest of the batch, with the sender name it went out under and the recipients
   * that were held back listed.
   */
  const done = (result: SendSmsResult): SendSmsResult => ({
    ...result,
    from,
    ...(failed.length > 0 ? { failed } : {}),
  })

  // E2E test stub — when SMS_STUB_FILE is set, append every outgoing message
  // to that file (NDJSON) and return success WITHOUT calling Hubtel. The test
  // harness reads from this file to capture OTP codes. NEVER honored in
  // production: the env-var presence check is enough since SMS_STUB_FILE will
  // never be set in the prod Doppler config. This file is the ONE place a
  // sensitive message stays in clear text, on purpose: the harness reads OTP
  // codes from it. Everything below this block keeps only `kept(r)`.
  const SMS_STUB_FILE = process.env.SMS_STUB_FILE
  if (SMS_STUB_FILE && !isProd) {
    const fs = await import('node:fs')
    const ts = new Date().toISOString()
    for (const r of resolvedRecipients) {
      fs.appendFileSync(
        SMS_STUB_FILE,
        `${JSON.stringify({ ts, phone: r.phone, message: r.message, from, type, patientId: r.patientId ?? null })}\n`
      )
    }
    logger.info(
      { count: resolvedRecipients.length, file: SMS_STUB_FILE },
      '[SMS STUB] captured outgoing'
    )
    return done({ success: true, data: { stubbed: true } })
  }

  // Simulate instead of sending — log the messages and return success so the
  // scheduler can still mark reminders as sent and the UI shows feedback — when
  // there are no Hubtel credentials (dev/staging only; production refuses), or
  // in local development with neither the real-recipients switch nor an
  // SMS_REDIRECT_PHONE to send to.
  if (!credentials || (isDev && !realRecipientsInDev && !redirectPhone)) {
    if (!credentials && isProd) throw new Error('Hubtel credentials not configured')
    const reason = credentials ? 'SMS_REDIRECT_PHONE is not set' : 'No Hubtel credentials'

    logger.info(
      {
        reason,
        recipients: resolvedRecipients.map((r) => ({
          phone: r.phone,
          patientId: r.patientId,
          preview: kept(r).slice(0, 80),
        })),
      },
      `[SMS DEV] ${reason} — simulated send`
    )
    console.log(`\n[SMS DEV MODE] ${reason} — would send the following messages:`)
    for (const r of resolvedRecipients) {
      console.log(`  To: ${r.phone}${r.patientId ? ` (patient ${r.patientId})` : ''}`)
      console.log(`  Message: ${kept(r)}`)
    }
    console.log('[SMS DEV MODE] ─────────────────────────────────────────\n')

    // Record as dev-simulated so it's visible in the sms_messages log
    const db = getDb(DATABASE_URL)
    await logRows(
      db,
      resolvedRecipients.map((r) => ({
        batchId: 'DEV_SIMULATED',
        messageId: `dev_${Date.now()}`,
        recipient: r.phone,
        content: kept(r),
        type,
        status: 'dev_simulated',
        patientId: r.patientId ?? null,
        from,
        sentById: sentById ?? null,
      }))
    )
    return done({ success: true, data: { simulated: true, reason } })
  }

  const isSingle = resolvedRecipients.length === 1
  const endpoint = isSingle
    ? 'https://sms.hubtel.com/v1/messages/send'
    : 'https://sms.hubtel.com/v1/messages/batch/personalized/send'

  const body = isSingle
    ? {
        From: from,
        To: formatPhoneNumber(resolvedRecipients[0].phone),
        Content: resolvedRecipients[0].message,
      }
    : {
        From: from,
        personalizedRecipients: resolvedRecipients.map((r) => ({
          To: formatPhoneNumber(r.phone),
          Content: r.message,
        })),
      }

  const authHeader = btoa(`${credentials.clientId}:${credentials.clientSecret}`)

  // No number goes to stdout here: a leftover `console.log` printed the recipient's phone on every send
  // (final-fix V-4); the debug line below says what is needed without it.
  logger.debug(
    { endpoint, from, recipientCount: resolvedRecipients.length },
    'Sending SMS to Hubtel'
  )

  const hubtelAbort = new AbortController()
  const hubtelTimer = setTimeout(() => hubtelAbort.abort(), HUBTEL_TIMEOUT_MS)
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${authHeader}`,
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: hubtelAbort.signal,
    })

    const db = getDb(DATABASE_URL)

    if (!response.ok) {
      const errorText = await response.text()
      logError(new Error('Hubtel API error'), { errorText, status: response.status })

      // Track failure
      await logRows(
        db,
        resolvedRecipients.map((r) => ({
          batchId: 'FAILED',
          messageId: 'FAILED',
          recipient: r.phone,
          content: kept(r),
          type: type,
          status: `failed: [${response.status}] ${errorText.substring(0, 40) || 'Unknown error'}`,
          patientId: r.patientId || null,
          from: from,
          sentById: sentById || null,
        }))
      )

      return done({ success: false, error: 'Hubtel API error', details: errorText })
    }

    const result = (await response.json()) as any
    logger.debug({ result, isSingle }, 'Hubtel API response received')

    if (isSingle) {
      // Single message response handling
      const messageId = hubtelMessageId(result) ?? 'UNKNOWN'
      const status =
        result.status === 'success' || result.status === 'sent' || result.status === 'Scheduled'
          ? 'sent'
          : result.status || 'sent'

      await logRows(db, {
        batchId: null,
        messageId: messageId,
        recipient: resolvedRecipients[0].phone,
        content: kept(resolvedRecipients[0]),
        type: type,
        status: status,
        patientId: resolvedRecipients[0].patientId || null,
        from: from,
        sentById: sentById || null,
      })
    } else {
      // Batch message response handling
      const batchId = result.batchId || result.id || result.batch_id
      const messages = result.messages || result.data?.messages || []

      if (messages.length > 0 && messages.length === resolvedRecipients.length) {
        await logRows(
          db,
          messages.map((msg: any, index: number) => ({
            batchId: batchId,
            messageId: msg.messageId || msg.id || msg.message_id,
            recipient: resolvedRecipients[index].phone,
            content: kept(resolvedRecipients[index]),
            type: type,
            status: msg.status || 'sent',
            patientId: resolvedRecipients[index].patientId || null,
            from: from,
            sentById: sentById || null,
          }))
        )
      } else {
        await logRows(
          db,
          resolvedRecipients.map((recipient, index) => {
            const msg = messages?.[index]
            return {
              batchId: batchId || 'BATCH',
              messageId: msg?.messageId || msg?.id || result.messageId || result.id || null,
              recipient: recipient.phone,
              content: kept(recipient),
              type: type,
              status: msg?.status || 'sent',
              patientId: recipient.patientId || null,
              from: from,
              sentById: sentById || null,
            }
          })
        )
      }
    }

    logger.info({ recipientCount: resolvedRecipients.length, type }, 'SMS sent successfully')
    console.log(`[SMS SUCCESS] Hubtel accepted the message(s)`)
    return done({ success: true, data: result })
  } catch (error: unknown) {
    logError(error, { action: 'sendSMS' })

    // CRITICAL: Try to log the failure to the DB so it's visible in the UI
    try {
      const db = getDb(DATABASE_URL)
      await logRows(
        db,
        resolvedRecipients.map((r) => ({
          batchId: 'ERROR',
          messageId: 'ERROR',
          recipient: r.phone,
          content: kept(r),
          type: type,
          status: 'failed',
          patientId: r.patientId || null,
          from: from,
          sentById: sentById || null,
        }))
      )
    } catch (dbError) {
      logError(dbError as Error, { action: 'sendSMS_db_fallback' })
    }

    return done({
      success: false,
      error: hubtelAbort.signal.aborted
        ? COULD_NOT_BE_SENT
        : error instanceof Error
          ? error.message
          : 'SMS failed',
    })
  } finally {
    clearTimeout(hubtelTimer)
  }
}
