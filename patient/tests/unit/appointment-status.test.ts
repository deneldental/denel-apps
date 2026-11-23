/**
 * Final-fix V-14 (second final review R5, finding 2) — which visits the patient app calls "upcoming".
 *
 * Home picked "Next appointment" with `status === 'scheduled'` and the Appointments page offered
 * Reschedule / Cancel for `scheduled` and `confirmed` only. When a patient answers Yes on the reminder
 * link the visit becomes `confirmed`, so Home forgot it; a visit the clinic moved is `rescheduled`, so
 * neither page treated it as upcoming. Both ask `lib/appointment-status.ts` now, whose list is the one the
 * server calls "pre-arrival" (`PRE_ARRIVAL_APPOINTMENT_STATUSES`, backend/src/lib/appointment-status.ts:
 * scheduled, confirmed, rescheduled and the two legacy statuses booked and unconfirmed). The patient app
 * cannot import the backend, so the list is written once there, and this test reads the server's file and
 * fails if the two differ.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  isUpcomingAppointment,
  isUpcomingStatus,
  nextUpcomingAppointment,
  UPCOMING_APPOINTMENT_STATUSES,
} from '@/lib/appointment-status'

/** The server's pre-arrival statuses, read from its source. */
function serverPreArrivalStatuses(): string[] {
  const path = resolve(__dirname, '../../../backend/src/lib/appointment-status.ts')
  const code = readFileSync(path, 'utf8')
  const set = /export const PRE_ARRIVAL_APPOINTMENT_STATUSES[^=]*= new Set\(\[([\s\S]*?)\]\)/.exec(
    code
  )
  if (!set) {
    throw new Error(
      'PRE_ARRIVAL_APPOINTMENT_STATUSES was not found in backend/src/lib/appointment-status.ts'
    )
  }
  return [...set[1].matchAll(/'([a-z_-]+)'/g)].map((match) => match[1])
}

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date('2026-11-14T10:00:00Z').getTime()
const inDays = (days: number) => new Date(NOW + days * DAY).toISOString()
const visit = (status: string, days: number, over: Record<string, unknown> = {}) => ({
  id: `${status}-${days}`,
  status,
  date: inDays(days),
  ...over,
})

describe('the patient app agrees with the server on what an upcoming visit is', () => {
  it('its list is the server’s pre-arrival set, member for member', () => {
    const server = serverPreArrivalStatuses()

    // The scan must see the list, or this test would pass over nothing.
    expect(server).toEqual(expect.arrayContaining(['scheduled', 'confirmed', 'rescheduled']))
    expect([...UPCOMING_APPOINTMENT_STATUSES].sort()).toEqual([...server].sort())
  })

  it('a visit the patient has not arrived for is upcoming, the two legacy statuses too', () => {
    for (const status of ['scheduled', 'confirmed', 'rescheduled', 'booked', 'unconfirmed']) {
      expect(isUpcomingStatus(status), status).toBe(true)
    }
  })

  it('a visit that has begun, is over, or was cancelled is not', () => {
    for (const status of [
      'checked_in',
      'in_chair',
      'completed',
      'cancelled',
      'no_show',
      'no-show',
    ]) {
      expect(isUpcomingStatus(status), status).toBe(false)
    }
  })
})

describe('isUpcomingAppointment', () => {
  it('a confirmed or moved visit still ahead is upcoming, as the patient answering Yes expects', () => {
    expect(isUpcomingAppointment(visit('confirmed', 1), NOW)).toBe(true)
    expect(isUpcomingAppointment(visit('rescheduled', 3), NOW)).toBe(true)
    expect(isUpcomingAppointment(visit('scheduled', 1), NOW)).toBe(true)
  })

  it('the same visit a day ago is not, nor a finished one ahead of today', () => {
    expect(isUpcomingAppointment(visit('confirmed', -1), NOW)).toBe(false)
    expect(isUpcomingAppointment(visit('completed', 1), NOW)).toBe(false)
    expect(isUpcomingAppointment(visit('cancelled', 1), NOW)).toBe(false)
  })

  it('a visit at this very moment is still upcoming (the start has not passed)', () => {
    expect(
      isUpcomingAppointment({ status: 'scheduled', date: new Date(NOW).toISOString() }, NOW)
    ).toBe(true)
  })

  it('a date that is not a date is never upcoming', () => {
    expect(isUpcomingAppointment({ status: 'scheduled', date: 'not a date' }, NOW)).toBe(false)
  })
})

describe('nextUpcomingAppointment', () => {
  it('picks the soonest upcoming visit whatever its status, ignoring the ones that are not', () => {
    const next = nextUpcomingAppointment(
      [
        visit('completed', 1),
        visit('cancelled', 1),
        visit('scheduled', 5),
        visit('rescheduled', 2),
        visit('confirmed', 3),
        visit('scheduled', -1),
      ],
      NOW
    )

    expect(next?.id).toBe('rescheduled-2')
  })

  it('a patient whose only visit is confirmed still has a next appointment (the Yes answer)', () => {
    expect(nextUpcomingAppointment([visit('confirmed', 2)], NOW)?.id).toBe('confirmed-2')
  })

  it('nothing upcoming, or nothing at all, is undefined', () => {
    expect(nextUpcomingAppointment([visit('completed', 2), visit('confirmed', -3)], NOW)).toBe(
      undefined
    )
    expect(nextUpcomingAppointment([], NOW)).toBe(undefined)
  })

  it('does not reorder the list it is given', () => {
    const list = [visit('scheduled', 5), visit('confirmed', 1)]

    nextUpcomingAppointment(list, NOW)

    expect(list.map((a) => a.id)).toEqual(['scheduled-5', 'confirmed-1'])
  })
})
