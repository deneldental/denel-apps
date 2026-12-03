/**
 * Task 8.22-E fix round 1 (I-1, P2-225) — a completion's label is STORED, whichever writer logs the completion first.
 *
 * The Completed tab names a row by `activity_completions.label` ("Ama Mensah — Six-month check-up"). A recare plan
 * completed from the Overview goes through two writers in turn: `PATCH /api/recare/:id` logs the completion itself
 * with NO label (`routes/recare.ts`: a completion from any surface lands in the log), and only then the card posts
 * `POST /api/activities/complete` with the label it built. `recordCompletion` is idempotent per (type, refId) and used
 * to hand back the first, label-less row untouched, so the label the card sent was dropped and the row still read
 * "Recare" with no patient and no job (the portal test of the card can only prove what the card SENDS).
 *
 * A label that is missing is now filled by a later caller; a label that is stored is never replaced. The database is
 * faked as one small table, every write is recorded and its WHERE read as SQL (the style of
 * `role-service-scopes.test.ts`), so the guard that keeps two writers from overwriting each other is pinned too.
 */
import { getTableName, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { recordCompletion } from '../../src/lib/activity-completions-service'

type Row = {
  id: string
  activityType: string
  refId: string | null
  label: string | null
  completedById: string | null
  completedAt: Date
}

type Write = {
  op: 'insert' | 'update'
  table: string
  values: Record<string, unknown>
  where?: SQL
}

const dialect = new PgDialect()

/**
 * `activity_completions` as an in-memory table. `findFirst` matches the (type, refId) the lookup's WHERE carries, as the
 * database would; `raceLost` makes the guarded UPDATE match no row, as it does when another caller filled the label
 * between the read and the write.
 */
function fakeDb(opts: { raceLost?: boolean } = {}) {
  const rows: Row[] = []
  const writes: Write[] = []
  const db = {
    query: {
      activityCompletions: {
        findFirst: async ({ where }: { where: SQL }) => {
          const { params } = dialect.sqlToQuery(where)
          return rows.find((r) => r.activityType === params[0] && r.refId === params[1])
        },
      },
    },
    insert: (table: Parameters<typeof getTableName>[0]) => ({
      values: (values: Record<string, unknown>) => ({
        returning: async () => {
          writes.push({ op: 'insert', table: getTableName(table), values })
          const row = {
            id: `row-${rows.length + 1}`,
            completedAt: new Date('2026-12-03T09:00:00Z'),
            ...values,
          } as Row
          rows.push(row)
          return [{ ...row }]
        },
      }),
    }),
    update: (table: Parameters<typeof getTableName>[0]) => ({
      set: (values: Record<string, unknown>) => ({
        where: (where: SQL) => ({
          returning: async () => {
            writes.push({ op: 'update', table: getTableName(table), values, where })
            if (opts.raceLost) return []
            const row = rows[0]
            Object.assign(row, values)
            return [{ ...row }]
          },
        }),
      }),
    }),
  }
  return { db: db as never, rows, writes }
}

const PLAN = '3f0b1c7e-0000-4000-8000-000000000001'
const OTHER_PLAN = '3f0b1c7e-0000-4000-8000-000000000002'
const LABEL = 'Ama Mensah — Six-month check-up'

describe('recordCompletion: a missing label is filled by a later caller', () => {
  it('a recare completion the route logged with no label takes the label the card sends next', async () => {
    const { db, rows, writes } = fakeDb()
    const first = await recordCompletion(db, {
      activityType: 'recare',
      refId: PLAN,
      completedById: 'user-1',
    })
    expect(first.label).toBeNull()

    const second = await recordCompletion(db, {
      activityType: 'recare',
      refId: PLAN,
      label: LABEL,
      completedById: 'user-1',
    })

    // Still ONE row, and it is the stored row that now holds the label (not only the answer).
    expect(second.id).toBe(first.id)
    expect(second.label).toBe(LABEL)
    expect(rows).toHaveLength(1)
    expect(rows[0].label).toBe(LABEL)
    expect(writes.filter((w) => w.op === 'insert')).toHaveLength(1)
  })

  it('writes only the label: who completed it, and when, stay as the first writer left them', async () => {
    const { db, rows, writes } = fakeDb()
    await recordCompletion(db, { activityType: 'recare', refId: PLAN, completedById: 'user-1' })
    const filled = await recordCompletion(db, {
      activityType: 'recare',
      refId: PLAN,
      label: LABEL,
      completedById: 'user-2',
    })

    expect(writes.filter((w) => w.op === 'update').map((w) => w.values)).toEqual([{ label: LABEL }])
    expect(filled.completedById).toBe('user-1')
    expect(rows[0].completedAt).toEqual(new Date('2026-12-03T09:00:00Z'))
  })

  it('fills only a label that is still empty, and says so in the UPDATE, so two writers cannot overwrite each other', async () => {
    const { db, writes } = fakeDb()
    const first = await recordCompletion(db, {
      activityType: 'recare',
      refId: PLAN,
      completedById: 'user-1',
    })
    await recordCompletion(db, {
      activityType: 'recare',
      refId: PLAN,
      label: LABEL,
      completedById: 'user-1',
    })

    const update = writes.find((w) => w.op === 'update')
    if (!update?.where) throw new Error('no UPDATE with a WHERE was made')
    expect(update.table).toBe('activity_completions')
    const { sql, params } = dialect.sqlToQuery(update.where)
    expect(sql).toBe(
      '("activity_completions"."id" = $1 and "activity_completions"."label" is null)'
    )
    expect(params).toEqual([first.id])
  })

  it('answers with the row it read when another caller filled the label first, and does not throw', async () => {
    const { db, writes } = fakeDb({ raceLost: true })
    const first = await recordCompletion(db, {
      activityType: 'recare',
      refId: PLAN,
      completedById: 'user-1',
    })

    const second = await recordCompletion(db, {
      activityType: 'recare',
      refId: PLAN,
      label: LABEL,
      completedById: 'user-1',
    })

    expect(writes.filter((w) => w.op === 'update')).toHaveLength(1)
    expect(second.id).toBe(first.id)
  })
})

describe('recordCompletion: a label that is stored is never replaced', () => {
  it('a second caller with another label changes nothing and makes no write', async () => {
    const { db, rows, writes } = fakeDb()
    const first = await recordCompletion(db, {
      activityType: 'recare',
      refId: PLAN,
      label: LABEL,
      completedById: 'user-1',
    })

    const second = await recordCompletion(db, {
      activityType: 'recare',
      refId: PLAN,
      label: 'Somebody Else — Another job',
      completedById: 'user-2',
    })

    expect(second.id).toBe(first.id)
    expect(second.label).toBe(LABEL)
    expect(rows).toHaveLength(1)
    expect(rows[0].label).toBe(LABEL)
    expect(writes.map((w) => w.op)).toEqual(['insert'])
  })
})

describe('recordCompletion: a call that gives no label changes nothing', () => {
  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an empty text', ''],
    ['blank spaces', '   '],
  ])('%s leaves a label-less row as it is', async (_what, label) => {
    const { db, rows, writes } = fakeDb()
    const first = await recordCompletion(db, {
      activityType: 'recare',
      refId: PLAN,
      completedById: 'user-1',
    })

    const second = await recordCompletion(db, {
      activityType: 'recare',
      refId: PLAN,
      label,
      completedById: 'user-1',
    })

    expect(second.id).toBe(first.id)
    expect(second.label).toBeNull()
    expect(rows[0].label).toBeNull()
    expect(writes.map((w) => w.op)).toEqual(['insert'])
  })

  it('a later caller with a real label still fills it after a blank one was ignored', async () => {
    const { db, rows } = fakeDb()
    await recordCompletion(db, { activityType: 'recare', refId: PLAN, completedById: 'user-1' })
    await recordCompletion(db, { activityType: 'recare', refId: PLAN, label: '   ' })

    await recordCompletion(db, { activityType: 'recare', refId: PLAN, label: LABEL })

    expect(rows[0].label).toBe(LABEL)
  })
})

