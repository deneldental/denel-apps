/**
 * What every SMS template can say — walk problems P1-12 / P1-13.
 *
 * Each text the system sends is a template with `{placeholder}`s, and each sender fills a fixed
 * set of them: the welcome text knows the patient's ID, a reminder stage does not know a
 * confirmation link. This registry is that knowledge in one place. The backend reads a template's
 * shipped text from it (`defaultText`, what a sender uses when no template is stored); the portal
 * reads it to list a template's own placeholders and to catch one its sender cannot fill.
 *
 * Placeholder names match whatever their capitals — `{Patientname}`, the spelling the first texts
 * shipped with, fills the same as `{patientName}` — and a few older names are aliases (`{name}` in
 * the confirmation-link text, `{appointmentDate}` / `{appointmentTime}` in a reminder).
 *
 * A template with no key, or a key not listed here, has the free-form set: what reminder stages,
 * on-booking texts, patient reminders (`scheduled_reminders`) and birthday / recare reminders fill.
 * It includes who the text is for (`text-audience.ts`): a child's text goes to the guardian.
 * Bulk SMS fills only its own three (`BULK_SMS_PLACEHOLDERS`). A sender fills only plain `{word}`
 * names; any other brace group (`{first name}`, `{ firstName }`, and `{{firstName}}` — which would
 * reach the patient as `{Ama}`) is reported too, as typed (Bulk also fills `{{x}}` for its three).
 * `unfilledPlaceholders` is the check on a FINISHED text: `sendSMS` never sends one that has any.
 */

export interface SmsPlaceholder {
  /** The canonical spelling, written in a text as `{token}`. */
  token: string
  /** What the value is, in words. */
  label: string
  /** A sample value, for the preview (empty only for a detail that is empty for the sample patient). */
  example: string
  /** Older names the senders fill with the same value. */
  aliases?: readonly string[]
}

export interface SmsTemplateDefinition {
  label: string
  placeholders: readonly SmsPlaceholder[]
  /** The text a new system ships with; a sender falls back to it when none is stored. */
  defaultText: string
}

const patientName: SmsPlaceholder = {
  token: 'patientName',
  label: "The patient's full name",
  example: 'Ama Mensah',
}
const firstName: SmsPlaceholder = {
  token: 'firstName',
  label: "The patient's first name",
  example: 'Ama',
}
const clinicName: SmsPlaceholder = {
  token: 'clinicName',
  label: "The clinic's name (the Short name in Clinic Info)",
  example: 'Denel Dental',
}
const appointmentDate: SmsPlaceholder = {
  token: 'date',
  label:
    "The date of the appointment (patient reminder: the patient's next appointment; birthday message: the day it is sent)",
  example: 'Tue, 3 Nov',
}
const appointmentTime: SmsPlaceholder = {
  token: 'time',
  label:
    "The time of the appointment (patient reminder: the patient's next appointment; birthday message: the time it is sent)",
  example: '10:30 am',
}
// Who a patient text is for (Task 8.9, text-audience.ts). A child's text goes to the guardian's
// number, so it is addressed to the guardian and says whom it is about. The older `{patientName}` and
// `{firstName}` keep meaning the patient, so a text stored with them still fills.
const recipientName: SmsPlaceholder = {
  token: 'recipientName',
  label: "Who the text is addressed to: the patient, or a child's guardian",
  example: 'Ama Mensah',
}
const recipientFirstName: SmsPlaceholder = {
  token: 'recipientFirstName',
  label: 'The first name of whoever the text is addressed to',
  example: 'Ama',
}
const forPatient: SmsPlaceholder = {
  token: 'forPatient',
  label: "Whom the text is about, when it is sent to a child's guardian (empty for an adult)",
  // Empty for an adult, and the sample patient is one: a preview shows the text an adult receives,
  // word for word what it said before Task 8.9 (a child's reads ' for Kojo' in its place).
  example: '',
}
/** The three details every sender of a patient text fills with `...textAudience(patient)`. */
const audiencePlaceholders: readonly SmsPlaceholder[] = [
  recipientName,
  recipientFirstName,
  forPatient,
]
const amount: SmsPlaceholder = {
  token: 'amount',
  label: 'The amount paid, in GHS',
  example: '450.00',
}
const treatmentTypes: SmsPlaceholder = {
  token: 'treatmentTypes',
  label: 'What the payment was for',
  example: 'Scaling and Polishing',
}
/** The total of a payment plan, in GHS — the same detail in the fixed and the flexible plan text. */
const planTotal: SmsPlaceholder = {
  token: 'total',
  label: "The plan's total, in GHS",
  example: '2,000.00',
}
const labPlaceholders: readonly SmsPlaceholder[] = [
  firstName,
  { token: 'service', label: 'The lab work', example: 'zirconia crown' },
  {
    token: 'expectedDate',
    label: 'The date the lab work is expected back',
    example: '12 Nov 2026',
  },
  clinicName,
  ...audiencePlaceholders,
]
const latenessPlaceholders: readonly SmsPlaceholder[] = [
  { token: 'lateCount', label: 'How many times the staff member was late', example: '3' },
  { token: 'weekLabel', label: 'The first day of that week', example: '2026-11-02' },
]
const memoPlaceholders: readonly SmsPlaceholder[] = [
  { token: 'title', label: "The memo's title", example: 'Staff meeting on Friday' },
]
const taskPlaceholders: readonly SmsPlaceholder[] = [
  { token: 'title', label: "The task's title", example: 'Restock the gloves' },
  {
    token: 'due',
    label: 'The due date, in brackets (empty when the task has none)',
    example: ' (due 5 Nov)',
  },
]

