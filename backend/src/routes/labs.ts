/**
 * Labs module — Phase 4
 *
 * Vendors (internal + external), services catalog, lab cases, photos.
 *
 * What a case costs the clinic is booked when the case is ordered (Task 8.7, `lib/lab-cost-accrual.ts`):
 * DR the lab_work expense account / CR 2150 Lab Fees Payable. An edit of the cost adjusts it, a
 * cancellation takes it back, deleting the case takes it back, and paying the lab (`clear-expense`)
 * settles it. No report waits for it: `GET /cases/expense-ready` is only the list of bills still to pay.
 *
 * A case of an ARCHIVED patient is the Administrator's (the owner's rule of 2026-11-23; lib/patient-visibility.ts).
 * The case list and `GET /cases/:id` leave it out, and so does every other door that names a case or a photo of
 * one by its id (Task 8.21-E: `labCaseVisibleTo`, `visibleLabCase`): for anyone else they answer the 404 of a case
 * that does not exist. Two doors keep every case on purpose: the bills list (`GET /cases/expense-ready`) and
 * paying the lab (`POST /cases/:id/clear-expense`), because the lab must be paid whoever the patient is.
 */

import { defaultPatientCharge } from '@denel/utils'
import {
  and,
  asc,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { Hono } from 'hono'
import { type DB, getDb } from '../db'
import {
  expenses,
  labBaseServices,
  labCasePhotos,
  labCaseStatuses,
  labCaseStatusHistory,
  labCases,
  labServiceCategories,
  labServices,
  labVendorServiceExpressOptions,
  labVendors,
  patientReminders,
  patients,
  serviceChangeRequests,
  user as userTable,
} from '../db/schema'
import { createAuditLog } from '../lib/audit'
import { lockLabCase } from '../lib/db-locks'
import { reverseExpenseGL } from '../lib/expense-service'
import { createExternalLabInvoice, createInternalLabInvoice } from '../lib/lab-case-billing'
import { insertLabCase } from '../lib/lab-case-service'
import {
  bookLabCaseCost,
  clearLabCaseExpense,
  type LabCostSync,
  reverseLabCaseCost,
  syncLabCaseCostAfterEdit,
} from '../lib/lab-cost-accrual'
import { composeLabUpdateMessage } from '../lib/lab-sms'
import { getLabDailySummary } from '../lib/lab-summary'
import { resolveTurnaroundDays } from '../lib/lab-turnaround'
import { logError } from '../lib/logger'
import { ACTIONS, MODULES } from '../lib/modules'
import { canSeeArchivedPatients, patientVisibleSql } from '../lib/patient-visibility'
import { isUniqueViolation } from '../lib/pg-errors'
import { checkPermission, getCurrentUser, isAdmin } from '../lib/rbac'
import { getDefaultLabTurnaroundDays } from '../lib/settings-store'
import { sendSMS } from '../lib/sms'
import type { HonoEnv } from '../lib/types'

const labsApp = new Hono<HonoEnv>()

/** A delete found part-way to be impossible: thrown inside its transaction so everything rolls back. */
class LabDeleteBlocked extends Error {}

/**
 * Said when a closed (or not yet opened) accounting month stopped the books from following the case, in
 * the words of what was being done: the cost is booked (an order, or an edit of a case never booked),
 * adjusted (a changed cost) or taken back (a cancellation, where the cost is booked and the TAKING BACK
 * is what failed). The case itself is always saved and nothing is half-posted. A booking or an
 * adjustment is retried by the next edit of the cost or the status; a cancellation by saving the
 * cancellation again (a repeated PATCH of the same `cancelled` status).
 */
const COST_WARNINGS = {
  booked:
    "The lab's cost could not be booked because the accounting month is closed or not open yet. It is booked the next time the case's cost or status is edited.",
  adjusted:
    "The change to the lab's cost could not be booked because the accounting month is closed or not open yet. It is booked the next time the case's cost or status is edited.",
  reversed:
    "The case is cancelled, but the lab's cost is still on the books because the accounting month is closed or not open yet. It is taken back when the cancellation is saved again once the month is open.",
} as const

// ═════════════════════════════════════════════════════════════════════════════
// Vendors
// ═════════════════════════════════════════════════════════════════════════════

labsApp.get('/vendors', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const db = getDb(process.env.DATABASE_URL!)
  const rows = await db.select().from(labVendors).orderBy(asc(labVendors.name))
  return c.json({ success: true, data: rows })
})

labsApp.get('/vendors/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }
  const id = c.req.param('id')
  const db = getDb(process.env.DATABASE_URL!)
  const [row] = await db.select().from(labVendors).where(eq(labVendors.id, id)).limit(1)
  if (!row) return c.json({ error: 'Not found' }, 404)
  return c.json({ success: true, data: row })
})

labsApp.post('/vendors', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.CREATE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const body = await c.req.json()
  if (!body.name || !body.type) return c.json({ error: 'name and type required' }, 400)
  if (!['internal', 'external'].includes(body.type))
    return c.json({ error: 'type must be internal|external' }, 400)

  const db = getDb(process.env.DATABASE_URL!)
  const [row] = await db
    .insert(labVendors)
    .values({
      name: body.name,
      type: body.type,
      contactEmail: body.contactEmail ?? null,
      contactPhone: body.contactPhone ?? null,
      address: body.address ?? null,
      notes: body.notes ?? null,
      active: body.active ?? true,
    })
    .returning()

  await createAuditLog(db, {
    userId: user.id,
    action: 'create',
    module: 'labs',
    entityId: row.id,
    entityName: `Lab Vendor: ${row.name}`,
    changes: body,
  })
  return c.json({ success: true, data: row })
})

labsApp.patch('/vendors/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.UPDATE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const id = c.req.param('id')
  const body = await c.req.json()
  const db = getDb(process.env.DATABASE_URL!)
  const updates: any = { updatedAt: new Date() }
  for (const k of ['name', 'type', 'contactEmail', 'contactPhone', 'address', 'notes', 'active']) {
    if (body[k] !== undefined) updates[k] = body[k]
  }
  const [row] = await db.update(labVendors).set(updates).where(eq(labVendors.id, id)).returning()
  if (!row) return c.json({ error: 'Not found' }, 404)
  return c.json({ success: true, data: row })
})

labsApp.delete('/vendors/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.DELETE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const id = c.req.param('id')
  const db = getDb(process.env.DATABASE_URL!)
  const [row] = await db.delete(labVendors).where(eq(labVendors.id, id)).returning()
  if (!row) return c.json({ error: 'Not found' }, 404)
  return c.json({ success: true })
})

// ═════════════════════════════════════════════════════════════════════════════
// Service Categories  (read-only here — CRUD lives in /api/services/lab-categories
// under the Services module. Kept for the case-form & catalog reads.)
// ═════════════════════════════════════════════════════════════════════════════

labsApp.get('/categories', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }
  const db = getDb(process.env.DATABASE_URL!)
  const rows = await db.select().from(labServiceCategories).orderBy(asc(labServiceCategories.name))
  return c.json({ success: true, data: rows })
})

// ═════════════════════════════════════════════════════════════════════════════
// Lab-case statuses (admin-v1 §8.3)
// Serves the admin-editable lookup (migration 0120, seeded with the canonical 8)
// so the FE drives labels/variants from the DB instead of the hardcoded enum.
// labCases.status stays text and references `name` by value — no FK.
// ═════════════════════════════════════════════════════════════════════════════

labsApp.get('/case-statuses', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }
  const db = getDb(process.env.DATABASE_URL!)
  // Active-only by default; ?all=1 includes inactive for an admin editor.
  const includeInactive = c.req.query('all') === '1'
  const rows = await db
    .select()
    .from(labCaseStatuses)
    .where(includeInactive ? undefined : eq(labCaseStatuses.isActive, true))
    .orderBy(asc(labCaseStatuses.sortOrder), asc(labCaseStatuses.displayName))
  return c.json({ success: true, data: rows })
})

