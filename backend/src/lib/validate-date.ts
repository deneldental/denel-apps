import { zonedStartOfDay } from '@denel/utils'

/**
 * Parse a date string from a query param.
 * Throws a typed error if the string is present but invalid.
 * Returns the fallback if the string is absent or empty.
 */
export function parseQueryDate(raw: string | undefined, fallback: Date): Date {
  if (!raw || raw.trim() === '') return fallback
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) {
    throw new DateParamError(`Invalid date: "${raw}"`)
  }
  return d
}

export class DateParamError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DateParamError'
  }
}

/**
 * True once `date`'s calendar day, in clinic time, has fully passed relative
 * to `now`. Used both to reject a new/updated booking for a past date and to
 * lock an existing appointment as read-only once its day has gone by.
 */
export function isPastAppointmentDate(date: Date, now: Date = new Date()): boolean {
  return date < zonedStartOfDay(now)
}

/**
 * Guard for appointment dates. Rejects any date that falls **before today**
 * (clinic-local 00:00): back-dating to yesterday or earlier is not allowed.
 *
 * It judges the DAY only. The TIME of a new booking is `isBookingTimePast`
 * in `@denel/utils` (at most five minutes back), which the routes that book
 * a visit ask on top of this (Task 8.8, P2-04) — it is deliberately not in
 * this file, whose exports two route tests replace with a fixed list. A
 * walk-in who is already here (`checked_in`), documented at 11 AM for 9 AM,
 * is recorded as it happens and is not time-checked.
 *
 * Returns null when the date is acceptable, or an error tuple suitable for
 * `return c.json(...)` when it isn't.
 */
export function rejectPastAppointmentDate(date: Date): { error: string; code: string } | null {
  if (Number.isNaN(date.getTime())) {
    return { error: 'Invalid appointment date', code: 'INVALID_DATE' }
  }
  if (isPastAppointmentDate(date)) {
    return {
      error: 'Appointments cannot be booked for past dates',
      code: 'APPOINTMENT_DATE_PAST',
    }
  }
  return null
}
