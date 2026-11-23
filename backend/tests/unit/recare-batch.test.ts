/**
 * The nightly recare batch queues a reminder only for a patient who may be texted (Task 8.12, P2-32).
 *
 * The batch used to read every due plan and queue a reminder for it with no look at the patient
 * (`createdById` null: the system's own row), so a patient the clinic had archived, or who had asked
 * not to be contacted, was texted the recall. Now the plans are read joined to `patients` with
 * `contactablePatientsWhere()` (not opted out, not archived). A plan that is left out is NOT touched:
 * it stays `pending`, so Restore is instant — the first run after the patient comes back queues it.
 * (Task 8.9 closes, at send time, a system-made row whose patient was archived or opted out AFTER it
 * was queued; this is the other end.)
 *
 * The fake database answers a select by the table it starts from and, for the plans, behaves like
 * Postgres for the two flags: a condition on `patients` needs the join (without it Postgres refuses the
 * query), and the rows that come back are those whose patient has the flags the condition asks for. So
 * a batch that drops the condition, or the join, fails here for the right reason.
 */
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ db: null as unknown }))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
  },
  validateBackendEnv: vi.fn(),
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => state.db) }))

import { runRecareBatch } from '../../src/lib/cron/jobs/recare-batch'

const CTX = { jobId: 'recare-batch-nightly', firedAt: new Date(), source: 'manual', log: vi.fn() }

interface Fixture {
  id: string
  name: string
  archived: boolean
  doNotContact: boolean
}
const person = (id: string, over: Partial<Fixture> = {}): Fixture => ({
  id,
  name: `Name of ${id}`,
  archived: false,
  doNotContact: false,
  ...over,
})
const plan = (id: string, patientId: string) => ({
  id,
  patientId,
  nextAlertDate: new Date('2026-11-14T09:00:00Z'),
  templateId: null,
  customMessage: 'Time for your check-up.',
})

/** What a condition asks the two flags of the patients table to be (undefined = not asked). */
function flagsAsked(condition: unknown) {
  if (!condition) return {}
  const { sql, params } = new PgDialect().sqlToQuery(condition as never)
  const flagOf = (column: string) => {
    const marker = `"patients"."${column}" = $`
    const at = sql.indexOf(marker)
    return at < 0 ? undefined : params[Number.parseInt(sql.slice(at + marker.length), 10) - 1]
  }
  return { archived: flagOf('archived'), doNotContact: flagOf('doNotContact') }
}

interface Recorded {
  selects: Array<{ table: string; joins: string[]; wheres: unknown[] }>
  inserts: Array<{ table: string; rows: unknown[] }>
  updates: Array<{ table: string; values: unknown; where: unknown }>
}

function world(plans: ReturnType<typeof plan>[], people: Fixture[]) {
  const rec: Recorded = { selects: [], inserts: [], updates: [] }
  const answer = (entry: Recorded['selects'][number]): unknown[] => {
    switch (entry.table) {
      case 'recare_plans': {
        const asked = flagsAsked(entry.wheres[0])
        const mentionsPatients = asked.archived !== undefined || asked.doNotContact !== undefined
        if (mentionsPatients && !entry.joins.includes('patients'))
          throw new Error('missing FROM-clause entry for table "patients"')
        return plans.filter((p) => {
          if (!entry.joins.includes('patients')) return true
          const who = people.find((x) => x.id === p.patientId)
          return (
            !!who &&
            (asked.archived === undefined || who.archived === asked.archived) &&
            (asked.doNotContact === undefined || who.doNotContact === asked.doNotContact)
          )
        })
      }
      case 'patients':
        return people.map(({ id, name }) => ({ id, name }))
      default:
        return []
    }
  }
  const db = {
    select: () => ({
      from: (table: unknown) => {
        const entry: Recorded['selects'][number] = {
          table: getTableName(table as never),
          joins: [],
          wheres: [],
        }
        rec.selects.push(entry)
        const query: Record<string, unknown> = {
          innerJoin: (t: unknown) => {
            entry.joins.push(getTableName(t as never))
            return query
          },
          where: (w: unknown) => {
            entry.wheres.push(w)
            return query
          },
          // biome-ignore lint/suspicious/noThenProperty: a fake Drizzle query — awaitable as well as chainable.
          then: (res: (v: unknown[]) => unknown, rej?: (e: unknown) => unknown) => {
            try {
              return Promise.resolve(answer(entry)).then(res, rej)
            } catch (err) {
              return Promise.reject(err).then(res, rej)
            }
          },
        }
        return query
      },
    }),
    insert: (table: unknown) => ({
      values: async (rows: unknown) => {
        rec.inserts.push({
          table: getTableName(table as never),
          rows: Array.isArray(rows) ? rows : [rows],
        })
      },
    }),
    update: (table: unknown) => ({
      set: (values: unknown) => ({
        where: async (where: unknown) => {
          rec.updates.push({ table: getTableName(table as never), values, where })
        },
      }),
    }),
  }
  state.db = db
  return rec
}

