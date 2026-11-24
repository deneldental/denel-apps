import { and, asc, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { type DB, getDb } from '../db'
import {
  caseStages,
  invoiceLines,
  invoices,
  patientCases,
  patients,
  services,
  treatmentPlanItems,
  treatmentPlans,
  user as userTable,
} from '../db/schema'
import { createAuditLog, recordDiffAudit } from '../lib/audit'
import { logError } from '../lib/logger'
import { ACTIONS, MODULES } from '../lib/modules'
import {
  attachPlanToVisitCase,
  ensureCaseForPlan,
  visitClinicDay,
} from '../lib/patient-case-service'
import { patientVisibleSql } from '../lib/patient-visibility'
import { findAppendablePlan } from '../lib/plan-supplement'
import { checkPermission, getCurrentUser } from '../lib/rbac'
import { gateByPlan } from '../lib/treatment-gate'
import type { HonoEnv } from '../lib/types'

/**
 * Item statuses that mean treatment is actually being delivered. `pending`
 * and `cancelled` stay open — planning and backing out are free.
 */
const DELIVERY_ITEM_STATUSES = ['scheduled', 'completed']

const treatmentPlansApp = new Hono<HonoEnv>()

type Viewer = Parameters<typeof patientVisibleSql>[1]

/**
 * The plan item with this id, if the caller may touch it: the item AND its plan's patient not archived (an
 * Administrator sees every plan). The item has no patient column of its own, so the condition of the plan's
 * routes (`patientVisibleSql(treatmentPlans.patientId, user)`) is asked of its plan in a subquery, which lets
 * the UPDATE's own WHERE carry it too (Task 8.21-B, fix round 2, F-2).
 */
function itemOfVisiblePlan(itemId: string, user: Viewer) {
  const visible = patientVisibleSql(treatmentPlans.patientId, user)
  return and(
    eq(treatmentPlanItems.id, itemId),
    visible
      ? sql`exists (select 1 from ${treatmentPlans} where ${treatmentPlans.id} = ${treatmentPlanItems.planId} and ${visible})`
      : undefined
  )
}

const VALID_PLAN_STATUS = [
  'draft',
  'presented',
  'accepted',
  'created',
  'in_progress',
  'completed',
  'declined',
]
const VALID_ITEM_STATUS = ['pending', 'scheduled', 'completed', 'cancelled']

// §6.3 — resolve plan items against the services catalog. When an item references a
// serviceId, the catalog is the source of truth for procedure name + cost (so plan
// totals stay correct as catalog prices change). Items without a serviceId keep their
// free-typed name/cost (custom procedures). Returns rows WITHOUT planId (caller adds it).
// biome-ignore lint/suspicious/noExplicitAny: route accepts loose JSON item shapes
export async function resolveCatalogPlanItems(db: DB, items: any[]) {
  const serviceIds = [...new Set(items.map((i) => i.serviceId).filter(Boolean))] as string[]
  const svcRows = serviceIds.length
    ? await db
        .select({
          id: services.id,
          name: services.name,
          amount: services.amount,
          treatmentTypeId: services.treatmentTypeId,
        })
        .from(services)
        .where(inArray(services.id, serviceIds))
    : []
  const svcMap = new Map(svcRows.map((s) => [s.id, s]))
  return items.map((it, idx) => {
    const svc = it.serviceId ? svcMap.get(it.serviceId) : undefined
    return {
      serviceId: it.serviceId ?? null,
      procedureName: svc ? svc.name : it.procedureName,
      treatmentTypeId: svc?.treatmentTypeId ?? it.treatmentTypeId ?? null,
      toothNumber: it.toothNumber ?? null,
      phase: it.phase ?? 1,
      estimatedCost: svc ? Number(svc.amount) : Number(it.estimatedCost) || 0,
      status: it.status && VALID_ITEM_STATUS.includes(it.status) ? it.status : 'pending',
      notes: it.notes ?? null,
      sortOrder: idx,
    }
  })
}

/**
 * A refusal decided while a plan's items are being replaced (Task 8.21-B, P2-165). It is THROWN inside the
 * transaction, so everything written before it (an administrator's gate override, for one) is rolled back;
 * the route answers `status` and `body`.
 */
class PlanItemsRefusal extends Error {
  constructor(
    readonly status: 400 | 402 | 409,
    readonly body: Record<string, unknown>
  ) {
    super(typeof body.error === 'string' ? body.error : 'Plan items refused')
    this.name = 'PlanItemsRefusal'
  }
}

/** The columns a body item may change on an item that already exists: nothing that prices or links it. */
type ItemEdit = Partial<
  Pick<
    typeof treatmentPlanItems.$inferInsert,
    'status' | 'notes' | 'toothNumber' | 'phase' | 'sortOrder'
  >
>

/**
 * What a body item changes on the stored item it names: only the editable columns it carries AND that differ
 * from what is stored (an item sent back as it was loaded changes nothing). `procedureName`, `estimatedCost`,
 * `serviceId`, `treatmentTypeId`, `appointmentId`, `patientCaseId` and `createdAt` are never read from the
 * body: a quoted price is the estimate's, and the links belong to the visit and the case. A value the column
 * cannot hold is the sentence that refuses the request.
 */
/** A whole number in `[min, max]`: the ranges below are sane ones, far inside what the integer columns hold. */
function wholeNumberIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function itemEdit(
  it: Record<string, unknown>,
  stored: typeof treatmentPlanItems.$inferSelect
): ItemEdit | string {
  const edit: ItemEdit = {}
  if (it.status !== undefined && it.status !== stored.status) {
    if (typeof it.status !== 'string' || !VALID_ITEM_STATUS.includes(it.status)) {
      return 'Invalid item status'
    }
    edit.status = it.status
  }
  if (it.notes !== undefined && it.notes !== stored.notes) {
    if (it.notes !== null && typeof it.notes !== 'string') return 'Invalid item notes'
    edit.notes = it.notes
  }
  if (it.toothNumber !== undefined && it.toothNumber !== stored.toothNumber) {
    if (it.toothNumber !== null && !wholeNumberIn(it.toothNumber, 1, 99)) {
      return 'A tooth number is a whole number from 1 to 99.'
    }
    edit.toothNumber = it.toothNumber as number | null
  }
  if (it.phase !== undefined && it.phase !== stored.phase) {
    if (!wholeNumberIn(it.phase, 1, 100)) return 'A phase is a whole number from 1 to 100.'
    edit.phase = it.phase
  }
  if (it.sortOrder !== undefined && it.sortOrder !== stored.sortOrder) {
    if (!wholeNumberIn(it.sortOrder, -1_000_000, 1_000_000)) {
      return 'The order of a procedure is a whole number between -1,000,000 and 1,000,000.'
    }
    edit.sortOrder = it.sortOrder
  }
  return edit
}

/**
 * `items` of `PATCH /api/treatment-plans/:id` (Task 8.21-B, P2-165). It used to delete every item and insert
 * `resolveCatalogPlanItems` copies, so the plan sheet's status select turned a plan made from a discounted
 * estimate (items 18000 and 55000) into catalogue-priced rows (20000 and 15000) with new ids, lost the links
 * of each item and skipped the payment gate. Now, on the caller's transaction (the plan's row is locked):
 *
 *   - an item that carries the id of one of THIS plan's items is UPDATED IN PLACE (`itemEdit`); an id that is
 *     not one of them (another plan's included) is a 400;
 *   - an item with no id is inserted from the catalogue, after the items that stay, as a new plan item always
 *     was;
 *   - an item of the plan the body does not mention is deleted, unless a live case stage points at it (its
 *     "Related Plan Item"): 409 PLAN_ITEM_IN_USE, nothing changed;
 *   - a status that CHANGES to a delivery status goes through the treatment payment gate exactly as
 *     `PATCH /items/:itemId` does (the same arguments), before anything is written; so does a NEW item that
 *     arrives already `scheduled` or `completed` (fix round 2, F-1: `resolveCatalogPlanItems` keeps the status
 *     the body names, so adding an item was a way round the gate), with the PLAN as the entity because the
 *     item has no id yet;
 *   - the plan's total is the SUM of the final items, read back from the database.
 *
 * Every refusal is thrown before the first write of this function.
 */
async function replacePlanItems(
  tx: DB,
  args: {
    planId: string
    items: unknown[]
    user: { id: string; roleId?: string | null }
    override: boolean
    overrideReason: string | null
  }
): Promise<{ total: number; updated: number; added: number; removed: number }> {
  const current = await tx
    .select()
    .from(treatmentPlanItems)
    .where(eq(treatmentPlanItems.planId, args.planId))
    .orderBy(asc(treatmentPlanItems.sortOrder))
  const stored = new Map(current.map((i) => [i.id, i]))

  const edits = new Map<string, ItemEdit>()
  const fresh: Array<Record<string, unknown>> = []
  for (const raw of args.items) {
    const it = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    if (it.id === undefined || it.id === null || it.id === '') {
      fresh.push(it)
      continue
    }
    const item = typeof it.id === 'string' ? stored.get(it.id) : undefined
    if (!item) {
      throw new PlanItemsRefusal(400, {
        error: 'A procedure in this request does not belong to this treatment plan.',
      })
    }
    if (edits.has(item.id)) {
      throw new PlanItemsRefusal(400, { error: 'A procedure appears twice in this request.' })
    }
    const edit = itemEdit(it, item)
    if (typeof edit === 'string') throw new PlanItemsRefusal(400, { error: edit })
    edits.set(item.id, edit)
  }
  const removed = current.filter((i) => !edits.has(i.id))

  if (removed.length > 0) {
    const [held] = await tx
      .select({ planItemId: caseStages.planItemId })
      .from(caseStages)
      .innerJoin(patientCases, eq(patientCases.id, caseStages.caseId))
      .where(
        and(
          inArray(
            caseStages.planItemId,
            removed.map((i) => i.id)
          ),
          isNull(caseStages.deletedAt),
          // A stage of a case that was deleted holds nothing (as the repo's other live-stage reads).
          isNull(patientCases.deletedAt)
        )
      )
      .limit(1)
    if (held) {
      const name = removed.find((i) => i.id === held.planItemId)?.procedureName
      throw new PlanItemsRefusal(409, {
        error: `${name ? `"${name}"` : 'A procedure'} is linked to a case stage (its Related Plan Item), so it cannot be removed from the plan. Unlink it there first.`,
        code: 'PLAN_ITEM_IN_USE',
      })
    }
  }

  // §6.3 — a NEW item takes its name and cost from the catalogue where it names a service. Resolved here (a
  // read) and not at the insert, so the status it will be stored with is known to the gate below.
  const resolvedFresh = fresh.length > 0 ? await resolveCatalogPlanItems(tx, fresh) : []

  // Treatment payment gate: moving an item to a delivery status IS treatment delivery, as on the item route.
  for (const [itemId, edit] of edits) {
    if (!edit.status || !DELIVERY_ITEM_STATUSES.includes(edit.status)) continue
    const gate = await gateByPlan(
      {
        db: tx,
        userId: args.user.id,
        isAdmin: args.user.roleId === 'admin',
        override: args.override,
        overrideReason: args.overrideReason,
        action: `plan_item:${edit.status}`,
        entityId: itemId,
      },
      args.planId
    )
    if (gate) throw new PlanItemsRefusal(gate.status, gate.body)
  }
  // A NEW item that arrives already `scheduled` or `completed` is treatment delivery added in one step: gated the
  // same way, one call each, with the plan as the entity (it has no id yet), before the first write.
  for (const item of resolvedFresh) {
    if (!DELIVERY_ITEM_STATUSES.includes(item.status)) continue
    const gate = await gateByPlan(
      {
        db: tx,
        userId: args.user.id,
        isAdmin: args.user.roleId === 'admin',
        override: args.override,
        overrideReason: args.overrideReason,
        action: `plan_item:${item.status}`,
        entityId: args.planId,
      },
      args.planId
    )
    if (gate) throw new PlanItemsRefusal(gate.status, gate.body)
  }

  const now = new Date()
  let updated = 0
  for (const [itemId, edit] of edits) {
    if (Object.keys(edit).length === 0) continue
    await tx
      .update(treatmentPlanItems)
      .set({ ...edit, updatedAt: now })
      .where(and(eq(treatmentPlanItems.id, itemId), eq(treatmentPlanItems.planId, args.planId)))
    updated += 1
  }
  if (removed.length > 0) {
    await tx.delete(treatmentPlanItems).where(
      and(
        eq(treatmentPlanItems.planId, args.planId),
        inArray(
          treatmentPlanItems.id,
          removed.map((i) => i.id)
        )
      )
    )
  }
  if (resolvedFresh.length > 0) {
    const lastKept = Math.max(
      -1,
      ...current
        .filter((i) => edits.has(i.id))
        .map((i) => edits.get(i.id)?.sortOrder ?? i.sortOrder)
    )
    await tx
      .insert(treatmentPlanItems)
      .values(
        resolvedFresh.map((r, k) => ({ ...r, planId: args.planId, sortOrder: lastKept + 1 + k }))
      )
  }

  const [sum] = await tx
    .select({ total: sql<number>`coalesce(sum(${treatmentPlanItems.estimatedCost}), 0)::int` })
    .from(treatmentPlanItems)
    .where(eq(treatmentPlanItems.planId, args.planId))
  return { total: Number(sum?.total ?? 0), updated, added: fresh.length, removed: removed.length }
}

// GET /api/treatment-plans — global list (newest first, with patient name)
treatmentPlansApp.get('/', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (
    !(await checkPermission(c, user.id, MODULES.MEDICAL_RECORDS as string, ACTIONS.READ as string))
  ) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const db = getDb(process.env.DATABASE_URL!)
  const statusFilter = c.req.query('status')
  const statusArray = statusFilter ? statusFilter.split(',') : undefined
  const search = c.req.query('search')?.toLowerCase()
  // The Clinical view splits this list into two tabs (Estimates / Treatment Plans),
  // so it asks for one entity kind at a time. Omitted = both (legacy callers).
  const entityTypeFilter = c.req.query('entityType')
  const wantPlans = entityTypeFilter !== 'estimate'
  const wantEstimates = entityTypeFilter !== 'plan'

  try {
    // Built unconditionally so the empty-skip branch below keeps the row type
    // (drizzle only executes on await), instead of collapsing to never[].
    const planQuery = db
      .select({
        id: treatmentPlans.id,
        title: treatmentPlans.title,
        status: treatmentPlans.status,
        totalEstimated: treatmentPlans.totalEstimated,
        createdAt: treatmentPlans.createdAt,
        patientUuid: patients.id,
        patientName: patients.name,
        patientCode: patients.patientId,
        createdByName: userTable.name,
        caseId: patientCases.id,
        caseNumber: patientCases.caseNumber,
      })
      .from(treatmentPlans)
      .leftJoin(patients, eq(treatmentPlans.patientId, patients.id))
      .leftJoin(userTable, eq(treatmentPlans.createdById, userTable.id))
      .leftJoin(patientCases, eq(patientCases.planId, treatmentPlans.id))
      .where(
        and(
          statusArray ? inArray(treatmentPlans.status, statusArray) : undefined,
          // An archived patient's plans and estimates are the Administrator's (Task 8.20-B2b).
          patientVisibleSql(treatmentPlans.patientId, user)
        )
      )
      .orderBy(desc(treatmentPlans.createdAt))
      .limit(500)

    const baseRows: Awaited<typeof planQuery> = wantPlans ? await planQuery : []

    // Item counts per plan (single grouped query, then map back).
    const planIds = baseRows.map((r) => r.id)
    const itemCounts =
      planIds.length > 0
        ? await db
            .select({ planId: treatmentPlanItems.planId, n: count() })
            .from(treatmentPlanItems)
            .where(inArray(treatmentPlanItems.planId, planIds))
            .groupBy(treatmentPlanItems.planId)
        : []
    const countByPlan = new Map(itemCounts.map((c) => [c.planId, Number(c.n)]))

    // Shape to the nested contract the clinical treatments tab consumes:
    // { patient: { id, name, patientId }, itemCount, createdByName }.
    let rows = baseRows.map((r) => ({
      id: r.id,
      title: r.title,
      status: r.status,
      totalEstimated: r.totalEstimated,
      createdAt: r.createdAt,
      patient: {
        id: r.patientUuid ?? '',
        name: r.patientName ?? 'Unknown patient',
        patientId: r.patientCode ?? null,
      },
      itemCount: countByPlan.get(r.id) ?? 0,
      createdByName: r.createdByName ?? null,
      caseId: r.caseId ?? null,
      caseNumber: r.caseNumber ?? null,
      // Widened so the estimate rows can be merged into this list below.
      entityType: 'plan' as 'plan' | 'estimate',
    }))

    // Estimates are draft one-time invoices, so they only belong in a result set whose
    // status filter would admit a draft row (or has no filter at all).
    const shouldFetchEstimates =
      wantEstimates &&
      (!statusArray || statusArray.includes('draft') || statusArray.includes('presented'))

    if (shouldFetchEstimates) {
      const invRows = await db
        .select({
          id: invoices.id,
          title: invoices.description,
          status: invoices.status,
          totalEstimated: invoices.total,
          createdAt: invoices.createdAt,
          patientUuid: patients.id,
          patientName: patients.name,
          patientCode: patients.patientId,
          createdByName: userTable.name,
          invoiceNumber: invoices.invoiceNumber,
        })
        .from(invoices)
        .leftJoin(patients, eq(invoices.patientId, patients.id))
        .leftJoin(userTable, eq(invoices.createdBy, userTable.id))
        .where(
          and(
            eq(invoices.type, 'one_time'),
            eq(invoices.status, 'draft'),
            patientVisibleSql(invoices.patientId, user)
          )
        )
        .orderBy(desc(invoices.createdAt))
        .limit(500)

      const invIds = invRows.map((r) => r.id)
      const invCounts =
        invIds.length > 0
          ? await db
              .select({ invoiceId: invoiceLines.invoiceId, n: count() })
              .from(invoiceLines)
              .where(inArray(invoiceLines.invoiceId, invIds))
              .groupBy(invoiceLines.invoiceId)
          : []
      const countByInv = new Map(invCounts.map((c) => [c.invoiceId, Number(c.n)]))

      const estRows = invRows.map((r) => ({
        id: r.id,
        title: r.title || `Estimate ${r.invoiceNumber}`,
        status: 'draft',
        totalEstimated: Number(r.totalEstimated),
        createdAt: r.createdAt,
        patient: {
          id: r.patientUuid ?? '',
          name: r.patientName ?? 'Unknown patient',
          patientId: r.patientCode ?? null,
        },
        itemCount: countByInv.get(r.id) ?? 0,
        createdByName: r.createdByName ?? null,
        caseId: null,
        caseNumber: null,
        entityType: 'estimate' as const,
      }))

      rows = [...rows, ...estRows]
      rows.sort((a, b) => {
        const da = a.createdAt ? new Date(a.createdAt).getTime() : 0
        const db = b.createdAt ? new Date(b.createdAt).getTime() : 0
        return db - da
      })
      rows = rows.slice(0, 500)
    }

    if (search) {
      rows = rows.filter(
        (p) =>
          p.patient.name.toLowerCase().includes(search) || p.title.toLowerCase().includes(search)
      )
    }

    return c.json({ success: true, data: rows })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed' }, 500)
  }
})