/**
 * A template with no key, or with a key not listed below. Reminder stages, on-booking texts,
 * patient reminders (`scheduled_reminders`) and birthday / recare reminders fill all of these;
 * Bulk SMS does not (see `BULK_SMS_PLACEHOLDERS`).
 */
export const FREE_FORM_PLACEHOLDERS: readonly SmsPlaceholder[] = [
  firstName,
  patientName,
  clinicName,
  { ...appointmentDate, aliases: ['appointmentDate'] },
  { ...appointmentTime, aliases: ['appointmentTime'] },
  // Inseparable from the shipped reminder, which a reminder stage fills from this set alone.
  ...audiencePlaceholders,
]

/** What Bulk SMS fills, written `{x}` or `{{x}}`: no date or time — a batch has no appointment. */
export const BULK_SMS_PLACEHOLDERS: readonly SmsPlaceholder[] = [firstName, patientName, clinicName]

const REMINDER_TEXT =
  'Hello {recipientName}, this is a reminder of your dental appointment{forPatient} on {date} at {time}. Please call us if you need to reschedule.'

/**
 * Every keyed template, by its `reminder_templates.key`. The shipped texts are migrations 0169
 * (lab) and 0173 (the rest) with the placeholders spelled one way, and the lab texts signed with
 * the clinic's name instead of "Framada Dental" — migration 0236 rewrites the stored copies that
 * nobody edited. Task 8.9 rewords the patient-facing ones once more, to say who the text is for
 * (`{recipientName}`, `{recipientFirstName}`, `{forPatient}`, from `textAudience`): migration 0244
 * rewrites the stored copies that are still exactly the previous default. An adult's text reads
 * byte for byte as it did. Its keys are a type (`SmsTemplateKey`), so a mistyped key does not compile.
 */
