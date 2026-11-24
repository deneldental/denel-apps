/**
 * The nightly `payment-plan-overdue` job, with the database as a stand-in (Task 8.21-A, P2-171).
 *
 * The job failed whenever it had an installment to flag: it named the due items with an `sql` array, which Drizzle
 * sends as a ROW (`ANY(($3, $4, $5))`), and Postgres refuses it. The real-database proof is
 * tests/integration/payment-plan-overdue-job.test.ts; this file pins what a real database cannot show on one
 * connection: the SHAPE of the statements, that the flip is guarded by `status = 'pending'`, that reminders come
 * only from the rows THIS run flipped (another process may have taken some between the read and the write), that
 * the plan status is refreshed once per plan, and that all of it runs on ONE transaction.
 *
 * Fix round 1: the job also RECONCILES. A plan made with a past start date has its installments written `overdue`
 * by `createPlan`, so nothing is ever `pending` for the job to flag on it, and its own status used to stay `activated`
 * (the overdue card and the reminder read the stored status). Every night the job refreshes each non-archived plan
 * that is `activated` while one of its installments is `overdue`, also on a night when nothing is pending.
 *
 * Fix round 2: the job deals only with LIVE plans, in both steps: not archived, stored `activated` or `overdue`, with an
 * OPEN master invoice (fix round 3: `issued` or `partially_paid`, an open receivable; a draft, void, written-off or paid
 * master is out). The items of any other plan stay `pending`, get no reminder, and their plan is not refreshed
 * (`refreshPlanStatus` would make a draft, void, written-off or paid master `completed` and re-derive a cancelled plan).
 * The database cannot be asked here which rows a condition keeps, so each skipped case is pinned by the SQL
 * that skips it, in the read of each step; the real-database twin of every case is in
 * tests/integration/payment-plan-overdue-job.test.ts.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  const state = {
    /** What the candidate read answers (pending items dated before today, with their plan's patient). */
    due: [] as Array<Record<string, unknown>>,
    /** The ids the UPDATE reports as flipped; null = every id it was asked to flip. */
    flipped: null as string[] | null,
    /** What the reconcile read answers: the plans that are `activated` while an installment is `overdue`. */
    stale: [] as Array<{ id: string }>,
    /** What each read was asked: its joins (in order) and its condition. */
    selectJoins: [] as Array<{ kind: string; table: unknown; on: unknown }>,
    selectWhere: undefined as unknown,
    reconcileJoins: [] as Array<{ kind: string; table: unknown; on: unknown }>,
    reconcileWhere: undefined as unknown,
    updateWhere: undefined as unknown,
    updateSet: undefined as unknown,
    inserted: [] as Array<Array<Record<string, unknown>>>,
    transactions: 0,
    /** Anything done on the pool instead of the transaction. */
    onThePool: [] as string[],
  }
  type Join = { kind: string; table: unknown; on: unknown }
  /** A read: any number of joins, then a condition, then a limit. It remembers the joins and the condition. */
  const reader = (rows: () => unknown[], remember: (joins: Join[], condition: unknown) => void) => {
    const joins: Join[] = []
    const builder = {
      from: (_table?: unknown) => builder,
      innerJoin: (table: unknown, on: unknown) => {
        joins.push({ kind: 'inner', table, on })
        return builder
      },
      leftJoin: (table: unknown, on: unknown) => {
        joins.push({ kind: 'left', table, on })
        return builder
      },
      where: (condition: unknown) => {
        remember(joins, condition)
        return { limit: async (_n?: number) => rows() }
      },
    }
    return builder
  }
  const tx = {
    select: (_fields?: unknown) =>
      reader(
        () => state.due,
        (joins, condition) => {
          state.selectJoins = joins
          state.selectWhere = condition
        }
      ),
    selectDistinct: (_fields?: unknown) =>
      reader(
        () => state.stale,
        (joins, condition) => {
          state.reconcileJoins = joins
          state.reconcileWhere = condition
        }
      ),
    update: (_table?: unknown) => ({
      set: (values: unknown) => {
        state.updateSet = values
        return {
          where: (condition: unknown) => {
            state.updateWhere = condition
            return {
              returning: async () => {
                const ids = state.flipped ?? state.due.map((row) => row.id as string)
                return ids.map((id) => ({ id }))
              },
            }
          },
        }
      },
    }),
    insert: (_table?: unknown) => ({
      values: async (rows: Array<Record<string, unknown>>) => {
        state.inserted.push(rows)
      },
    }),
  }
  // The pool answers like the transaction but remembers that it was used: a job that does not open a transaction
  // still runs here, so each test fails only for its own reason.
  const pool = {
    transaction: async <T>(callback: (handle: typeof tx) => Promise<T>) => {
      state.transactions += 1
      return callback(tx)
    },
    select: (fields?: unknown) => {
      state.onThePool.push('select')
      return tx.select(fields)
    },
    selectDistinct: (fields?: unknown) => {
      state.onThePool.push('selectDistinct')
      return tx.selectDistinct(fields)
    },
    update: (table?: unknown) => {
      state.onThePool.push('update')
      return tx.update(table)
    },
    insert: (table?: unknown) => {
      state.onThePool.push('insert')
      return tx.insert(table)
    },
  }
  return { state, tx, pool }
})