// GET /api/treatment-plans/patient/:patientId — list for a patient with items
treatmentPlansApp.get('/patient/:patientId', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (
    !(await checkPermission(c, user.id, MODULES.MEDICAL_RECORDS as string, ACTIONS.READ as string))
  ) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const patientId = c.req.param('patientId')
  const db = getDb(process.env.DATABASE_URL!)

  try {
    const plans = await db
      .select()
      .from(treatmentPlans)
      .where(eq(treatmentPlans.patientId, patientId))
      .orderBy(desc(treatmentPlans.createdAt))

    const planIds = plans.map((p) => p.id)

    // Case numbers for the whole page in one round-trip — the UI shows the case
    // id in place of the plan title.
    const caseRows =
      planIds.length > 0
        ? await db
            .select({
              id: patientCases.id,
              caseNumber: patientCases.caseNumber,
              planId: patientCases.planId,
            })
            .from(patientCases)
            .where(inArray(patientCases.planId, planIds))
        : []
    const caseByPlan = new Map(caseRows.map((r) => [r.planId as string, r]))

    // Fetch items per plan
    const result = await Promise.all(
      plans.map(async (p) => {
        const planItems = await db
          .select()
          .from(treatmentPlanItems)
          .where(eq(treatmentPlanItems.planId, p.id))
          .orderBy(asc(treatmentPlanItems.phase), asc(treatmentPlanItems.sortOrder))
        const linked = caseByPlan.get(p.id)
        return {
          ...p,
          items: planItems,
          caseId: linked?.id ?? null,
          caseNumber: linked?.caseNumber ?? null,
        }
      })
    )

    return c.json({ success: true, data: result })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed' }, 500)
  }
})

