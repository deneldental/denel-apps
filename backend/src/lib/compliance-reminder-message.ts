import { bracedList, unsupportedPlaceholders } from '@denel/utils'
import { seenAsTyped } from './sms-details-copy'

/**
 * What a compliance document's own reminder message may use: the registry's three details and
 * `{dateExpired}`, the older word for `{expiry}` that the add/edit dialog teaches
 * (`buildComplianceReminderMessage` fills both). Names match whatever their capitals.
 */
const ALLOWED_NAMES = ['documentName', 'expiry', 'dateExpired', 'daysLabel'] as const

/**
 * Why a document's own reminder message cannot be saved, as one sentence a screen shows as it is, or
 * null when the reminder can fill it (final review R2-6). A blank message is fine: the shared
 * template is used. A detail the reminder cannot fill (`{docName}`, `{clinicName}`, `{{x}}`,
 * `{first name}`) would be held back by `sendSMS` on every cron run, one failed SMS-log row each
 * time, and the document would never be marked as reminded.
 */
export function complianceReminderMessageRefusal(message: unknown): string | null {
  if (typeof message !== 'string' || message.trim() === '') return null
  const names = unsupportedPlaceholders('compliance:renewal', message).filter(
    (name) => name.toLowerCase() !== 'dateexpired'
  )
  if (names.length === 0) return null
  return `The reminder cannot fill ${bracedList(names)}, so the text would show ${seenAsTyped(names)}. Use only ${bracedList(ALLOWED_NAMES)}, or leave the message blank to use the shared text.`
}