// ═════════════════════════════════════════════════════════════════════════════
// Labs mini-report (admin-v1 §8.6)
// The day's lab metrics (cases by status, patient lab revenue, lab-work +
// lab-inventory expenses) shaped as a §10.1 ModuleSummary. Rolls into the main
// daily report; also queryable directly for the Labs module's mini-report tab.
// ═════════════════════════════════════════════════════════════════════════════

labsApp.get('/daily-summary', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }
  const db = getDb(process.env.DATABASE_URL!)
  const dateParam = c.req.query('date')
  const date = dateParam ? new Date(dateParam) : new Date()
  if (Number.isNaN(date.getTime())) return c.json({ error: 'Invalid date' }, 400)
  const summary = await getLabDailySummary(db, date)
  return c.json({ success: true, data: summary })
})

// ═════════════════════════════════════════════════════════════════════════════
// Vendor Services (junction)
// A vendor's extension of a base service: regular price + turnaround. Express
// options are a child collection — see /vendors/:id/services/:serviceId/express-options.
// ═════════════════════════════════════════════════════════════════════════════

/**
 * GET /vendors/:vendorId/services — every service this vendor offers, joined
 * to its base-service definition + express options.
 */
labsApp.get('/vendors/:vendorId/services', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const vendorId = c.req.param('vendorId')
  const db = getDb(process.env.DATABASE_URL!)
  const rows = await db.query.labServices.findMany({
    where: eq(labServices.vendorId, vendorId),
    with: {
      baseService: { with: { category: true } },
      expressOptions: true,
    },
    orderBy: [asc(labServices.createdAt)],
  })
  return c.json({ success: true, data: rows })
})

/** POST /vendors/:vendorId/services — link this vendor to a base service. */
labsApp.post('/vendors/:vendorId/services', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.CREATE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const vendorId = c.req.param('vendorId')
  const body = await c.req.json()
  if (!body.baseServiceId) {
    return c.json({ error: 'baseServiceId required' }, 400)
  }

  const db = getDb(process.env.DATABASE_URL!)
  try {
    const [row] = await db
      .insert(labServices)
      .values({
        vendorId,
        baseServiceId: body.baseServiceId,
        regularCost: body.regularCost == null ? null : Number(body.regularCost),
        clinicPrice: body.clinicPrice == null ? null : Number(body.clinicPrice),
        regularTurnaroundDays:
          body.regularTurnaroundDays == null ? null : Number(body.regularTurnaroundDays),
        notes: body.notes ?? null,
        active: body.active ?? true,
      })
      .returning()
    return c.json({ success: true, data: row })
  } catch (err: unknown) {
    if (isUniqueViolation(err)) {
      return c.json({ error: 'This vendor already offers that base service' }, 409)
    }
    throw err
  }
})

labsApp.patch('/services/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.UPDATE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const id = c.req.param('id')
  const body = await c.req.json()
  const db = getDb(process.env.DATABASE_URL!)
  const updates: any = { updatedAt: new Date() }
  for (const k of ['regularCost', 'clinicPrice', 'regularTurnaroundDays', 'notes', 'active']) {
    if (body[k] !== undefined) updates[k] = body[k]
  }

  const [row] = await db.update(labServices).set(updates).where(eq(labServices.id, id)).returning()
  if (!row) return c.json({ error: 'Not found' }, 404)
  return c.json({ success: true, data: row })
})

labsApp.delete('/services/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.DELETE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const id = c.req.param('id')
  const db = getDb(process.env.DATABASE_URL!)
  const [row] = await db.delete(labServices).where(eq(labServices.id, id)).returning()
  if (!row) return c.json({ error: 'Not found' }, 404)
  return c.json({ success: true })
})

// ─── Vendor service express options ───────────────────────────────────────────
// Each vendor-service can offer N express tiers (label + cost + turnaround).
// The case form lets the receptionist pick at most one when creating a case.

labsApp.post('/services/:serviceId/express-options', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.UPDATE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }
  const serviceId = c.req.param('serviceId')
  const body = await c.req.json()
  if (!body.label?.trim() || body.cost == null || body.turnaroundDays == null) {
    return c.json({ error: 'label, cost, turnaroundDays required' }, 400)
  }
  const db = getDb(process.env.DATABASE_URL!)
  const [row] = await db
    .insert(labVendorServiceExpressOptions)
    .values({
      vendorServiceId: serviceId,
      label: body.label.trim(),
      cost: Number(body.cost),
      turnaroundDays: Number(body.turnaroundDays),
      sortOrder: body.sortOrder ?? 0,
    })
    .returning()
  return c.json({ success: true, data: row })
})

labsApp.patch('/express-options/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.UPDATE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }
  const id = c.req.param('id')
  const body = await c.req.json()
  const db = getDb(process.env.DATABASE_URL!)
  const updates: any = { updatedAt: new Date() }
  if (body.label !== undefined) updates.label = body.label
  if (body.cost !== undefined) updates.cost = Number(body.cost)
  if (body.turnaroundDays !== undefined) updates.turnaroundDays = Number(body.turnaroundDays)
  if (body.isActive !== undefined) updates.isActive = body.isActive
  if (body.sortOrder !== undefined) updates.sortOrder = body.sortOrder
  const [row] = await db
    .update(labVendorServiceExpressOptions)
    .set(updates)
    .where(eq(labVendorServiceExpressOptions.id, id))
    .returning()
  if (!row) return c.json({ error: 'Not found' }, 404)
  return c.json({ success: true, data: row })
})

labsApp.delete('/express-options/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.DELETE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }
  const id = c.req.param('id')
  const db = getDb(process.env.DATABASE_URL!)
  const [row] = await db
    .delete(labVendorServiceExpressOptions)
    .where(eq(labVendorServiceExpressOptions.id, id))
    .returning()
  if (!row) return c.json({ error: 'Not found' }, 404)
  return c.json({ success: true })
})

// ─── Service catalog ──────────────────────────────────────────────────────────
// One row per base service, with the list of vendors that offer it. Each
// offering carries the vendor's regular price + turnaround + their list of
// express options. Used by the case-creation form.

labsApp.get('/service-catalog', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const db = getDb(process.env.DATABASE_URL!)
  const bases = await db.query.labBaseServices.findMany({
    where: eq(labBaseServices.isActive, true),
    with: {
      category: true,
      scope: true,
      vendorOfferings: {
        where: eq(labServices.active, true),
        with: { vendor: true, expressOptions: true },
      },
    },
    orderBy: [asc(labBaseServices.name)],
  })

  const data = bases.map((b) => ({
    baseServiceId: b.id,
    name: b.name,
    unitType: b.unitType,
    scope: b.scope
      ? { name: b.scope.name, displayName: b.scope.displayName, quantityMode: b.scope.quantityMode }
      : null,
    standardTurnaroundDays: b.standardTurnaroundDays,
    category: b.category ? { id: b.category.id, name: b.category.name } : null,
    offerings: b.vendorOfferings
      .filter((vs) => vs.vendor.active)
      .map((vs) => ({
        serviceId: vs.id,
        vendorId: vs.vendor.id,
        vendorName: vs.vendor.name,
        vendorType: vs.vendor.type,
        regularCost: Number(vs.regularCost ?? 0),
        // "Price to patient" for ONE unit, the price a new internal case starts at (null = none set).
        clinicPrice: vs.clinicPrice ?? null,
        regularTurnaroundDays: vs.regularTurnaroundDays ?? b.standardTurnaroundDays ?? 7,
        expressOptions: vs.expressOptions
          .filter((eo) => eo.isActive)
          .map((eo) => ({
            id: eo.id,
            label: eo.label,
            cost: Number(eo.cost),
            turnaroundDays: eo.turnaroundDays,
          })),
      })),
  }))

  return c.json({ success: true, data })
})

