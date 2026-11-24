/**
 * What a patient's payment plans say is overdue (lib/plan-overdue.ts) — the figure the dashboard
 * card lists per plan, which a payment reminder now states for the patient (batch B2, 3-10).
 *
 * Task 8.21-A (P2-172): the figure is what the plan's SCHEDULE says, so the card, the list and the text agree with
 * the schedule table on the plan's page: the installments dated before today, less what was paid. A plan with no
 * schedule items (an old fixed plan made before schedule items existed) is counted by days, as it always was, except
 * that the installment due ON the start date counts too; a flexible plan has no schedule and is never overdue.
 * DB-free: the posted-payments read is faked, and the plan and schedule reads are read back as SQL.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  paid: new Map<string, number>(),
  askedAbout: [] as Array<Array<{ id: string }>>,
}))

vi.mock('../../src/lib/payment-plan-detail', () => ({
  postedPaidByPlan: vi.fn(async (_db: unknown, plans: Array<{ id: string }>) => {
    state.askedAbout.push(plans)
    return new Map(plans.map((p) => [p.id, state.paid.get(p.id) ?? 0]))
  }),
}))

import { paymentPlanScheduleItems, paymentPlans } from '../../src/db/schema'
import {
  computeOverdueAmount,
  overdueAmountForPatient,
  scheduleItemsByPlan,
} from '../../src/lib/plan-overdue'

const NOW = new Date('2026-11-30T12:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY)
/** The calendar day (YYYY-MM-DD) `n` days from today: negative is the past. */
const dayFromToday = (n: number) => new Date(NOW.getTime() + n * DAY).toISOString().slice(0, 10)
/** A schedule item dated `days` from today, GHS 100.00 unless said otherwise. */
const scheduled = (days: number, over: Record<string, unknown> = {}) => ({
  expectedDate: dayFromToday(days),
  expectedAmount: 10_000,
  status: 'pending',
  ...over,
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  state.paid = new Map()
  state.askedAbout = []
})
afterEach(() => vi.useRealTimers())

