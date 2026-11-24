/**
 * What a patient's payment plans say is overdue — the figure the dashboard's Activities card lists
 * for a plan (`GET /api/payment-plans/overdue`), and the figure a payment reminder states.
 *
 * Money received is the POSTED allocations to the plan's invoices (`postedPaidByPlan`), never a sum
 * over `payments` rows: a draft has not happened, a reversed payment must not count, and a payment
 * nobody tagged to the plan must not move the figure. All amounts are integer cents.
 */
import { and, eq, inArray } from 'drizzle-orm'
import type { DB } from '../db'
import { paymentPlanScheduleItems, paymentPlans } from '../db/schema'
import { postedPaidByPlan } from './payment-plan-detail'

/** The plan statuses the dashboard card lists, and a reminder can be about. */
export const OVERDUE_PLAN_STATUSES = ['overdue', 'outstanding'] as const

/** The part of a schedule item the overdue figure reads. `expectedDate` is a `YYYY-MM-DD` day (or a Date). */
export type OverdueScheduleItem = {
  expectedDate: string | Date
  expectedAmount: number
  status: string
}

/**
 * Authoritative overdue-amount calc: what the plan scheduled to be paid BEFORE today, less what was paid.
 *
 * With schedule items (every fixed plan made since schedule items existed) that is the sum of the amounts of the
 * items dated strictly before today (UTC, the day the nightly job reads: an item dated today is due, not yet
 * overdue), a waived one left out. They are the rows the plan page's schedule table lists, so the card, the list
 * and the reminder text agree with it (P2-172). With none: a flexible plan has no schedule and is never overdue;
 * an old fixed plan, made before schedule items existed, is counted by the days since its start, the installment
 * due ON the start date included, and never beyond its `numberOfInstallments` when that is known.
 *
 * Treats numeric DECIMAL columns as either number or string (DECIMAL arrives as string from some drivers — see commit
 * 2da763f for the same trap on the finance side).
 */
export function computeOverdueAmount(
  plan: {
    amountPerInstallment: number | string | null
    paymentFrequency: string | null
    numberOfInstallments?: number | null
    startDate: Date | string
  },
  paid: number,
  scheduleItems: ReadonlyArray<OverdueScheduleItem>
): number {
  const per = toNumber(plan.amountPerInstallment)
  if (!per || !plan.paymentFrequency) return 0

  const scheduledAmount =
    scheduleItems.length > 0
      ? scheduledBeforeToday(scheduleItems)
      : countedByDays(plan.startDate, plan.paymentFrequency, per, plan.numberOfInstallments)
  return Math.max(0, scheduledAmount - paid)
}

/** The amounts of the items dated before today, a waived one left out; one whose date cannot be read is not counted. */
function scheduledBeforeToday(items: ReadonlyArray<OverdueScheduleItem>): number {
  const today = new Date().toISOString().slice(0, 10)
  let total = 0
  for (const item of items) {
    if (item.status === 'waived') continue
    const day = dayOf(item.expectedDate)
    if (day !== null && day < today) total += toNumber(item.expectedAmount)
  }
  return total
}

/** The `YYYY-MM-DD` day of an item's date, which arrives as a day string (or a Date); null when it is neither. */
function dayOf(value: string | Date): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10)
  }
  const day = String(value).slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null
}

/**
 * What a plan with no schedule owes by now, by the days since its start. A month is counted as 30 days. A plan
 * stops at its last installment: a finished plan does not keep accruing (`numberOfInstallments` empty = no cap).
 */
function countedByDays(
  startDate: Date | string,
  frequency: string,
  per: number,
  numberOfInstallments: number | null | undefined
): number {
  const start = new Date(startDate)
  if (Number.isNaN(start.getTime())) return 0

  const diffDays = Math.floor((Date.now() - start.getTime()) / (1000 * 60 * 60 * 24))
  if (diffDays <= 0) return 0

  let periodDays: number
  switch (frequency) {
    case 'weekly':
      periodDays = 7
      break
    case 'biweekly':
      periodDays = 14
      break
    case 'monthly':
      periodDays = 30
      break
    default:
      return 0
  }

  // The first installment is due ON the start date, so it has fallen due once that day has passed; one more
  // falls due every period after it, up to the plan's last.
  const fallenDue = Math.floor(diffDays / periodDays) + 1
  const last = toNumber(numberOfInstallments)
  return (last > 0 ? Math.min(fallenDue, last) : fallenDue) * per
}

function toNumber(v: number | string | null | undefined): number {
  if (v == null) return 0
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

/**
 * The schedule items of the given plans, grouped by plan, in ONE read (an empty list asks nothing and answers an empty
 * map; a plan with no item has no entry). The plan list and the payment reminder both load them here, so the card and
 * the text read the same rows: a condition added here reaches both.
 */
export async function scheduleItemsByPlan(
  db: DB,
  planIds: readonly string[]
): Promise<Map<string, OverdueScheduleItem[]>> {
  const byPlan = new Map<string, OverdueScheduleItem[]>()
  if (planIds.length === 0) return byPlan

  const rows = await db
    .select({
      planId: paymentPlanScheduleItems.paymentPlanId,
      expectedDate: paymentPlanScheduleItems.expectedDate,
      expectedAmount: paymentPlanScheduleItems.expectedAmount,
      status: paymentPlanScheduleItems.status,
    })
    .from(paymentPlanScheduleItems)
    .where(inArray(paymentPlanScheduleItems.paymentPlanId, [...planIds]))
  for (const row of rows) {
    const own = byPlan.get(row.planId) ?? []
    own.push(row)
    byPlan.set(row.planId, own)
  }
  return byPlan
}

/**
 * What one patient owes on their overdue and outstanding plans, in cents: the sum of the figures the
 * dashboard card lists for each of them. 0 when they have none, or nothing is due yet.
 */
export async function overdueAmountForPatient(db: DB, patientId: string): Promise<number> {
  const plans = await db
    .select({
      id: paymentPlans.id,
      invoiceId: paymentPlans.invoiceId,
      amountPerInstallment: paymentPlans.amountPerInstallment,
      paymentFrequency: paymentPlans.paymentFrequency,
      numberOfInstallments: paymentPlans.numberOfInstallments,
      startDate: paymentPlans.startDate,
    })
    .from(paymentPlans)
    .where(
      and(
        eq(paymentPlans.patientId, patientId),
        inArray(paymentPlans.status, [...OVERDUE_PLAN_STATUSES])
      )
    )
  if (plans.length === 0) return 0

  const paid = await postedPaidByPlan(db, plans)
  const scheduleByPlan = await scheduleItemsByPlan(
    db,
    plans.map((plan) => plan.id)
  )

  return plans.reduce(
    (sum, plan) =>
      sum + computeOverdueAmount(plan, paid.get(plan.id) ?? 0, scheduleByPlan.get(plan.id) ?? []),
    0
  )
}
