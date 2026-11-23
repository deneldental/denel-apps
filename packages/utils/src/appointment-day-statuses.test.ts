import { describe, expect, it } from 'vitest'
import {
  ARRIVED_APPOINTMENT_STATUSES,
  isArrivedAppointmentStatus,
  isBookedAppointmentStatus,
  NOT_BOOKED_APPOINTMENT_STATUSES,
} from './appointment-day-statuses'

/** Every status that exists in data: the eight the clinic writes, the hyphenated no-show, the legacy two. */
const ALL = [
  'scheduled',
  'confirmed',
  'rescheduled',
  'checked_in',
  'in_chair',
  'completed',
  'cancelled',
  'no_show',
  'no-show',
  'booked',
  'unconfirmed',
]

describe('which visits are booked and which have arrived', () => {
  it('a booked visit is any but a cancelled one and a no-show', () => {
    expect(ALL.filter(isBookedAppointmentStatus)).toEqual([
      'scheduled',
      'confirmed',
      'rescheduled',
      'checked_in',
      'in_chair',
      'completed',
      'booked',
      'unconfirmed',
    ])
    expect([...NOT_BOOKED_APPOINTMENT_STATUSES].sort()).toEqual(['cancelled', 'no-show', 'no_show'])
  })

  it('an arrived visit is checked in, in the chair, or completed', () => {
    expect(ALL.filter(isArrivedAppointmentStatus)).toEqual(['checked_in', 'in_chair', 'completed'])
    expect([...ARRIVED_APPOINTMENT_STATUSES].sort()).toEqual([
      'checked_in',
      'completed',
      'in_chair',
    ])
  })

  it('every arrived visit is also a booked one', () => {
    for (const status of ARRIVED_APPOINTMENT_STATUSES) {
      expect(isBookedAppointmentStatus(status), status).toBe(true)
    }
  })

  it('a status nobody has heard of is booked, never arrived', () => {
    // A new status is a live visit until someone decides it is not.
    expect(isBookedAppointmentStatus('postponed')).toBe(true)
    expect(isArrivedAppointmentStatus('postponed')).toBe(false)
  })
})