describe('recordCompletion: what it did before is unchanged', () => {
  it('the first call for an item inserts the row with the label it was given', async () => {
    const { db, rows, writes } = fakeDb()

    const row = await recordCompletion(db, {
      activityType: 'patient_reminder',
      refId: PLAN,
      label: LABEL,
      completedById: 'user-1',
    })

    expect(row.label).toBe(LABEL)
    expect(rows).toHaveLength(1)
    expect(writes.map((w) => w.op)).toEqual(['insert'])
  })

  it('a second item is a second row: a label is never filled into another item’s row', async () => {
    const { db, rows } = fakeDb()
    await recordCompletion(db, { activityType: 'recare', refId: PLAN, completedById: 'user-1' })

    await recordCompletion(db, {
      activityType: 'recare',
      refId: OTHER_PLAN,
      label: LABEL,
      completedById: 'user-1',
    })

    expect(rows).toHaveLength(2)
    expect(rows[0].label).toBeNull()
    expect(rows[1].label).toBe(LABEL)
  })

  it('an item with no id of its own is a new row every time: there is nothing to match it with', async () => {
    const { db, rows, writes } = fakeDb()

    await recordCompletion(db, { activityType: 'birthday', label: 'A', completedById: 'user-1' })
    await recordCompletion(db, { activityType: 'birthday', label: 'B', completedById: 'user-1' })

    expect(rows.map((r) => r.label)).toEqual(['A', 'B'])
    expect(writes.map((w) => w.op)).toEqual(['insert', 'insert'])
  })
})