describe('computeOverdueAmount with a schedule', () => {
  const plan = (over: Record<string, unknown> = {}) => ({
    amountPerInstallment: 10_000,
    paymentFrequency: 'monthly',
    startDate: daysAgo(65),
    ...over,
  })

  it('is the installments dated before today, less what was paid', () => {
    const items = [scheduled(-60), scheduled(-30), scheduled(-1), scheduled(30)]

    expect(computeOverdueAmount(plan(), 0, items)).toBe(30_000)
    expect(computeOverdueAmount(plan(), 5_000, items)).toBe(25_000)
  })

  it('does not count the installment dated today (it is due, not yet overdue), but counts yesterday’s', () => {
    expect(computeOverdueAmount(plan(), 0, [scheduled(0)])).toBe(0)
    expect(computeOverdueAmount(plan(), 0, [scheduled(-1)])).toBe(10_000)
    expect(computeOverdueAmount(plan(), 0, [scheduled(1)])).toBe(0)
  })

  it('does not count a waived installment', () => {
    const items = [scheduled(-10, { status: 'waived' }), scheduled(-5)]

    expect(computeOverdueAmount(plan(), 0, items)).toBe(10_000)
  })

  it('counts an installment whatever state it is in: the money received is taken off once, as `paid`', () => {
    const items = [
      scheduled(-40, { status: 'paid' }),
      scheduled(-30, { status: 'partial' }),
      scheduled(-20, { status: 'overdue' }),
      scheduled(-10, { status: 'pending' }),
    ]

    expect(computeOverdueAmount(plan(), 0, items)).toBe(40_000)
    // 25 000 received (the first paid in full, half of the second): 15 000 is still owed.
    expect(computeOverdueAmount(plan(), 25_000, items)).toBe(15_000)
  })

  it('is never negative: more paid than due is nothing overdue', () => {
    expect(computeOverdueAmount(plan(), 999_999, [scheduled(-30), scheduled(-1)])).toBe(0)
  })

  it('reads the schedule, not the calendar: two installments past due are two, however long ago the plan started', () => {
    const items = [scheduled(-100), scheduled(-5), scheduled(25)]

    // By days a monthly plan that started 100 days ago would owe four.
    expect(computeOverdueAmount(plan({ startDate: daysAgo(100) }), 0, items)).toBe(20_000)
  })

  it('adds up each installment’s own amount (the last one carries the odd pesewa)', () => {
    const items = [
      scheduled(-30, { expectedAmount: 3_333 }),
      scheduled(-20, { expectedAmount: 3_333 }),
      scheduled(-10, { expectedAmount: 3_334 }),
    ]

    expect(computeOverdueAmount(plan(), 0, items)).toBe(10_000)
  })

  it('reads a date that arrives as a Date, or with a time on it, and leaves out one that cannot be read', () => {
    const items = [
      scheduled(-9, { expectedDate: new Date(`${dayFromToday(-9)}T00:00:00Z`) }),
      scheduled(-8, { expectedDate: `${dayFromToday(-8)}T00:00:00.000Z` }),
      scheduled(-7, { expectedDate: 'not a date' }),
      scheduled(-6, { expectedDate: new Date('nonsense') }),
    ]

    expect(computeOverdueAmount(plan(), 0, items)).toBe(20_000)
  })

  it('reads an amount that arrives as text, as some drivers send numeric columns', () => {
    const items = [
      scheduled(-10, { expectedAmount: '10000' }),
      scheduled(-5, { expectedAmount: 'abc' }),
    ]

    expect(computeOverdueAmount(plan(), 0, items)).toBe(10_000)
  })

  it('Kojo’s plan: four installments of GHS 50 from 1 September is GHS 150 overdue on 24 November (the day count said GHS 100)', () => {
    vi.setSystemTime(new Date('2026-11-24T09:30:00Z'))
    const kojo = {
      amountPerInstallment: 5_000,
      paymentFrequency: 'monthly',
      startDate: new Date('2026-09-01T00:00:00Z'),
    }
    const items = [
      { expectedDate: '2026-09-01', expectedAmount: 5_000, status: 'overdue' },
      { expectedDate: '2026-10-01', expectedAmount: 5_000, status: 'overdue' },
      { expectedDate: '2026-11-01', expectedAmount: 5_000, status: 'overdue' },
      { expectedDate: '2026-12-01', expectedAmount: 5_000, status: 'pending' },
    ]

    expect(computeOverdueAmount(kojo, 0, items)).toBe(15_000)
    expect(computeOverdueAmount(kojo, 5_000, items)).toBe(10_000)
  })

  it.each([
    ['with no schedule items', []],
    ['with schedule items', [scheduled(-30)]],
  ])('a flexible plan is never overdue, %s', (_label, items) => {
    expect(computeOverdueAmount(plan({ amountPerInstallment: null }), 0, items)).toBe(0)
    expect(computeOverdueAmount(plan({ paymentFrequency: null }), 0, items)).toBe(0)
  })
})

