// What a REAL move of a visit is, and what a move re-arms (Task 8.18, P2-97 and P2-128).
//
// A visit's reminder stages (the 24-hour and 2-hour texts; `appointment_type_reminder_sends` is their
// "already sent" ledger, one row per visit and stage) and the patient's answer on the reminder link
// (`confirmationResponse`) belong to ONE time. When `PATCH /api/appointments/:id` really moves a visit,
// the ledger is emptied so the stages run for the new time, and the old Yes or No is cleared so the
// Overview lists the visit as unconfirmed again. A stage does not fire at the moment of the move: the
// stage sender (`lib/scheduler.ts`) only takes a visit inside its 15-minute window, so a visit moved to a
// time less than a stage's hours away is never inside that window again. That is deliberate.

import { eq } from 'drizzle-orm'
import type { DB } from '../db'
import { appointmentTypeReminderSends } from '../db/schema'
import { isPreArrivalStatus } from './appointment-status'

/** A date to the minute: two instants within one minute are the same time. */
export const toTheMinute = (d: Date): number => Math.floor(d.getTime() / 60_000)

/**
 * Does this save really MOVE the visit? The request carries a date that differs from the stored one to the
 * minute, and the visit's resulting status is still pre-arrival (a patient who has arrived is not being
 * booked). The edit form re-sends `date` on every save with its seconds dropped, and a walk-in's stored
 * date has seconds, so a re-sent date is no move. The one rule for the past-time check and for everything a
 * move re-arms.
 */
export function isVisitMove(
  storedDate: Date | string,
  nextDate: Date | null | undefined,
  resultingStatus: string
): boolean {
  if (!(nextDate instanceof Date) || Number.isNaN(nextDate.getTime())) return false
  return (
    toTheMinute(nextDate) !== toTheMinute(new Date(storedDate)) &&
    isPreArrivalStatus(resultingStatus)
  )
}

/**
 * Empty the visit's reminder-stage ledger so its stages run for the new time. Takes the transaction that
 * moves the visit: the caller deletes only after a write that matched a row, and a rolled-back or
 * zero-row write leaves the ledger alone. Returns how many rows were deleted.
 */
export async function rearmReminderStages(tx: DB, appointmentId: string): Promise<number> {
  const removed = await tx
    .delete(appointmentTypeReminderSends)
    .where(eq(appointmentTypeReminderSends.appointmentId, appointmentId))
    .returning({ id: appointmentTypeReminderSends.id })
  return removed.length
}
