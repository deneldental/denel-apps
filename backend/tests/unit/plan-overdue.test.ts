/**
 * What a patient's payment plans say is overdue (lib/plan-overdue.ts) — the figure the dashboard
 * card lists per plan, which a payment reminder now states for the patient (batch B2, 3-10).
 * DB-free: the posted-payments read is faked, and the plan query is read back as SQL.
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

import { computeOverdueAmount, overdueAmountForPatient } from '../../src/lib/plan-overdue'

const NOW = new Date('2026-11-30T12:00:00Z')
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  state.paid = new Map()
  state.askedAbout = []
})
afterEach(() => vi.useRealTimers())

describe('computeOverdueAmount', () => {
  const plan = (over: Record<string, unknown> = {}) => ({
    amountPerInstallment: 10_000,
    paymentFrequency: 'monthly',
    startDate: daysAgo(65),
    ...over,
  })

  it('is the instalments that have fallen due, less what was paid', () => {
    // 65 days of a monthly plan: 2 instalments are due.
    expect(computeOverdueAmount(plan(), 0)).toBe(20_000)
    expect(computeOverdueAmount(plan(), 5_000)).toBe(15_000)
  })

  it.each([
    ['weekly', 15, 2],
    ['biweekly', 29, 2],
    ['monthly', 61, 2],
  ])('%s: %i days in is %i instalments due', (frequency, days, due) => {
    expect(
      computeOverdueAmount(plan({ paymentFrequency: frequency, startDate: daysAgo(days) }), 0)
    ).toBe(due * 10_000)
  })

  it('is never negative: more paid than due is nothing overdue', () => {
    expect(computeOverdueAmount(plan(), 999_999)).toBe(0)
  })

  it.each([
    ['a plan that has not started', { startDate: daysAgo(-3) }],
    ['one that started today', { startDate: NOW }],
    ['a flexible plan (no instalment amount)', { amountPerInstallment: null }],
    ['a plan with no frequency', { paymentFrequency: null }],
    ['an unknown frequency', { paymentFrequency: 'yearly' }],
    ['an unreadable start date', { startDate: 'not a date' }],
  ])('%s owes nothing yet', (_label, over) => {
    expect(computeOverdueAmount(plan(over), 0)).toBe(0)
  })

  it('reads an instalment that arrives as text, as some drivers send numeric columns', () => {
    expect(computeOverdueAmount(plan({ amountPerInstallment: '10000' }), 0)).toBe(20_000)
    expect(computeOverdueAmount(plan({ amountPerInstallment: 'abc' }), 0)).toBe(0)
  })
})

describe('overdueAmountForPatient', () => {
  const dialect = new PgDialect()

  function dbWith(plans: Array<Record<string, unknown>>) {
    const wheres: unknown[] = []
    const db = {
      select: () => ({
        from: () => ({
          where: async (condition: unknown) => {
            wheres.push(condition)
            return plans
          },
        }),
      }),
    }
    return { db: db as never, wheres }
  }

  const planRow = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    invoiceId: `inv-${id}`,
    amountPerInstallment: 10_000,
    paymentFrequency: 'monthly',
    startDate: daysAgo(65),
    ...over,
  })

  it("is the sum of the figures the card lists for the patient's plans", async () => {
    const { db } = dbWith([planRow('a'), planRow('b', { paymentFrequency: 'weekly' })])
    state.paid = new Map([['a', 5_000]])

    // a: 2 monthly instalments (20 000) less 5 000; b: 9 weekly (90 000), nothing paid.
    expect(await overdueAmountForPatient(db, 'patient-1')).toBe(15_000 + 90_000)
  })

  it('counts only posted money, as the card does (the read is postedPaidByPlan)', async () => {
    const { db } = dbWith([planRow('a')])

    await overdueAmountForPatient(db, 'patient-1')

    expect(state.askedAbout).toEqual([[expect.objectContaining({ id: 'a', invoiceId: 'inv-a' })]])
  })

  it('asks for the plans of this patient in the two statuses the card lists, and no others', async () => {
    const { db, wheres } = dbWith([])

    await overdueAmountForPatient(db, 'patient-1')

    const { sql, params } = dialect.sqlToQuery(wheres[0] as never)
    expect(sql).toContain('"patientId" = $1')
    expect(sql).toContain('"status" in ($2, $3)')
    expect(params).toEqual(['patient-1', 'overdue', 'outstanding'])
  })

  it('is 0 for a patient with no such plan, without asking what was paid', async () => {
    const { db } = dbWith([])

    expect(await overdueAmountForPatient(db, 'patient-1')).toBe(0)
    expect(state.askedAbout).toEqual([])
  })

  it('is 0 when plans exist but nothing has fallen due', async () => {
    const { db } = dbWith([planRow('a', { startDate: daysAgo(3) })])

    expect(await overdueAmountForPatient(db, 'patient-1')).toBe(0)
  })
})
