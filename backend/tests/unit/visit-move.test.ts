/**
 * Task 8.18 (P2-97, P2-128) — what counts as a REAL move of a visit, and what a move re-arms.
 *
 * A visit's reminder stages (24 hours, 2 hours) and the patient's Yes on the reminder link both belong to
 * ONE time. When reception moves the visit, both must go with the old time: the stage ledger
 * (`appointment_type_reminder_sends`) is emptied so the stages run for the new time, and the old answer is
 * cleared so the Overview lists the visit as unconfirmed again. But the edit form re-sends `date` on every
 * save (seconds dropped) and a walk-in's stored date has seconds, so a save that re-sends the same time must
 * NOT count as a move. `isVisitMove` is the one rule: the same minute comparison the past-time rule of
 * `PATCH /api/appointments/:id` makes, and only while the visit has not been reached by the patient.
 *
 * Pure rule and a one-statement helper: no database. The route that uses them is driven by
 * tests/routes/appointments.test.ts (mock) and tests/integration/visit-move-rearm.test.ts (real Postgres).
 */
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import { isVisitMove, rearmReminderStages, toTheMinute } from '../../src/lib/visit-move'

/** A whole-minute instant; the cases below add seconds and milliseconds to it. */
const AT = new Date('2026-11-20T10:30:00.000Z')
const plus = (ms: number) => new Date(AT.getTime() + ms)
const SECOND = 1000
const MINUTE = 60 * SECOND

describe('toTheMinute', () => {
  it('is the same number for every instant within one minute', () => {
    expect(toTheMinute(plus(0))).toBe(toTheMinute(plus(59 * SECOND + 999)))
    expect(toTheMinute(plus(60 * SECOND))).toBe(toTheMinute(AT) + 1)
  })
})

describe('isVisitMove — the time', () => {
  it('a date 59 seconds later is no move; 60 seconds later is', () => {
    expect(isVisitMove(AT, plus(59 * SECOND), 'scheduled')).toBe(false)
    expect(isVisitMove(AT, plus(60 * SECOND), 'scheduled')).toBe(true)
  })

  it('the same minute with different seconds is no move (the edit form drops them)', () => {
    // A walk-in is stored at 10:30:37.123; the edit form re-sends the same minute with the seconds dropped.
    expect(isVisitMove(plus(37 * SECOND + 123), AT, 'scheduled')).toBe(false)
    expect(isVisitMove(AT, AT, 'scheduled')).toBe(false)
  })

  it('moving earlier by a minute or more is a move too', () => {
    expect(isVisitMove(AT, plus(-MINUTE), 'scheduled')).toBe(true)
    expect(isVisitMove(AT, plus(-3 * 24 * 60 * MINUTE), 'rescheduled')).toBe(true)
  })

  it('reads the stored date as a Date or as the text a driver may hand back', () => {
    expect(isVisitMove(AT.toISOString(), plus(2 * MINUTE), 'scheduled')).toBe(true)
    expect(isVisitMove(AT.toISOString(), AT, 'scheduled')).toBe(false)
  })

  it('a request with no date, or with a date that is no date, moves nothing', () => {
    expect(isVisitMove(AT, undefined, 'scheduled')).toBe(false)
    expect(isVisitMove(AT, null, 'scheduled')).toBe(false)
    expect(isVisitMove(AT, new Date('nonsense'), 'scheduled')).toBe(false)
  })
})

describe('isVisitMove — the status the visit ends in', () => {
  const moved = plus(2 * 24 * 60 * MINUTE)

  it.each([
    'scheduled',
    'confirmed',
    'rescheduled',
    'booked',
    'unconfirmed',
  ])('a visit that ends %s and has a new time is a move', (status) => {
    expect(isVisitMove(AT, moved, status)).toBe(true)
  })

  it.each([
    'checked_in',
    'in_chair',
    'completed',
    'cancelled',
    'no_show',
  ])('a visit that ends %s is not moved, whatever its date does', (status) => {
    expect(isVisitMove(AT, moved, status)).toBe(false)
  })
})

describe('rearmReminderStages', () => {
  /** A transaction whose `delete` answers with `rows` and remembers what it was asked. */
  function txDeleting(rows: Array<{ id: string }>) {
    const calls: Array<{ table: unknown; where: unknown }> = []
    const tx = {
      delete: vi.fn((table: unknown) => ({
        where: (where: unknown) => {
          calls.push({ table, where })
          return { returning: async () => rows }
        },
      })),
    }
    return { tx, calls }
  }

  it('deletes the visit’s rows of the stage ledger, only that table, only that visit, and counts them', async () => {
    const { tx, calls } = txDeleting([{ id: 's-1' }, { id: 's-2' }])

    const removed = await rearmReminderStages(tx as never, 'appt-42')

    expect(removed).toBe(2)
    expect(calls).toHaveLength(1)
    expect(getTableName(calls[0].table as never)).toBe('appointment_type_reminder_sends')
    const { sql, params } = new PgDialect().sqlToQuery(calls[0].where as never)
    expect(sql).toContain('"appointmentId"')
    expect(params).toEqual(['appt-42'])
  })

  it('a visit with nothing in the ledger answers 0', async () => {
    const { tx } = txDeleting([])

    expect(await rearmReminderStages(tx as never, 'appt-42')).toBe(0)
  })
})
