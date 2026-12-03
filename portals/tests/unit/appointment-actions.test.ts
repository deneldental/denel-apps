/**
 * F09 / D6 — which actions a visit offers, decided in one place.
 * See project-docs/DENEL_FRAMADA_AUDIT_2026-10-25.md (F09).
 *
 * Before this, three screens each decided for themselves: the detail dialog showed
 * Check in for scheduled/confirmed/rescheduled but its handler accepted only
 * "scheduled"; the Today column showed Check In for every non-terminal status
 * (including a patient already checked in or in the chair, which reopened the
 * payment sheet and allowed a second payment). The rules now live here and mirror
 * the server's status machine (backend/src/lib/appointment-status.ts).
 */
import { describe, expect, it } from 'vitest'
import {
  type AppointmentActions,
  actionsFor,
  canCheckIn,
  canRecordConfirmation,
  isYesterday,
} from '@/features/appointments/appointment-actions'

const NONE: AppointmentActions = {
  checkIn: false,
  reschedule: false,
  sendReminder: false,
  noShow: false,
  cancel: false,
  seat: false,
  complete: false,
}

describe('canCheckIn', () => {
  it.each(['scheduled', 'confirmed', 'rescheduled', 'booked', 'unconfirmed'])('%s → yes', (s) => {
    expect(canCheckIn(s)).toBe(true)
  })

  it.each([
    'checked_in',
    'in_chair',
    'completed',
    'cancelled',
    'no_show',
    'no-show',
    'banana',
    '',
  ])('%j → no', (s) => {
    expect(canCheckIn(s)).toBe(false)
  })

  it('a visit with no status yet is treated as scheduled (the calendar does the same)', () => {
    expect(canCheckIn(undefined)).toBe(true)
    expect(canCheckIn(null)).toBe(true)
  })
})

describe('actionsFor — every status', () => {
  const PRE_ARRIVAL = {
    ...NONE,
    checkIn: true,
    reschedule: true,
    sendReminder: true,
    noShow: true,
    cancel: true,
  }

  it.each([
    'scheduled',
    'confirmed',
    'rescheduled',
    'booked',
    'unconfirmed',
  ])('%s offers check in, reschedule, reminder, no-show and cancel', (s) => {
    expect(actionsFor(s)).toEqual(PRE_ARRIVAL)
  })

  it('checked_in can be seated or cancelled, and nothing else', () => {
    expect(actionsFor('checked_in')).toEqual({ ...NONE, seat: true, cancel: true })
  })

  it('in_chair can only be completed', () => {
    expect(actionsFor('in_chair')).toEqual({ ...NONE, complete: true })
  })

  it.each(['completed', 'cancelled', 'no_show'])('%s offers nothing', (s) => {
    expect(actionsFor(s)).toEqual(NONE)
  })

  it('an unknown status offers nothing rather than guessing', () => {
    expect(actionsFor('banana')).toEqual(NONE)
  })

  it('never offers Check In to a patient who has already arrived (the second-payment trap)', () => {
    for (const s of ['checked_in', 'in_chair', 'completed', 'cancelled', 'no_show']) {
      expect(actionsFor(s).checkIn).toBe(false)
    }
  })
})

describe("actionsFor — closing out yesterday's visit (D6, non-admin)", () => {
  const closeOut = { closeOutOnly: true }

  it.each(['scheduled', 'confirmed', 'rescheduled'])('%s may only be marked no-show', (s) => {
    expect(actionsFor(s, closeOut)).toEqual({ ...NONE, noShow: true })
  })

  it.each(['checked_in', 'in_chair'])('%s may only be completed', (s) => {
    expect(actionsFor(s, closeOut)).toEqual({ ...NONE, complete: true })
  })

  it.each(['completed', 'cancelled', 'no_show'])('%s offers nothing', (s) => {
    expect(actionsFor(s, closeOut)).toEqual(NONE)
  })
})

describe('isYesterday', () => {
  const now = new Date(2026, 9, 26, 10, 0, 0) // 26 Oct 2026, 10:00 local

  it('is true for any time yesterday', () => {
    expect(isYesterday(new Date(2026, 9, 25, 0, 0, 0), now)).toBe(true)
    expect(isYesterday(new Date(2026, 9, 25, 23, 59, 59), now)).toBe(true)
  })

  it.each([
    ['today', new Date(2026, 9, 26, 0, 0, 0)],
    ['the day before yesterday', new Date(2026, 9, 24, 23, 59, 59)],
    ['tomorrow', new Date(2026, 9, 27, 9, 0, 0)],
  ])('is false for %s', (_label, d) => {
    expect(isYesterday(d, now)).toBe(false)
  })
})

