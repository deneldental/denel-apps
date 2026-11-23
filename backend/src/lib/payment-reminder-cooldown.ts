/**
 * The cooldown on payment reminders: one source of truth for the dashboard's "Remind" button
 * (`GET /api/reminders/payment/cooldown-status`) and for the send itself (`POST /payment`), batch B2
 * 3-10. A reminder is a row in `sms_messages` (type `payment_reminder`, status `sent`, recipient the
 * number it went to); the window is the `reminder_payment_cooldown_hours` setting, 24 hours when none
 * is set. The screen used to be the only place the rule lived, so two clicks — or any caller with
 * `sms:create` — sent two texts.
 */
import { and, desc, eq, inArray } from 'drizzle-orm'
import type { DB } from '../db'
import { smsMessages } from '../db/schema'
import { clinicSettings } from '../db/schema/operations'

/** The `sms_messages.type` of a payment reminder. */
export const PAYMENT_REMINDER_TYPE = 'payment_reminder'

export const DEFAULT_COOLDOWN_HOURS = 24

/** Anything with a query builder: the database or a transaction on it. */
type Reader = Pick<DB, 'select'>

/** The cooldown window in hours: the setting when it is a positive number, else 24. */
export async function paymentReminderCooldownHours(db: Reader): Promise<number> {
  try {
    const [setting] = await db
      .select({ value: clinicSettings.value })
      .from(clinicSettings)
      .where(eq(clinicSettings.key, 'reminder_payment_cooldown_hours'))
      .limit(1)
    if (setting?.value) {
      const parsed = Number(setting.value)
      if (!Number.isNaN(parsed) && parsed > 0) return parsed
    }
  } catch {
    // non-critical — fall back to default
  }
  return DEFAULT_COOLDOWN_HOURS
}

/** When a payment reminder last went to each of these numbers (a number never texted is absent). */
export async function lastPaymentReminderSent(
  db: Reader,
  phones: readonly string[]
): Promise<Map<string, Date>> {
  const last = new Map<string, Date>()
  if (phones.length === 0) return last
  const rows = await db
    .select({ recipient: smsMessages.recipient, sentAt: smsMessages.sentAt })
    .from(smsMessages)
    .where(
      and(
        eq(smsMessages.type, PAYMENT_REMINDER_TYPE),
        eq(smsMessages.status, 'sent'),
        inArray(smsMessages.recipient, [...phones])
      )
    )
    .orderBy(desc(smsMessages.sentAt))

  // First occurrence per phone (DESC order → latest first)
  for (const row of rows) if (!last.has(row.recipient)) last.set(row.recipient, row.sentAt)
  return last
}

/** True while `lastSent` is still inside the window. */
export function isCoolingDown(
  lastSent: Date | null | undefined,
  hours: number,
  now: Date = new Date()
): boolean {
  if (!lastSent) return false
  return now.getTime() - lastSent.getTime() < hours * 60 * 60 * 1000
}