// ═════════════════════════════════════════════════════════════════════════════
// Lab Base Services CRUD (consumed by the Services module's Lab tab)
// Endpoints live under /api/labs/base-services for backend cohesion; the
// frontend route group hits these from the Services UI.
// ═════════════════════════════════════════════════════════════════════════════

labsApp.get('/base-services', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }
  const db = getDb(process.env.DATABASE_URL!)
  const rows = await db.query.labBaseServices.findMany({
    with: { category: true, scope: true },
    orderBy: [asc(labBaseServices.name)],
  })
  return c.json({ success: true, data: rows })
})

// Creating a lab base service is admin-only — it adds a billable entry to the
// price catalog. Everyone else proposes edits to existing ones via PATCH below.
labsApp.post('/base-services', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await isAdmin(c, user.id))) {
    return c.json({ error: 'Only an administrator can create a lab base service.' }, 403)
  }
  const body = await c.req.json()
  if (!body.name?.trim()) return c.json({ error: 'name required' }, 400)
  const unitType = ['per_tooth', 'per_arch', 'per_case'].includes(body.unitType)
    ? body.unitType
    : 'per_case'
  const db = getDb(process.env.DATABASE_URL!)
  try {
    const [row] = await db
      .insert(labBaseServices)
      .values({
        name: body.name.trim(),
        categoryId: body.categoryId ?? null,
        scopeId: body.scopeId ?? null,
        unitType,
        standardTurnaroundDays:
          body.standardTurnaroundDays == null ? 7 : Number(body.standardTurnaroundDays),
        notes: body.notes ?? null,
        isActive: body.isActive ?? true,
      })
      .returning()
    return c.json({ success: true, data: row })
  } catch (err: unknown) {
    if (isUniqueViolation(err)) return c.json({ error: 'Service name already exists' }, 409)
    throw err
  }
})

// Admin edits apply immediately. Doctors and receptionists instead file a
// change request for admin review — the same flow regular services use, and the
// reason this is gated on `services:update` rather than `labs:update`: the
// proposer is changing the price catalog, not managing a lab case.
labsApp.patch('/base-services/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  const id = c.req.param('id')
  const body = await c.req.json()
  const db = getDb(process.env.DATABASE_URL!)

  if (!(await isAdmin(c, user.id))) {
    if (!(await checkPermission(c, user.id, MODULES.SERVICES as string, ACTIONS.UPDATE as string)))
      return c.json({ error: 'Unauthorized' }, 403)

    const [existing] = await db
      .select()
      .from(labBaseServices)
      .where(eq(labBaseServices.id, id))
      .limit(1)
    if (!existing) return c.json({ error: 'Not found' }, 404)

    const requestType =
      body.isActive === false
        ? 'deactivate'
        : body.isActive === true && !existing.isActive
          ? 'activate'
          : 'update'

    const [request] = await db
      .insert(serviceChangeRequests)
      .values({
        labBaseServiceId: id,
        requestedById: user.id,
        requestType,
        currentValue: {
          name: existing.name,
          standardTurnaroundDays: existing.standardTurnaroundDays,
          isActive: existing.isActive,
        },
        requestedValue: {
          name: body.name ?? existing.name,
          standardTurnaroundDays: body.standardTurnaroundDays ?? existing.standardTurnaroundDays,
          isActive: body.isActive ?? existing.isActive,
        },
        status: 'pending',
        createdAt: new Date(),
      })
      .returning()

    return c.json({ success: true, data: request, pendingReview: true }, 202)
  }

  const updates: any = { updatedAt: new Date() }
  for (const k of [
    'name',
    'categoryId',
    'scopeId',
    'unitType',
    'standardTurnaroundDays',
    'notes',
    'isActive',
  ]) {
    if (body[k] !== undefined) updates[k] = body[k]
  }
  try {
    const [row] = await db
      .update(labBaseServices)
      .set(updates)
      .where(eq(labBaseServices.id, id))
      .returning()
    if (!row) return c.json({ error: 'Not found' }, 404)
    return c.json({ success: true, data: row })
  } catch (err: unknown) {
    if (isUniqueViolation(err)) return c.json({ error: 'Service name already exists' }, 409)
    throw err
  }
})

// Removing a catalog entry is at least as consequential as adding one — admin only.
labsApp.delete('/base-services/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await isAdmin(c, user.id))) {
    return c.json({ error: 'Only an administrator can delete a lab base service.' }, 403)
  }
  const id = c.req.param('id')
  const db = getDb(process.env.DATABASE_URL!)
  const [row] = await db.delete(labBaseServices).where(eq(labBaseServices.id, id)).returning()
  if (!row) return c.json({ error: 'Not found' }, 404)
  return c.json({ success: true })
})

// ═════════════════════════════════════════════════════════════════════════════
// Lab service categories CRUD (consumed by Services module's Lab tab)
// ═════════════════════════════════════════════════════════════════════════════

labsApp.post('/categories', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.CREATE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }
  const body = await c.req.json()
  if (!body.name?.trim()) return c.json({ error: 'name required' }, 400)
  const db = getDb(process.env.DATABASE_URL!)
  try {
    const [row] = await db
      .insert(labServiceCategories)
      .values({ name: body.name.trim(), isActive: body.isActive ?? true })
      .returning()
    return c.json({ success: true, data: row })
  } catch (err: unknown) {
    if (isUniqueViolation(err)) return c.json({ error: 'Category name already exists' }, 409)
    return c.json({ error: 'Failed to create category' }, 500)
  }
})

labsApp.patch('/categories/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.UPDATE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }
  const id = c.req.param('id')
  const body = await c.req.json()
  const db = getDb(process.env.DATABASE_URL!)
  const updates: any = { updatedAt: new Date() }
  if (body.name !== undefined) updates.name = body.name
  if (body.isActive !== undefined) updates.isActive = body.isActive
  try {
    const [row] = await db
      .update(labServiceCategories)
      .set(updates)
      .where(eq(labServiceCategories.id, id))
      .returning()
    if (!row) return c.json({ error: 'Not found' }, 404)
    return c.json({ success: true, data: row })
  } catch (err: unknown) {
    if (isUniqueViolation(err)) return c.json({ error: 'Category name already exists' }, 409)
    return c.json({ error: 'Failed to update category' }, 500)
  }
})

labsApp.delete('/categories/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.DELETE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }
  const id = c.req.param('id')
  const db = getDb(process.env.DATABASE_URL!)
  const [row] = await db
    .delete(labServiceCategories)
    .where(eq(labServiceCategories.id, id))
    .returning()
  if (!row) return c.json({ error: 'Not found' }, 404)
  return c.json({ success: true })
})

// ═════════════════════════════════════════════════════════════════════════════
// Cases
// ═════════════════════════════════════════════════════════════════════════════

/**
 * The patient and vendor columns the lab case reads carry (P2-86): the list behind `GET /cases`,
 * `GET /cases/expense-ready` and `GET /cases/:id`. They used to load `with: { patient: true, vendor: true }`,
 * so every `labs:read` holder (the doctor, the lab technician through the Team app, reception) was sent
 * whole patient rows (date of birth, address, guardian, insurance, the patient-app password hash...) and
 * whole vendor rows. The lists are explicit so that a column added to either table later is not sent to
 * them by default; they hold exactly what the screens read, and a column goes on one only with a screen
 * that shows it (`tests/routes/labs-case-reads-named-columns.test.ts` pins both):
 *
 *   patient: `id`, `name` (every screen), `phone` (the case page; the Team app's job page) and
 *            `doNotContact` (the Team app's job page hides the phone and says "Do not contact")
 *   vendor:  `id`, `name` and `type` (the case dialog shows "type — name"; the others show the name)
 *
 * The lab case's own columns are not narrowed.
 */
