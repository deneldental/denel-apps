import { describe, expect, it } from 'vitest'
import {
  BOOKING_GRACE_MINUTES,
  BOOKING_TIME_PAST_MESSAGE,
  isBookingTimePast,
} from './appointment-time'

/**
 * A booking may be at most five minutes in the past (Task 8.8, P2-04). The New Appointment form seeds
 * "now" when it opens, so a receptionist who takes a minute to fill it in still books a time that has
 * "gone" by the clock; a booking 9 AM for 8½ hours ago is what the rule is for. The server and the form
 * ask the same function.
 */
const NOW = new Date('2026-11-12T10:00:00.000Z')
const minutesFromNow = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)

describe('isBookingTimePast', () => {
  it('6 minutes ago is past', () => {
    expect(isBookingTimePast(minutesFromNow(-6), NOW)).toBe(true)
  })

  it('4 minutes ago is not (grace)', () => {
    expect(isBookingTimePast(minutesFromNow(-4), NOW)).toBe(false)
  })

  it('the future is not', () => {
    expect(isBookingTimePast(minutesFromNow(1), NOW)).toBe(false)
    expect(isBookingTimePast(minutesFromNow(60 * 24 * 30), NOW)).toBe(false)
  })

  it('an invalid date is not', () => {
    expect(isBookingTimePast(new Date('not a date'), NOW)).toBe(false)
  })

  it('the grace is exactly five minutes: five is allowed, a millisecond more is not', () => {
    expect(BOOKING_GRACE_MINUTES).toBe(5)
    expect(isBookingTimePast(minutesFromNow(-5), NOW)).toBe(false)
    expect(isBookingTimePast(new Date(minutesFromNow(-5).getTime() - 1), NOW)).toBe(true)
  })

  it('a different grace can be asked for, and none at all is strict', () => {
    expect(isBookingTimePast(minutesFromNow(-9), NOW, 10)).toBe(false)
    expect(isBookingTimePast(minutesFromNow(-11), NOW, 10)).toBe(true)
    expect(isBookingTimePast(new Date(NOW.getTime() - 1), NOW, 0)).toBe(true)
    expect(isBookingTimePast(NOW, NOW, 0)).toBe(false)
  })

  it('reads the clock when no "now" is given', () => {
    expect(isBookingTimePast(new Date(Date.now() - 2 * 60 * 60_000))).toBe(true)
    expect(isBookingTimePast(new Date(Date.now() + 2 * 60 * 60_000))).toBe(false)
  })
})

describe('BOOKING_TIME_PAST_MESSAGE', () => {
  it('is one plain sentence the form and the server both say', () => {
    expect(BOOKING_TIME_PAST_MESSAGE).toBe(
      'That time has already passed. Choose a time from now on.'
    )
  })
})
