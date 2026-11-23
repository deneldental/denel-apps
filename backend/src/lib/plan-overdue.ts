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
import { paymentPlans } from '../db/schema'
import { postedPaidByPlan } from './payment-plan-detail'

/** The plan statuses the dashboard card lists, and a reminder can be about. */
export const OVERDUE_PLAN_STATUSES = ['overdue', 'outstanding'] as const

/**
 * Authoritative overdue-amount calc. Treats numeric DECIMAL columns as either
 * number or string (DECIMAL arrives as string from some drivers — see commit
 * 2da763f for the same trap on the finance side).
 */
export function computeOverdueAmount(
  plan: {
    amountPerInstallment: number | string | null
    paymentFrequency: string | null
    startDate: Date | string
  },
  paid: number
): number {
  const per = toNumber(plan.amountPerInstallment)
  if (!per || !plan.paymentFrequency) return 0
  const start = new Date(plan.startDate)
  if (Number.isNaN(start.getTime())) return 0

  const diffDays = Math.floor((Date.now() - start.getTime()) / (1000 * 60 * 60 * 24))
  if (diffDays <= 0) return 0

  let expectedInstallments = 0
  switch (plan.paymentFrequency) {
    case 'weekly':
      expectedInstallments = Math.floor(diffDays / 7)
      break
    case 'biweekly':
      expectedInstallments = Math.floor(diffDays / 14)
      break
    case 'monthly':
      expectedInstallments = Math.floor(diffDays / 30)
      break
    default:
      return 0
  }

  const expectedAmount = expectedInstallments * per
  return Math.max(0, expectedAmount - paid)
}

function toNumber(v: number | string | null | undefined): number {
  if (v == null) return 0
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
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
  return plans.reduce((sum, plan) => sum + computeOverdueAmount(plan, paid.get(plan.id) ?? 0), 0)
}
