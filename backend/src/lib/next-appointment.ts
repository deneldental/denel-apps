/**
 * A patient's next appointment (Task 8.9, P2-37).
 *
 * A reminder queued for a patient is written days before it is sent, with `{date}` and `{time}` in its
 * text. They used to be filled with the moment the reminder was SENT ("see you Tue, 10 Nov at 7:00 pm"
 * for a visit that was never booked). They are the patient's next appointment, looked up when the
 * reminder is sent: the earliest visit after `now` that the patient has not yet arrived for
 * (`PRE_ARRIVAL_APPOINTMENT_STATUSES`: a cancelled, completed, no-show or checked-in visit is not
 * "upcoming"). No new column: the appointments already say it.
 */
import { and, asc, eq, gt, inArray } from 'drizzle-orm'
import type { DB } from '../db'
import { appointments } from '../db/schema'
import { PRE_ARRIVAL_APPOINTMENT_STATUSES } from './appointment-status'

/** The date of the patient's next pre-arrival appointment after `now`, or `null` when there is none. */
export async function nextAppointmentOf(
  db: Pick<DB, 'select'>,
  patientId: string,
  now: Date
): Promise<Date | null> {
  const [next] = await db
    .select({ date: appointments.date })
    .from(appointments)
    .where(
      and(
        eq(appointments.patientId, patientId),
        gt(appointments.date, now),
        inArray(appointments.status, [...PRE_ARRIVAL_APPOINTMENT_STATUSES])
      )
    )
    .orderBy(asc(appointments.date))
    .limit(1)
  return next?.date ?? null
}