afterEach(() => {
  state.db = null
})

describe('the recare batch queues only for a patient who may be texted (Task 8.12)', () => {
  it('a due plan of an ordinary patient is queued as the system’s own reminder, and the plan is marked alerted', async () => {
    const rec = world([plan('plan-1', 'p-1')], [person('p-1', { name: 'Ama Mensah' })])

    const result = await runRecareBatch(CTX as never)

    expect(rec.inserts).toEqual([
      {
        table: 'scheduled_reminders',
        rows: [
          expect.objectContaining({
            name: 'Recare — Ama Mensah',
            type: 'patient_specific',
            patientId: 'p-1',
            createdById: null,
          }),
        ],
      },
    ])
    expect(rec.updates).toHaveLength(1)
    expect(rec.updates[0]).toMatchObject({
      table: 'recare_plans',
      values: expect.objectContaining({ status: 'alerted' }),
    })
    expect(result?.details).toMatchObject({ queued: 1 })
  })

  it('reads the plans joined to the patients, asking archived = false and doNotContact = false', async () => {
    const rec = world([plan('plan-1', 'p-1')], [person('p-1')])

    await runRecareBatch(CTX as never)

    const read = rec.selects.find((s) => s.table === 'recare_plans')
    expect(read?.joins).toEqual(['patients'])
    expect(flagsAsked(read?.wheres[0])).toEqual({ archived: false, doNotContact: false })
  })

  it('a due plan of an archived or do-not-contact patient queues nothing', async () => {
    const rec = world(
      [plan('plan-a', 'p-archived'), plan('plan-d', 'p-optout'), plan('plan-b', 'p-both')],
      [
        person('p-archived', { archived: true }),
        person('p-optout', { doNotContact: true }),
        person('p-both', { archived: true, doNotContact: true }),
      ]
    )

    const result = await runRecareBatch(CTX as never)

    expect(rec.inserts).toEqual([])
    // The plans are not touched either: they stay pending, so a Restore is instant.
    expect(rec.updates).toEqual([])
    expect(result?.summary).toBe(
      'no recare plans due in the next 3 days for patients who may be texted'
    )
  })

  it('queues the ones who may be texted and leaves the others pending', async () => {
    const rec = world(
      [plan('plan-ok', 'p-1'), plan('plan-a', 'p-archived'), plan('plan-d', 'p-optout')],
      [
        person('p-1'),
        person('p-archived', { archived: true }),
        person('p-optout', { doNotContact: true }),
      ]
    )

    await runRecareBatch(CTX as never)

    expect(rec.inserts).toHaveLength(1)
    expect(rec.inserts[0].rows).toEqual([expect.objectContaining({ patientId: 'p-1' })])
    const flipped = new PgDialect().sqlToQuery(rec.updates[0].where as never).params
    expect(flipped).toContain('plan-ok')
    expect(flipped).not.toContain('plan-a')
    expect(flipped).not.toContain('plan-d')
  })

  it('a patient who is restored is queued by the next run: nothing was stored while archived', async () => {
    const archived = person('p-1', { archived: true })
    const rec = world([plan('plan-1', 'p-1')], [archived])
    await runRecareBatch(CTX as never)
    expect(rec.inserts).toEqual([])

    archived.archived = false
    await runRecareBatch(CTX as never)

    expect(rec.inserts).toHaveLength(1)
    expect(rec.inserts[0].rows).toEqual([expect.objectContaining({ patientId: 'p-1' })])
  })
})