// GET /api/treatment-plans/:id — single plan with items
treatmentPlansApp.get('/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (
    !(await checkPermission(c, user.id, MODULES.MEDICAL_RECORDS as string, ACTIONS.READ as string))
  ) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const id = c.req.param('id')
  const db = getDb(process.env.DATABASE_URL!)

  try {
    // A plan of an archived patient is the Administrator's: for anyone else the 404 of a plan that does not
    // exist (Task 8.20-B2b).
    const [plan] = await db
      .select()
      .from(treatmentPlans)
      .where(and(eq(treatmentPlans.id, id), patientVisibleSql(treatmentPlans.patientId, user)))
      .limit(1)
    if (!plan) return c.json({ error: 'Not found' }, 404)
    const items = await db
      .select()
      .from(treatmentPlanItems)
      .where(eq(treatmentPlanItems.planId, id))
      .orderBy(asc(treatmentPlanItems.phase), asc(treatmentPlanItems.sortOrder))
    const [linkedCase] = await db
      .select({ id: patientCases.id, caseNumber: patientCases.caseNumber })
      .from(patientCases)
      .where(eq(patientCases.planId, id))
      .limit(1)
    return c.json({
      success: true,
      data: {
        ...plan,
        items,
        caseId: linkedCase?.id ?? null,
        caseNumber: linkedCase?.caseNumber ?? null,
      },
    })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed' }, 500)
  }
})