describe('computeOverdueAmount with no schedule (an old fixed plan)', () => {
  const plan = (over: Record<string, unknown> = {}) => ({
    amountPerInstallment: 10_000,
    paymentFrequency: 'monthly',
    startDate: daysAgo(65),
    ...over,
  })

  it('is the installments that have fallen due, less what was paid', () => {
    // 65 days of a monthly plan: the first (due on the start date) and the two after it have fallen due.
    expect(computeOverdueAmount(plan(), 0, [])).toBe(30_000)
    expect(computeOverdueAmount(plan(), 5_000, [])).toBe(25_000)
  })

  it.each([
    ['weekly', 15, 3],
    ['biweekly', 29, 3],
    ['monthly', 61, 3],
    ['weekly', 6, 1],
    ['monthly', 29, 1],
    ['weekly', 7, 2],
    ['monthly', 30, 2],
  ])('%s: %i days in is %i installments due (the first is due on the start date)', (frequency, days, due) => {
    expect(
      computeOverdueAmount(plan({ paymentFrequency: frequency, startDate: daysAgo(days) }), 0, [])
    ).toBe(due * 10_000)
  })

  it('counts the first installment as soon as its day has passed', () => {
    expect(computeOverdueAmount(plan({ startDate: daysAgo(1) }), 0, [])).toBe(10_000)
  })

  it('is never negative: more paid than due is nothing overdue', () => {
    expect(computeOverdueAmount(plan(), 999_999, [])).toBe(0)
  })

  it.each([
    ['a plan that has not started', { startDate: daysAgo(-3) }],
    ['one that starts today', { startDate: NOW }],
    ['a flexible plan (no installment amount)', { amountPerInstallment: null }],
    ['a plan with no frequency', { paymentFrequency: null }],
    ['an unknown frequency', { paymentFrequency: 'yearly' }],
    ['an unreadable start date', { startDate: 'not a date' }],
  ])('%s owes nothing yet', (_label, over) => {
    expect(computeOverdueAmount(plan(over), 0, [])).toBe(0)
  })

  it('reads an installment that arrives as text, as some drivers send numeric columns', () => {
    expect(computeOverdueAmount(plan({ amountPerInstallment: '10000' }), 0, [])).toBe(30_000)
    expect(computeOverdueAmount(plan({ amountPerInstallment: 'abc' }), 0, [])).toBe(0)
  })

  it('stops at the number of installments the plan has: a finished plan with no schedule does not keep accruing', () => {
    // 400 days of a monthly plan is 14 installments by the day count; a plan of 3 has only 3 to fall due.
    const finished = plan({ startDate: daysAgo(400), numberOfInstallments: 3 })

    expect(computeOverdueAmount(finished, 0, [])).toBe(30_000)
    expect(computeOverdueAmount(finished, 10_000, [])).toBe(20_000)
  })

  it('does not cap a plan that has not run its course, nor one whose number of installments is not known', () => {
    expect(computeOverdueAmount(plan({ numberOfInstallments: 12 }), 0, [])).toBe(30_000)
    // Unknown: no cap, the day count alone (14 installments for 400 days).
    for (const unknown of [null, undefined, 0]) {
      expect(
        computeOverdueAmount(
          plan({ startDate: daysAgo(400), numberOfInstallments: unknown }),
          0,
          []
        )
      ).toBe(140_000)
    }
  })

  it('leaves the cap to the schedule when there is one: the items alone say what is due', () => {
    const items = [scheduled(-300), scheduled(-200), scheduled(-100), scheduled(-50)]

    expect(
      computeOverdueAmount(plan({ startDate: daysAgo(400), numberOfInstallments: 3 }), 0, items)
    ).toBe(40_000)
  })
})

const dialect = new PgDialect()

type Row = Record<string, unknown>
/** What each read asked: the table, the columns it selected and its condition. */
type Asked = { table: unknown; fields: Row; condition: unknown }

/** The plan read answers `plans`, the schedule read answers `items`; every read is remembered. */
function dbWith(plans: Row[], items: Row[] = []) {
  const asked: Asked[] = []
  const db = {
    select: (fields: Row) => ({
      from: (table: unknown) => ({
        where: async (condition: unknown) => {
          asked.push({ table, fields, condition })
          return table === paymentPlanScheduleItems ? items : plans
        },
      }),
    }),
  }
  const reads = (table: unknown) => asked.filter((a) => a.table === table)
  return { db: db as never, asked, reads }
}

const planRow = (id: string, over: Row = {}) => ({
  id,
  invoiceId: `inv-${id}`,
  amountPerInstallment: 10_000,
  paymentFrequency: 'monthly',
  numberOfInstallments: null,
  startDate: daysAgo(65),
  ...over,
})

const itemRow = (planId: string, days: number, over: Row = {}) => ({
  planId,
  ...scheduled(days),
  ...over,
})

describe('scheduleItemsByPlan: the one loader of the card and the reminder (fix round 2)', () => {
  it('reads the items of all the plans in ONE query, only the four columns, and groups them per plan', async () => {
    const { db, reads } = dbWith(
      [],
      [itemRow('a', -40), itemRow('b', -10), itemRow('a', -10), itemRow('a', 20)]
    )

    const byPlan = await scheduleItemsByPlan(db, ['a', 'b', 'c'])

    const itemReads = reads(paymentPlanScheduleItems)
    expect(itemReads).toHaveLength(1)
    expect(Object.keys(itemReads[0].fields).sort()).toEqual([
      'expectedAmount',
      'expectedDate',
      'planId',
      'status',
    ])
    const { sql, params } = dialect.sqlToQuery(itemReads[0].condition as never)
    expect(sql).toContain('"payment_plan_id" in ($1, $2, $3)')
    expect(params).toEqual(['a', 'b', 'c'])
    // Each plan holds its own items, in the order they came; a plan with none has no entry.
    expect(byPlan.get('a')?.map((item) => item.expectedDate)).toEqual([
      dayFromToday(-40),
      dayFromToday(-10),
      dayFromToday(20),
    ])
    expect(byPlan.get('b')).toHaveLength(1)
    expect(byPlan.has('c')).toBe(false)
  })

  it('asks nothing for an empty list of plans: an empty map', async () => {
    const { db, asked } = dbWith([], [itemRow('a', -10)])

    const byPlan = await scheduleItemsByPlan(db, [])

    expect(byPlan.size).toBe(0)
    expect(asked).toHaveLength(0)
  })
})

