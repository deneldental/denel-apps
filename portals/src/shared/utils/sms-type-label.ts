/**
 * What a person reads for the `sms_messages.type` of a text: the SMS history table and the CRM analytics'
 * "SMS mix by type" chart showed the stored word as it is ("payment_plan", "payment_reminder"). One map for
 * both, so a type the backend adds is named once. A type this map does not know is shown as a plain
 * sentence (underscores turned into spaces), never the raw slug.
 */
// A Map, not an object: `constructor` and `toString` are properties of every object, and not types.
const SMS_TYPE_LABEL = new Map([
  ['bulk', 'Bulk'],
  ['birthday', 'Birthday'],
  ['followup', 'Follow-up'],
  ['appointment', 'Appointment'],
  ['task', 'Task'],
  ['attendance', 'Attendance'],
  ['memo', 'Memo'],
  ['payment_plan', 'Payment plan'],
  ['payment_reminder', 'Payment reminder'],
  ['test', 'Test'],
])

export function smsTypeLabel(type: string | null | undefined): string {
  const word = type?.trim()
  if (!word) return '-'
  const known = SMS_TYPE_LABEL.get(word.toLowerCase())
  if (known) return known
  const spaced = word.replace(/_+/g, ' ').trim()
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}
