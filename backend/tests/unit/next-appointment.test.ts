/**
 * A patient's next appointment (Task 8.9: P2-37), DB-free: the query it asks.
 *
 * What a real Postgres answers is proved in tests/integration/scheduled-reminder-claim.test.ts. Here the
 * database is a recorder, so the three conditions of the question are pinned in the SQL itself: this
 * patient's visits, after `now`, that the patient has not yet arrived for — and the earliest one.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { PRE_ARRIVAL_APPOINTMENT_STATUSES } from '../../src/lib/appointment-status'
import { nextAppointmentOf } from '../../src/lib/next-appointment'

const NOW = new Date('2026-11-10T12:00:00Z')

function recorder(answer: unknown[]) {
  const asked: { fields?: unknown; where?: unknown; order?: unknown; limit?: number } = {}
  const db = {
    select: (fields: unknown) => {
      asked.fields = fields
      return {
        from: () => ({
          where: (where: unknown) => {
            asked.where = where
            return {
              orderBy: (order: unknown) => {
                asked.order = order
                return {
                  limit: async (n: number) => {
                    asked.limit = n
                    return answer
                  },
                }
              },
            }
          },
        }),
      }
    },
  }
  return { db, asked }
}

const render = (fragment: unknown) => new PgDialect().sqlToQuery(fragment as never)

describe('nextAppointmentOf', () => {
  it('asks for this patient’s visits after now that they have not arrived for, earliest first, one row', async () => {
    const { db, asked } = recorder([])

    await nextAppointmentOf(db as never, 'p-1', NOW)

    const { sql, params } = render(asked.where)
    const bare = sql.replace(/"appointments"\./g, '')
    expect(bare).toMatch(/"patientId" = \$1/)
    expect(bare).toMatch(/"date" > \$2/)
    expect(bare).toMatch(/"status" in \(\$3(, \$\d+)*\)/)
    expect(params[0]).toBe('p-1')
    expect(params[1]).toBe(NOW.toISOString())
    // The statuses are the server's pre-arrival set, each once.
    expect(params.slice(2).sort()).toEqual([...PRE_ARRIVAL_APPOINTMENT_STATUSES].sort())
    expect(render(asked.order).sql.replace(/"appointments"\./g, '')).toBe('"date" asc')
    expect(asked.limit).toBe(1)
    expect(Object.keys(asked.fields as object)).toEqual(['date'])
  })

  it('is the date of the first row, or null when there is none', async () => {
    const date = new Date('2026-11-12T07:50:00Z')

    expect(await nextAppointmentOf(recorder([{ date }]).db as never, 'p-1', NOW)).toEqual(date)
    expect(await nextAppointmentOf(recorder([]).db as never, 'p-1', NOW)).toBeNull()
  })

  it('the statuses it counts are the ones a patient has not yet arrived for', () => {
    expect([...PRE_ARRIVAL_APPOINTMENT_STATUSES].sort()).toEqual(
      ['booked', 'confirmed', 'rescheduled', 'scheduled', 'unconfirmed'].sort()
    )
  })
})