export const LAB_CASE_PATIENT_COLUMNS = {
  id: true,
  name: true,
  phone: true,
  doNotContact: true,
} as const
export const LAB_CASE_VENDOR_COLUMNS = { id: true, name: true, type: true } as const

/** The relations every lab case read loads: the named columns of its patient and its vendor. */
const LAB_CASE_RELATIONS = {
  patient: { columns: LAB_CASE_PATIENT_COLUMNS },
  vendor: { columns: LAB_CASE_VENDOR_COLUMNS },
} as const

/**
 * What `GET /cases/expense-ready` loads: the same, with the patient's `archived` flag to decide with (Task
 * 8.20-B2b). The daily report's "Lab bills to pay" keeps EVERY case (the lab must still be paid, or account
 * 2150 stays standing), so an archived patient cannot be filtered out of it; for anyone but an Administrator
 * the case comes with `patient: null` instead. The answer never carries the flag itself.
 */
const EXPENSE_READY_RELATIONS = {
  patient: { columns: { ...LAB_CASE_PATIENT_COLUMNS, archived: true } },
  vendor: { columns: LAB_CASE_VENDOR_COLUMNS },
} as const

/** Whoever is asked what they may see: `patientVisibleSql` reads only the `roleId` (lib/patient-visibility.ts). */
type Viewer = Parameters<typeof patientVisibleSql>[1]

/**
 * The lab case with this id, if the caller may see it: an Administrator sees every case, anyone else a case whose
 * patient is not archived (a case with no patient, an external one, stays visible).
 */
const visibleLabCase = (id: string, user: Viewer) =>
  and(eq(labCases.id, id), patientVisibleSql(labCases.patientId, user))

/**
 * Whether the caller may see this lab case, as one small read (Task 8.21-E). The doors that take a case by its
 * id and call code that loads the case itself (the text composer, the row lock of a delete, the progress log,
 * the photos) ask it FIRST, and answer `404 { error: 'Not found' }` for `false`: a case that does not exist and
 * the case of an archived patient are one answer, so nothing says "archived". The bills list
 * (`GET /cases/expense-ready`) keeps EVERY bill, an archived patient's too (the lab must be paid, or account
 * 2150 stays standing), so it hands that case's id to everyone who may read labs; until these doors asked, the
 * id opened them: the text it would send and the patient's phone number, a real text to that phone, an edit, a
 * delete, the progress log, the photos. Paying the lab (`POST /cases/:id/clear-expense`) is left without the
 * question on purpose: it must work for every bill, and its answer carries the expense and the case id, no
 * patient.
 */
async function labCaseVisibleTo(db: DB, id: string, user: Viewer): Promise<boolean> {
  const [row] = await db
    .select({ id: labCases.id })
    .from(labCases)
    .where(visibleLabCase(id, user))
    .limit(1)
  return row !== undefined
}

// §8.2 — lab-case list search/filter + pagination, extracted so it's testable
// against a real DB (the route parses params, gates auth, runs the lazy fallback).
export interface LabCaseSearchOpts {
  status?: string
  vendorId?: string
  patientId?: string
  assignedTechnicianId?: string
  domain?: string
  referringDoctorId?: string
  /** Restrict to cases handled by an in-house (type='internal') vendor. The Team
   *  app is in-house only; external lab work is monitored from the portal. */
  internalOnly?: boolean
  q?: string
  limit?: number
  offset?: number
  /**
   * Leave the cases of an archived patient out (for anyone but an Administrator; the Team app's lab
   * technician is one): the page and its total (Task 8.20-B2b). REQUIRED (Fix round 1, M-2): a caller that
   * forgot it would list every archived patient's cases, and nothing would say so.
   */
  hideArchivedPatients: boolean
}

export async function searchLabCases(db: DB, opts: LabCaseSearchOpts) {
  const limit = Number.isFinite(opts.limit) ? Math.min(Math.max(opts.limit as number, 1), 200) : 50
  const offset = opts.offset && opts.offset > 0 ? opts.offset : 0

  const conditions: SQL[] = []
  // `null` is "nobody is the Administrator": the route asks for this only when the caller is not one.
  const visible = opts.hideArchivedPatients
    ? patientVisibleSql(labCases.patientId, null)
    : undefined
  if (visible) conditions.push(visible)
  if (opts.status) conditions.push(eq(labCases.status, opts.status))
  if (opts.vendorId) conditions.push(eq(labCases.vendorId, opts.vendorId))
  if (opts.internalOnly) {
    // In-house = cases whose vendor is internal. Empty list → inArray emits
    // `false`, so no cases leak when there is no internal vendor.
    const internalVendors = await db
      .select({ id: labVendors.id })
      .from(labVendors)
      .where(eq(labVendors.type, 'internal'))
    conditions.push(
      inArray(
        labCases.vendorId,
        internalVendors.map((v) => v.id)
      )
    )
  }
  if (opts.patientId) conditions.push(eq(labCases.patientId, opts.patientId))
  if (opts.assignedTechnicianId)
    conditions.push(eq(labCases.assignedTechnicianId, opts.assignedTechnicianId))
  if (opts.domain === 'internal' || opts.domain === 'external')
    conditions.push(eq(labCases.domain, opts.domain))
  if (opts.referringDoctorId)
    conditions.push(eq(labCases.referringDoctorId, opts.referringDoctorId))
  if (opts.q) {
    // search by case number OR patient name (subquery)
    const byName = inArray(
      labCases.patientId,
      db
        .select({ id: patients.id })
        .from(patients)
        .where(ilike(patients.name, `%${opts.q}%`))
    )
    const match = or(ilike(labCases.caseNumber, `%${opts.q}%`), byName)
    if (match) conditions.push(match)
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined

  const [rows, totalRows] = await Promise.all([
    db.query.labCases.findMany({
      where,
      with: LAB_CASE_RELATIONS,
      orderBy: [desc(labCases.createdAt)],
      limit,
      offset,
    }),
    db.select({ n: count() }).from(labCases).where(where),
  ])
  return { data: rows, total: totalRows[0]?.n ?? 0, limit, offset }
}

labsApp.get('/cases', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const db = getDb(process.env.DATABASE_URL!)
  // The Team app (X-App-Id: pwa) is the in-house lab surface — scope it to
  // internal-vendor cases regardless of query params. The portal sees all.
  const internalOnly = c.req.header('X-App-Id') === 'pwa'
  // §8.2 — server-side pagination + search on top of the existing filters.
  const result = await searchLabCases(db, {
    status: c.req.query('status'),
    vendorId: c.req.query('vendorId'),
    patientId: c.req.query('patientId'),
    assignedTechnicianId: c.req.query('assignedTechnicianId'),
    domain: c.req.query('domain'),
    referringDoctorId: c.req.query('referringDoctorId'),
    internalOnly,
    q: c.req.query('q')?.trim(),
    limit: Number.parseInt(c.req.query('limit') || '50', 10),
    offset: Number.parseInt(c.req.query('offset') || '0', 10),
    hideArchivedPatients: !canSeeArchivedPatients(user),
  })

  return c.json({ success: true, ...result })
})

