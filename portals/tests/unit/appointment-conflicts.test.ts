import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  type AppointmentLike,
  appointmentRange,
  blocksDoctorTime,
  findAppointmentsInBlockTime,
  findBlockTimeForAppointment,
  rangesOverlap,
} from '@/features/appointments/conflicts'
import { withoutComments } from './_source-scan'

// `GET /api/appointments` returns `date` + `durationMinutes`, NOT start/end.
// The conflict helpers used to read `startTime`/`endTime` off these rows, which
// produced NaN comparisons — every overlap silently evaluated to false and
// blocking a doctor's day flagged no conflicts at all.
function apiRow(over: Partial<AppointmentLike> = {}): AppointmentLike {
  return {
    id: 'a1',
    doctorId: 'doc-1',
    status: 'scheduled',
    date: '2026-09-01T10:00:00.000Z',
    durationMinutes: 30,
    ...over,
  }
}

describe('appointmentRange', () => {
  it('derives the end from date + durationMinutes', () => {
    const range = appointmentRange(apiRow())
    expect(range).not.toBeNull()
    expect(new Date((range as NonNullable<typeof range>).end).toISOString()).toBe(
      '2026-09-01T10:30:00.000Z'
    )
  })

  it('falls back to 30 minutes when duration is missing or zero', () => {
    for (const durationMinutes of [null, undefined, 0]) {
      const range = appointmentRange(apiRow({ durationMinutes }))
      expect(range).not.toBeNull()
      const { start, end } = range as NonNullable<typeof range>
      expect(end - start).toBe(30 * 60_000)
    }
  })

  it('prefers explicit startTime/endTime when present', () => {
    const range = appointmentRange({
      id: 'a1',
      doctorId: 'doc-1',
      status: 'scheduled',
      startTime: '2026-09-01T08:00:00.000Z',
      endTime: '2026-09-01T09:00:00.000Z',
    })
    expect(range).not.toBeNull()
    const { start, end } = range as NonNullable<typeof range>
    expect(end - start).toBe(60 * 60_000)
  })

  it('returns null for a row with no usable start', () => {
    expect(appointmentRange({ id: 'a1', doctorId: 'doc-1', status: 'scheduled' })).toBeNull()
    expect(appointmentRange(apiRow({ date: 'not-a-date' }))).toBeNull()
  })
})

describe('findAppointmentsInBlockTime', () => {
  const block = { start: '2026-09-01T09:00:00.000Z', end: '2026-09-01T17:00:00.000Z' }

  it('finds an API-shaped appointment inside the blocked window', () => {
    const hits = findAppointmentsInBlockTime('doc-1', block.start, block.end, [apiRow()])
    expect(hits).toHaveLength(1)
    expect(hits[0].appointment.id).toBe('a1')
  })

  it('ignores appointments belonging to another doctor', () => {
    const hits = findAppointmentsInBlockTime('doc-2', block.start, block.end, [apiRow()])
    expect(hits).toHaveLength(0)
  })

  it('ignores completed / cancelled / no-show appointments', () => {
    for (const status of ['completed', 'cancelled', 'no_show']) {
      const hits = findAppointmentsInBlockTime('doc-1', block.start, block.end, [
        apiRow({ status }),
      ])
      expect(hits, `status ${status} should not block`).toHaveLength(0)
    }
  })

  it('treats a touching boundary as non-overlapping', () => {
    // Appointment 08:30–09:00 ends exactly when the block opens.
    const touching = apiRow({ date: '2026-09-01T08:30:00.000Z', durationMinutes: 30 })
    expect(findAppointmentsInBlockTime('doc-1', block.start, block.end, [touching])).toHaveLength(0)

    // …and one that runs a minute over does overlap.
    const overlapping = apiRow({ date: '2026-09-01T08:30:00.000Z', durationMinutes: 31 })
    expect(
      findAppointmentsInBlockTime('doc-1', block.start, block.end, [overlapping])
    ).toHaveLength(1)
  })

  it('returns nothing for an unparseable block range', () => {
    expect(findAppointmentsInBlockTime('doc-1', 'nope', block.end, [apiRow()])).toHaveLength(0)
  })
})

