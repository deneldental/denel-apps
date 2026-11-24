/**
 * Daily payment-plan overdue detection.
 *
 * Walks payment_plan_schedule_items where status='pending' and expectedDate
 * is in the past, marks them 'overdue', and (for each newly overdue item)
 * inserts a `patient_reminders` row so the receptionist sees the action in
 * Activities. Items already marked 'overdue' are not re-flagged.
 *
 * It deals only with LIVE plans, in both of its steps: a plan that is not archived, whose stored status is `activated`
 * or `overdue`, and whose master invoice is OPEN, an open receivable: `issued` or `partially_paid` (the invoice
 * statuses are draft, issued, partially_paid, paid, void and written_off; migration 0033 translated the legacy ones in
 * place). The items of any other plan (paused, outstanding, completed, cancelled, defaulted, rejected, archived, or whose
 * master invoice is missing, a draft, void, written off or paid) are left `pending`, get no reminder, and their plan is
 * not refreshed. A draft, a void, a written-off and a paid master all have a balance of 0, so `refreshPlanStatus` would
 * turn the plan `completed`: wrong for a draft (nothing billed yet) and for a void or written-off master (nothing was
 * collected), and a paid master is a settled plan that the payment flow completes, not this job. `refreshPlanStatus`
 * also cannot move a plan with no master at all (the reconcile would select it every night) and would re-derive the
 * status of a plan someone cancelled or closed by hand. A paused plan's items used to be flagged and reminded; that is
 * changed on purpose, a plan held by hand owes no reminder. An archived plan already stored `overdue` stays on the
 * overdue lists: those lists do not look at the archive flag, and that is not this job's business.
 *
 * It then refreshes the STORED status of every plan it flagged an item on (`refreshPlanStatus`): the Overview's
 * overdue card, `GET /api/payment-plans/overdue` and the payment reminder all read `payment_plans.status`, which
 * only a payment, a plan's creation and the manual recompute used to write (P2-171).
 *
 * And it RECONCILES, every night, also when nothing is pending: a live plan that is still `activated` while one of its
 * installments is `overdue` is refreshed too. Such a plan has no `pending` item for the flag step to find (a plan made
 * with a past start date before `createPlan` set its status; a plan unpaused by hand comes back `activated`
 * whatever its schedule says). `refreshPlanStatus` makes a settled one `completed` by its own rule.
 *
 * All of it is ONE transaction. A run that fails part-way flags nothing and queues nothing, so the next run starts
 * from the same place: an item flagged without its reminder would never be queued again, because it is no longer pending.
 */