// GET /cases/expense-ready — the lab bills still to pay: every case that costs something, is not
// cancelled and has no payment recorded yet (no externalExpenseId), oldest first. The daily report
// lists them as "Lab bills to pay"; paying one is POST /cases/:id/clear-expense. Nothing waits on the
// list any more (the cost is booked when the case is ordered), and a read writes nothing.
labsApp.get('/cases/expense-ready', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const db = getDb(process.env.DATABASE_URL!)

  const rows = await db.query.labCases.findMany({
    where: and(
      isNull(labCases.externalExpenseId),
      ne(labCases.status, 'cancelled'),
      sql`COALESCE(${labCases.labCost}, ${labCases.cost}, 0) > 0`
    ),
    with: EXPENSE_READY_RELATIONS,
    orderBy: [asc(labCases.createdAt)],
    limit: 500,
  })

  // Every bill stays on the list; an archived patient is named to the Administrator only (Task 8.20-B2b).
  const mayRead = canSeeArchivedPatients(user)
  const data = rows.map(({ patient, ...rest }) => {
    if (!patient) return { ...rest, patient: null }
    const { archived, ...shown } = patient
    // The patient's id goes with the patient: nothing reads `patientId` on a bill row (the daily report shows the
    // name, the case number and the cost), and a UUID of an archived patient is not for anyone else either
    // (Fix round 1, M-5).
    if (archived && !mayRead) return { ...rest, patientId: null, patient: null }
    return { ...rest, patient: shown }
  })

  return c.json({ success: true, data })
})

labsApp.get('/cases/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const db = getDb(process.env.DATABASE_URL!)
  const id = c.req.param('id')
  // A case of an archived patient is the Administrator's: for anyone else the 404 of a case that does not
  // exist (Task 8.20-B2b). Its bill stays payable from "Lab bills to pay" (expense-ready), which has no such
  // condition.
  const caseRow = await db.query.labCases.findFirst({
    where: visibleLabCase(id, user),
    with: LAB_CASE_RELATIONS,
  })
  if (!caseRow) return c.json({ error: 'Not found' }, 404)

  const photos = await db
    .select()
    .from(labCasePhotos)
    .where(eq(labCasePhotos.labCaseId, id))
    .orderBy(desc(labCasePhotos.uploadedAt))

  return c.json({ success: true, data: { ...caseRow, photos } })
})

// POST /cases — create case, auto-expense if external vendor
labsApp.post('/cases', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.CREATE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  try {
    const body = await c.req.json()
    if (!body.vendorId || !body.serviceId) {
      return c.json({ error: 'vendorId, serviceId required' }, 400)
    }

    const domain = body.domain === 'external' ? 'external' : 'internal'

    // Domain-specific validation: internal needs a real patient; external needs a
    // referring doctor + a free-text patient name (no patient row created).
    if (domain === 'internal' && !body.patientId) {
      return c.json({ error: 'Internal lab cases require patientId' }, 400)
    }
    if (domain === 'external' && !body.referringDoctorId) {
      return c.json({ error: 'External lab cases require referringDoctorId' }, 400)
    }
    if (domain === 'external' && !body.externalPatientName?.trim()) {
      return c.json({ error: 'External lab cases require externalPatientName' }, 400)
    }

    const db = getDb(process.env.DATABASE_URL!)

    // Resolve vendor service + its base + selected express option.
    const vendorService = await db.query.labServices.findFirst({
      where: and(eq(labServices.id, body.serviceId), eq(labServices.vendorId, body.vendorId)),
      with: { vendor: true, baseService: { with: { scope: true } }, expressOptions: true },
    })
    if (!vendorService) return c.json({ error: 'Invalid vendorId/serviceId pairing' }, 400)
    if (!vendorService.vendor.active) {
      return c.json({ error: 'Vendor is inactive' }, 400)
    }

    // Express option (optional). When set it overrides per-unit pricing +
    // turnaround for this case.
    let expressOption: { id: string; cost: number; turnaroundDays: number } | null = null
    if (body.expressOptionId) {
      const found = vendorService.expressOptions.find((o) => o.id === body.expressOptionId)
      if (!found) return c.json({ error: 'Invalid expressOptionId for this service' }, 400)
      expressOption = {
        id: found.id,
        cost: Number(found.cost),
        turnaroundDays: found.turnaroundDays,
      }
    }

    // Units: array of { label, cost }. If client didn't send any, fall back to
    // a single { label: '—', cost: regular/express price } so we always have a
    // breakdown stored.
    const fallbackUnitPrice = expressOption?.cost ?? Number(vendorService.regularCost ?? 0)
    const inputUnits: Array<{ label?: string; cost?: number }> = Array.isArray(body.units)
      ? body.units
      : [
          {
            label:
              (vendorService.baseService.scope?.name ?? vendorService.baseService.unitType) ===
                'arch' || vendorService.baseService.unitType === 'per_arch'
                ? 'Arch'
                : 'Unit',
            cost: fallbackUnitPrice,
          },
        ]
    const units = inputUnits.map((u, i) => ({
      label: (u.label ?? `Unit ${i + 1}`).toString(),
      cost: Number(u.cost ?? fallbackUnitPrice),
    }))
    const labCost = units.reduce((s, u) => s + (Number.isFinite(u.cost) ? u.cost : 0), 0)

    // patientCharge:
    //  internal → what the form sent; with none, the offering's clinic price per unit × the units (plus
    //             the express tier's extra per unit), else the lab cost (`defaultPatientCharge`, the
    //             same function the case form uses). Only a NEW case is priced here: a saved case keeps
    //             its charge.
    //  external → ALWAYS equals labCost (no markup).
    const expressExtraPerUnit = expressOption
      ? expressOption.cost - Number(vendorService.regularCost ?? 0)
      : 0
    const patientCharge =
      domain === 'external'
        ? labCost
        : body.patientCharge != null
          ? Number(body.patientCharge)
          : defaultPatientCharge({
              clinicPricePerUnit: vendorService.clinicPrice ?? null,
              unitCount: units.length,
              labCost,
              expressExtraPerUnit,
            })

    // Auto-compute expectedReturn from turnaround if the client didn't send one.
    // The final fallback is Settings → Clinical → Charting Preferences
    // (`defaultLabTurnaroundDays`, settings-domain-audit S5-B).
    const turnaroundDays = resolveTurnaroundDays(
      [
        expressOption?.turnaroundDays,
        vendorService.regularTurnaroundDays,
        vendorService.baseService.standardTurnaroundDays,
      ],
      await getDefaultLabTurnaroundDays(db)
    )
    const expectedReturn = body.expectedReturn
      ? new Date(body.expectedReturn)
      : new Date(Date.now() + turnaroundDays * 24 * 60 * 60 * 1000)

    // Numbered and inserted together, so two cases opened at the same moment each get their own
    // number instead of one of them failing on the unique index.
    const caseRow = await insertLabCase(db, {
      patientId: domain === 'internal' ? body.patientId : null,
      vendorId: body.vendorId,
      serviceId: body.serviceId,
      serviceName: vendorService.baseService.name,
      status: body.status ?? 'draft',
      domain,
      expressOptionId: expressOption?.id ?? null,
      units,
      labCost,
      patientCharge,
      referringDoctorId: domain === 'external' ? body.referringDoctorId : null,
      externalPatientName: domain === 'external' ? body.externalPatientName.trim() : null,
      sentAt: body.sentAt ? new Date(body.sentAt) : null,
      expectedReturn,
      // Mirror labCost into legacy `cost` so older readers / external-expense
      // auto-creation still see the same value.
      cost: labCost,
      assignedDoctorId: body.assignedDoctorId ?? null,
      assignedTechnicianId: body.assignedTechnicianId ?? null,
      createdById: user.id,
      notes: body.notes ?? null,
    })

    // Book what the lab charges the clinic: the clinic owes it from the moment the case is ordered
    // (DR the lab_work expense account / CR 2150 Lab Fees Payable), whatever the patient has paid.
    // Non-fatal, like the invoice step: a failure books nothing and the case is booked by its next
    // edit of the cost or the status. A closed accounting month books nothing and says so.
    let costWarning: string | undefined
    if (caseRow.status !== 'cancelled') {
      try {
        const booked = await bookLabCaseCost(db, caseRow.id, user.id)
        if (booked.posted) {
          caseRow.costBookedAt = booked.bookedAt ?? new Date()
          caseRow.costBookedAmount = booked.amount ?? 0
        } else if (booked.reason === 'closed_period') {
          costWarning = COST_WARNINGS.booked
        }
      } catch (err: unknown) {
        logError(err, { context: '[labs] cost accrual failed' })
      }
    }

    // Auto-create the billing invoice for this case.
    //   Internal  → patient-billed   (Phase 2)
    //   External  → specialist-billed (Phase 3)
    if ((caseRow.patientCharge ?? 0) > 0) {
      try {
        if (domain === 'internal' && body.patientId) {
          const { invoiceId } = await createInternalLabInvoice(db, {
            labCaseId: caseRow.id,
            caseNumber: caseRow.caseNumber,
            patientId: body.patientId,
            serviceName: caseRow.serviceName,
            patientCharge: caseRow.patientCharge ?? 0,
            labCost: caseRow.labCost ?? null,
            createdBy: user.id,
            assignedDoctorId: body.assignedDoctorId ?? null,
          })
          caseRow.invoiceId = invoiceId
        } else if (domain === 'external' && body.referringDoctorId && body.externalPatientName) {
          const { invoiceId } = await createExternalLabInvoice(db, {
            labCaseId: caseRow.id,
            caseNumber: caseRow.caseNumber,
            referringDoctorId: body.referringDoctorId,
            externalPatientName: body.externalPatientName.trim(),
            serviceName: caseRow.serviceName,
            patientCharge: caseRow.patientCharge ?? 0,
            labCost: caseRow.labCost ?? null,
            createdBy: user.id,
            assignedDoctorId: body.assignedDoctorId ?? null,
          })
          caseRow.invoiceId = invoiceId
        }
      } catch (err: unknown) {
        logError(err, { context: '[labs] auto-invoice failed' })
        // Non-fatal — case stays created; receptionist can re-issue manually.
      }
    }

    // v2: auto-create a follow-up reminder dated at expectedReturn. Internal
    // cases target the patient ("Check on lab + update patient"); external
    // cases target the referring doctor. Non-fatal — case stays created.
    try {
      const reminderDate = caseRow.expectedReturn ?? new Date()
      const isExternal = caseRow.domain === 'external'
      const targetName = isExternal ? 'referring doctor' : caseRow.patientId ? 'patient' : 'contact'
      await db.insert(patientReminders).values({
        patientId: isExternal ? undefined : caseRow.patientId,
        targetType: isExternal ? 'specialist' : 'patient',
        targetSpecialistId: isExternal ? caseRow.referringDoctorId : undefined,
        title: `Lab case ${caseRow.caseNumber}: check completion + update ${targetName}`,
        notes: `${caseRow.serviceName} · expected return ${reminderDate.toISOString().slice(0, 10)}`,
        reminderDate,
        status: 'pending',
        createdById: user.id,
      })
    } catch (err: unknown) {
      logError(err, { context: '[labs] follow-up reminder failed' })
    }

    await createAuditLog(db, {
      userId: user.id,
      action: 'create',
      module: 'labs',
      entityId: caseRow.id,
      entityName: `Lab case ${caseRow.caseNumber}`,
      changes: body,
    })

    return c.json({
      success: true,
      data: caseRow,
      ...(costWarning ? { warning: costWarning } : {}),
    })
  } catch (err: unknown) {
    logError(err, { context: '[labs POST /cases]' })
    const pgErr = err as { code?: string; message?: string }
    return c.json({ error: pgErr.message || 'Failed to create lab case' }, 500)
  }
})

