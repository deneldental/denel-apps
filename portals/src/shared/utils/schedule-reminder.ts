/**
 * What both "Schedule a Reminder" screens say about the time and about a refused save (UX-27).
 *
 * A reminder set for a time that has already gone is never sent, and the server's reason for
 * refusing one used to be replaced by "Failed to schedule reminder". The patient chart's dialog
 * refused a past time; these are the same words for the two screens that did not.
 */

/** Said under the Send At box when the time chosen has already gone. */
export const PAST_TIME_MESSAGE =
  'Choose a time in the future. A reminder cannot be sent in the past.'

/**
 * Has this time gone? `local` is what a `datetime-local` box holds ("2026-11-02T08:00"), read in the
 * browser's own time like the box itself. An empty or half-typed box is not "in the past": the
 * screen's other checks speak for it.
 */
export function isInThePast(local: string, now: Date = new Date()): boolean {
  const at = new Date(local)
  if (!local || Number.isNaN(at.getTime())) return false
  return at.getTime() <= now.getTime()
}

/** The toast for a save the server refused: its own reason when it gave one. */
export function scheduleFailureMessage(error: string | null | undefined): string {
  const reason = error?.trim()
  return reason
    ? `Could not schedule the reminder: ${reason}`
    : 'Could not schedule the reminder. Check your connection and try again.'
}

// ── The next appointment a patient reminder will name (Task 8.9, P2-37) ─────────────────────────────
// (Which visit that is — `nextPreArrivalAppointment` — lives in features/appointments/next-appointment.ts,
// with the pre-arrival rule it reads: shared code does not import from features.)

/** A whole `datetime-local` value: "2026-11-02T08:00", with seconds when the box has them. */
const WHOLE_LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/

/**
 * The moment the patient's next appointment is looked up from (fix round 1). A patient reminder's `{date}`
 * and `{time}` are the first visit after the moment it is SENT, so the form looks from the Send At chosen
 * — while the box holds a whole time later than `now` — and from now otherwise: an empty or half-typed box,
 * or a time that has gone (never earlier than now). `null` means "from now". `local` is what the box holds,
 * read in the browser's own time like the box itself.
 */
export function appointmentLookupFrom(local: string, now: Date = new Date()): Date | null {
  if (!WHOLE_LOCAL_TIME.test(local)) return null
  const at = new Date(local)
  return Number.isNaN(at.getTime()) || at.getTime() <= now.getTime() ? null : at
}

/**
 * Why a reminder that names a date or a time cannot be scheduled for a patient with no upcoming visit.
 * The same sentence the server answers with (`POST /api/scheduled-reminders`).
 */
export function noUpcomingAppointmentMessage(patientName: string): string {
  return `${patientName} has no upcoming appointment, so a reminder that mentions one cannot be scheduled. Book the visit first, or choose another text.`
}

/** Said when the patient's visits could not be looked up: the save is not blocked, the server checks. */
export const NEXT_APPOINTMENT_UNREAD_NOTE =
  "The patient's next appointment could not be looked up. It is checked when you schedule the reminder."

/** Under the Send At box: when a reminder really goes out (the scheduler runs every 15 minutes). */
export const SEND_AT_HINT =
  'Reminders go out at the first quarter-hour (:00, :15, :30, :45) at or after this time, so up to 15 minutes late, never early.'

/** Said in place of the template list when no text a reminder can fill is set up. */
export const NO_REMINDER_TEXTS_MESSAGE =
  'No reminder texts are set up yet. An administrator adds them under CRM > SMS Templates.'