vi.mock('../../src/config/env', () => ({
  env: { DATABASE_URL: 'postgresql://localhost:5432/test', NODE_ENV: 'test' },
}))
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => fake.pool) }))
vi.mock('../../src/lib/payment-plan-service', () => ({
  refreshPlanStatus: vi.fn(async () => undefined),
}))

import { runPaymentPlanOverdue } from '../../src/lib/cron/jobs/payment-plan-overdue'
import type { JobContext } from '../../src/lib/cron/types'
import { refreshPlanStatus } from '../../src/lib/payment-plan-service'

const NOW = new Date('2026-11-24T04:00:00Z')
const dialect = new PgDialect()
const ctx: JobContext = {
  jobId: 'payment-plan-overdue',
  firedAt: NOW,
  source: 'manual',
  log: () => undefined,
}

/** A pending item dated before today, as the candidate read returns it. */
const due = (id: string, planId: string, sequence: number, over: Record<string, unknown> = {}) => ({
  id,
  planId,
  sequence,
  expectedDate: '2026-11-02',
  expectedAmount: 75_000,
  patientId: `patient-of-${planId}`,
  ...over,
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  fake.state.due = []
  fake.state.flipped = null
  fake.state.stale = []
  fake.state.selectJoins = []
  fake.state.selectWhere = undefined
  fake.state.reconcileJoins = []
  fake.state.reconcileWhere = undefined
  fake.state.updateWhere = undefined
  fake.state.updateSet = undefined
  fake.state.inserted = []
  fake.state.transactions = 0
  fake.state.onThePool = []
})
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('runPaymentPlanOverdue', () => {
  it('names the items to flip with an IN list of separate parameters, never an ANY(row) (P2-171)', async () => {
    fake.state.due = [due('i1', 'plan-a', 1), due('i2', 'plan-a', 2), due('i3', 'plan-a', 3)]

    await runPaymentPlanOverdue(ctx)

    const { sql, params } = dialect.sqlToQuery(fake.state.updateWhere as never)
    expect(sql.toLowerCase()).not.toContain('any(')
    expect(sql).toContain('"id" in ($2, $3, $4)')
    expect(params).toEqual(['pending', 'i1', 'i2', 'i3'])
    expect(fake.state.updateSet).toEqual({ status: 'overdue' })
  })

  it('flips only items that are still pending when it writes (another process may have moved one since the read)', async () => {
    fake.state.due = [due('i1', 'plan-a', 1)]

    await runPaymentPlanOverdue(ctx)

    const { sql, params } = dialect.sqlToQuery(fake.state.updateWhere as never)
    expect(sql).toContain('"status" = $1')
    expect(params[0]).toBe('pending')
  })

  it('looks for pending items dated strictly before today (UTC), nothing due today', async () => {
    fake.state.due = [due('i1', 'plan-a', 1)]

    await runPaymentPlanOverdue(ctx)

    const { sql, params } = dialect.sqlToQuery(fake.state.selectWhere as never)
    expect(sql).toContain('"status" = $1')
    expect(sql).toContain('"expected_date" < $2::date')
    // The first two parameters are the item's own conditions; the plan's follow (the live-plan tests below).
    expect(params.slice(0, 2)).toEqual(['pending', '2026-11-24'])
  })

  it('queues a reminder only for the items it flipped itself, and counts only those', async () => {
    fake.state.due = [
      due('i1', 'plan-a', 1),
      due('i2', 'plan-a', 2, { expectedDate: '2026-11-09' }),
      due('i3', 'plan-b', 1),
    ]
    // Someone else took i2 between the read and the write: the UPDATE reports two rows.
    fake.state.flipped = ['i1', 'i3']

    const result = await runPaymentPlanOverdue(ctx)

    const reminders = fake.state.inserted.flat()
    expect(reminders.map((r) => r.notes)).toEqual([
      'Plan plan-a · expected 2026-11-02',
      'Plan plan-b · expected 2026-11-02',
    ])
    expect(result.details).toEqual({ flagged: 2, reminders: 2, plans: 2, reconciled: 0 })
  })

  it('queues one reminder per flipped item, in the shape it always had', async () => {
    fake.state.due = [due('i1', 'plan-a', 3, { expectedAmount: 12_345 })]

    const result = await runPaymentPlanOverdue(ctx)

    expect(fake.state.inserted).toHaveLength(1)
    expect(fake.state.inserted[0]).toEqual([
      {
        patientId: 'patient-of-plan-a',
        title: 'Payment plan installment #3 overdue (GHS 123.45)',
        notes: 'Plan plan-a · expected 2026-11-02',
        reminderDate: NOW,
        status: 'pending',
        createdById: null,
      },
    ])
    expect(result.summary).toBe(
      'flagged 1 overdue items, queued 1 reminders, refreshed 1 plans, reconciled 0 plans'
    )
  })

  it('refreshes the stored status of each plan it touched, once, on the transaction', async () => {
    fake.state.due = [
      due('i1', 'plan-a', 1),
      due('i2', 'plan-a', 2),
      due('i3', 'plan-a', 3),
      due('i4', 'plan-b', 1),
    ]

    const result = await runPaymentPlanOverdue(ctx)

    expect(vi.mocked(refreshPlanStatus).mock.calls).toEqual([
      [fake.tx, 'plan-a'],
      [fake.tx, 'plan-b'],
    ])
    expect(result.details).toEqual({ flagged: 4, reminders: 4, plans: 2, reconciled: 0 })
  })

  it('does not refresh a plan none of whose due items it flipped', async () => {
    fake.state.due = [due('i1', 'plan-a', 1), due('i2', 'plan-b', 1)]
    fake.state.flipped = ['i1']

    await runPaymentPlanOverdue(ctx)

    expect(vi.mocked(refreshPlanStatus).mock.calls).toEqual([[fake.tx, 'plan-a']])
  })

  it('does everything on ONE transaction: nothing is read or written on the pool', async () => {
    fake.state.due = [due('i1', 'plan-a', 1), due('i2', 'plan-b', 1)]
    fake.state.stale = [{ id: 'plan-c' }]

    await runPaymentPlanOverdue(ctx)

    expect(fake.state.transactions).toBe(1)
    expect(fake.state.onThePool).toEqual([])
    // The reconciled plan is refreshed on the transaction too.
    expect(vi.mocked(refreshPlanStatus).mock.calls.map(([handle]) => handle)).toEqual([
      fake.tx,
      fake.tx,
      fake.tx,
    ])
  })

  it('with nothing due and nothing to reconcile it flips, queues and refreshes nothing', async () => {
    const result = await runPaymentPlanOverdue(ctx)

    expect(result).toEqual({ summary: 'no overdue items' })
    expect(fake.state.updateWhere).toBeUndefined()
    expect(fake.state.inserted).toEqual([])
    expect(refreshPlanStatus).not.toHaveBeenCalled()
    // It did look for plans to reconcile: finding none is what makes the night quiet.
    expect(fake.state.reconcileWhere).toBeDefined()
  })

  it('when another process flipped every item first, it queues nothing and refreshes nothing', async () => {
    fake.state.due = [due('i1', 'plan-a', 1)]
    fake.state.flipped = []

    const result = await runPaymentPlanOverdue(ctx)

    expect(fake.state.inserted).toEqual([])
    expect(refreshPlanStatus).not.toHaveBeenCalled()
    expect(result.details).toEqual({ flagged: 0, reminders: 0, plans: 0, reconciled: 0 })
  })
})