labsApp.patch('/cases/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.UPDATE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const id = c.req.param('id')
  const body = await c.req.json()
  const db = getDb(process.env.DATABASE_URL!)

  const updates: any = { updatedAt: new Date() }
  for (const k of [
    'status',
    'expressOptionId',
    'patientCharge',
    'cost',
    'assignedDoctorId',
    'assignedTechnicianId',
    'notes',
    'externalPatientName',
    'referringDoctorId',
    'delayReason',
  ]) {
    if (body[k] !== undefined) updates[k] = body[k]
  }
  // Recompute labCost from units if the caller updated the breakdown.
  if (Array.isArray(body.units)) {
    const units = body.units.map((u: any, i: number) => ({
      label: (u.label ?? `Unit ${i + 1}`).toString(),
      cost: Number(u.cost ?? 0),
    }))
    updates.units = units
    const total = units.reduce((s: number, u: any) => s + (Number.isFinite(u.cost) ? u.cost : 0), 0)
    updates.labCost = total
    updates.cost = total
  } else if (body.labCost !== undefined) {
    updates.labCost = Number(body.labCost)
    if (body.cost === undefined) updates.cost = Number(body.labCost)
  }
  for (const k of ['sentAt', 'expectedReturn', 'receivedAt', 'insertedAt']) {
    if (body[k] !== undefined) updates[k] = body[k] ? new Date(body[k]) : null
  }

  // Auto-stamp status transitions
  if (body.status === 'sent' && !body.sentAt) updates.sentAt = new Date()
  if (body.status === 'received' && !body.receivedAt) updates.receivedAt = new Date()
  if (body.status === 'inserted' && !body.insertedAt) updates.insertedAt = new Date()

  // A case of an archived patient is the Administrator's: the read and the write carry the condition of
  // `GET /cases/:id`, so for anyone else the update matches no row and the answer is the 404 of a case that does
  // not exist, with nothing written (Task 8.21-E).
  const visible = visibleLabCase(id, user)

  // Capture previous status so we only enqueue a reminder on a real transition.
  const [prev] = await db.select({ status: labCases.status }).from(labCases).where(visible).limit(1)

  const [row] = await db.update(labCases).set(updates).where(visible).returning()
  if (!row) return c.json({ error: 'Not found' }, 404)

  // Phase 4: when the status changes to a milestone the receptionist usually
  // communicates outward, drop a pending reminder in the queue so they can
  // confirm or cancel before any SMS / call goes out. Internal cases → patient;
  // external cases → referring doctor. The title carries the real (admin-
  // configured) status label so the activities card reads clearly.
  const REMINDER_ACTIONS: Record<string, string> = {
    sent: 'Sent to the lab — keep the patient posted.',
    received: 'Back from the lab — book the patient for fitting.',
    ready_for_insertion: 'Ready — schedule the patient for fitting.',
    delayed: 'Delayed — let the patient know the new date.',
    cancelled: 'Cancelled — inform the patient.',
  }
  if (body.status && body.status !== prev?.status && REMINDER_ACTIONS[body.status as string]) {
    try {
      const [stage] = await db
        .select({ displayName: labCaseStatuses.displayName })
        .from(labCaseStatuses)
        .where(eq(labCaseStatuses.name, body.status as string))
        .limit(1)
      const statusLabel = stage?.displayName ?? (body.status as string)
      const title = `${row.caseNumber} · ${row.serviceName} → ${statusLabel}`
      const action = REMINDER_ACTIONS[body.status as string]
      const isExternal = row.domain === 'external'
      const notes =
        body.status === 'delayed' && row.delayReason
          ? `${action} Reason: ${row.delayReason}`
          : action
      await db.insert(patientReminders).values({
        patientId: isExternal ? undefined : row.patientId,
        targetType: isExternal ? 'specialist' : 'patient',
        targetSpecialistId: isExternal ? row.referringDoctorId : undefined,
        title,
        notes,
        reminderDate: new Date(),
        status: 'pending',
        createdById: user.id,
      })
    } catch (err: unknown) {
      logError(err, { context: '[labs] reminder enqueue failed' })
      // Non-fatal — case update succeeded.
    }
  }

  // Record the progress change for the status-history table (captures changes
  // from every surface — portal, Team app, HR — via X-App-Id as the source).
  if (body.status && body.status !== prev?.status) {
    try {
      await db.insert(labCaseStatusHistory).values({
        labCaseId: id,
        fromStatus: prev?.status ?? null,
        toStatus: body.status as string,
        changedById: user.id,
        source: c.req.header('X-App-Id') ?? null,
      })
    } catch (err: unknown) {
      logError(err, { context: '[labs] status-history insert failed' })
    }
  }

  // The lab's cost follows the case (lib/lab-cost-accrual.ts): a changed cost is adjusted, a cancelled
  // case that has not been paid takes it back, and a case never booked (it predates the accrual, or its
  // booking at order failed) is booked in full. Once the lab is paid the books follow the payment and an
  // edit moves nothing. Non-fatal: the case is saved, and the next edit of the cost or the status puts
  // the books right (saving the cancellation again, for a cancellation a closed month stopped).
  let costSync: LabCostSync = { action: 'none' }
  try {
    costSync = await syncLabCaseCostAfterEdit(db, id, user.id, {
      costTouched:
        Array.isArray(body.units) || body.labCost !== undefined || body.cost !== undefined,
      statusTouched: body.status !== undefined,
    })
  } catch (err: unknown) {
    logError(err, { context: '[labs] cost accrual after edit failed' })
  }
  // A closed month stopped the books from following the edit: say so, in the words of what it was doing.
  const costWarning =
    costSync.action !== 'none' && costSync.result.reason === 'closed_period'
      ? COST_WARNINGS[costSync.action]
      : undefined
  // What the books did (or why they did not move) goes into the audit row.
  const costAccrual =
    costSync.action === 'none'
      ? costSync.reason
        ? { action: costSync.action, reason: costSync.reason }
        : null
      : { action: costSync.action, ...costSync.result }
  // Show the saved case with the books' columns it now has.
  const saved =
    costSync.action !== 'none' && costSync.result.posted
      ? ((await db.select().from(labCases).where(eq(labCases.id, id)).limit(1))[0] ?? row)
      : row

  await createAuditLog(db, {
    userId: user.id,
    action: 'update',
    module: 'labs',
    entityId: id,
    entityName: `Lab case ${row.caseNumber}`,
    changes: costAccrual ? { ...updates, costAccrual } : updates,
  })
  return c.json({
    success: true,
    data: saved,
    ...(costWarning ? { warning: costWarning } : {}),
  })
})

