/**
 * Final-fix V-7 (final review R3 #2) — the period report's "checked in" figure, against a real Postgres.
 *
 * The figure is `COUNT(*) FILTER (WHERE status IN (<the arrived statuses>))`, built from
 * `ARRIVED_APPOINTMENT_STATUSES` as parameters (it was the same three words written out inside the SQL).
 * This runs the real query: checked in, in the chair and completed count, nothing else does, and what the
 * report's "booked" counts is untouched (every visit of the window: a documented difference from the
 * Overview, which leaves out the cancelled and no-show ones).
 *
 * Runs in a `withRollback` sandbox, on a day far enough ahead that nothing else in the database is
 * booked on it, so the figures are exactly the visits made here.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/period-report-arrived.test.ts
 */
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { buildPeriodSummary } from '../../src/lib/period-report-service'
import { makeAppointment, makeDoctor, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

const DAY = '2097-03-14'

describe.skipIf(noDb)('the period report counts the visits that arrived [final-fix V-7]', () => {
  it('"checked in" is checked in, in the chair and completed; "booked" is still every visit of the window', async () => {
    await withRollback(async (tx) => {
      const patientId = await makePatient(tx, `IT Period ${randomUUID().slice(0, 8)}`)
      const doctorId = await makeDoctor(tx)
      const date = new Date(`${DAY}T10:00:00Z`)
      const statuses = [
        'scheduled',
        'confirmed',
        'rescheduled',
        'checked_in',
        'in_chair',
        'completed',
        'cancelled',
        'no_show',
        'no-show', // the spelling older rows carry
      ]
      for (const status of statuses)
        await makeAppointment(tx, { patientId, doctorId, status, date })

      const { ops } = await buildPeriodSummary(tx, DAY, DAY)

      expect(ops.appointmentsCheckedIn).toBe(3)
      // Unchanged: every row of the window, cancelled and no-show ones included.
      expect(ops.appointmentsBooked).toBe(statuses.length)
      expect(ops.appointmentsCancelled).toBe(1)
      expect(ops.appointmentsNoShow).toBe(2)
    })
  })

  it('a window with no visits is all zeros, not an error', async () => {
    await withRollback(async (tx) => {
      const { ops } = await buildPeriodSummary(tx, '2097-03-15', '2097-03-15')

      expect(ops.appointmentsCheckedIn).toBe(0)
      expect(ops.appointmentsBooked).toBe(0)
    })
  })
})