/**
 * Decision D12 (audit F36): a plan built from an estimate keeps the prices the patient
 * was quoted. The caller names the estimate (`sourceInvoiceId`) and, for each
 * procedure seeded from it, the estimate line it came from (`sourceLineId`). Each such
 * procedure is priced at that line's quoted total; the catalogue base price, which
 * drops any variant, tooth class, surcharge or discount, applies only to hand-added
 * procedures. Runs inside the creating transaction, with the estimate row locked, so
 * two requests cannot both build a plan for the same estimate.
 */
type QuotedLine = { serviceId: string | null; lineTotal: number; description: string }
type QuoteResult =
  | { ok: true; sourceInvoiceId: string | null; lines: Map<string, QuotedLine> }
  | { ok: false; status: 400 | 404 | 409; error: string }

const uuidSchema = z.string().uuid()

async function loadQuote(
  tx: DB,
  patientId: string,
  rawSource: unknown,
  items: ReadonlyArray<{ sourceLineId?: unknown }>
): Promise<QuoteResult> {
  const lineIds: unknown[] = items
    .map((it) => it?.sourceLineId)
    .filter((v) => v != null && v !== '')
  if (rawSource == null || rawSource === '') {
    if (lineIds.length > 0) {
      return { ok: false, status: 400, error: 'sourceLineId needs a sourceInvoiceId' }
    }
    return { ok: true, sourceInvoiceId: null, lines: new Map() }
  }
  const source = uuidSchema.safeParse(rawSource)
  if (!source.success) return { ok: false, status: 400, error: 'Invalid sourceInvoiceId' }
  if (lineIds.some((id) => !uuidSchema.safeParse(id).success)) {
    return { ok: false, status: 400, error: 'Invalid sourceLineId' }
  }
  if (new Set(lineIds).size !== lineIds.length) {
    return { ok: false, status: 400, error: 'Each estimate line can be used once' }
  }

  const [estimate] = await tx
    .select({
      id: invoices.id,
      patientId: invoices.patientId,
      type: invoices.type,
      status: invoices.status,
      invoiceNumber: invoices.invoiceNumber,
    })
    .from(invoices)
    .where(eq(invoices.id, source.data))
    .for('update')
  if (!estimate || estimate.type !== 'one_time') {
    return { ok: false, status: 404, error: 'Estimate not found' }
  }
  if (estimate.patientId !== patientId) {
    return { ok: false, status: 400, error: 'That estimate belongs to another patient' }
  }
  // Same rule as /from-invoice: a plan exists once reception has committed the charge.
  if (estimate.status === 'draft') {
    return {
      ok: false,
      status: 409,
      error: `Estimate ${estimate.invoiceNumber} has not been issued yet. Reception must confirm it before a treatment plan is created.`,
    }
  }
  if (estimate.status === 'void') {
    return { ok: false, status: 409, error: `Estimate ${estimate.invoiceNumber} was voided.` }
  }
  const [existing] = await tx
    .select({ id: treatmentPlans.id })
    .from(treatmentPlans)
    .where(eq(treatmentPlans.sourceInvoiceId, estimate.id))
    .limit(1)
  if (existing) {
    return {
      ok: false,
      status: 409,
      error: `A treatment plan already exists for estimate ${estimate.invoiceNumber}.`,
    }
  }

  const rows = await tx
    .select({
      id: invoiceLines.id,
      serviceId: invoiceLines.serviceId,
      lineTotal: invoiceLines.lineTotal,
      description: invoiceLines.description,
    })
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, estimate.id))
  const lines = new Map(
    rows.map((r) => [
      r.id,
      { serviceId: r.serviceId, lineTotal: Number(r.lineTotal), description: r.description },
    ])
  )
  if (lineIds.some((id) => !lines.has(id as string))) {
    return {
      ok: false,
      status: 400,
      error: 'A procedure names a line that is not on that estimate',
    }
  }
  return { ok: true, sourceInvoiceId: estimate.id, lines }
}