export const SMS_TEMPLATE_REGISTRY = {
  'appointment:confirm_link': {
    label: 'Appointment — Confirmation link',
    placeholders: [
      { ...patientName, aliases: ['name'] },
      clinicName,
      appointmentDate,
      appointmentTime,
      { token: 'doctor', label: "The doctor's name", example: 'Dr Kofi Asante' },
      {
        token: 'url',
        label: 'The link the patient opens to confirm or cancel',
        example: 'https://portal.deneldental.com/c/3f2a9c',
      },
      ...audiencePlaceholders,
    ],
    defaultText:
      'Hi {recipientName}, reminder: appointment{forPatient} at {clinicName} on {date} at {time} with {doctor}. Confirm or cancel: {url}',
  },
  'appointment:scheduled': {
    label: 'Appointment — Scheduled/Updated',
    placeholders: [patientName, appointmentDate, appointmentTime, ...audiencePlaceholders],
    defaultText:
      'Dear {recipientName}, your appointment{forPatient} has been scheduled for {date} at {time}. Please arrive 30 minutes before time',
  },
  'appointment:reminder': {
    label: 'Appointment — Reminder',
    placeholders: FREE_FORM_PLACEHOLDERS,
    defaultText: REMINDER_TEXT,
  },
  // Written by the CRM automation before Task 4.4 (no migration ships it); stores may still hold it.
  'crm:appointment_reminder': {
    label: 'CRM automation — appointment reminder',
    placeholders: FREE_FORM_PLACEHOLDERS,
    defaultText: REMINDER_TEXT,
  },
  'patient:welcome': {
    label: 'Patient — Welcome',
    placeholders: [
      patientName,
      { token: 'patientId', label: "The patient's ID", example: 'FD-2610-A7K3' },
      clinicName,
      ...audiencePlaceholders,
    ],
    defaultText:
      'Welcome to {clinicName}, {recipientName}! Your Patient ID{forPatient} is {patientId}. We look forward to providing you with excellent dental care. Thank you!',
  },
  'payment:confirmation': {
    label: 'Payment — Confirmation',
    placeholders: [patientName, amount, treatmentTypes, ...audiencePlaceholders],
    defaultText:
      'Dear {recipientName}, thank you for your payment of GHS {amount} for {treatmentTypes}{forPatient}. Thank you!',
  },
  'payment:with_balance': {
    label: 'Payment — With balance',
    placeholders: [
      patientName,
      amount,
      treatmentTypes,
      { token: 'balance', label: 'What the patient still owes, in GHS', example: '1,200.00' },
      ...audiencePlaceholders,
    ],
    defaultText:
      'Dear {recipientName}, thank you for your payment of GHS {amount} for {treatmentTypes}{forPatient}. Your current balance is GHS {balance}. Thank you!',
  },
  'payment_plan:created': {
    label: 'Payment Plan — Created',
    placeholders: [
      patientName,
      clinicName,
      planTotal,
      { token: 'installments', label: 'The number of instalments, or "flexible"', example: '5' },
      { token: 'perInstallment', label: 'The amount of one instalment, in GHS', example: '400.00' },
      treatmentTypes,
      ...audiencePlaceholders,
    ],
    defaultText:
      'Dear {recipientName}, a payment plan of GHS {total} has been set up for your treatment{forPatient} ({treatmentTypes}). Payable in {installments} installments of GHS {perInstallment}. Thank you for choosing {clinicName}.',
  },
  // Batch B2, 3-11. A flexible plan has no instalment, so it gets a text that promises none: the
  // fixed plan's "Payable in flexible installments of GHS {whole total}" told the patient that each
  // instalment was the whole plan. Seeded by migration 0239; a sender uses this default when no row
  // exists.
  'payment:plan_flexible': {
    label: 'Payment Plan — Created (flexible)',
    placeholders: [patientName, clinicName, planTotal, treatmentTypes, ...audiencePlaceholders],
    defaultText:
      'Dear {recipientName}, a payment plan of GHS {total} has been set up for your treatment{forPatient} ({treatmentTypes}). You can pay in amounts that suit you until the full amount is cleared.',
  },
  'lab_status:sent': {
    label: 'Lab — Dispatched',
    placeholders: labPlaceholders,
    defaultText:
      'Hi {recipientFirstName}, your {service}{forPatient} has been sent to our dental lab. We will keep you updated as it progresses. - {clinicName}',
  },
  'lab_status:in_progress': {
    label: 'Lab — In Progress',
    placeholders: labPlaceholders,
    defaultText:
      'Hi {recipientFirstName}, your {service}{forPatient} is now being made at the lab. - {clinicName}',
  },
  'lab_status:received': {
    label: 'Lab — Shipped',
    placeholders: labPlaceholders,
    defaultText:
      'Hi {recipientFirstName}, your {service}{forPatient} is on its way back to the clinic. - {clinicName}',
  },
  'lab_status:ready_for_insertion': {
    label: 'Lab — Ready',
    placeholders: labPlaceholders,
    defaultText:
      'Hi {recipientFirstName}, your {service}{forPatient} is ready. Please contact us to book your fitting appointment. - {clinicName}',
  },
  'lab_status:delayed': {
    label: 'Lab — Delayed',
    placeholders: labPlaceholders,
    defaultText:
      'Hi {recipientFirstName}, there is a short delay on your {service}{forPatient}. New expected date: {expectedDate}. Apologies for the inconvenience. - {clinicName}',
  },
  'lab_status:cancelled': {
    label: 'Lab — Cancelled',
    placeholders: labPlaceholders,
    defaultText:
      'Hi {recipientFirstName}, your {service}{forPatient} lab order has been cancelled. Please contact us if you have any questions. - {clinicName}',
  },
  'lateness:query_1': {
    label: 'Lateness — 1st warning (staff)',
    placeholders: latenessPlaceholders,
    defaultText:
      'Lateness warning (1st): you were late {lateCount} times the week of {weekLabel}. This is your first warning — please improve your punctuality.',
  },
  'lateness:query_2': {
    label: 'Lateness — 2nd query (staff)',
    placeholders: latenessPlaceholders,
    defaultText:
      'Lateness query (2nd): you were late {lateCount} times the week of {weekLabel}. A written warning will be issued by HR. Continued lateness leads to a meeting with management.',
  },
  'lateness:query_final': {
    label: 'Lateness — Final query (staff)',
    placeholders: latenessPlaceholders,
    defaultText:
      'Lateness query (final): you were late {lateCount} times the week of {weekLabel}. You are required to attend a meeting with management.',
  },
  'memo:new': {
    label: 'Memo — New (staff)',
    placeholders: memoPlaceholders,
    defaultText: 'New memo: {title}. Open the app to read.',
  },
  'memo:reminder': {
    label: 'Memo — Reminder (staff)',
    placeholders: memoPlaceholders,
    defaultText: 'Reminder: {title}. Open the app to read.',
  },
  'task:new': {
    label: 'Task — Assigned (staff)',
    placeholders: taskPlaceholders,
    defaultText: 'New task: {title}{due}. Open the app to view.',
  },
  'task:reminder': {
    label: 'Task — Reminder (staff)',
    placeholders: taskPlaceholders,
    defaultText: 'Reminder: {title}{due}. Open the app to view.',
  },
  'compliance:renewal': {
    label: 'Compliance — Renewal reminder',
    placeholders: [
      { token: 'documentName', label: "The document's name", example: 'Fire safety certificate' },
      { token: 'expiry', label: 'The date it expires', example: '31 Dec 2026' },
      { token: 'daysLabel', label: 'How long is left', example: '45 days' },
    ],
    defaultText:
      'Renewal reminder: "{documentName}" expires {expiry} ({daysLabel}). Please arrange renewal.',
  },
} as const satisfies Readonly<Record<string, SmsTemplateDefinition>>

