/**
 * Task 8.21-B, B-2 (register P2-167) — `appendInvoiceToPlan`: the one place an issued invoice's lines are added
 * to the treatment plan the invoice names (DB-free; the same rules run against a real Postgres in
 * tests/integration/plan-supplemental-estimate.test.ts).
 *
 * The doctor's "Create Supplemental Estimate" stores the plan's id on the estimate (`invoices.treatmentPlanId`).
 * When the estimate is issued, its lines become pending items of THAT plan and the plan's total goes up by
 * what they cost. The plan must be the same patient's and still be one that is going on (`created`,
 * `presented`, `accepted`, `in_progress`); anything else (a missing plan, another patient's, a draft, a
 * completed or declined one) is "not appendable" and the helper answers null, writing nothing, so the caller
 * does what it always did (a plan of its own).
 */
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import {
  APPENDABLE_PLAN_STATUSES,
  appendInvoiceToPlan,
  findAppendablePlan,
  supplementChanges,
} from '../../src/lib/plan-supplement'

const PLAN_ID = '11111111-1111-4111-8111-111111111111'
const PATIENT = 'patient-1'

type Plan = { id: string; patientId: string; status: string; totalEstimated: number; title: string }
const planOf = (over: Partial<Plan> = {}): Plan => ({
  id: PLAN_ID,
  patientId: PATIENT,
  status: 'accepted',
  totalEstimated: 25000,
  title: 'Plan A',
  ...over,
})

const LINES = [
  { description: 'Consultation', serviceId: 'svc-1', lineTotal: 10000 },
  { description: 'Scaling', serviceId: 'svc-2', lineTotal: 15000 },
]

type Log = {
  /** `table:strength` of every `.for(...)` a read was given. */
  locks: string[]
  /** What each insert stored, by table. */
  inserts: Array<{ table: string; rows: unknown }>
  /** What each update set, by table. */
  updates: Array<{ table: string; set: Record<string, unknown> }>
  reads: string[]
}

/** A transaction handle that answers the plan read, the sort-order read, and remembers what was written. */
function fakeTx(opts: { plan?: Plan; lastSortOrder?: number; transaction?: boolean }) {
  const log: Log = { locks: [], inserts: [], updates: [], reads: [] }
  const tx = {
    select: () => ({
      from: (table: unknown) => {
        const name = getTableName(table as never)
        log.reads.push(name)
        const builder: Record<string, unknown> = {}
        builder.where = () => builder
        builder.limit = () => builder
        builder.for = (strength: string) => {
          log.locks.push(`${name}:${strength}`)
          return builder
        }
        // biome-ignore lint/suspicious/noThenProperty: the stand-in is drizzle's awaitable query builder
        builder.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
          Promise.resolve(
            name === 'treatment_plans'
              ? opts.plan
                ? [opts.plan]
                : []
              : [{ last: opts.lastSortOrder ?? -1 }]
          ).then(resolve, reject)
        return builder
      },
    }),
    insert: (table: unknown) => ({
      values: async (rows: unknown) => {
        log.inserts.push({ table: getTableName(table as never), rows })
      },
    }),
    update: (table: unknown) => ({
      set: (set: Record<string, unknown>) => ({
        where: () => ({
          returning: async () => {
            log.updates.push({ table: getTableName(table as never), set })
            return [{ ...opts.plan, totalEstimated: -1 }]
          },
        }),
      }),
    }),
    ...(opts.transaction === false ? {} : { rollback: () => {} }),
  }
  return { tx: tx as unknown as DB, log }
}

const invoice = (over: Record<string, unknown> = {}) => ({
  id: 'inv-1',
  patientId: PATIENT,
  treatmentPlanId: PLAN_ID,
  ...over,
})

const paramsOf = (sqlish: unknown) => new PgDialect().sqlToQuery(sqlish as never).params
const sqlOf = (sqlish: unknown) => new PgDialect().sqlToQuery(sqlish as never).sql

