/**
 * The two numbers every Overview shows about a window of visits: how many are booked and how many have
 * arrived (Task 8.10, P2-01).
 *
 * The three Overview routes used to count "checked in" as `completed` only and "booked" as
 * `scheduled + completed` only, so a patient who was checked in, in the chair or confirmed was in
 * neither number and a rescheduled visit vanished. That was invisible while only the administrator saw
 * the figures; the receptionist's Overview shows them now. One helper decides it:
 *
 *   booked  = every visit except cancelled and no-show (`rescheduled` is a live visit,
 *             `appointment-status.ts`);
 *   arrived = checked in, in the chair, or completed.
 *
 * The statuses live in `@denel/utils` (`appointment-day-statuses.ts`), because the daily report's head
 * count in the portal asks the same question. The administrator's `/stats`, the receptionist's
 * `/receptionist/stats` and the doctor's `/doctor/stats` (over his own visits, Task 8.15) all use it.
 */
import { isArrivedAppointmentStatus, isBookedAppointmentStatus } from '@denel/utils'

/** One row of `SELECT status, count(*) … GROUP BY status`. */
export interface AppointmentStatusCount {
  status: string
  count: number
}

export interface AppointmentDayFigures {
  /** Visits that are going to happen or have: every status but cancelled and no-show. */
  booked: number
  /** Visits whose patient is here or has been: checked in, in the chair, completed. */
  arrived: number
}

export function appointmentDayFigures(rows: AppointmentStatusCount[]): AppointmentDayFigures {
  let booked = 0
  let arrived = 0
  for (const row of rows) {
    if (isBookedAppointmentStatus(row.status)) booked += row.count
    if (isArrivedAppointmentStatus(row.status)) arrived += row.count
  }
  return { booked, arrived }
}