/** A key of a template the system sends itself. */
export type SmsTemplateKey = keyof typeof SMS_TEMPLATE_REGISTRY

/** `{word}` — the one placeholder form the senders fill. */
const PLACEHOLDER = /\{(\w+)\}/g

/**
 * A placeholder-shaped token in a FINISHED text: `{x}`, `{{x}}` or `{ x }` (one or two braces
 * each side, spaces allowed around a word). Nothing a sender fills looks like this once it is
 * filled, so a text that still holds one has a placeholder nobody filled.
 */
const UNFILLED = /\{\{?\s*\w+\s*\}?\}/g

/** The registry's own keys (an inherited name such as `constructor` is not a template). */
const REGISTRY_KEYS: ReadonlySet<string> = new Set(Object.keys(SMS_TEMPLATE_REGISTRY))

/** The placeholders a template's sender fills. An unknown or missing key: the free-form set. */
export function placeholdersFor(key: string | null | undefined): readonly SmsPlaceholder[] {
  return key && REGISTRY_KEYS.has(key)
    ? SMS_TEMPLATE_REGISTRY[key as SmsTemplateKey].placeholders
    : FREE_FORM_PLACEHOLDERS
}

const OPEN = 123 // {
const CLOSE = 125 // }

/**
 * Each brace group of `text`, once, in the order they first appear — what sits between the
 * OUTERMOST braces of a run, as typed. A group is a run of `{`, something that holds no brace, and
 * a run of `}`. `{x}` is the plain `x` (and so is `{{x}}` when `doubleIsPlain`, the Bulk
 * spelling); `{{x}}`, `{{{x}}}` and braces that do not pair up (`{{x}`) are ONE group each,
 * reported as typed — `{x}`, `{{x}}`, `{x` — because no sender fills them: it fills only
 * `{word}`, so `{{firstName}}` would reach the patient as `{Ama}`. A group with only spaces in it
 * is not one. One pass over the text, so a hostile text (50 000 braces) costs no more than a long one.
 */
