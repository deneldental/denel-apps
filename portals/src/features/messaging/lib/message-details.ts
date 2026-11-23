import { BULK_SMS_PLACEHOLDERS, type SmsPlaceholder, unsupportedForBulk } from '@denel/utils'

/**
 * The details the Birthday and Follow-up SMS tabs can fill.
 *
 * Each tab fills its own details itself (`fillTabDetails`) and leaves the other three to the server,
 * which fills the patient's first name, full name and the clinic's name in every text it sends (the
 * same three Bulk SMS fills, written `{x}` or `{{x}}`, any capitals). Anything else a message uses
 * would reach the patient as typed, so the tab names it and will not send.
 */

const name: SmsPlaceholder = {
  token: 'name',
  label: "The patient's full name (the same as patientName)",
  example: 'Ama Mensah',
}

export const BIRTHDAY_DETAILS: readonly SmsPlaceholder[] = [
  name,
  { token: 'age', label: 'The age the patient is turning', example: '34' },
  ...BULK_SMS_PLACEHOLDERS,
]

export const FOLLOWUP_DETAILS: readonly SmsPlaceholder[] = [
  name,
  { token: 'type', label: 'The kind of appointment the patient had', example: 'check up' },
  { token: 'date', label: 'The date of that appointment', example: 'Oct 27, 2026' },
  ...BULK_SMS_PLACEHOLDERS,
]

/**
 * What `text` uses that the tab cannot fill, as typed, once each, in order. `unsupportedForBulk`
 * reads `{x}` and `{{x}}` alike — the two spellings the server fills for the three details it knows
 * — and reports any other shape (`{{{x}}}`, `{first name}`) as typed; what is left over is checked
 * against the tab's own details, which `fillTabDetails` fills in either spelling.
 */
export function unfillableForTab(text: string, details: readonly SmsPlaceholder[]): string[] {
  const own = new Set(details.map((detail) => detail.token.toLowerCase()))
  return unsupportedForBulk(text).filter((used) => !own.has(used.toLowerCase()))
}

/** `{{x}}` or `{x}`, a plain name. */
const DETAIL = /\{\{(\w+)\}\}|\{(\w+)\}/g

/**
 * `text` with the tab's own details filled in — either spelling, any capitals, in one pass (a value
 * that looks like a detail is not filled again, and `$` in a value is literal). The details the
 * server fills are left as they are.
 */
export function fillTabDetails(text: string, values: Readonly<Record<string, string>>): string {
  const byName = new Map(Object.entries(values).map(([key, value]) => [key.toLowerCase(), value]))
  return text.replace(DETAIL, (match, double?: string, single?: string) => {
    const filled = byName.get((double ?? single ?? '').toLowerCase())
    return filled === undefined ? match : filled
  })
}