describe('runPaymentPlanOverdue: reconciling a plan that is activated while an installment is overdue', () => {
  it('refreshes such a plan even when nothing is pending, and says so (the early return no longer skips it)', async () => {
    fake.state.stale = [{ id: 'plan-k' }]

    const result = await runPaymentPlanOverdue(ctx)

    expect(vi.mocked(refreshPlanStatus).mock.calls).toEqual([[fake.tx, 'plan-k']])
    expect(result.summary).toBe(
      'flagged 0 overdue items, queued 0 reminders, refreshed 0 plans, reconciled 1 plans'
    )
    expect(result.details).toEqual({ flagged: 0, reminders: 0, plans: 0, reconciled: 1 })
    // Nothing was flagged and no reminder queued: the reconcile writes only through refreshPlanStatus.
    expect(fake.state.updateWhere).toBeUndefined()
    expect(fake.state.inserted).toEqual([])
  })

  it('refreshes the plans it flagged first, then the ones it reconciles, each once, and counts them apart', async () => {
    fake.state.due = [due('i1', 'plan-a', 1), due('i2', 'plan-a', 2)]
    fake.state.stale = [{ id: 'plan-k' }, { id: 'plan-m' }]

    const result = await runPaymentPlanOverdue(ctx)

    expect(vi.mocked(refreshPlanStatus).mock.calls).toEqual([
      [fake.tx, 'plan-a'],
      [fake.tx, 'plan-k'],
      [fake.tx, 'plan-m'],
    ])
    expect(result.details).toEqual({ flagged: 2, reminders: 2, plans: 1, reconciled: 2 })
    // Only the flagged items have a reminder: a reconciled plan's installments were flagged long ago.
    expect(fake.state.inserted.flat()).toHaveLength(2)
  })

  it('asks only for live plans that are activated and hold an overdue installment', async () => {
    await runPaymentPlanOverdue(ctx)

    const { sql, params } = dialect.sqlToQuery(fake.state.reconcileWhere as never)
    expect(sql).toContain('"payment_plans"."status" = $1')
    expect(sql).toContain('"payment_plans"."archived" = $2')
    expect(sql).toContain('"payment_plan_schedule_items"."status" = $3')
    expect(sql).toContain('"invoices"."status" in ($4, $5)')
    expect(params).toEqual(['activated', false, 'overdue', 'issued', 'partially_paid'])
  })
})