import { and, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm'
import { env } from '../../../config/env'
import { type DB, getDb } from '../../../db'
import { invoices, paymentPlans } from '../../../db/schema/billing'
import { patientReminders } from '../../../db/schema/clinical'
import { paymentPlanScheduleItems } from '../../../db/schema/payment-plan-schedule-items'
import { refreshPlanStatus } from '../../payment-plan-service'
import type { JobContext, JobRunResult } from '../types'

/** The stored statuses of a plan the flag step deals with: the two a schedule moves a plan between. */
const LIVE_PLAN_STATUSES = ['activated', 'overdue']

/**
 * The master invoice statuses of a live plan: an open receivable, as `POST /api/invoices/:id/apply-credit` and the
 * worklist (`visitInvoiceRank`) read it. A draft, void, written-off or paid master is not live.
 */
const OPEN_MASTER_STATUSES = ['issued', 'partially_paid']

export async function runPaymentPlanOverdue(_ctx: JobContext): Promise<JobRunResult> {
  const db = getDb(env.DATABASE_URL)
  const today = new Date().toISOString().slice(0, 10) // YYYY-MM-DD; schedule items use `date` column

  return db.transaction(async (tx) => {
    // Pull pending items with expectedDate before today + their plan's patient, of live plans only: not archived,
    // activated or overdue, with an OPEN master invoice (issued or partially_paid). (The master is asked for outright,
    // though `in (...)` against a missing one is already not true.)
    const rows = await tx
      .select({
        id: paymentPlanScheduleItems.id,
        planId: paymentPlanScheduleItems.paymentPlanId,
        sequence: paymentPlanScheduleItems.sequence,
        expectedDate: paymentPlanScheduleItems.expectedDate,
        expectedAmount: paymentPlanScheduleItems.expectedAmount,
        patientId: paymentPlans.patientId,
      })
      .from(paymentPlanScheduleItems)
      .innerJoin(paymentPlans, eq(paymentPlanScheduleItems.paymentPlanId, paymentPlans.id))
      .leftJoin(invoices, eq(invoices.id, paymentPlans.invoiceId))
      .where(
        and(
          eq(paymentPlanScheduleItems.status, 'pending'),
          lt(paymentPlanScheduleItems.expectedDate, sql`${today}::date`),
          eq(paymentPlans.archived, false),
          inArray(paymentPlans.status, LIVE_PLAN_STATUSES),
          isNotNull(invoices.id),
          inArray(invoices.status, OPEN_MASTER_STATUSES)
        )
      )
      .limit(5000)

    let flagged = 0
    let reminders = 0
    let flaggedPlans = 0

    if (rows.length > 0) {
      // Flip status to overdue in bulk. Only the rows THIS run flips count from here on: the `pending` guard leaves
      // alone an item another process moved since the read (a payment, a recompute), and `returning` names ours.
      const flipped = await tx
        .update(paymentPlanScheduleItems)
        .set({ status: 'overdue' })
        .where(
          and(
            eq(paymentPlanScheduleItems.status, 'pending'),
            inArray(
              paymentPlanScheduleItems.id,
              rows.map((r) => r.id)
            )
          )
        )
        .returning({ id: paymentPlanScheduleItems.id })
      const flippedIds = new Set(flipped.map((r) => r.id))
      const newlyOverdue = rows.filter((r) => flippedIds.has(r.id))

      // One reminder per overdue item — receptionist closes it after acting.
      const remindersToInsert = newlyOverdue
        .filter((r) => r.patientId)
        .map((r) => ({
          patientId: r.patientId,
          title: `Payment plan installment #${r.sequence} overdue (GHS ${(Number(r.expectedAmount) / 100).toFixed(2)})`,
          notes: `Plan ${r.planId} · expected ${r.expectedDate}`,
          reminderDate: new Date(),
          status: 'pending' as const,
          createdById: null,
        }))

      if (remindersToInsert.length > 0) {
        await tx.insert(patientReminders).values(remindersToInsert)
      }

      // The plan itself follows its schedule: one refresh per plan it flagged an item on (every one of them passed
      // the live-plan read above). The transaction is used as a DB the way the services do.
      const planIds = [...new Set(newlyOverdue.map((r) => r.planId))]
      for (const planId of planIds) {
        await refreshPlanStatus(tx as unknown as DB, planId)
      }

      flagged = newlyOverdue.length
      reminders = remindersToInsert.length
      flaggedPlans = planIds.length
    }

    // Reconcile: a live plan still `activated` while one of its installments is `overdue`. Read after the refreshes
    // above, so a plan just flagged is not counted twice (it has left `activated` by now). The master invoice is an
    // inner join: a plan without one is never selected, and one that is not open (a draft, void, written off or
    // paid) is skipped.
    const stale = await tx
      .selectDistinct({ id: paymentPlans.id })
      .from(paymentPlans)
      .innerJoin(
        paymentPlanScheduleItems,
        eq(paymentPlanScheduleItems.paymentPlanId, paymentPlans.id)
      )
      .innerJoin(invoices, eq(invoices.id, paymentPlans.invoiceId))
      .where(
        and(
          eq(paymentPlans.status, 'activated'),
          eq(paymentPlans.archived, false),
          eq(paymentPlanScheduleItems.status, 'overdue'),
          inArray(invoices.status, OPEN_MASTER_STATUSES)
        )
      )
      .limit(5000)
    for (const plan of stale) {
      await refreshPlanStatus(tx as unknown as DB, plan.id)
    }

    if (rows.length === 0 && stale.length === 0) {
      return { summary: 'no overdue items' }
    }

    return {
      summary: `flagged ${flagged} overdue items, queued ${reminders} reminders, refreshed ${flaggedPlans} plans, reconciled ${stale.length} plans`,
      details: { flagged, reminders, plans: flaggedPlans, reconciled: stale.length },
    }
  })
}