// POST /api/treatment-plans — create plan with items
// Body: { patientId, title, notes?, items: [{ procedureName, toothNumber?, phase, estimatedCost, notes? }] }
treatmentPlansApp.post('/', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (
    !(await checkPermission(
      c,
      user.id,
      MODULES.MEDICAL_RECORDS as string,
      ACTIONS.CREATE as string
    ))
  ) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const body = await c.req.json()
  if (!body.patientId || !body.title) return c.json({ error: 'patientId and title required' }, 400)

  // Reading an estimate's quoted prices is estimate access, so naming one needs it.
  if (
    body.sourceInvoiceId != null &&
    body.sourceInvoiceId !== '' &&
    !(await checkPermission(c, user.id, MODULES.ESTIMATES as string, ACTIONS.READ as string))
  ) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const db = getDb(process.env.DATABASE_URL!)
  // Loose JSON from the client: every field is checked or converted where it is used.
  const items: Array<Record<string, unknown>> = Array.isArray(body.items) ? body.items : []

  // F37: a typed cost is a whole, non-negative number of cents. A fraction used to reach
  // the integer column and come back as a raw 500, and a negative cost was stored. (A
  // procedure quoted on the estimate takes its cost from there, so it is not checked.)
  const badCost = items.some((it) => {
    if (it?.sourceLineId) return false
    if (it?.estimatedCost == null || it.estimatedCost === '') return false
    const n = Number(it.estimatedCost)
    return !Number.isInteger(n) || n < 0
  })
  if (badCost) {
    return c.json({ error: 'estimatedCost must be a whole number of cents, zero or more' }, 400)
  }

  try {
    const outcome = await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as DB
      const quote = await loadQuote(tx, body.patientId, body.sourceInvoiceId, items)
      if (!quote.ok) return quote

      // A procedure seeded from the estimate takes that line's service, so its catalogue
      // details (treatment type) match the line it is priced from.
      const quotedFor = (it: { sourceLineId?: unknown }) =>
        typeof it?.sourceLineId === 'string' ? quote.lines.get(it.sourceLineId) : undefined
      const normalised = items.map((it) => {
        const q = quotedFor(it)
        return q ? { ...it, serviceId: q.serviceId } : it
      })
      // §6.3 — catalog is the source of truth for name + cost where a service is linked,
      // except for a procedure quoted on the estimate (D12): the quote stands, and the
      // doctor's own wording of the procedure is kept.
      const resolved = (await resolveCatalogPlanItems(tx, normalised)).map((r, idx) => {
        const q = quotedFor(items[idx])
        if (!q) return r
        const rawName = items[idx]?.procedureName
        const typed = typeof rawName === 'string' ? rawName.trim() : ''
        return { ...r, estimatedCost: q.lineTotal, procedureName: typed || q.description }
      })
      const total = resolved.reduce((s, i) => s + i.estimatedCost, 0)

      const [plan] = await tx
        .insert(treatmentPlans)
        .values({
          patientId: body.patientId,
          title: body.title,
          // The real link (0208): the day-sheet and reception's confirm find the plan by it.
          sourceInvoiceId: quote.sourceInvoiceId,
          totalEstimated: total,
          status: 'created',
          notes: body.notes ?? null,
          createdById: user.id,
        })
        .returning()

      if (resolved.length > 0) {
        await tx.insert(treatmentPlanItems).values(resolved.map((r) => ({ ...r, planId: plan.id })))
      }

      // Every plan is a case — the case number is what staff quote, and the UI
      // shows it in place of the plan title.
      const patientCase = await ensureCaseForPlan(tx, {
        planId: plan.id,
        patientId: plan.patientId,
        createdById: user.id,
      })
      return { ok: true as const, plan, patientCase, total }
    })
    if (!outcome.ok) return c.json({ error: outcome.error }, outcome.status)
    const { plan, patientCase, total } = outcome

    await createAuditLog(db, {
      userId: user.id,
      action: 'create',
      module: 'medical_records',
      entityId: plan.id,
      entityName: `Treatment Plan: ${patientCase.caseNumber}`,
      changes: { title: body.title, itemCount: items.length, total, case: patientCase.caseNumber },
    })

    return c.json({
      success: true,
      data: { ...plan, caseId: patientCase.id, caseNumber: patientCase.caseNumber },
    })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed' }, 500)
  }
})

