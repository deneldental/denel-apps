/**
 * What a recare plan or a scheduled reminder may say (batch B2, 3-8).
 *
 * Both are stored as text and sent later by the scheduler, which fills only the free-form set of
 * SMS_TEMPLATE_REGISTRY — first name, full name, clinic name, date and time. They were stored as
 * sent, so a message written the way staff write texts elsewhere (`Hi {name}, …`, `{{firstName}}`)
 * reached the patient with its braces, and because a copy is text and not a reference, fixing a
 * template afterwards did not fix the copies already queued. `recare` and `scheduled-reminders` ask
 * here before they store a message or accept a template; the sentences are for a person to read.
 *
 * The 1000-character limit is the templates route's, checked FIRST: no request can make the reader
 * below work on more than that.
 */
import {
  bracedList,
  FREE_FORM_PLACEHOLDERS,
  type SmsPlaceholder,
  textUsesAppointment,
  unsupportedPlaceholders,
} from '@denel/utils'
import { eq } from 'drizzle-orm'
import type { DB } from '../db'
import { patients, reminderTemplates } from '../db/schema'
import { nextAppointmentOf } from './next-appointment'

/** The longest message a template, a recare plan or a scheduled reminder may hold. */
export const MAX_REMINDER_TEXT_LENGTH = 1000

/** The templates screen's own sentence for the same limit. */
export const REMINDER_TEXT_TOO_LONG = `The message is too long: at most ${MAX_REMINDER_TEXT_LENGTH} characters.`

const CAN_USE = `The details it can use are ${bracedList(
  FREE_FORM_PLACEHOLDERS.map((p: SmsPlaceholder) => p.token)
)}.`

/**
 * Why `text` cannot be stored as a reminder message, as one sentence, or null when the scheduler can
 * fill all of it. A detail is named as typed (`{name}`, `{{firstName}}`), once.
 */
export function reminderTextRefusal(text: string): string | null {
  if (text.trim().length > MAX_REMINDER_TEXT_LENGTH) return REMINDER_TEXT_TOO_LONG
  const unfillable = unsupportedPlaceholders(null, text)
  if (unfillable.length === 0) return null
  const many = unfillable.length > 1
  return `${bracedList(unfillable)} ${many ? 'are' : 'is'} not ${many ? 'details' : 'a detail'} this text can use. ${CAN_USE}`
}

/**
 * Why a template cannot be chosen for a reminder, or null when the scheduler can fill all of it. The
 * confirmation-link text, for one, needs `{doctor}` and `{url}`, which only its own sender knows.
 */
