/**
 * Who may do what to a visit, decided in ONE place (Task 8.22-C-2, P2-208).
 *
 * Appointment Details decided it inline: the past-day lock, the close-out view of YESTERDAY's visit (decision
 * D6: a non-administrator may only close it out), an administrator's reason for changing a past visit, and
 * the per-status actions of `actionsFor`. Reception's Activity list now offers "Mark completed" on a paid
 * visit still in the chair, and must offer it exactly where Appointment Details does, so both ask this and
 * neither keeps a copy of the rule.
 *
 * This module only decides what to OFFER. The server is the authority (`pastDayDecision` and the status
 * machine in `backend/src/lib/appointment-status.ts`) and refuses what it does not allow.
 */
import {
  type AppointmentActions,
  actionsFor,
  isYesterday,
  NO_ACTIONS,
} from '@/features/appointments/appointment-actions'

export interface AppointmentAccess {
  /** The visit is from a day before today (the browser's calendar day). */
  isPast: boolean
  /**
   * The viewer may not edit the visit: read-only for them, a past visit for a non-administrator, a
   * completed one for a non-administrator (it is history). Yesterday's close-out is the one thing left open
   * on a locked visit (`closeOutOnly`).
   */
  lockedForRole: boolean
  /** An administrator changing a past visit: the server wants a reason (3+ characters) with the change. */
  adminCanOverridePast: boolean
  /** A non-administrator looking at yesterday's visit: they may only close it out (no-show or completed). */
  closeOutOnly: boolean
  /**
   * What the visit offers THIS viewer: `actionsFor` once the lock is taken into account. A locked visit
   * offers nothing, except yesterday's close-out; so `actions.complete` is "Mark completed is on offer".
   */
  actions: AppointmentActions
}

/**
 * @param visit  the visit's status and date (a Date, or the ISO text the lists carry)
 * @param who    `isAdmin`: an administrator; `readOnly`: a viewer who may look and not change (a clinical-only role)
 * @param now    the moment "today" is counted from (the clock, unless a test says otherwise)
 */
export function appointmentAccess(
  visit: { status: string | null | undefined; date: Date | string },
  who: { isAdmin?: boolean; readOnly?: boolean },
  now: Date = new Date()
): AppointmentAccess {
  const isAdmin = who.isAdmin ?? false
  const readOnly = who.readOnly ?? false
  const appointmentDate = new Date(visit.date)

  // Past-appointment lock. Threshold: start-of-today. Administrators may override with a reason.
  const startOfToday = new Date(now)
  startOfToday.setHours(0, 0, 0, 0)
  const isPast = appointmentDate < startOfToday
  // A completed visit is history (it sits under Done and cannot be reopened): only an administrator edits it,
  // so a non-administrator gets the same read-only details at any date.
  const lockedForRole =
    readOnly || (isPast && !isAdmin) || (visit.status === 'completed' && !isAdmin)
  const adminCanOverridePast = isPast && isAdmin && !readOnly
  // Decision D6: a non-administrator may still close out YESTERDAY's visit (no-show, or completed if the
  // patient was here) and nothing else; older is read-only.
  const closeOutOnly = isPast && !isAdmin && !readOnly && isYesterday(appointmentDate, now)
  // A no-show waits for the visit to start (P2-45): the date goes in, so the button is not offered early.
  const actions =
    lockedForRole && !closeOutOnly
      ? { ...NO_ACTIONS }
      : actionsFor(visit.status, { closeOutOnly, startsAt: appointmentDate })

  return { isPast, lockedForRole, adminCanOverridePast, closeOutOnly, actions }
}