// POST /api/treatment-plans/from-invoice — build a draft plan from an estimate.
// Body: { invoiceId, title? }. The doctor's estimate already carries the resolved
// matrix price per line (variant / tooth class / quantity), so items are copied
// straight across rather than going through resolveCatalogPlanItems — that would
// re-resolve cost from the catalog base price and silently disagree with the
// estimate the patient was quoted. Mirrors the auto-plan built on worklist confirm.
treatmentPlansApp.post('/from-invoice', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (
    !(await checkPermission(
      c,
      user.id,
      MODULES.MEDICAL_RECORDS as string,
      ACTIONS.CREATE as string
    ))
  ) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const body = await c.req.json().catch(() => ({}))
  if (!body.invoiceId) return c.json({ error: 'invoiceId required' }, 400)

  const invoiceId = z.string().uuid().safeParse(body.invoiceId)
  if (!invoiceId.success) return c.json({ error: 'Estimate not found' }, 404)

  const db = getDb(process.env.DATABASE_URL!)

  try {
    // One transaction on a locked estimate row (F40): promoting an estimate that
    // already has a plan, or two promotions at once, used to make a second plan.
    const outcome = await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as DB
      const [invoice] = await tx
        .select({
          id: invoices.id,
          patientId: invoices.patientId,
          invoiceNumber: invoices.invoiceNumber,
          status: invoices.status,
          type: invoices.type,
          appointmentId: invoices.appointmentId,
          treatmentPlanId: invoices.treatmentPlanId,
          issuedAt: invoices.issuedAt,
          createdAt: invoices.createdAt,
        })
        .from(invoices)
        .where(eq(invoices.id, invoiceId.data))
        .for('update')
      // Only an estimate (a one-time invoice) is promoted, never a plan instalment.
      if (!invoice || invoice.type !== 'one_time') {
        return { ok: false as const, status: 404 as const, error: 'Estimate not found' }
      }
      if (!invoice.patientId) {
        return { ok: false as const, status: 400 as const, error: 'Estimate has no patient' }
      }
      // D3 tier 1: a plan may be drafted once reception has COMMITTED the charge.
      // Building one from a draft estimate is what let a treatment plan exist for
      // an amount nobody had agreed to bill yet.
      if (invoice.status === 'draft') {
        return {
          ok: false as const,
          status: 409 as const,
          error: `Estimate ${invoice.invoiceNumber} has not been issued yet. Reception must confirm it before a treatment plan is created.`,
        }
      }
      if (invoice.status === 'void') {
        return {
          ok: false as const,
          status: 409 as const,
          error: `Estimate ${invoice.invoiceNumber} was voided.`,
        }
      }
      // One plan per estimate — the same rule as the plan sheet and reception's confirm.
      const [existing] = await tx
        .select({ id: treatmentPlans.id })
        .from(treatmentPlans)
        .where(eq(treatmentPlans.sourceInvoiceId, invoice.id))
        .limit(1)
      if (existing) {
        return {
          ok: false as const,
          status: 409 as const,
          error: `A treatment plan already exists for estimate ${invoice.invoiceNumber}.`,
        }
      }

      const lines = await tx
        .select({
          serviceId: invoiceLines.serviceId,
          description: invoiceLines.description,
          lineTotal: invoiceLines.lineTotal,
        })
        .from(invoiceLines)
        .where(eq(invoiceLines.invoiceId, invoice.id))
        .orderBy(asc(invoiceLines.lineNumber))
      if (lines.length === 0) {
        return { ok: false as const, status: 400 as const, error: 'Estimate has no lines' }
      }

      // A supplemental estimate names the plan it adds to (Task 8.21-B, P2-167), and its lines were ADDED to
      // that plan when it was issued (reception's Confirm and the issue route both do it, once). Nothing
      // records that an estimate's lines are already on a plan, so adding them again here would double them:
      // an estimate that names a plan this patient's plan could take is refused, writing nothing. A plan that
      // cannot take it (another patient's, declined, completed, missing) leaves the estimate a plan of its own.
      const named = await findAppendablePlan(tx, {
        patientId: invoice.patientId,
        treatmentPlanId: invoice.treatmentPlanId,
      })
      if (named) {
        return {
          ok: false as const,
          status: 409 as const,
          code: 'ALREADY_SUPPLEMENTED' as const,
          error: `Estimate ${invoice.invoiceNumber} was added to treatment plan "${named.title}" when it was issued, so no plan is built from it.`,
        }
      }

      const total = lines.reduce((s, l) => s + Number(l.lineTotal), 0)
      const title = (body.title as string) || `Plan from Estimate ${invoice.invoiceNumber}`

      const [plan] = await tx
        .insert(treatmentPlans)
        .values({
          patientId: invoice.patientId,
          title,
          // The real link (0208) — `title` is caller-supplied and may be edited.
          sourceInvoiceId: invoice.id,
          totalEstimated: total,
          status: 'created',
          notes: body.notes ?? null,
          createdById: user.id,
        })
        .returning()

      await tx.insert(treatmentPlanItems).values(
        lines.map((l, i) => ({
          planId: plan.id,
          procedureName: l.description || 'Procedure',
          serviceId: l.serviceId,
          estimatedCost: Number(l.lineTotal),
          status: 'pending',
          sortOrder: i,
        }))
      )

      // One visit, one case (Task 8.15, P2-17): the plan joins the case of the day the estimate was for
      // — the day of the visit it is linked to, else the day it was issued — and opens one only when
      // that day has none.
      const patientCase = await attachPlanToVisitCase(tx, {
        planId: plan.id,
        patientId: plan.patientId,
        createdById: user.id,
        visitDay: await visitClinicDay(
          tx,
          invoice.appointmentId,
          invoice.issuedAt ?? invoice.createdAt
        ),
      })
      return {
        ok: true as const,
        plan,
        patientCase,
        total,
        lineCount: lines.length,
        invoiceId: invoice.id,
      }
    })
    if (!outcome.ok) {
      return c.json(
        { error: outcome.error, ...('code' in outcome ? { code: outcome.code } : {}) },
        outcome.status
      )
    }
    const { plan, patientCase, total, lineCount } = outcome

    await createAuditLog(db, {
      userId: user.id,
      action: 'create',
      module: 'medical_records',
      entityId: plan.id,
      entityName: `Treatment Plan: ${patientCase.caseNumber}`,
      changes: {
        fromInvoiceId: outcome.invoiceId,
        itemCount: lineCount,
        total,
        case: patientCase.caseNumber,
      },
    })

    return c.json({
      success: true,
      data: { ...plan, caseId: patientCase.id, caseNumber: patientCase.caseNumber },
    })
  } catch (error: unknown) {
    logError(error, { context: 'Treatment plan from estimate' })
    return c.json({ error: 'Failed to create treatment plan from estimate' }, 500)
  }
})