describe('appendInvoiceToPlan: which plan may be added to', () => {
  it.each([
    'created',
    'presented',
    'accepted',
    'in_progress',
  ])('a %s plan of the same patient takes the lines', async (status) => {
    const { tx, log } = fakeTx({ plan: planOf({ status }) })

    const plan = await appendInvoiceToPlan(tx, { invoice: invoice(), lines: LINES })

    expect(plan).not.toBeNull()
    expect(log.inserts).toHaveLength(1)
  })

  it.each([
    'draft',
    'completed',
    'declined',
    'cancelled',
    '',
  ])('a %s plan is not appendable: null, and nothing is written', async (status) => {
    const { tx, log } = fakeTx({ plan: planOf({ status }) })

    const plan = await appendInvoiceToPlan(tx, { invoice: invoice(), lines: LINES })

    expect(plan).toBeNull()
    expect(log.inserts).toEqual([])
    expect(log.updates).toEqual([])
  })

  it('lists exactly the four statuses of a plan that is going on', () => {
    expect([...APPENDABLE_PLAN_STATUSES].sort()).toEqual(
      ['accepted', 'created', 'in_progress', 'presented'].sort()
    )
  })

  it('another patient’s plan is not appendable: null, and nothing is written', async () => {
    const { tx, log } = fakeTx({ plan: planOf({ patientId: 'someone-else' }) })

    const plan = await appendInvoiceToPlan(tx, { invoice: invoice(), lines: LINES })

    expect(plan).toBeNull()
    expect(log.inserts).toEqual([])
    expect(log.updates).toEqual([])
  })

  it('a plan that does not exist is not appendable', async () => {
    const { tx, log } = fakeTx({ plan: undefined })

    expect(await appendInvoiceToPlan(tx, { invoice: invoice(), lines: LINES })).toBeNull()
    expect(log.inserts).toEqual([])
  })

  it('an invoice that names no plan, has no patient or has no lines asks the database nothing', async () => {
    for (const [inv, lines] of [
      [invoice({ treatmentPlanId: null }), LINES],
      [invoice({ patientId: null }), LINES],
      [invoice(), []],
    ] as const) {
      const { tx, log } = fakeTx({ plan: planOf() })

      expect(await appendInvoiceToPlan(tx, { invoice: inv, lines })).toBeNull()
      expect(log.reads).toEqual([])
      expect(log.inserts).toEqual([])
    }
  })
})

describe('appendInvoiceToPlan: what it writes', () => {
  it('one pending item per line: the line’s description, service and total', async () => {
    const { tx, log } = fakeTx({ plan: planOf() })

    await appendInvoiceToPlan(tx, { invoice: invoice(), lines: LINES })

    expect(log.inserts).toHaveLength(1)
    expect(log.inserts[0].table).toBe('treatment_plan_items')
    expect(log.inserts[0].rows).toEqual([
      expect.objectContaining({
        planId: PLAN_ID,
        procedureName: 'Consultation',
        serviceId: 'svc-1',
        estimatedCost: 10000,
        status: 'pending',
      }),
      expect.objectContaining({
        planId: PLAN_ID,
        procedureName: 'Scaling',
        serviceId: 'svc-2',
        estimatedCost: 15000,
        status: 'pending',
      }),
    ])
  })

  it('numbers the items after the plan’s highest sort order', async () => {
    const { tx, log } = fakeTx({ plan: planOf(), lastSortOrder: 6 })

    await appendInvoiceToPlan(tx, { invoice: invoice(), lines: LINES })

    const rows = log.inserts[0].rows as Array<{ sortOrder: number }>
    expect(rows.map((r) => r.sortOrder)).toEqual([7, 8])
  })

  it('starts at 0 for a plan with no items', async () => {
    const { tx, log } = fakeTx({ plan: planOf(), lastSortOrder: -1 })

    await appendInvoiceToPlan(tx, { invoice: invoice(), lines: LINES })

    const rows = log.inserts[0].rows as Array<{ sortOrder: number }>
    expect(rows.map((r) => r.sortOrder)).toEqual([0, 1])
  })

  it('a line with no description is a procedure with a name, not an empty one', async () => {
    const { tx, log } = fakeTx({ plan: planOf() })

    await appendInvoiceToPlan(tx, {
      invoice: invoice(),
      lines: [{ description: '   ', serviceId: null, lineTotal: 500 }],
    })

    const [row] = log.inserts[0].rows as Array<{ procedureName: string; serviceId: string | null }>
    expect(row.procedureName).toBe('Unknown Procedure')
    expect(row.serviceId).toBeNull()
  })

  it('raises the plan’s total by the sum of the line totals, inside the database', async () => {
    const { tx, log } = fakeTx({ plan: planOf() })

    await appendInvoiceToPlan(tx, { invoice: invoice(), lines: LINES })

    expect(log.updates).toHaveLength(1)
    expect(log.updates[0].table).toBe('treatment_plans')
    const raise = log.updates[0].set.totalEstimated
    expect(sqlOf(raise)).toContain('"totalEstimated" +')
    expect(paramsOf(raise)).toEqual([25000])
    expect(log.updates[0].set.updatedAt).toBeInstanceOf(Date)
  })

  it('answers the updated plan', async () => {
    const { tx } = fakeTx({ plan: planOf() })

    const plan = await appendInvoiceToPlan(tx, { invoice: invoice(), lines: LINES })

    expect(plan).toEqual(expect.objectContaining({ id: PLAN_ID, patientId: PATIENT }))
  })

  it('line totals that arrive as text are added as numbers', async () => {
    const { tx, log } = fakeTx({ plan: planOf() })

    await appendInvoiceToPlan(tx, {
      invoice: invoice(),
      lines: [{ description: 'Crown', serviceId: 'svc-3', lineTotal: '12000' }],
    })

    const [row] = log.inserts[0].rows as Array<{ estimatedCost: number }>
    expect(row.estimatedCost).toBe(12000)
    expect(paramsOf(log.updates[0].set.totalEstimated)).toEqual([12000])
  })
})