function braceGroups(text: string, doubleIsPlain: boolean): string[] {
  const found = new Set<string>()
  const end = text.length
  let i = 0
  while (i < end) {
    if (text.charCodeAt(i) !== OPEN) {
      i++
      continue
    }
    const start = i
    while (i < end && text.charCodeAt(i) === OPEN) i++
    const opening = i - start
    const innerStart = i
    while (i < end && text.charCodeAt(i) !== OPEN && text.charCodeAt(i) !== CLOSE) i++
    // No closing brace after the words, or no words at all: not a group. `i` rests on the next
    // brace (which may open the next group) or the end of the text.
    if (i === innerStart || i >= end || text.charCodeAt(i) !== CLOSE) continue
    const innerEnd = i
    while (i < end && text.charCodeAt(i) === CLOSE) i++
    const closing = i - innerEnd
    const inner = text.slice(innerStart, innerEnd)
    if (inner.trim() === '') continue
    const plain = opening === closing && (opening === 1 || (doubleIsPlain && opening === 2))
    found.add(plain ? inner : text.slice(start + 1, i - 1))
  }
  return [...found]
}

/**
 * Each `{placeholder}` a text uses, once, spelled as typed, in the order they appear — including a
 * brace group that is not a plain name (`{first name}`, `{ firstName }`), and a double-brace one
 * (`{{firstName}}`, reported as `{firstName}`: `bracedList` writes it back as typed), which no
 * sender fills. A group of only spaces is not one. Linear in the text's length.
 */
export function placeholdersIn(text: string): string[] {
  return braceGroups(text, false)
}

/**
 * The placeholders still in a FINISHED text — after the sender filled everything it could — once
 * each, in order, written like `placeholdersIn` (`url`, `{x}` for `{{x}}`). A text that has any must
 * not be sent: the patient would read `{doctor}` or `{url}` for the doctor's name and the link.
 * Only the shapes `UNFILLED` describes; a brace group that is not word-shaped (`{first name}`) is for
 * the write-time checks, which use `placeholdersIn`.
 */
export function unfilledPlaceholders(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(UNFILLED)) found.add(match[0].slice(1, -1))
  return [...found]
}

/** Lower-cased name (token or alias) → its placeholder. */
function byName(key: string | null | undefined): Map<string, SmsPlaceholder> {
  const names = new Map<string, SmsPlaceholder>()
  for (const p of placeholdersFor(key)) {
    for (const name of [p.token, ...(p.aliases ?? [])]) names.set(name.toLowerCase(), p)
  }
  return names
}

/** The placeholders in `text` that the template's sender cannot fill, as typed. */
export function unsupportedPlaceholders(key: string | null | undefined, text: string): string[] {
  return unsupportedBy(byName(key), text)
}

