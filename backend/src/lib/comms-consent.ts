/**
 * comms-consent.ts — admin-v1 §18.1. Server-side do-not-contact (DPA) enforcement
 * for every outreach send point (CRM §13.3, Compliance §17.2, reminders).
 *
 * Who may be texted as OUTREACH — a Bulk SMS, a birthday or follow-up text, a recall — is ONE
 * condition, `contactablePatientsWhere()`: the patient has not opted out AND is not archived
 * (Task 8.12, P2-32; `tests/unit/no-inline-contact-filter.test.ts` keeps a second copy from growing
 * back). Archiving stores nothing this condition needs, so Restore is instant. Transactional texts —
 * a booking, its confirmation, a payment, the reminders of a booked visit — are never filtered for either
 * flag; they do not come through here. A lab case that is ready has a rule of its own: the notify door
 * (`POST /api/labs/cases/:id/notify-patient`) answers `doNotContact` with a 400, and for an ARCHIVED patient
 * it is the lab CASE that is hidden from everyone but an Administrator (`labCaseVisibleTo`, `routes/labs.ts`,
 * Task 8.21-E), not this condition.
 */

import { and, eq, inArray, type SQL } from 'drizzle-orm'
import type { DB } from '../db'
import { patients } from '../db/schema'
import { formatPhoneNumber } from './utils/phone'

/**
 * The patients an outreach text may go to: not opted out (`doNotContact`, the DPA flag) and not
 * archived. The audience builder, the Birthdays / recare lists, the outreach send's consent read, the
 * scheduler's birthday text, the CRM auto-queue and the recare batch ask THIS in SQL, so a rule added to
 * it reaches those. It does NOT reach every place that applies the two flags: the scheduler's send-time
 * close of a system-made queued reminder (`handlePatientReminder`) and the Follow-up list (`routes/sms.ts`)
 * test `archived` / `doNotContact` in JavaScript, and the lab notify keeps `doNotContact` as its own 400
 * while the archived refusal is the route's SQL read of the case (`labCaseVisibleTo`, for anyone but an
 * Administrator), so a rule added here must be added to those copies by hand (register P2-91). Needs
 * `patients` in the query's FROM or JOIN.
 */
export function contactablePatientsWhere(): SQL {
  return and(eq(patients.doNotContact, false), eq(patients.archived, false)) as SQL
}

/**
 * What an outreach door says when it left out EVERY recipient of a batch and sent nothing: one sentence
 * for the text door (`POST /api/sms/send`) and both e-mail doors (`POST /api/email/send` and
 * `send-bulk`), so a person reads the same words whichever screen sent the batch.
 */
export const EVERYONE_LEFT_OUT_MESSAGE =
  'Nothing was sent: every patient in this batch has asked not to be contacted or is archived.'

/** Of the given patient ids, the subset that may be contacted (not opted out, not archived). */
export async function getContactablePatientIds(db: DB, patientIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(patientIds.filter(Boolean))]
  if (ids.length === 0) return new Set()
  const rows = await db
    .select({ id: patients.id })
    .from(patients)
    .where(and(inArray(patients.id, ids), contactablePatientsWhere()))
  return new Set(rows.map((r) => r.id))
}

/**
 * The numbers — a patient's own and a guardian's — of every patient who opted out, written one way
 * (digits with the country code, as `formatPhoneNumber` does), so a typed number in any spelling
 * can be compared with them.
 */
export async function getOptedOutPhones(db: DB): Promise<Set<string>> {
  const rows = await db
    .select({ phone: patients.phone, guardianPhone: patients.guardianPhone })
    .from(patients)
    .where(eq(patients.doNotContact, true))
  const numbers = new Set<string>()
  for (const row of rows) {
    for (const raw of [row.phone, row.guardianPhone]) {
      const number = formatPhoneNumber(raw)
      if (number) numbers.add(number)
    }
  }
  return numbers
}

/**
 * Drop opted-out and archived patients from a recipient list. A recipient with no patientId (an
 * ad-hoc number) is kept by default — the flags govern patient records. `matchByPhone` (the outreach
 * send, `POST /api/sms/send`, where a caller could leave the id off) matches such a recipient's number
 * against the numbers of the patients who opted out instead, so the opt-out still applies (final review
 * R2-7); an archived patient's number is NOT matched, because it may be an active relative's too (a
 * guardian's number is shared by siblings). A read that fails throws: the caller never sends
 * unfiltered.
 */
export async function filterContactable<
  T extends { patientId?: string | null; phone?: string | null },
>(db: DB, recipients: T[], options: { matchByPhone?: boolean } = {}): Promise<T[]> {
  const ids = recipients.map((r) => r.patientId).filter((x): x is string => !!x)
  const ok = ids.length > 0 ? await getContactablePatientIds(db, ids) : new Set<string>()
  const wantsPhones = options.matchByPhone === true && recipients.some((r) => !r.patientId)
  const optedOut = wantsPhones ? await getOptedOutPhones(db) : new Set<string>()
  if (ids.length === 0 && !wantsPhones) return recipients
  return recipients.filter((r) => {
    if (r.patientId) return ok.has(r.patientId)
    if (!wantsPhones) return true
    const number = formatPhoneNumber(r.phone)
    return !number || !optedOut.has(number)
  })
}
