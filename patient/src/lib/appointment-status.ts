/**
 * Which of a patient's visits the app calls "upcoming" (final-fix V-14).
 *
 * The list is the one the server calls PRE-ARRIVAL, `PRE_ARRIVAL_APPOINTMENT_STATUSES` in
 * backend/src/lib/appointment-status.ts: a visit the patient has not arrived for. `confirmed` is what a
 * visit becomes once the patient answers Yes on the reminder link and `rescheduled` is what the clinic
 * gives a visit it moved, so both are still ahead of the patient; `booked` and `unconfirmed` are two older
 * statuses the server still reads. Home used to pick the next appointment with `status === 'scheduled'`
 * and the Appointments page offered Reschedule / Cancel for `scheduled` and `confirmed` only, so after a
 * Yes Home showed no next appointment and a moved visit was never upcoming.
 *
 * The patient app cannot import the backend, so the list is written once, here, and
 * tests/unit/appointment-status.test.ts reads the server's file and fails if the two differ.
 */

export const UPCOMING_APPOINTMENT_STATUSES: readonly string[] = [
  'scheduled',
  'confirmed',
  'rescheduled',
  'booked',
  'unconfirmed',
]

/** Is a visit in this status one the patient has not arrived for? */
export function isUpcomingStatus(status: string): boolean {
  return UPCOMING_APPOINTMENT_STATUSES.includes(status)
}

interface HasWhen {
  date: string | Date
  status: string
}

/**
 * Is this visit still ahead: its start has not passed (a visit at this very moment still is) and its
 * status is an upcoming one. A date that is not a date never is.
 */
export function isUpcomingAppointment(appointment: HasWhen, now: number = Date.now()): boolean {
  const start = new Date(appointment.date).getTime()
  return !Number.isNaN(start) && start >= now && isUpcomingStatus(appointment.status)
}

/** The soonest upcoming visit of a list (the list is not reordered), or undefined when there is none. */
export function nextUpcomingAppointment<T extends HasWhen>(
  appointments: readonly T[],
  now: number = Date.now()
): T | undefined {
  let next: T | undefined
  for (const appointment of appointments) {
    if (!isUpcomingAppointment(appointment, now)) continue
    if (!next || new Date(appointment.date).getTime() < new Date(next.date).getTime()) {
      next = appointment
    }
  }
  return next
}
