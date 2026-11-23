/**
 * Which of a day's visits are "booked" and which have "arrived" (Task 8.10, P2-01).
 *
 * The Overview counted "checked in" as `completed` only and "booked" as `scheduled + completed` only, so
 * a patient who was checked in, in the chair or confirmed was in neither number, and a rescheduled visit
 * (still going to happen) vanished. One definition, asked by the server's Overview routes
 * (`appointmentDayFigures`, `backend/src/lib/appointment-day-figures.ts`) and by the daily report's head
 * count, so the two can never disagree about the same day:
 *
 *   booked  = every visit except a cancelled one and a no-show;
 *   arrived = checked in, in the chair, or completed.
 *
 * `no-show` with a hyphen is the spelling older rows were written with; `booked` and `unconfirmed` are
 * the two legacy pre-arrival statuses. All of them are live visits.
 */

/** The visits that are not going to happen, and did not: left out of "booked". */
export const NOT_BOOKED_APPOINTMENT_STATUSES: ReadonlySet<string> = new Set([
  'cancelled',
  'no_show',
  'no-show',
])

/** The patient is here, or has been: checked in, in the chair, or done. */
export const ARRIVED_APPOINTMENT_STATUSES: ReadonlySet<string> = new Set([
  'checked_in',
  'in_chair',
  'completed',
])

/** Does a visit in this status count as booked? */
export function isBookedAppointmentStatus(status: string): boolean {
  return !NOT_BOOKED_APPOINTMENT_STATUSES.has(status)
}

/** Does a visit in this status count as arrived? */
export function isArrivedAppointmentStatus(status: string): boolean {
  return ARRIVED_APPOINTMENT_STATUSES.has(status)
}
