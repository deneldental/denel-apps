/**
 * The rule for the time of a NEW booking (Task 8.8, P2-04): it may be at most five minutes in the past.
 *
 * Only the day was checked, so a booking for 9 AM, eight and a half hours ago, was accepted. The New
 * Appointment form seeds "now" when it opens and a receptionist takes a minute or two to fill it in, so
 * a strict "not before this moment" would refuse the form's own default; five minutes is the grace.
 *
 * One pure function, asked by the server (booking, moving a booking, converting a web booking) and by the
 * form, so the two always agree. It lives here and not in `backend/src/lib/validate-date.ts`, which two
 * route tests replace with a fixed list of exports.
 */

/** How far back a new booking may be. */
export const BOOKING_GRACE_MINUTES = 5

/** What the form and the server say when a booking is for a time that has gone. */
export const BOOKING_TIME_PAST_MESSAGE = 'That time has already passed. Choose a time from now on.'

/**
 * Has this booking's time gone? True when `date` is more than `graceMinutes` before `now`; an invalid
 * date is not "past" (the caller's other checks speak for it).
 */
export function isBookingTimePast(
  date: Date,
  now: Date = new Date(),
  graceMinutes: number = BOOKING_GRACE_MINUTES
): boolean {
  const at = date.getTime()
  if (Number.isNaN(at)) return false
  return at < now.getTime() - graceMinutes * 60_000
}