// PATCH /api/treatment-plans/:id — update header fields or replace items
treatmentPlansApp.patch('/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (
    !(await checkPermission(
      c,
      user.id,
      MODULES.MEDICAL_RECORDS as string,
      ACTIONS.UPDATE as string
    ))
  ) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const id = c.req.param('id')
  const body = await c.req.json()
  const db = getDb(process.env.DATABASE_URL!)

  const updates: any = { updatedAt: new Date() }
  if (body.title !== undefined) updates.title = body.title
  if (body.notes !== undefined) updates.notes = body.notes
  if (body.status !== undefined) {
    if (!VALID_PLAN_STATUS.includes(body.status)) return c.json({ error: 'Invalid status' }, 400)
    updates.status = body.status
    if (body.status === 'presented' && !body.presentedAt) updates.presentedAt = new Date()
    if (body.status === 'accepted' && !body.acceptedAt) updates.acceptedAt = new Date()
    if (body.status === 'declined') updates.declinedAt = new Date()
    if (body.status === 'completed') updates.completedAt = new Date()
  }
  // Signature payload (when accepting)
  if (body.signatureData !== undefined) updates.signatureData = body.signatureData
  if (body.signedByName !== undefined) updates.signedByName = body.signedByName
  if (body.signedRelationship !== undefined) updates.signedRelationship = body.signedRelationship

  try {
    // ONE transaction on the plan's locked row (Task 8.21-B, P2-165): the header, the items and the total
    // change together or not at all, and two edits of one plan take turns.
    const outcome = await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as DB
      const [existing] = await tx
        .select()
        .from(treatmentPlans)
        .where(and(eq(treatmentPlans.id, id), patientVisibleSql(treatmentPlans.patientId, user)))
        .limit(1)
        .for('update')
      if (!existing) return null

      // Items, if provided: changed in place, never replaced by catalogue copies (`replacePlanItems`).
      let itemChanges: Awaited<ReturnType<typeof replacePlanItems>> | null = null
      if (Array.isArray(body.items)) {
        itemChanges = await replacePlanItems(tx, {
          planId: id,
          items: body.items,
          user,
          override: body.override === true,
          overrideReason: body.overrideReason ?? null,
        })
        updates.totalEstimated = itemChanges.total
      }

      const [updated] = await tx
        .update(treatmentPlans)
        .set(updates)
        .where(eq(treatmentPlans.id, id))
        .returning()
      return { updated, itemChanges }
    })
    if (!outcome) return c.json({ error: 'Not found' }, 404)
    const { updated, itemChanges } = outcome

    await createAuditLog(db, {
      userId: user.id,
      action: 'update',
      module: 'medical_records',
      entityId: id,
      entityName: `Treatment Plan: ${updated.title}`,
      changes: itemChanges
        ? {
            ...updates,
            itemsUpdated: itemChanges.updated,
            itemsAdded: itemChanges.added,
            itemsRemoved: itemChanges.removed,
          }
        : updates,
    })

    return c.json({ success: true, data: updated })
  } catch (error: unknown) {
    if (error instanceof PlanItemsRefusal) return c.json(error.body, error.status)
    logError(error, { context: 'Treatment plan update' })
    return c.json({ error: 'Failed' }, 500)
  }
})

