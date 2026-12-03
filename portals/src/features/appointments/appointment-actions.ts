/**
 * Which actions a visit offers, decided in one place (F09, decision D6).
 *
 * The detail dialog and the Today column each used to decide this for themselves
 * and disagreed: Check In was offered for a patient already checked in or in the
 * chair, which reopened the payment sheet and allowed a second payment. These
 * rules mirror the server's status machine (backend/src/lib/appointment-status.ts),
 * which is the authority: this module only decides what to OFFER, so staff are not
 * shown buttons the server will refuse.
 */

/**
 * What an administrator is told when they change a visit from a previous day without saying why: the server
 * refuses it (`OVERRIDE_REASON_REQUIRED`, 3 characters or more) and keeps the reason in the audit trail. Every
 * screen that sends such a change checks first and says this.
 */
export const PAST_VISIT_REASON_MESSAGE =
  'Enter a reason for changing a past appointment first (3+ characters).'

/**
 * What an administrator reads in the cancel question and in the Reschedule dialog when the visit is from a
 * previous day and the required reason is not typed yet (review M-5, re-review M-ii): both windows have their
 * own optional note, but the REQUIRED reason is typed in the box on Appointment Details, which sits behind them
 * and cannot be reached while either is open. The box is named by its own label, as the person finds it there.
 * Once the reason is typed (`isPastVisitReason`) the windows say nothing: it would tell someone to type what
 * they have already typed.
 */
export const PAST_VISIT_REASON_HINT =
  'A reason is required to change a past visit. Close this window and type it in the "Reason for changing this past appointment" box on Appointment Details.'

/** Is what was typed enough to change a visit from a previous day? */
export function isPastVisitReason(reason: string | undefined): boolean {
  return (reason ?? '').trim().length >= 3
}

/** The patient has not arrived yet. Includes the two legacy statuses older data carries. */
const PRE_ARRIVAL_STATUSES: ReadonlySet<string> = new Set([
  'scheduled',
  'confirmed',
  'rescheduled',
  'booked',
  'unconfirmed',
])

/** A visit with no status yet is treated as scheduled, as the calendar already does. */
function normalise(status: string | null | undefined): string {
  return status ?? 'scheduled'
}

export function canCheckIn(status: string | null | undefined): boolean {
  return PRE_ARRIVAL_STATUSES.has(normalise(status))
}

/**
 * May Edit's Status list offer "Confirmed" (a patient who confirmed by phone, Task 8.22-G, P2-241)? Only
 * for a visit the patient has not reached yet: the status machine (backend/src/lib/appointment-status.ts)
 * allows scheduled, rescheduled, booked and unconfirmed -> confirmed, keeps confirmed as it is, and
 * refuses it from checked in, in the chair, completed, cancelled and no-show. The same "not arrived yet"
 * set as `canCheckIn`; the server is the authority, this only decides what to OFFER.
 */
export function canRecordConfirmation(status: string | null | undefined): boolean {
  return PRE_ARRIVAL_STATUSES.has(normalise(status))
}

export interface AppointmentActions {
  checkIn: boolean
  reschedule: boolean
  sendReminder: boolean
  noShow: boolean
  cancel: boolean
  seat: boolean
  complete: boolean
}

export const NO_ACTIONS: AppointmentActions = {
  checkIn: false,
  reschedule: false,
  sendReminder: false,
  noShow: false,
  cancel: false,
  seat: false,
  complete: false,
}

/**
 * Has the visit started? `startsAt` is the visit's date. None given, or one that cannot be read, counts as
 * started: this module only decides what to OFFER, and the server (`noShowTooEarly`) is the authority.
 */
function hasStarted(startsAt: Date | string | undefined, now: Date = new Date()): boolean {
  if (startsAt === undefined) return true
  const at = new Date(startsAt).getTime()
  return Number.isNaN(at) || at <= now.getTime()
}

/**
 * The actions a visit in `status` offers.
 *
 * `closeOutOnly` is the non-admin view of YESTERDAY's visit (decision D6): the only
 * thing they may do is close it out, as no-show if the patient never arrived or as
 * completed if they did. Everything else on a past visit is the admin's.
 *
 * `startsAt` is the visit's date: a visit that has not started offers no no-show (P2-45, the server
 * answers 409 APPOINTMENT_NOT_STARTED). It is hidden, not disabled, like the other actions that do not
 * apply. With no `startsAt` the visit is treated as started.
 */
export function actionsFor(
  status: string | null | undefined,
  options: { closeOutOnly?: boolean; startsAt?: Date | string } = {}
): AppointmentActions {
  const s = normalise(status)
  const preArrival = PRE_ARRIVAL_STATUSES.has(s)

  if (options.closeOutOnly) {
    if (preArrival) return { ...NO_ACTIONS, noShow: true }
    if (s === 'checked_in' || s === 'in_chair') return { ...NO_ACTIONS, complete: true }
    return NO_ACTIONS
  }

  if (preArrival) {
    return {
      ...NO_ACTIONS,
      checkIn: true,
      reschedule: true,
      sendReminder: true,
      noShow: hasStarted(options.startsAt),
      cancel: true,
    }
  }
  if (s === 'checked_in') return { ...NO_ACTIONS, seat: true, cancel: true }
  if (s === 'in_chair') return { ...NO_ACTIONS, complete: true }
  return NO_ACTIONS
}

/** Was `date` on the calendar day before `now`'s? (The server uses the clinic's day; the two agree for a clinic in the browser's zone.) */
export function isYesterday(date: Date, now: Date = new Date()): boolean {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfYesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime()
  const t = date.getTime()
  return t >= startOfYesterday && t < startOfToday
}