// Task 8.8 (P2-45): "Mark no-show" was offered for a visit that had not started, and the server now
// refuses it (409 APPOINTMENT_NOT_STARTED). The button is hidden, not disabled, until the visit's time.
describe('actionsFor — a no-show waits for the visit to start (P2-45)', () => {
  const HOUR = 60 * 60 * 1000
  const later = new Date(Date.now() + HOUR)
  const earlier = new Date(Date.now() - HOUR)
  const PRE_ARRIVAL = {
    ...NONE,
    checkIn: true,
    reschedule: true,
    sendReminder: true,
    noShow: true,
    cancel: true,
  }

  it('a future visit offers no no-show; a started one does; closeOutOnly is unaffected', () => {
    // Everything else a booked visit offers stays.
    expect(actionsFor('scheduled', { startsAt: later })).toEqual({ ...PRE_ARRIVAL, noShow: false })
    expect(actionsFor('scheduled', { startsAt: earlier })).toEqual(PRE_ARRIVAL)
    // Yesterday's close-out (a non-admin): the visit has started by definition, and the no-show is the
    // one thing it may do.
    expect(actionsFor('scheduled', { closeOutOnly: true, startsAt: earlier })).toEqual({
      ...NONE,
      noShow: true,
    })
    expect(actionsFor('checked_in', { closeOutOnly: true, startsAt: earlier })).toEqual({
      ...NONE,
      complete: true,
    })
  })

  it('reads a date given as text too, and the exact moment of the start as started', () => {
    expect(actionsFor('confirmed', { startsAt: later.toISOString() }).noShow).toBe(false)
    expect(actionsFor('confirmed', { startsAt: earlier.toISOString() }).noShow).toBe(true)
    expect(actionsFor('rescheduled', { startsAt: new Date() }).noShow).toBe(true)
  })

  it('with no start given it behaves as before', () => {
    expect(actionsFor('scheduled')).toEqual(PRE_ARRIVAL)
    expect(actionsFor('scheduled', {})).toEqual(PRE_ARRIVAL)
  })

  it('a start that cannot be read is treated as started (the server is the authority)', () => {
    expect(actionsFor('scheduled', { startsAt: 'not a date' }).noShow).toBe(true)
  })

  it.each([
    'checked_in',
    'in_chair',
    'completed',
    'cancelled',
    'no_show',
  ])('the start changes nothing for a visit that is %s', (status) => {
    expect(actionsFor(status, { startsAt: later })).toEqual(actionsFor(status))
  })
})

// Task 8.22-G (G-5, P2-241): Edit's Status list offers "Confirmed" so reception can record a phone
// confirmation. Only a visit the patient has not reached yet can be confirmed: the server's status machine
// (backend/src/lib/appointment-status.ts) allows scheduled / rescheduled / booked / unconfirmed -> confirmed
// and nothing from checked in, in the chair, completed, cancelled or no-show.
describe('canRecordConfirmation', () => {
  it.each(['scheduled', 'confirmed', 'rescheduled', 'booked', 'unconfirmed'])('%s → yes', (s) => {
    expect(canRecordConfirmation(s)).toBe(true)
  })

  it.each([
    'checked_in',
    'in_chair',
    'completed',
    'cancelled',
    'no_show',
    'no-show',
    'banana',
    '',
  ])('%j → no', (s) => {
    expect(canRecordConfirmation(s)).toBe(false)
  })

  it('a visit with no status yet is treated as scheduled (the calendar does the same)', () => {
    expect(canRecordConfirmation(undefined)).toBe(true)
    expect(canRecordConfirmation(null)).toBe(true)
  })

  it('is on offer for exactly the visits that can be checked in (the same "not arrived yet" set)', () => {
    for (const s of [
      'scheduled',
      'confirmed',
      'rescheduled',
      'booked',
      'unconfirmed',
      'checked_in',
      'in_chair',
      'completed',
      'cancelled',
      'no_show',
      'no-show',
      'banana',
      '',
    ]) {
      expect(canRecordConfirmation(s), s).toBe(canCheckIn(s))
    }
  })
})
