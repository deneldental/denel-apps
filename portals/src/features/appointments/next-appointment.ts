import { canCheckIn } from './appointment-actions'

/**
 * A patient reminder's `{date}` and `{time}` are the patient's NEXT appointment, looked up when the
 * reminder is sent (Task 8.9, P2-37). The first visit after `now` the patient has not yet arrived for: a
 * cancelled, missed, completed, checked-in or in-chair visit is not "upcoming". The pre-arrival rule is the
 * one the Today column uses (`canCheckIn`, which reads a visit with no status as scheduled); the server's
 * own check (`nextAppointmentOf`, backend lib/next-appointment.ts) is the authority. The list is not
 * assumed to be in order.
 *
 * It lives with the appointment rules it reads, not in `shared/`, which does not import from features.
 */
export function nextPreArrivalAppointment(
  appointments: ReadonlyArray<{ date: Date | string; status?: string | null }> | null | undefined,
  now: Date = new Date()
): Date | null {
  let next: Date | null = null
  for (const appointment of appointments ?? []) {
    if (!canCheckIn(appointment.status)) continue
    const at = new Date(appointment.date)
    if (Number.isNaN(at.getTime()) || at.getTime() <= now.getTime()) continue
    if (!next || at.getTime() < next.getTime()) next = at
  }
  return next
}