// GET /cases/:id/status-history — paginated progress-change log (newest first),
// with the actor's name + role and the surface it came from.
labsApp.get('/cases/:id/status-history', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }
  const id = c.req.param('id')
  const limit = Math.min(50, Math.max(1, Number.parseInt(c.req.query('limit') || '8', 10)))
  const offset = Math.max(0, Number.parseInt(c.req.query('offset') || '0', 10))
  const db = getDb(process.env.DATABASE_URL!)
  // A case of an archived patient is the Administrator's: its progress log is not read for anyone else, and the
  // answer is the 404 of a case that does not exist (Task 8.21-E).
  if (!(await labCaseVisibleTo(db, id, user))) return c.json({ error: 'Not found' }, 404)
  const [rows, totalRows] = await Promise.all([
    db
      .select({
        id: labCaseStatusHistory.id,
        fromStatus: labCaseStatusHistory.fromStatus,
        toStatus: labCaseStatusHistory.toStatus,
        source: labCaseStatusHistory.source,
        createdAt: labCaseStatusHistory.createdAt,
        byName: userTable.name,
        byRole: userTable.roleId,
      })
      .from(labCaseStatusHistory)
      .leftJoin(userTable, eq(labCaseStatusHistory.changedById, userTable.id))
      .where(eq(labCaseStatusHistory.labCaseId, id))
      .orderBy(desc(labCaseStatusHistory.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ n: count() })
      .from(labCaseStatusHistory)
      .where(eq(labCaseStatusHistory.labCaseId, id)),
  ])
  return c.json({ success: true, data: rows, total: totalRows[0]?.n ?? 0 })
})

// POST /cases/:id/clear-expense — receptionist confirms paying the lab.
// Records the payment as an expense (status='paid'), links it to the case via externalExpenseId so it
// stops appearing in /cases/expense-ready, and returns it. The cost was booked when the case was ordered,
// so the payment settles it (DR 2150 / CR cash) instead of expensing it a second time; see
// `clearLabCaseExpense` (lib/lab-cost-accrual.ts) for the whole rule, including a case never booked, an
// amount that differs from the cost, and the methods that are refused (wallet, insurance).
labsApp.post('/cases/:id/clear-expense', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.UPDATE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const id = c.req.param('id')
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as {
    amount?: number | string | null
    paymentMethod?: string | null
    date?: string | null
  }
  const db = getDb(process.env.DATABASE_URL!)

  const result = await clearLabCaseExpense(db, {
    labCaseId: id,
    userId: user.id,
    amount: body.amount,
    paymentMethod: body.paymentMethod,
    date: body.date,
  })
  if (!result.ok) return c.json({ error: result.error }, result.status)

  await createAuditLog(db, {
    userId: user.id,
    action: 'clear_lab_expense',
    module: 'labs',
    entityId: id,
    entityName: `Lab case ${result.caseNumber}`,
    changes: {
      amount: result.expense.amount,
      paymentMethod: body.paymentMethod,
      expenseId: result.expense.id,
      costWasBooked: result.accrued,
      trueUp: result.trueUp,
    },
  })

  return c.json({ success: true, data: { expense: result.expense, caseId: id } })
})

labsApp.delete('/cases/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.DELETE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const id = c.req.param('id')
  const db = getDb(process.env.DATABASE_URL!)

  // A case of an archived patient is the Administrator's: for anyone else the 404 of a case that does not exist,
  // before the transaction opens, so nothing is locked, reversed or deleted (Task 8.21-E).
  if (!(await labCaseVisibleTo(db, id, user))) return c.json({ error: 'Not found' }, 404)

  // One transaction: the payment is reversed, the cost taken back and the case deleted together, or
  // none of it. A refusal found part-way (the cost cannot be taken back in a closed month) rolls back
  // the payment's reversal too, so a refused delete leaves the books as they were.
  try {
    const outcome = await db.transaction(
      async (tx): Promise<{ status: 200 | 404 | 409; error?: string }> => {
        const caseRow = await lockLabCase(tx, id)
        if (!caseRow) return { status: 404, error: 'Not found' }

        // §8.4: if a lab expense was recorded for this case, reverse it (in its original
        // month) + remove it BEFORE deleting the case, so no orphan expense / GL entry is
        // left. A closed month blocks the delete.
        if (caseRow.externalExpenseId) {
          try {
            await reverseExpenseGL(tx, caseRow.externalExpenseId, user.id)
          } catch (glErr) {
            const msg = String((glErr as Error)?.message ?? glErr).toLowerCase()
            // ONLY a genuine closed-period error should block the delete. An
            // already-reversed / no-live-entry error means the GL needs no further
            // reversal — proceed so the delete isn't permanently wedged.
            if (msg.includes('closed') || msg.includes('period')) {
              logError(glErr, { context: 'lab case delete: reversal blocked (closed period)' })
              return {
                status: 409,
                error:
                  'This case has a recorded lab expense in a closed accounting month. Reopen the month or remove the expense first.',
              }
            }
            logError(glErr, { context: 'lab case delete: reversal skipped (non-blocking)' })
          }
          await tx.delete(expenses).where(eq(expenses.id, caseRow.externalExpenseId))
        }

        // The cost booked when the case was ordered comes back with it (after the payment's reversal, so
        // a paid case nets to nothing). A case never booked has nothing to take back.
        const taken = await reverseLabCaseCost(tx, id, user.id)
        if (!taken.posted && taken.reason === 'closed_period') {
          throw new LabDeleteBlocked(
            "This case's cost is on the books and the accounting month is closed or not open yet, so it cannot be taken back. Open the month, or delete the case once it is open."
          )
        }

        await tx.delete(labCases).where(eq(labCases.id, id))
        return { status: 200 }
      }
    )
    if (outcome.status !== 200) return c.json({ error: outcome.error }, outcome.status)
    return c.json({ success: true })
  } catch (err: unknown) {
    if (err instanceof LabDeleteBlocked) return c.json({ error: err.message }, 409)
    throw err
  }
})