describe('appendInvoiceToPlan: two estimates at once take turns', () => {
  it('reads the plan with its row locked, before it reads the sort order or writes anything', async () => {
    const { tx, log } = fakeTx({ plan: planOf() })

    await appendInvoiceToPlan(tx, { invoice: invoice(), lines: LINES })

    expect(log.locks).toEqual(['treatment_plans:update'])
    expect(log.reads[0]).toBe('treatment_plans')
  })

  it('refuses the database itself: the lock belongs to a transaction', async () => {
    const { tx } = fakeTx({ plan: planOf(), transaction: false })

    await expect(appendInvoiceToPlan(tx, { invoice: invoice(), lines: LINES })).rejects.toThrow(
      /transaction/i
    )
  })
})

// ── Fix round 1 (Task 8.21-B) ─────────────────────────────────────────────────────────────────────

describe('findAppendablePlan: the plan an estimate names, when it can still take the estimate', () => {
  it.each([
    'created',
    'presented',
    'accepted',
    'in_progress',
  ])('answers a %s plan of the same patient', async (status) => {
    const { tx } = fakeTx({ plan: planOf({ status }) })

    const plan = await findAppendablePlan(tx, { patientId: PATIENT, treatmentPlanId: PLAN_ID })

    expect(plan).toEqual(expect.objectContaining({ id: PLAN_ID, status }))
  })

  it.each([
    'draft',
    'completed',
    'declined',
    'cancelled',
    '',
  ])('answers null for a %s plan', async (status) => {
    const { tx } = fakeTx({ plan: planOf({ status }) })

    expect(
      await findAppendablePlan(tx, { patientId: PATIENT, treatmentPlanId: PLAN_ID })
    ).toBeNull()
  })

  it('answers null for another patient’s plan, and for a plan that does not exist', async () => {
    const { tx } = fakeTx({ plan: planOf({ patientId: 'someone-else' }) })
    expect(
      await findAppendablePlan(tx, { patientId: PATIENT, treatmentPlanId: PLAN_ID })
    ).toBeNull()

    const none = fakeTx({ plan: undefined })
    expect(
      await findAppendablePlan(none.tx, { patientId: PATIENT, treatmentPlanId: PLAN_ID })
    ).toBeNull()
  })

  it('asks the database nothing when no plan is named or there is no patient', async () => {
    for (const args of [
      { patientId: PATIENT, treatmentPlanId: null },
      { patientId: null, treatmentPlanId: PLAN_ID },
    ]) {
      const { tx, log } = fakeTx({ plan: planOf() })

      expect(await findAppendablePlan(tx, args)).toBeNull()
      expect(log.reads).toEqual([])
    }
  })

  it('only reads: it takes no lock, writes nothing and works on the database itself', async () => {
    const { tx, log } = fakeTx({ plan: planOf(), transaction: false })

    await findAppendablePlan(tx, { patientId: PATIENT, treatmentPlanId: PLAN_ID })

    expect(log.reads).toEqual(['treatment_plans'])
    expect(log.locks).toEqual([])
    expect(log.inserts).toEqual([])
    expect(log.updates).toEqual([])
  })
})

describe('supplementChanges: what the audit row of an addition says (ids and numbers only)', () => {
  it('names the invoice, how many items it added, how much, and the plan’s new total', () => {
    expect(supplementChanges('inv-1', LINES, { totalEstimated: 50000 })).toEqual({
      addedFromInvoiceId: 'inv-1',
      itemCount: 2,
      totalAdded: 25000,
      newTotal: 50000,
    })
  })

  it('adds line totals that arrive as text as numbers', () => {
    const changes = supplementChanges(
      'inv-2',
      [{ description: 'Crown', serviceId: null, lineTotal: '12000' }],
      { totalEstimated: 12000 }
    )

    expect(changes.totalAdded).toBe(12000)
  })
})