/**
 * Fix round 2: the job deals only with LIVE plans. Each skipped case is pinned by the condition that skips it, in the
 * read of the flag step and in the read of the reconcile (the database cannot be asked here which rows a condition
 * keeps: tests/integration/payment-plan-overdue-job.test.ts runs every case for real).
 */
describe('runPaymentPlanOverdue: only live plans (fix round 2)', () => {
  const render = (condition: unknown) => dialect.sqlToQuery(condition as never)
  const onText = (join?: { on: unknown }) => (join ? render(join.on).sql : '')

  /** Run once with an item due, so both reads are made. */
  async function reads() {
    fake.state.due = [due('i1', 'plan-a', 1)]
    await runPaymentPlanOverdue(ctx)
    return {
      flag: render(fake.state.selectWhere),
      flagJoins: fake.state.selectJoins,
      reconcile: render(fake.state.reconcileWhere),
      reconcileJoins: fake.state.reconcileJoins,
    }
  }

  it.each([
    ['a draft master invoice', 'draft'],
    ['a void master invoice', 'void'],
    ['a written-off master invoice', 'written_off'],
    ['a paid master invoice (a settled plan)', 'paid'],
  ])('a plan with %s is skipped in both steps: only an open master (issued or partially_paid) is live', async (_label, status) => {
    const { flag, reconcile } = await reads()

    for (const read of [flag, reconcile]) {
      expect(read.sql).toMatch(/"invoices"\."status" in \(\$\d+, \$\d+\)/)
      expect(read.params).toEqual(expect.arrayContaining(['issued', 'partially_paid']))
      expect(read.params).not.toContain(status)
    }
  })

  it('a plan with no master invoice is skipped in both steps (the invoice must exist)', async () => {
    const { flag, flagJoins, reconcileJoins } = await reads()

    // The flag step looks the master up with a left join and requires a row; the reconcile joins it inner.
    const masterOfFlag = flagJoins.find((join) => onText(join).includes('"invoices"."id"'))
    expect(masterOfFlag?.kind).toBe('left')
    expect(onText(masterOfFlag)).toBe('"invoices"."id" = "payment_plans"."invoice_id"')
    expect(flag.sql).toContain('"invoices"."id" is not null')
    const masterOfReconcile = reconcileJoins.find((join) =>
      onText(join).includes('"invoices"."id"')
    )
    expect(masterOfReconcile?.kind).toBe('inner')
    expect(onText(masterOfReconcile)).toBe('"invoices"."id" = "payment_plans"."invoice_id"')
  })

  it('an archived plan is skipped in both steps', async () => {
    const { flag, reconcile } = await reads()

    expect(flag.sql).toMatch(/"payment_plans"\."archived" = \$\d+/)
    expect(flag.params).toContain(false)
    expect(reconcile.sql).toMatch(/"payment_plans"\."archived" = \$\d+/)
    expect(reconcile.params).toContain(false)
  })

  it.each([
    ['a paused plan', 'paused'],
    ['a completed plan', 'completed'],
    ['a cancelled plan', 'cancelled'],
    ['an outstanding plan', 'outstanding'],
    ['a defaulted plan', 'defaulted'],
    ['a rejected plan', 'rejected'],
  ])('%s is skipped in both steps: the flag step takes only activated and overdue, the reconcile only activated', async (_label, status) => {
    const { flag, reconcile } = await reads()

    expect(flag.sql).toMatch(/"payment_plans"\."status" in \(\$\d+, \$\d+\)/)
    expect(flag.params).toContain('activated')
    expect(flag.params).toContain('overdue')
    expect(flag.params).not.toContain(status)
    expect(reconcile.sql).toMatch(/"payment_plans"\."status" = \$\d+/)
    expect(reconcile.params).toContain('activated')
    expect(reconcile.params).not.toContain(status)
  })

  it('the conditions of the flag step are, in full: pending, before today, live', async () => {
    const { flag } = await reads()

    expect(flag.params).toEqual([
      'pending',
      '2026-11-24',
      false,
      'activated',
      'overdue',
      'issued',
      'partially_paid',
    ])
  })

  it('refreshes only plans that passed those reads: the flagged ones and the reconciled ones, nothing else', async () => {
    fake.state.due = [due('i1', 'plan-a', 1)]
    fake.state.stale = [{ id: 'plan-k' }]

    await runPaymentPlanOverdue(ctx)

    expect(vi.mocked(refreshPlanStatus).mock.calls).toEqual([
      [fake.tx, 'plan-a'],
      [fake.tx, 'plan-k'],
    ])
  })
})