// ═════════════════════════════════════════════════════════════════════════════
// Photos
// ═════════════════════════════════════════════════════════════════════════════

labsApp.post('/cases/:id/photos', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.UPDATE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const labCaseId = c.req.param('id')
  const db = getDb(process.env.DATABASE_URL!)
  // A case of an archived patient is the Administrator's: no photo is added to it for anyone else, and the
  // answer is the 404 of a case that does not exist, before the body is read (Task 8.21-E).
  if (!(await labCaseVisibleTo(db, labCaseId, user))) return c.json({ error: 'Not found' }, 404)

  const body = await c.req.json()
  if (!body.photoUrl || !body.photoType)
    return c.json({ error: 'photoUrl, photoType required' }, 400)

  const [row] = await db
    .insert(labCasePhotos)
    .values({
      labCaseId,
      photoUrl: body.photoUrl,
      photoType: body.photoType,
      notes: body.notes ?? null,
      uploadedById: user.id,
    })
    .returning()

  return c.json({ success: true, data: row })
})

labsApp.delete('/photos/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.UPDATE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const id = c.req.param('id')
  const db = getDb(process.env.DATABASE_URL!)
  // A photo belongs to its case and is found through it: the photo of an archived patient's case is the
  // Administrator's, and for anyone else the 404 of a case that does not exist (Task 8.21-E).
  const [photo] = await db
    .select({ id: labCasePhotos.id })
    .from(labCasePhotos)
    .innerJoin(labCases, eq(labCases.id, labCasePhotos.labCaseId))
    .where(and(eq(labCasePhotos.id, id), patientVisibleSql(labCases.patientId, user)))
    .limit(1)
  if (!photo) {
    // Nothing the caller may see has that id. A photo that is not there AT ALL keeps the answer this door always
    // gave, an idempotent 200 (the portal's confirm dialog stays open with no message on a 404 for a list that is
    // out of date); only a photo that exists and belongs to a hidden case is the 404. A photo id is a random uuid
    // that no list shows for a hidden case, so telling the two apart is no practical oracle.
    const [exists] = await db
      .select({ id: labCasePhotos.id })
      .from(labCasePhotos)
      .where(eq(labCasePhotos.id, id))
      .limit(1)
    if (exists) return c.json({ error: 'Not found' }, 404)
    return c.json({ success: true })
  }
  await db.delete(labCasePhotos).where(eq(labCasePhotos.id, id))
  return c.json({ success: true })
})

// ═════════════════════════════════════════════════════════════════════════════
// Phase 2 — per-status patient-update SMS
// ═════════════════════════════════════════════════════════════════════════════
// The text itself is composed by composeLabUpdateMessage (lib/lab-sms.ts).

// PATCH /case-statuses/:id — admin edits a stage's display config + SMS
// template. The canonical `name` (which billing keys off) is NOT editable.
// (GET /case-statuses is served by the pre-existing lookup route above.)
labsApp.patch('/case-statuses/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await isAdmin(c, user.id))) return c.json({ error: 'Unauthorized' }, 403)

  const id = c.req.param('id')
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const patch: Record<string, unknown> = { updatedAt: new Date() }
  if (typeof body.displayName === 'string' && body.displayName.trim())
    patch.displayName = body.displayName.trim()
  if (typeof body.color === 'string') patch.color = body.color
  if (typeof body.sortOrder === 'number') patch.sortOrder = body.sortOrder
  if (typeof body.isActive === 'boolean') patch.isActive = body.isActive
  // Empty string clears the template → no SMS for this status.
  if (typeof body.smsTemplate === 'string') patch.smsTemplate = body.smsTemplate.trim() || null

  const db = getDb(process.env.DATABASE_URL!)
  const [updated] = await db
    .update(labCaseStatuses)
    .set(patch)
    .where(eq(labCaseStatuses.id, id))
    .returning()
  if (!updated) return c.json({ error: 'Not found' }, 404)
  return c.json({ success: true, data: updated })
})

// GET /cases/:id/sms-preview?status=<name> — compose (do NOT send) so the tech
// can preview. `hasTemplate:false` when the status sends no SMS (e.g. Ordered).
labsApp.get('/cases/:id/sms-preview', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }
  const id = c.req.param('id')
  const status = c.req.query('status') ?? ''
  if (!status) return c.json({ error: 'status query param required' }, 400)
  const db = getDb(process.env.DATABASE_URL!)
  // A case of an archived patient is the Administrator's: for anyone else the 404 of a case that does not exist,
  // before the text (which names the patient) is composed, and no phone number is answered (Task 8.21-E).
  if (!(await labCaseVisibleTo(db, id, user))) return c.json({ error: 'Not found' }, 404)
  const composed = await composeLabUpdateMessage(db, id, status)
  if ('error' in composed) return c.json({ error: composed.error }, 404)
  return c.json({
    success: true,
    data: {
      hasTemplate: !('noTemplate' in composed),
      message: 'message' in composed ? composed.message : null,
      phone: composed.patient?.phone ?? null,
      doNotContact: composed.patient?.doNotContact ?? false,
      hasPhone: !!composed.patient?.phone,
    },
  })
})

// POST /cases/:id/notify-patient { status } — compose + send the per-status SMS.
labsApp.post('/cases/:id/notify-patient', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.LABS as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }
  const id = c.req.param('id')
  const body = (await c.req.json().catch(() => ({}))) as { status?: unknown }
  const status = typeof body.status === 'string' ? body.status : ''
  if (!status) return c.json({ error: 'status required' }, 400)

  const db = getDb(process.env.DATABASE_URL!)
  // As the preview: a case of an archived patient is the Administrator's, so no text is composed and none goes to
  // its phone for anyone else (Task 8.21-E).
  if (!(await labCaseVisibleTo(db, id, user))) return c.json({ error: 'Not found' }, 404)
  const composed = await composeLabUpdateMessage(db, id, status)
  if ('error' in composed) return c.json({ error: composed.error }, 404)
  if ('noTemplate' in composed) return c.json({ error: 'No SMS template for this status' }, 400)
  if (!composed.patient?.phone) return c.json({ error: 'Patient has no phone number' }, 400)
  if (composed.patient.doNotContact)
    return c.json({ error: 'Patient is marked do-not-contact' }, 400)

  const res = await sendSMS(
    [{ phone: composed.patient.phone, message: composed.message, patientId: composed.patient.id }],
    undefined,
    'followup',
    user.id
  )
  if (!res.success) return c.json({ error: res.error || 'Failed to send SMS' }, 502)
  return c.json({ success: true, data: { message: composed.message } })
})

// §8.6 — re-export the digest aggregator so the orchestrator can wire it from
// either the route or the lib (the canonical source is lib/lab-summary.ts).
export { getLabDailySummary } from '../lib/lab-summary'

export { labsApp }