// PATCH /api/treatment-plans/items/:itemId — update a single item
treatmentPlansApp.patch('/items/:itemId', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  // Same grant as PATCH /:id — a plan item's status is plan data, and this was
  // the one write in the file that authenticated without authorising.
  if (
    !(await checkPermission(
      c,
      user.id,
      MODULES.MEDICAL_RECORDS as string,
      ACTIONS.UPDATE as string
    ))
  ) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const itemId = c.req.param('itemId')
  const body = await c.req.json()
  const db = getDb(process.env.DATABASE_URL!)

  try {
    const updates: any = {}
    if (body.status !== undefined) {
      // Only the statuses an item can have (Task 8.21-B, fix round 1): the plan sheet sends every change of a
      // procedure's status here, and the route used to store any text it was sent.
      if (typeof body.status !== 'string' || !VALID_ITEM_STATUS.includes(body.status)) {
        return c.json({ error: 'Invalid item status' }, 400)
      }
      updates.status = body.status
    }
    if (Object.keys(updates).length === 0) return c.json({ error: 'No valid fields' }, 400)

    // The item is found through its PLAN, with the archived-patient condition of the plan's own routes, BEFORE
    // the gate or the update (Task 8.21-B, fix round 2, F-2): for anyone but an Administrator an archived
    // patient's item is the 404 of an item that does not exist, so nothing says "archived" and nothing is
    // written or gated. The plan's id and title and the item's status as it is now come with it, for the gate
    // and the audit row.
    const [item] = await db
      .select({
        planId: treatmentPlanItems.planId,
        status: treatmentPlanItems.status,
        planTitle: treatmentPlans.title,
      })
      .from(treatmentPlanItems)
      .innerJoin(treatmentPlans, eq(treatmentPlans.id, treatmentPlanItems.planId))
      .where(
        and(eq(treatmentPlanItems.id, itemId), patientVisibleSql(treatmentPlans.patientId, user))
      )
      .limit(1)
    if (!item) return c.json({ error: 'Item not found' }, 404)

    // ── Treatment payment gate ──────────────────────────────────────────────
    // Moving an item to `scheduled` or `completed` IS treatment delivery — the
    // money-critical boundary. `pending` and `cancelled` are always allowed:
    // planning and backing out cost nothing.
    if (DELIVERY_ITEM_STATUSES.includes(body.status)) {
      const gate = await gateByPlan(
        {
          db,
          userId: user.id,
          isAdmin: user.roleId === 'admin',
          override: body.override === true,
          overrideReason: body.overrideReason ?? null,
          action: `plan_item:${body.status}`,
          entityId: itemId,
        },
        item.planId
      )
      if (gate) return c.json(gate.body, gate.status)
    }

    // The update's own WHERE carries the same condition: a row that became hidden between the read and the write
    // matches nothing and is not written.
    const [updated] = await db
      .update(treatmentPlanItems)
      .set({ ...updates, updatedAt: new Date() })
      .where(itemOfVisiblePlan(itemId, user))
      .returning()
    if (!updated) return c.json({ error: 'Item not found' }, 404)

    // A real change of status is audited, once, after the write: the PLAN is the entity (as in the plan's own
    // PATCH), and the row holds the item's id and the old and new status, no names.
    if (item.status !== updates.status) {
      await createAuditLog(db, {
        userId: user.id,
        action: 'update',
        module: 'medical_records',
        entityId: item.planId,
        entityName: `Treatment Plan: ${item.planTitle}`,
        changes: { itemId, status: { from: item.status, to: updates.status } },
      })
    }
    return c.json({ success: true, data: updated })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed' }, 500)
  }
})

// DELETE /api/treatment-plans/:id
treatmentPlansApp.delete('/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (
    !(await checkPermission(
      c,
      user.id,
      MODULES.MEDICAL_RECORDS as string,
      ACTIONS.DELETE as string
    ))
  ) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const id = c.req.param('id')
  const db = getDb(process.env.DATABASE_URL!)

  try {
    // Capture BEFORE snapshot then delete, so we can persist the full row in the audit log.
    const before = await db.query.treatmentPlans.findFirst({
      where: and(eq(treatmentPlans.id, id), patientVisibleSql(treatmentPlans.patientId, user)),
    })
    if (!before) return c.json({ error: 'Not found' }, 404)

    const reason = c.req.query('reason') ?? null

    await db.delete(treatmentPlans).where(eq(treatmentPlans.id, id))

    await recordDiffAudit(db, {
      userId: user.id,
      action: 'delete',
      module: 'medical_records',
      entityId: id,
      entityName: `Treatment Plan: ${before.title}`,
      before,
      after: null,
      reason,
    })

    return c.json({ success: true })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed' }, 500)
  }
})

export { treatmentPlansApp }
