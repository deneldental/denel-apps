/**
 * Task 8.10 (P2-01) — the two numbers every Overview shows about a day's visits: how many are booked and
 * how many have arrived.
 *
 * The three Overview routes counted "checked in" as `completed` only, and "booked" as `scheduled +
 * completed` only, so a patient who was checked in, in the chair or confirmed was in neither number, and
 * a rescheduled visit (which is still going to happen) vanished. That did not show while only the
 * administrator saw the figures; the receptionist's Overview now does. One helper decides it for all of
 * them (`appointmentDayFigures`, `lib/appointment-day-figures.ts`):
 *
 *   booked  = every visit except cancelled and no-show (`rescheduled` is a live visit);
 *   arrived = checked in, in the chair, or completed.
 *
 * Pure: the rows are what `GROUP BY status` gives.
 */
import { describe, expect, it } from 'vitest'
import { appointmentDayFigures } from '../../src/lib/appointment-day-figures'

/** `[status, how many]` pairs, as the Overview's query answers them. */
const figures = (rows: Array<[string, number]>) =>
  appointmentDayFigures(rows.map(([status, count]) => ({ status, count })))

describe('appointmentDayFigures', () => {
  it('in_chair counts as booked and arrived', () => {
    expect(figures([['in_chair', 2]])).toEqual({ booked: 2, arrived: 2 })
  })

  it('cancelled and no_show count as neither', () => {
    expect(figures([['cancelled', 3]])).toEqual({ booked: 0, arrived: 0 })
    expect(figures([['no_show', 2]])).toEqual({ booked: 0, arrived: 0 })
    // The hyphenated spelling older rows were written with.
    expect(figures([['no-show', 1]])).toEqual({ booked: 0, arrived: 0 })
  })

  it('rescheduled counts as booked', () => {
    // A moved visit is still going to happen; the patient has not arrived.
    expect(figures([['rescheduled', 2]])).toEqual({ booked: 2, arrived: 0 })
  })

  it('completed counts as both', () => {
    expect(figures([['completed', 4]])).toEqual({ booked: 4, arrived: 4 })
  })

  it('checked_in counts as booked and arrived', () => {
    expect(figures([['checked_in', 1]])).toEqual({ booked: 1, arrived: 1 })
  })

  it('scheduled and confirmed are booked and have not arrived', () => {
    expect(
      figures([
        ['scheduled', 2],
        ['confirmed', 1],
      ])
    ).toEqual({ booked: 3, arrived: 0 })
  })

  it('counts the two legacy pre-arrival statuses as booked visits', () => {
    expect(
      figures([
        ['booked', 1],
        ['unconfirmed', 2],
      ])
    ).toEqual({ booked: 3, arrived: 0 })
  })

  it('adds a whole day up: every status the clinic writes, once each', () => {
    expect(
      figures([
        ['scheduled', 2],
        ['confirmed', 1],
        ['rescheduled', 1],
        ['checked_in', 1],
        ['in_chair', 1],
        ['completed', 2],
        ['cancelled', 1],
        ['no_show', 1],
        ['booked', 1],
        ['unconfirmed', 1],
      ])
    ).toEqual({ booked: 10, arrived: 4 })
  })

  it('a day with no visits is nothing booked and nobody arrived', () => {
    expect(figures([])).toEqual({ booked: 0, arrived: 0 })
  })
})
