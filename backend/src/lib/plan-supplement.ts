// A supplemental estimate supplements the plan it names (Task 8.21-B, P2-167).
//
// The doctor's "Create Supplemental Estimate" (the plan sheet) stores the plan's id on the estimate it makes
// (`invoices.treatmentPlanId`). When that estimate is ISSUED, its lines are the plan's new procedures: they
// join the plan, the plan's total goes up by what they cost, and no plan or case is made for the estimate.
// Two places issue an estimate and used to disagree about this: `POST /api/invoices/:id/issue` appended
// (outside any transaction, to any plan at all), while reception's Confirm (`POST /api/worklist/:id/confirm`)
// never read the link and built a plan and a case of their own. Both call `appendInvoiceToPlan` now, on their
// own transaction, at the moment the estimate goes from draft to issued and never again. A third door,
// `POST /api/treatment-plans/from-invoice`, turns an estimate that is ALREADY issued into a plan: for one that
// names a plan this file would have taken it into, it answers that it was added already
// (`findAppendablePlan` is the question it asks) instead of adding its lines a second time.

import { eq, sql } from 'drizzle-orm'
import type { DB } from '../db'
import { treatmentPlanItems, treatmentPlans } from '../db/schema'

/** The plans an estimate can still be added to: the ones that are going on. */
export const APPENDABLE_PLAN_STATUSES: readonly string[] = [
  'created',
  'presented',
  'accepted',
  'in_progress',
]

/** What the helper reads of an invoice line. */
export type SupplementLine = {
  description: string | null
  serviceId: string | null
  /** Pesewas. */
  lineTotal: number | string
}

/** Whether a plan is the patient's own and still one an estimate can be added to (the one definition of it). */
function canTakeInvoice(
  plan: { patientId: string; status: string } | undefined,
  patientId: string
): boolean {
  return !!plan && plan.patientId === patientId && APPENDABLE_PLAN_STATUSES.includes(plan.status)
}

/** Drizzle's transaction handle can be rolled back; the database itself cannot (how `invoiceAndPay` tells them apart). */
function assertInTransaction(db: DB): void {
  if (typeof (db as unknown as { rollback?: unknown }).rollback !== 'function') {
    throw new Error(
      'appendInvoiceToPlan must run inside a transaction: hand it the transaction handle, not the database (the plan row is locked for the transaction)'
    )
  }
}

/**
 * Add an issued invoice's lines to the treatment plan it names, when that plan is the SAME patient's and is
 * `created`, `presented`, `accepted` or `in_progress`. Each line becomes one pending item (its description, its
 * service and its line total as the cost), numbered after the plan's highest sort order, and the plan's total
 * rises by the sum of the line totals. Answers the plan as it stands afterwards.
 *
 * Answers `null`, writing nothing, when the invoice names no plan, has no patient or no lines, or the plan is
 * missing, another patient's, or in any other status (a draft, completed or declined one): there the caller
 * does what it always did (a plan and a case of its own). The plan's row is locked first, so two estimates for
 * one plan take turns and neither loses its share of the total.
 *
 * This does NOT know whether the invoice's lines were already added: every caller must be the one that issued
 * the invoice (the confirm and the issue route check the status they find under the invoice's lock). Funding of
 * the added items is not decided here: `getPlanFunding` reads only the plan's own source invoice.
 */
export async function appendInvoiceToPlan(
  tx: DB,
  args: {
    invoice: { id: string; patientId: string | null; treatmentPlanId: string | null }
    lines: ReadonlyArray<SupplementLine>
  }
): Promise<typeof treatmentPlans.$inferSelect | null> {
  assertInTransaction(tx)
  const { invoice, lines } = args
  if (!invoice.treatmentPlanId || !invoice.patientId || lines.length === 0) return null

  const [plan] = await tx
    .select()
    .from(treatmentPlans)
    .where(eq(treatmentPlans.id, invoice.treatmentPlanId))
    .limit(1)
    .for('update')
  if (!canTakeInvoice(plan, invoice.patientId)) return null

  const [{ last }] = await tx
    .select({ last: sql<number>`coalesce(max(${treatmentPlanItems.sortOrder}), -1)::int` })
    .from(treatmentPlanItems)
    .where(eq(treatmentPlanItems.planId, plan.id))
  await tx.insert(treatmentPlanItems).values(
    lines.map((line, i) => ({
      planId: plan.id,
      procedureName: line.description?.trim() || 'Unknown Procedure',
      serviceId: line.serviceId,
      estimatedCost: Number(line.lineTotal),
      status: 'pending',
      sortOrder: last + 1 + i,
    }))
  )

  const added = lines.reduce((sum, line) => sum + Number(line.lineTotal), 0)
  const [updated] = await tx
    .update(treatmentPlans)
    .set({
      totalEstimated: sql`${treatmentPlans.totalEstimated} + ${added}`,
      updatedAt: new Date(),
    })
    .where(eq(treatmentPlans.id, plan.id))
    .returning()
  return updated
}

/**
 * The plan an invoice names, when it is the patient's own and still one the invoice's lines could have been added
 * to: the same test `appendInvoiceToPlan` applies, as a plain read (no lock, no write, no transaction needed).
 * Null when the invoice names no plan, has no patient, or the plan is missing, another patient's or in another
 * status. `POST /api/treatment-plans/from-invoice` asks it to tell an estimate whose lines were added to a plan
 * when it was issued from one that never was.
 */
export async function findAppendablePlan(
  db: DB,
  args: { patientId: string | null; treatmentPlanId: string | null }
): Promise<typeof treatmentPlans.$inferSelect | null> {
  const { patientId, treatmentPlanId } = args
  if (!treatmentPlanId || !patientId) return null
  const [plan] = await db
    .select()
    .from(treatmentPlans)
    .where(eq(treatmentPlans.id, treatmentPlanId))
    .limit(1)
  return canTakeInvoice(plan, patientId) ? plan : null
}

/**
 * What the audit row of an addition says: the invoice, how many items it added, how much, and the plan's total
 * afterwards. Ids and numbers only, so the same row is written wherever an estimate is added to a plan.
 */
export function supplementChanges(
  invoiceId: string,
  lines: ReadonlyArray<SupplementLine>,
  plan: { totalEstimated: number }
) {
  return {
    addedFromInvoiceId: invoiceId,
    itemCount: lines.length,
    totalAdded: lines.reduce((sum, line) => sum + Number(line.lineTotal), 0),
    newTotal: plan.totalEstimated,
  }
}