// Final-fix V-5 (final review R2 #1, portal half): the client's list of statuses that block time was
// `scheduled`, `rescheduled` and `checked_in` — it lacked `confirmed` (what a visit becomes once the
// patient answers Yes on the reminder link), `in_chair` and the two legacy statuses, so blocking a
// doctor's day did not warn about the visits that were already confirmed. The server decides it the
// other way round: a visit is ACTIVE, and blocks, unless it is terminal
// (`findActiveAppointmentConflict` in backend/src/lib/doctor-availability.ts asks
// `notInArray(status, TERMINAL_APPOINTMENT_STATUSES)`), and the client now says the same.
describe('findAppointmentsInBlockTime: which visits block time (V-5)', () => {
  const block = { start: '2026-09-01T09:00:00.000Z', end: '2026-09-01T17:00:00.000Z' }
  const conflictFor = (status: string) =>
    findAppointmentsInBlockTime('doc-1', block.start, block.end, [apiRow({ status })])

  it('a confirmed visit overlapping the window is a conflict', () => {
    expect(conflictFor('confirmed')).toHaveLength(1)
  })

  it('every status of a visit that has not ended is a conflict, a moved visit and the legacy ones too', () => {
    for (const status of [
      'scheduled',
      'confirmed',
      'rescheduled',
      'checked_in',
      'in_chair',
      'booked',
      'unconfirmed',
    ]) {
      expect(conflictFor(status), status).toHaveLength(1)
    }
  })

  it('a completed, cancelled or no-show visit is not', () => {
    for (const status of ['completed', 'cancelled', 'no_show']) {
      expect(conflictFor(status), status).toHaveLength(0)
    }
  })

  // Final-fix V-13: the visit details dialog asks the same rule, so the two screens cannot differ.
  it('blocksDoctorTime is that rule for one status, and the list above is built from it', () => {
    for (const status of [
      'scheduled',
      'confirmed',
      'rescheduled',
      'checked_in',
      'in_chair',
      'booked',
      'unconfirmed',
    ]) {
      expect(blocksDoctorTime(status), status).toBe(true)
      expect(conflictFor(status), status).toHaveLength(1)
    }
    for (const status of ['completed', 'cancelled', 'no_show']) {
      expect(blocksDoctorTime(status), status).toBe(false)
      expect(conflictFor(status), status).toHaveLength(0)
    }
  })

  // The server's own lists, read from its source: a status added there, or a change to what counts as
  // terminal, fails here instead of leaving the two screens saying different things.
  describe("agrees with the server's rule", () => {
    const serverFile = (name: string) =>
      withoutComments(
        readFileSync(resolve(__dirname, `../../../backend/src/lib/${name}.ts`), 'utf8')
      )
    const quoted = (list: string) => [...list.matchAll(/'([a-z_-]+)'/g)].map((m) => m[1])

    it("every status the server knows blocks here unless the server's conflict check lets it through", () => {
      const status = serverFile('appointment-status')
      const known = /export const APPOINTMENT_STATUSES = \[([\s\S]*?)\] as const/.exec(status)
      const terminal =
        /export const TERMINAL_APPOINTMENT_STATUSES[^=]*= new Set\(\[([\s\S]*?)\]\)/.exec(status)
      // The scan must see both lists, or this test would pass over nothing.
      expect(known, 'APPOINTMENT_STATUSES was not found').not.toBeNull()
      expect(terminal, 'TERMINAL_APPOINTMENT_STATUSES was not found').not.toBeNull()
      const knownStatuses = quoted((known as RegExpExecArray)[1])
      const terminalStatuses = quoted((terminal as RegExpExecArray)[1])
      expect(knownStatuses).toContain('confirmed')
      expect(terminalStatuses).toEqual(
        expect.arrayContaining(['completed', 'cancelled', 'no_show'])
      )

      // The two legacy statuses are read but never written; the server treats them as active too.
      for (const name of [...knownStatuses, 'booked', 'unconfirmed']) {
        expect(conflictFor(name), name).toHaveLength(terminalStatuses.includes(name) ? 0 : 1)
      }
    })

    it('and the server still decides it as "not terminal"', () => {
      expect(serverFile('doctor-availability')).toMatch(
        /notInArray\(appointments\.status, \[\.\.\.TERMINAL_APPOINTMENT_STATUSES\]\)/
      )
    })
  })
})

describe('findBlockTimeForAppointment', () => {
  const blocks = [
    {
      id: 'b1',
      doctorId: 'doc-1',
      startTime: '2026-09-01T09:00:00.000Z',
      endTime: '2026-09-01T17:00:00.000Z',
      reason: 'Vacation',
    },
  ]

  it('returns the block covering a proposed slot', () => {
    const hit = findBlockTimeForAppointment(
      'doc-1',
      '2026-09-01T10:00:00.000Z',
      '2026-09-01T10:30:00.000Z',
      blocks
    )
    expect(hit?.id).toBe('b1')
  })

  it('returns null when the slot is outside every block', () => {
    const hit = findBlockTimeForAppointment(
      'doc-1',
      '2026-09-01T17:00:00.000Z',
      '2026-09-01T17:30:00.000Z',
      blocks
    )
    expect(hit).toBeNull()
  })

  it('never matches another doctor’s block', () => {
    const hit = findBlockTimeForAppointment(
      'doc-2',
      '2026-09-01T10:00:00.000Z',
      '2026-09-01T10:30:00.000Z',
      blocks
    )
    expect(hit).toBeNull()
  })
})

describe('rangesOverlap', () => {
  it('is half-open — touching ranges do not overlap', () => {
    expect(
      rangesOverlap(
        '2026-09-01T09:00Z',
        '2026-09-01T10:00Z',
        '2026-09-01T10:00Z',
        '2026-09-01T11:00Z'
      )
    ).toBe(false)
    expect(
      rangesOverlap(
        '2026-09-01T09:00Z',
        '2026-09-01T10:01Z',
        '2026-09-01T10:00Z',
        '2026-09-01T11:00Z'
      )
    ).toBe(true)
  })
})
