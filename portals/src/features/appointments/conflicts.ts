// Appointment ↔ block-time conflict helpers.

/**
 * An appointment as the API returns it: `date` is the start and the slot runs
 * `durationMinutes` from there. Pre-resolved `startTime`/`endTime` are still
 * accepted so callers that already normalised a row don't have to un-normalise
 * it.
 */
export interface AppointmentLike {
  id: string
  doctorId: string
  status: string
  date?: string | Date
  durationMinutes?: number | null
  startTime?: string | Date
  endTime?: string | Date
  patientName?: string | null
  appointmentTypeName?: string | null
}

export interface BlockTimeLike {
  id: string
  doctorId: string
  startTime: string | Date
  endTime: string | Date
  reason?: string | null
}

export interface BlockTimeConflict {
  appointment: AppointmentLike
}

/**
 * A visit blocks the doctor's time unless it is over. This is the server's rule, said the same way: it
 * asks which visits are ACTIVE, meaning not terminal (`findActiveAppointmentConflict` in
 * backend/src/lib/doctor-availability.ts: `notInArray(status, TERMINAL_APPOINTMENT_STATUSES)`, the list
 * in backend/src/lib/appointment-status.ts). So `confirmed` (what a visit becomes once the patient
 * answers Yes on the reminder link), `in_chair` and the two legacy statuses `booked` / `unconfirmed`
 * block too: this list used to name only `scheduled`, `rescheduled` and `checked_in`, and blocking a
 * day did not warn about the confirmed visits on it. `tests/unit/appointment-conflicts.test.ts` reads the
 * two server files and fails if they drift from this.
 */
const NON_BLOCKING_STATUSES: ReadonlySet<string> = new Set(['completed', 'cancelled', 'no_show'])

/**
 * Does a visit in this status hold the doctor's time? Every status but an ended one, the rule above. The
 * block time sheet and the visit details dialog both ask this (final-fix V-13: the dialog kept its own
 * list of three and gave a confirmed visit no "overlaps a block" banner).
 */
export function blocksDoctorTime(status: string): boolean {
  return !NON_BLOCKING_STATUSES.has(status)
}

/** Slot length assumed when an appointment row carries no `durationMinutes`. */
export const DEFAULT_APPOINTMENT_MINUTES = 30

/**
 * Resolve an appointment row to a concrete [start, end) millisecond range.
 * Returns null when the row has no usable start — a NaN range would silently
 * compare false against everything and make conflicts disappear.
 */
export function appointmentRange(a: AppointmentLike): { start: number; end: number } | null {
  const rawStart = a.startTime ?? a.date
  if (rawStart == null) return null
  const start = new Date(rawStart).getTime()
  if (Number.isNaN(start)) return null

  if (a.endTime != null) {
    const end = new Date(a.endTime).getTime()
    if (!Number.isNaN(end)) return { start, end }
  }
  const minutes =
    typeof a.durationMinutes === 'number' && a.durationMinutes > 0
      ? a.durationMinutes
      : DEFAULT_APPOINTMENT_MINUTES
  return { start, end: start + minutes * 60_000 }
}

/**
 * True if two time ranges overlap (half-open on the right — a range that
 * ends exactly when another starts is treated as non-overlapping).
 */
export function rangesOverlap(
  aStart: string | Date,
  aEnd: string | Date,
  bStart: string | Date,
  bEnd: string | Date
): boolean {
  const a0 = new Date(aStart).getTime()
  const a1 = new Date(aEnd).getTime()
  const b0 = new Date(bStart).getTime()
  const b1 = new Date(bEnd).getTime()
  return a0 < b1 && b0 < a1
}

/**
 * Returns appointments for the same doctor that would conflict with a
 * proposed block-time range. Only active statuses count — completed /
 * cancelled / no_show don't block.
 */
export function findAppointmentsInBlockTime(
  doctorId: string,
  startISO: string,
  endISO: string,
  appointments: AppointmentLike[]
): BlockTimeConflict[] {
  const blockStart = new Date(startISO).getTime()
  const blockEnd = new Date(endISO).getTime()
  if (Number.isNaN(blockStart) || Number.isNaN(blockEnd)) return []

  return appointments
    .filter((a) => a.doctorId === doctorId && blocksDoctorTime(a.status))
    .filter((a) => {
      const range = appointmentRange(a)
      return range !== null && range.start < blockEnd && blockStart < range.end
    })
    .map((appointment) => ({ appointment }))
}

/**
 * Returns the block time that overlaps a proposed appointment (if any),
 * for the same doctor. Used by the add-appointment sheet to disable
 * unavailable time slots.
 */
export function findBlockTimeForAppointment<T extends BlockTimeLike>(
  doctorId: string,
  startISO: string,
  endISO: string,
  blockTimes: T[]
): T | null {
  for (const bt of blockTimes) {
    if (bt.doctorId !== doctorId) continue
    if (rangesOverlap(bt.startTime, bt.endTime, startISO, endISO)) return bt
  }
  return null
}