describe('overdueAmountForPatient', () => {
  it("is the sum of the figures the card lists for the patient's plans, each from its own schedule", async () => {
    // a has a schedule: two installments are dated before today (20 000), 5 000 paid. b has none: counted by days.
    const { db } = dbWith(
      [planRow('a'), planRow('b', { paymentFrequency: 'weekly' })],
      [itemRow('a', -40), itemRow('a', -10), itemRow('a', 20)]
    )
    state.paid = new Map([['a', 5_000]])

    // a: 20 000 - 5 000; b: 65 days of a weekly plan is 10 installments (100 000), nothing paid.
    expect(await overdueAmountForPatient(db, 'patient-1')).toBe(15_000 + 100_000)
  })

  it('gives each plan only its own schedule items', async () => {
    const { db } = dbWith(
      [planRow('a'), planRow('b')],
      [itemRow('a', -10), itemRow('b', -10), itemRow('b', -20), itemRow('b', -30)]
    )

    // a owes one installment, b three; a figure that mixed them up would not add to 40 000.
    expect(await overdueAmountForPatient(db, 'patient-1')).toBe(10_000 + 30_000)
  })

  it('asks for the schedule items of ALL its plans in ONE query, and only for the columns it reads', async () => {
    const { db, reads } = dbWith([planRow('a'), planRow('b'), planRow('c')], [itemRow('a', -10)])

    await overdueAmountForPatient(db, 'patient-1')

    const itemReads = reads(paymentPlanScheduleItems)
    expect(itemReads).toHaveLength(1)
    expect(Object.keys(itemReads[0].fields).sort()).toEqual([
      'expectedAmount',
      'expectedDate',
      'planId',
      'status',
    ])
    const { sql, params } = dialect.sqlToQuery(itemReads[0].condition as never)
    expect(sql).toContain('"payment_plan_id" in ($1, $2, $3)')
    expect(params).toEqual(['a', 'b', 'c'])
  })

  it('counts only posted money, as the card does (the read is postedPaidByPlan)', async () => {
    const { db } = dbWith([planRow('a')])

    await overdueAmountForPatient(db, 'patient-1')

    expect(state.askedAbout).toEqual([[expect.objectContaining({ id: 'a', invoiceId: 'inv-a' })]])
  })

  it('asks for the plans of this patient in the two statuses the card lists, and no others', async () => {
    const { db, reads } = dbWith([])

    await overdueAmountForPatient(db, 'patient-1')

    const { sql, params } = dialect.sqlToQuery(reads(paymentPlans)[0].condition as never)
    expect(sql).toContain('"patientId" = $1')
    expect(sql).toContain('"status" in ($2, $3)')
    expect(params).toEqual(['patient-1', 'overdue', 'outstanding'])
  })

  it('asks each plan for its number of installments, so a finished plan with no schedule is capped', async () => {
    // 400 days of a monthly plan of 2 installments, no schedule items: 2 installments, not 14.
    const { db, reads } = dbWith([
      planRow('a', { startDate: daysAgo(400), numberOfInstallments: 2 }),
    ])

    expect(await overdueAmountForPatient(db, 'patient-1')).toBe(20_000)
    expect(Object.keys(reads(paymentPlans)[0].fields)).toContain('numberOfInstallments')
  })

  it('is 0 for a patient with no such plan, without asking what was paid or for any schedule item', async () => {
    const { db, reads } = dbWith([])

    expect(await overdueAmountForPatient(db, 'patient-1')).toBe(0)
    expect(state.askedAbout).toEqual([])
    expect(reads(paymentPlanScheduleItems)).toHaveLength(0)
  })

  it('is 0 when plans exist but nothing has fallen due', async () => {
    // One started today and has no schedule; the other's whole schedule is still to come.
    const { db } = dbWith(
      [planRow('a', { startDate: NOW }), planRow('b')],
      [itemRow('b', 0), itemRow('b', 30)]
    )

    expect(await overdueAmountForPatient(db, 'patient-1')).toBe(0)
  })
})