/** The placeholders in `text` that are not among `names` (lower-cased), as typed. */
function unsupportedBy(
  names: ReadonlyMap<string, SmsPlaceholder>,
  text: string,
  doubleIsPlain = false
): string[] {
  return braceGroups(text, doubleIsPlain).filter((name) => !names.has(name.toLowerCase()))
}

const BULK_NAMES: ReadonlyMap<string, SmsPlaceholder> = new Map(
  BULK_SMS_PLACEHOLDERS.map((p) => [p.token.toLowerCase(), p])
)

/**
 * The placeholders in a Bulk SMS text that Bulk cannot fill, as typed: anything but its three,
 * whichever of the two spellings Bulk fills (`{firstName}` or `{{firstName}}`). Three braces, uneven
 * braces and spaces inside the braces are not filled, so they are reported as typed.
 */
export function unsupportedForBulk(text: string): string[] {
  return unsupportedBy(BULK_NAMES, text, true)
}

/**
 * `text` with each placeholder its sender fills shown as a value — the screen's own (`values`, by
 * canonical token: the clinic's Short name, the chosen patient) or else the sample — and the
 * others as typed. One pass, like the senders.
 */
export function previewSms(
  key: string | null | undefined,
  text: string,
  values: Readonly<Partial<Record<string, string>>> = {}
): string {
  const names = byName(key)
  return text.replace(PLACEHOLDER, (match, name: string) => {
    const p = names.get(name.toLowerCase())
    return p ? (values[p.token] ?? p.example) : match
  })
}

/** `{{firstName}}` or `{firstName}` (and patientName, clinicName), whatever their capitals. */
const BULK_PLACEHOLDER =
  /\{\{(firstName|patientName|clinicName)\}\}|\{(firstName|patientName|clinicName)\}/gi

/**
 * A Bulk SMS text with its three placeholders filled, written `{x}` or `{{x}}`, whatever their
 * capitals, in one pass (a value that looks like a placeholder is not filled again; `$` is
 * literal); anything else stays as typed. The same rule as the server's `sendSMS` (backend
 * lib/sms.ts): the Bulk preview and the Holidays page use it so they show what is sent.
 */
export function fillBulkSms(
  text: string,
  values: { firstName: string; patientName: string; clinicName: string }
): string {
  return text.replace(BULK_PLACEHOLDER, (_m, double?: string, single?: string) => {
    const name = (double ?? single ?? '').toLowerCase()
    if (name === 'clinicname') return values.clinicName
    if (name === 'patientname') return values.patientName
    return values.firstName
  })
}

/** True when a reminder stage, which fills only the free-form set, can fill every placeholder. */
export function isReminderStageSafe(text: string): boolean {
  return unsupportedPlaceholders(null, text).length === 0
}

/** The details that name an appointment, lower-cased: the date and the time, and their older names. */
const APPOINTMENT_DETAILS: ReadonlySet<string> = new Set([
  'date',
  'time',
  'appointmentdate',
  'appointmenttime',
])

/**
 * True when `text` uses the date or the time of an appointment (`{date}`, `{time}`, or their older
 * names `{appointmentDate}`, `{appointmentTime}`, whatever the capitals). A patient reminder that
 * does is filled with the patient's NEXT appointment when it is sent, so the scheduler reads the
 * appointments only for such a text, and the form that schedules one asks for the visit first.
 */
export function textUsesAppointment(text: string): boolean {
  return placeholdersIn(text).some((name) => APPOINTMENT_DETAILS.has(name.toLowerCase()))
}

/**
 * Placeholder names, as typed, written for a sentence: `['doctor', 'url']` → "{doctor} and {url}".
 * Used wherever a screen or the API says which placeholders a message cannot fill.
 */
export function bracedList(names: readonly string[]): string {
  const braced = names.map((name) => `{${name}}`)
  if (braced.length < 2) return braced.join('')
  return `${braced.slice(0, -1).join(', ')} and ${braced[braced.length - 1]}`
}
