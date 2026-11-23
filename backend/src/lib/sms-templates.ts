/**
 * Central SMS template resolution.
 *
 * Every system SMS whose body an admin can edit lives in the `reminder_templates`
 * table under a stable `key` (e.g. `patient:welcome`, `appointment:scheduled`,
 * `lab_status:sent`), editable in one place via the CRM → SMS Templates page.
 * A change there applies everywhere the message is sent.
 *
 * `resolveSmsTemplate` reads the active keyed template; when it's absent or
 * deactivated it returns the caller's `fallback` — the template's shipped text,
 * `SMS_TEMPLATE_REGISTRY[key].defaultText` from @denel/utils (or an env override
 * of it), which also lists the placeholders each template's sender fills.
 *
 * `renderSms` replaces `{token}` occurrences with the supplied values. Names
 * match whatever their capitals, so a text stored in the spelling the first
 * templates shipped with (`{Patientname}`, `{ClinicName}`) still fills.
 */

import { bracedList, firstNameOf, textAudience, unfilledPlaceholders } from '@denel/utils'
import { and, eq } from 'drizzle-orm'
import type { getDb } from '../db'
import { reminderTemplates } from '../db/schema'
import { getBranding } from './branding'
import { logger } from './logger'

type Db = ReturnType<typeof getDb>

/**
 * Resolve a system SMS body by key from the central store, falling back to the
 * provided default when no active template exists for that key.
 */
export async function resolveSmsTemplate(db: Db, key: string, fallback: string): Promise<string> {
  try {
    const [row] = await db
      .select({ messageTemplate: reminderTemplates.messageTemplate })
      .from(reminderTemplates)
      .where(and(eq(reminderTemplates.key, key), eq(reminderTemplates.isActive, true)))
      .limit(1)
    const tpl = row?.messageTemplate?.trim()
    return tpl || fallback
  } catch {
    // Never let a template lookup break the send path — use the caller's default.
    return fallback
  }
}

/**
 * Substitute `{token}` placeholders in a template with the given values.
 * Names match whatever their capitals (`{Patientname}` fills from `patientName`),
 * in ONE pass over the template: a value that itself looks like a placeholder —
 * a patient called `{time}` — is never filled a second time. Unknown
 * placeholders are left as typed.
 */
export function renderSms(template: string, vars: Record<string, string | number>): string {
  const values = new Map<string, string>()
  for (const [name, value] of Object.entries(vars)) values.set(name.toLowerCase(), String(value))
  // Function replacer so a `$` in a value (e.g. a document/patient name) is
  // never interpreted as a `$&`/`$1` replacement pattern.
  return template.replace(
    /\{(\w+)\}/g,
    (match, name: string) => values.get(name.toLowerCase()) ?? match
  )
}

/**
 * The clinic's name as every patient text says it: the Short name in Clinic
 * Info, else the clinic's full name, else "Denel Dental". Never throws — a text
 * is not held up by a branding read.
 */
export async function clinicNameForSms(): Promise<string> {
  try {
    const branding = await getBranding()
    return branding.shortName?.trim() || branding.name?.trim() || 'Denel Dental'
  } catch {
    return 'Denel Dental'
  }
}

/**
 * The values of a template with no key — a reminder stage, an on-booking text,
 * a patient reminder, a birthday text: the free-form set of SMS_TEMPLATE_REGISTRY,
 * with its aliases (`{appointmentDate}` / `{appointmentTime}`).
 *
 * Who the text is for (Task 8.9): a child's text goes to the guardian's number, so
 * `{recipientName}`, `{recipientFirstName}` and `{forPatient}` come from
 * `textAudience` — from the patient's name and, for a child, `isChild`,
 * `guardianName` and `guardianPhone`. Every sender passes them (they are the
 * patient row's own fields); `{patientName}` and `{firstName}` stay the patient, so a
 * text stored with them still fills. A caller that names no child fields gets the
 * adult's reading — never a detail left in braces.
 *
 * `date` and `time` are the appointment's. A patient reminder whose patient has no
 * upcoming appointment passes neither (Task 8.9): they are LEFT OUT, not made up, so
 * a text that names them still holds `{date}` / `{time}` and the scheduler can see
 * that there is nothing true to send.
 */
export function freeFormSmsVars(v: {
  patientName: string
  isChild?: boolean | null
  guardianName?: string | null
  guardianPhone?: string | null
  clinicName: string
  date?: string
  time?: string
}): Record<string, string> {
  return {
    firstName: firstNameOf(v.patientName),
    patientName: v.patientName,
    clinicName: v.clinicName,
    ...(v.date === undefined ? {} : { date: v.date, appointmentDate: v.date }),
    ...(v.time === undefined ? {} : { time: v.time, appointmentTime: v.time }),
    ...textAudience({
      name: v.patientName,
      isChild: v.isChild,
      guardianName: v.guardianName,
      guardianPhone: v.guardianPhone,
    }),
  }
}

/**
 * Why a text with a placeholder left in it was not sent: the sentence of the failed row the SMS log
 * shows for it (`sendSMS`'s last-line check and the scheduler's stage sender both write it).
 */
export function unfilledTextError(names: readonly string[]): string {
  return `The text still contains ${bracedList(names)}; it was not sent`
}

/**
 * The items whose text is complete — batch B1, 3-1. A text that still holds a placeholder nobody
 * filled (`{doctor}`, `{url}`) is NOT returned, so the caller does not send it: the patient would
 * read the braces. One error line names the placeholders and the `context` the caller gives (a stage
 * or reminder id) — never the patient. The caller leaves its own "already sent" record alone for a
 * held item, so it goes out on the first tick after its template is fixed. (`sendSMS` makes the
 * same check as a last line of defence for every other path.)
 */
export function completeTexts<T extends { message: string }>(
  items: readonly T[],
  context: Record<string, unknown>
): T[] {
  const names = new Set<string>()
  const ready = items.filter((item) => {
    const left = unfilledPlaceholders(item.message)
    for (const name of left) names.add(name)
    return left.length === 0
  })
  if (ready.length < items.length) {
    logger.error(
      { ...context, held: items.length - ready.length, placeholders: bracedList([...names]) },
      'A text still contains placeholders, so it was not sent: fix its template'
    )
  }
  return ready
}
