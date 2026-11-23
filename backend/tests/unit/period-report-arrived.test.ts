/**
 * Final-fix V-7 (final review R3 #2) — "arrived" is written once, in the period report too.
 *
 * "Arrived" (checked in, in the chair, completed) is `ARRIVED_APPOINTMENT_STATUSES` in `@denel/utils`,
 * which the three Overview routes and the daily report's head count ask. The period report's "checked in"
 * figure was a third hand-written copy of the same three words inside the SQL, so a change to the set
 * would have left the period report saying something else about the same visits. It is built from the
 * shared set now. (What the report's "booked" counts is a different, documented measure and is not
 * touched here.)
 *
 * The filter itself is rendered and its parameters compared with the set; the service's source is read
 * to see that its figure is built from that filter and carries no list of its own. The real query runs
 * against a real Postgres in tests/integration/period-report-arrived.test.ts.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ARRIVED_APPOINTMENT_STATUSES } from '@denel/utils'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { arrivedAppointmentsWhere } from '../../src/lib/period-report-service'
import { BACKEND_SRC, codeLines } from './_source-scan'

describe('the period report builds "arrived" from the shared set (V-7)', () => {
  it('the filter is the arrived statuses, as parameters, and nothing else', () => {
    const { sql, params } = new PgDialect().sqlToQuery(arrivedAppointmentsWhere())

    expect(sql).toMatch(/"appointments"\."status" in \(\$1, \$2, \$3\)/)
    expect(params).toEqual([...ARRIVED_APPOINTMENT_STATUSES])
    // The members the Overview shows: the set cannot lose one unnoticed.
    expect(params).toEqual(expect.arrayContaining(['checked_in', 'in_chair', 'completed']))
    expect(params).toHaveLength(3)
  })

  it('the service builds its checked-in figure from the filter and writes no list of its own', () => {
    const code = codeLines(
      readFileSync(join(BACKEND_SRC, 'lib', 'period-report-service.ts'), 'utf8')
    )
      .map((line) => line.text)
      .join('\n')

    // The figure is a count of the visits that filter keeps…
    const buildsFromTheFilter =
      /checkedIn: sql<number>`COUNT\(\*\) FILTER \(WHERE \$\{arrivedAppointmentsWhere\(\)\}\)::int`/.test(
        code
      )
    expect(
      buildsFromTheFilter,
      'the checkedIn figure is not built from arrivedAppointmentsWhere()'
    ).toBe(true)
    // …and no spelling of the arrived statuses is left in the file.
    const handWritten = code.split('\n').filter((line) => /'checked_in'|'in_chair'/.test(line))
    expect(handWritten, 'a hand-written list of arrived statuses is back').toEqual([])
  })

  it('the scan can see a hand-written copy (so it cannot go blind)', () => {
    const old =
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a sample of the source line the scan must find, not a template
      "checkedIn: sql<number>`COUNT(*) FILTER (WHERE ${appointments.status} IN ('checked_in', 'in_chair', 'completed'))::int`,"
    expect(
      codeLines(old)
        .map((line) => line.text)
        .join('\n')
    ).toMatch(/'checked_in'|'in_chair'/)
  })
})