export function reminderTemplateRefusal(template: {
  name: string
  messageTemplate: string
}): string | null {
  if (template.messageTemplate.length > MAX_REMINDER_TEXT_LENGTH * 4) {
    // A stored template this big was not made by the screens; do not read it, just refuse it.
    return `The template "${template.name}" is too long for a reminder. Choose another template.`
  }
  const unfillable = unsupportedPlaceholders(null, template.messageTemplate)
  if (unfillable.length === 0) return null
  return `The template "${template.name}" needs ${bracedList(unfillable)}, which a reminder cannot fill. Choose another template.`
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Why the message a request brings cannot be stored as a reminder, or null when it can: its own
 * text (`text`) and the template it points at (`templateId`), each looked at only when it is given
 * (`undefined` and `null` mean "none"). The caller passes only what the request CHANGES, so a switch
 * or a rename is never refused over a message that was saved before.
 */
export async function reminderMessageRefusal(
  db: Pick<DB, 'select'>,
  input: { text?: unknown; templateId?: unknown }
): Promise<string | null> {
  const { text, templateId } = input
  if (text !== undefined && text !== null) {
    if (typeof text !== 'string') return 'The message must be text.'
    const refusal = reminderTextRefusal(text)
    if (refusal) return refusal
  }
  if (templateId !== undefined && templateId !== null) {
    const missing = 'That template does not exist. Choose another template.'
    if (typeof templateId !== 'string' || !UUID.test(templateId)) return missing
    const [template] = await db
      .select({ name: reminderTemplates.name, messageTemplate: reminderTemplates.messageTemplate })
      .from(reminderTemplates)
      .where(eq(reminderTemplates.id, templateId))
      .limit(1)
    if (!template) return missing
    return reminderTemplateRefusal(template)
  }
  return null
}

/**
 * The moment a reminder will be sent, as far as the check can tell: the time it is set for (`at`, anything
 * `new Date()` can read), never earlier than `now`. No time, or one that cannot be read, is `now`.
 */
function sendMoment(at: unknown, now: Date): Date {
  const when = at === undefined || at === null ? null : new Date(at as never)
  return when && !Number.isNaN(when.getTime()) && when.getTime() > now.getTime() ? when : now
}

/**
 * Why a reminder for ONE patient cannot be scheduled because its text names an appointment, or null
 * (Task 8.9, P2-37). A patient reminder's `{date}` and `{time}` are the patient's next appointment,
 * looked up when it is sent; with none to name, the scheduler would fail it at its time. So it is
 * refused here, where the person scheduling it can book the visit or pick another text. Looked at only
 * with a patient (a text with no patient is not this check's), only for a text — or a chosen template —
 * that names a date or a time, and only for a patient who is there: an id that is not one, or no such
 * patient, is left to the insert, as it always was.
 *
 * The visit is looked up from the moment the reminder is SENT, as the scheduler does (fix round 1): `at`
 * is the time it is set for, never earlier than `now`. A reminder set for a time after the patient's
 * only visit has no visit to name, though that visit is still ahead of today.
 */
export async function reminderAppointmentRefusal(
  db: Pick<DB, 'select'>,
  input: { patientId?: unknown; text?: unknown; templateId?: unknown; at?: unknown },
  now: Date = new Date()
): Promise<string | null> {
  const { patientId, text, templateId, at } = input
  if (typeof patientId !== 'string' || !UUID.test(patientId)) return null

  let namesAppointment = typeof text === 'string' && textUsesAppointment(text)
  if (!namesAppointment && typeof templateId === 'string' && UUID.test(templateId)) {
    const [template] = await db
      .select({ messageTemplate: reminderTemplates.messageTemplate })
      .from(reminderTemplates)
      .where(eq(reminderTemplates.id, templateId))
      .limit(1)
    namesAppointment = !!template && textUsesAppointment(template.messageTemplate)
  }
  if (!namesAppointment) return null

  const [patient] = await db
    .select({ name: patients.name })
    .from(patients)
    .where(eq(patients.id, patientId))
    .limit(1)
  if (!patient) return null
  if (await nextAppointmentOf(db, patientId, sendMoment(at, now))) return null
  return `${patient.name} has no upcoming appointment, so a reminder that mentions one cannot be scheduled. Book the visit first, or choose another text.`
}

/** The time of a stored or submitted value, in milliseconds, or null when there is none. */
function timeOf(value: unknown): number | null {
  if (value === undefined || value === null) return null
  const ms = new Date(value as never).getTime()
  return Number.isNaN(ms) ? null : ms
}

/**
 * The same refusal for an EDIT (`PATCH /api/scheduled-reminders/:id`), or null. Asked only when the
 * request changes the text, the template, the patient or the time — compared with the stored row, as the
 * text and template checks above are — so a rename, a switch or a status is never refused over a state
 * the reminder was already in. What the request leaves alone is the stored row's: the text it keeps, the
 * patient it keeps, the time it keeps.
 *
 * The template counts only when THIS request changes it. The scheduler sends the reminder's own text
 * (`messageTemplate`), and the stored template link is only the name the row shows: a text edited away
 * from `{date}` must not be refused over the template it was once made from.
 */
export async function reminderEditAppointmentRefusal(
  db: Pick<DB, 'select'>,
  stored: {
    messageTemplate: string
    templateId: string | null
    patientId: string | null
    scheduledAt: Date | null
  },
  change: {
    messageTemplate?: string
    templateId?: string | null
    patientId?: string | null
    scheduledAt?: Date | null
  },
  now: Date = new Date()
): Promise<string | null> {
  const textChanged =
    change.messageTemplate !== undefined && change.messageTemplate !== stored.messageTemplate
  const templateChanged = change.templateId !== undefined && change.templateId !== stored.templateId
  const patientChanged = change.patientId !== undefined && change.patientId !== stored.patientId
  const timeChanged =
    change.scheduledAt !== undefined && timeOf(change.scheduledAt) !== timeOf(stored.scheduledAt)
  if (!textChanged && !templateChanged && !patientChanged && !timeChanged) return null

  return reminderAppointmentRefusal(
    db,
    {
      patientId: change.patientId !== undefined ? change.patientId : stored.patientId,
      text: change.messageTemplate ?? stored.messageTemplate,
      templateId: templateChanged ? change.templateId : undefined,
      at: change.scheduledAt !== undefined ? change.scheduledAt : stored.scheduledAt,
    },
    now
  )
}
