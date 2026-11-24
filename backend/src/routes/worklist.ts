/**
 * worklist.ts — the "Activity" visit-worklist lens (build plan P2).
 *
 * Activity is NOT a new entity — it is a read lens over today's visits
 * (appointments) enriched with billing + clinical state. Two lenses:
 *   • GET /doctor    — the doctor's day-sheet queue (their visits; the
 *                      `awaiting_estimate` subset is price-actionable).
 *   • GET /reception — the same visits through a billing lens (estimate_ready
 *                      → Confirm & Accept Payment; checked_in direct-bill).
 *
 * Route base is /api/worklist (NOT /api/activities — that name is taken by an
 * unrelated dashboard action-items feature).
 */

import { randomUUID } from 'node:crypto'
import { Money } from '@denel/utils'
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, notInArray, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { z } from 'zod'
import { type DB, getDb } from '../db'
import {
  appointments,
  caseStages,
  doctors,
  invoiceLines,
  invoices,
  patientCases,
  patients,
  pendingMedicalRecords,
  services,
  specialists,
  treatmentPlanItems,
  treatmentPlans,
  user as userTable,
} from '../db/schema'
import { LIVE_APPOINTMENT_STATUSES } from '../lib/appointment-status'
import { createAuditLog } from '../lib/audit'
import type { PaymentMethod } from '../lib/channel-accounts'
import { lockInvoice } from '../lib/db-locks'
import {
  resolveDoctorForUser,
  resolveDoctorIdForUser,
  resolveLoginUserIdForDoctor,
} from '../lib/doctor-identity'
import { doctorDisplayName } from '../lib/doctor-name'
import { createEstimateDraft, EstimateValidationError } from '../lib/estimate-service'
import { issueInvoice } from '../lib/invoice-service'
import { isUuid, LineDoctorError, resolveLineCommission } from '../lib/line-commission'
import { logError } from '../lib/logger'
import { ACTIONS, MODULES } from '../lib/modules'
import { attachPlanToVisitCase, visitClinicDay } from '../lib/patient-case-service'
import { visiblePatientsWhere } from '../lib/patient-visibility'
import { sendPaymentConfirmationSms } from '../lib/payment-confirmation-sms'
import { createDraftPayment, type LegacyPaymentSource, postPayment } from '../lib/payment-service'
import { PaymentInputError, parsePaymentSources } from '../lib/payment-sources'
import { appendInvoiceToPlan, supplementChanges } from '../lib/plan-supplement'
import { checkPermission, getCurrentUser } from '../lib/rbac'
import { denyUnless } from '../lib/route-access'
import { getInvoiceFundingBatch } from '../lib/treatment-funding'
import type { HonoEnv } from '../lib/types'
import {
  invoiceAndPay,
  invoicesOfVisit,
  lockVisit,
  VisitAlreadyInvoicedError,
  visitInvoiceLinesSchema,
  visitPaidTotals,
} from '../lib/visit-invoice'

export const worklistApp = new Hono<HonoEnv>()

const MODULE = MODULES.APPOINTMENTS

/** The login behind a specialist-sourced doctor, for the lenses' doctor name. */
const specialistUser = alias(userTable, 'specialist_user')

/**
 * The statuses that belong on the day's list (Task 8.8, P2-24): every visit of the day except the ones that
 * never happened (`cancelled`, `no_show`). The patient has not arrived (any pre-arrival status — a visit
 * that was RESCHEDULED used to be missing until check-in, and so were the two legacy ones), is here
 * (`checked_in`, `in_chair`) or is done (`completed`). The screens split the done ones off into their own
 * section by `status === 'completed'`; there is no query parameter.
 */
export const DAY_LIST_STATUSES: readonly string[] = [...LIVE_APPOINTMENT_STATUSES, 'completed']

/** ?date=YYYY-MM-DD → [dayStart, nextDayStart). Defaults to the server's today. */
function dayRange(dateStr?: string): { start: Date; end: Date; iso: string } {
  const base = dateStr ? new Date(`${dateStr}T00:00:00`) : new Date()
  const start = new Date(base.getFullYear(), base.getMonth(), base.getDate())
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  const iso = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`
  return { start, end, iso }
}

export interface WorklistVisit {
  appointmentId: string
  /** Payment gate: treatment cannot start until the estimate is funded. */
  treatmentBlocked?: boolean
  treatmentBlockedReason?: string | null
  patientId: string | null
  patientName: string
  patientPhone: string | null
  doctorId: string | null
  doctorName: string | null
  date: string
  status: string
  type: string
  requiresEstimate: boolean
  estimateStatus: string | null
  checkedInAt: string | null
  hasPendingNote: boolean
  /** The invoice the visit shows (`pickVisitInvoice`): a draft estimate, then the issued invoice. */
  estimateInvoiceId: string | null
  estimateTotal: number | null
  estimateInvoiceStatus: string | null
  treatmentPlanId: string | null
  /**
   * What was RECEIVED for the visit, in pesewas: its posted, incoming, non-wallet payments
   * (`visitPaidTotals`). So a row can say "GH₵150 paid at check-in", and a screen can warn before
   * invoicing the same service twice or cancelling a visit that was paid for.
   *
   * `null` for a caller who may not read payments (`payments:read`; a doctor holds estimates but not
   * payments, and the clinic's rule is that a doctor quotes without seeing what anyone paid): the figure
   * follows the same permission as `GET /api/appointment-workflow/:id/paid-total`, and the sum is not
   * even worked out for them. `null` means "not yours to know" — never 0, which would read as "nothing
   * was paid". A standalone estimate has no visit: 0 for a payments reader, `null` for anyone else.
   */
  visitPaidTotal: number | null
}

/**
 * The invoice a visit shows, chosen by what can still be done with it (Task 8.1): 1. the newest issued or
 * part-paid invoice (View invoice / Collect Payment); 2. else a draft — the doctor's estimate, or what a
 * split confirm left behind (View estimate / Confirm & pay); 3. else the newest paid one. A void or
 * written-off invoice is not the visit's. A draft therefore never reaches "Collect Payment", and a visit
 * with a part still owed offers that part before the remainder.
 */
function visitInvoiceRank(status: string): 0 | 1 | 2 | null {
  if (status === 'void' || status === 'written_off') return null
  if (status === 'draft') return 1
  if (status === 'paid') return 2
  return 0 // issued, partially_paid, and the legacy statuses that still owe money
}

interface VisitInvoiceRow {
  id: string
  appointmentId: string | null
  total: number
  status: string
  invoiceNumber: string
  createdAt: Date
}

function pickVisitInvoice<T extends VisitInvoiceRow>(candidates: T[]): T | null {
  let best: { row: T; rank: number } | null = null
  for (const row of candidates) {
    const rank = visitInvoiceRank(row.status)
    if (rank === null) continue
    const newer =
      best !== null &&
      rank === best.rank &&
      (row.createdAt.getTime() > best.row.createdAt.getTime() ||
        (row.createdAt.getTime() === best.row.createdAt.getTime() &&
          row.invoiceNumber > best.row.invoiceNumber))
    if (best === null || rank < best.rank || newer) best = { row, rank }
  }
  return best?.row ?? null
}

/**
 * Which standalone estimates (draft one-time invoices with no visit) a lens lists.
 * Chosen by the caller, never defaulted: listing them all on a doctor's sheet put
 * every patient's name, phone and estimate total in front of every doctor (F16).
 */
type StandaloneScope =
  | { kind: 'all' } // reception, and an admin viewing every doctor
  | { kind: 'createdBy'; userId: string } // a doctor: only the ones they wrote
  | { kind: 'none' }

/**
 * Load the day's visits (`DAY_LIST_STATUSES`) enriched with the estimate (draft/issued invoice
 * linked to the visit) and the pending-clinical-note flag.
 */
async function loadVisits(
  db: ReturnType<typeof getDb>,
  opts: {
    start: Date
    end: Date
    doctorId?: string
    standalone: StandaloneScope
    /** `payments:read`, asked once by the caller. Without it every row's `visitPaidTotal` is `null`. */
    canReadPayments: boolean
    /**
     * Who is asking (the session user). An archived patient's visits and standalone estimates are listed for
     * an Administrator only (Task 8.20-B2a): for anyone else both queries leave them out (the patient is
     * already joined, so it is one more condition, not another read).
     */
    viewer: { roleId?: string | null } | null | undefined
  }
): Promise<WorklistVisit[]> {
  const conds = [
    gte(appointments.date, opts.start),
    lt(appointments.date, opts.end),
    inArray(appointments.status, [...DAY_LIST_STATUSES]),
  ]
  if (opts.doctorId) conds.push(eq(appointments.doctorId, opts.doctorId))
  const patientVisible = visiblePatientsWhere(opts.viewer)
  if (patientVisible) conds.push(patientVisible)

  const rows = await db
    .select({
      appointmentId: appointments.id,
      patientId: appointments.patientId,
      patientName: patients.name,
      patientPhone: patients.phone,
      doctorId: appointments.doctorId,
      // A doctor is a login OR a specialist (a doctor made by Add specialist has no `userId`, which used
      // to leave the lens without a doctor): the three names `doctorDisplayName` chooses from.
      doctorUserName: userTable.name,
      specialistName: specialists.name,
      specialistUserName: specialistUser.name,
      date: appointments.date,
      status: appointments.status,
      type: appointments.type,
      requiresEstimate: appointments.requiresEstimate,
      estimateStatus: appointments.estimateStatus,
      checkedInAt: appointments.checkedInAt,
    })
    .from(appointments)
    .innerJoin(patients, eq(patients.id, appointments.patientId))
    .leftJoin(doctors, eq(doctors.id, appointments.doctorId))
    .leftJoin(userTable, eq(userTable.id, doctors.userId))
    .leftJoin(specialists, eq(specialists.id, doctors.specialistId))
    .leftJoin(specialistUser, eq(specialistUser.id, specialists.userId))
    .where(and(...conds))
    .orderBy(appointments.date)

  const apptIds = rows.map((r) => r.appointmentId)

  // Estimate = the invoice linked to the visit (draft while pending, issued after reception confirms,
  // or raised by Create invoice / a walk-in). A visit may have several — a split confirm leaves a draft
  // beside the issued part — so the one it shows is chosen by `pickVisitInvoice`, not by table order.
  const invRows = apptIds.length
    ? await db
        .select({
          id: invoices.id,
          appointmentId: invoices.appointmentId,
          total: invoices.total,
          status: invoices.status,
          invoiceNumber: invoices.invoiceNumber,
          createdAt: invoices.createdAt,
        })
        .from(invoices)
        .where(inArray(invoices.appointmentId, apptIds))
    : []
  const invoicesOfAppt = new Map<string, typeof invRows>()
  for (const inv of invRows) {
    if (!inv.appointmentId) continue
    const list = invoicesOfAppt.get(inv.appointmentId) ?? []
    list.push(inv)
    invoicesOfAppt.set(inv.appointmentId, list)
  }
  const invByAppt = new Map<string, (typeof invRows)[number]>()
  for (const [apptId, list] of invoicesOfAppt) {
    const chosen = pickVisitInvoice(list)
    if (chosen) invByAppt.set(apptId, chosen)
  }

  // What was received for each visit: one query for the whole list, not one per row — and none at all
  // for a caller who may not read payments (their rows say `null`).
  const paidTotals = opts.canReadPayments
    ? await visitPaidTotals(db, apptIds)
    : new Map<string, number>()

  // Plans are resolved by their invoice link (0208), not by title or by date.
  const patientIds = rows.map((r) => r.patientId)
  const plans = patientIds.length
    ? await db
        .select({
          id: treatmentPlans.id,
          patientId: treatmentPlans.patientId,
          sourceInvoiceId: treatmentPlans.sourceInvoiceId,
        })
        .from(treatmentPlans)
        .where(inArray(treatmentPlans.patientId, patientIds))
    : []
  const planByInvoice = new Map<string, (typeof plans)[number]>()
  for (const pl of plans) {
    if (pl.sourceInvoiceId && !planByInvoice.has(pl.sourceInvoiceId)) {
      planByInvoice.set(pl.sourceInvoiceId, pl)
    }
  }

  const pendRows = apptIds.length
    ? await db
        .select({ appointmentId: pendingMedicalRecords.appointmentId })
        .from(pendingMedicalRecords)
        .where(
          and(
            inArray(pendingMedicalRecords.appointmentId, apptIds),
            eq(pendingMedicalRecords.status, 'pending')
          )
        )
    : []
  const pendingSet = new Set(pendRows.map((p) => p.appointmentId).filter(Boolean) as string[])

  // Whether treatment is payment-blocked, decided by the same rule the gate
  // enforces — not re-derived on the client, which cannot see payment plans or
  // insurance cover and would badge a plan-covered visit as blocked.
  const funding = await getInvoiceFundingBatch(
    db,
    [...invByAppt.values()].map((i) => i.id)
  )

  const baseVisits = rows.map((r) => {
    const inv = invByAppt.get(r.appointmentId) ?? null
    // Was: match on `title.includes(invoiceNumber)` OR "any plan created today".
    // The first broke on rename, the second attached unrelated plans to a visit.
    const plan = inv ? (planByInvoice.get(inv.id) ?? null) : null
    return {
      appointmentId: r.appointmentId,
      patientId: r.patientId,
      patientName: r.patientName,
      patientPhone: r.patientPhone ?? null,
      doctorId: r.doctorId,
      doctorName: doctorDisplayName({
        user: { name: r.doctorUserName },
        specialist: { name: r.specialistName, user: { name: r.specialistUserName } },
      }),
      date: r.date instanceof Date ? r.date.toISOString() : String(r.date),
      status: r.status,
      type: r.type,
      requiresEstimate: r.requiresEstimate,
      estimateStatus: r.estimateStatus ?? null,
      checkedInAt: r.checkedInAt instanceof Date ? r.checkedInAt.toISOString() : null,
      hasPendingNote: pendingSet.has(r.appointmentId),
      /** Payment gate: true when treatment cannot start yet. Server-decided. */
      treatmentBlocked: inv ? !(funding.get(inv.id)?.funded ?? true) : false,
      treatmentBlockedReason: inv ? (funding.get(inv.id)?.detail ?? null) : null,
      estimateInvoiceId: inv?.id ?? null,
      estimateTotal: inv ? Number(inv.total) : null,
      estimateInvoiceStatus: inv?.status ?? null,
      treatmentPlanId: plan?.id ?? null,
      visitPaidTotal: opts.canReadPayments ? (paidTotals.get(r.appointmentId) ?? 0) : null,
    }
  })

  // Append standalone estimates (draft one-time invoices with no appointment).
  // They are not tied to a date or a visit, so they stay listed until reception
  // confirms or cancels them. Which of them a lens may show is the caller's call
  // (`opts.standalone`): reception lists them all, a doctor only their own.
  const standaloneConds = [
    isNull(invoices.appointmentId),
    eq(invoices.type, 'one_time'),
    eq(invoices.status, 'draft'),
  ]
  if (opts.standalone.kind === 'createdBy') {
    standaloneConds.push(eq(invoices.createdBy, opts.standalone.userId))
  }
  if (patientVisible) standaloneConds.push(patientVisible)
  const standaloneEstimates =
    opts.standalone.kind === 'none'
      ? []
      : await db
          .select({
            id: invoices.id,
            patientId: invoices.patientId,
            patientName: patients.name,
            patientPhone: patients.phone,
            total: invoices.total,
            status: invoices.status,
            createdAt: invoices.createdAt,
          })
          .from(invoices)
          .innerJoin(patients, eq(patients.id, invoices.patientId))
          .where(and(...standaloneConds))
          .orderBy(desc(invoices.createdAt))

  const standaloneFunding = await getInvoiceFundingBatch(
    db,
    standaloneEstimates.map((e) => e.id)
  )

  const syntheticVisits = standaloneEstimates.map((est) => ({
    appointmentId: est.id, // Use invoice ID as a dummy appointment key for the frontend
    patientId: est.patientId,
    patientName: est.patientName,
    patientPhone: est.patientPhone ?? null,
    doctorId: null,
    doctorName: null,
    date: est.createdAt instanceof Date ? est.createdAt.toISOString() : String(est.createdAt),
    status: 'none',
    type: 'estimate',
    requiresEstimate: true,
    estimateStatus: 'estimate_ready',
    checkedInAt: null,
    hasPendingNote: false,
    treatmentBlocked: !(standaloneFunding.get(est.id)?.funded ?? true),
    treatmentBlockedReason: standaloneFunding.get(est.id)?.detail ?? null,
    estimateInvoiceId: est.id,
    estimateTotal: Number(est.total),
    estimateInvoiceStatus: est.status,
    treatmentPlanId: null,
    // A standalone estimate has no visit, so nothing was received "for the visit" (0) — said only to
    // someone who may read payments, like every other row.
    visitPaidTotal: opts.canReadPayments ? 0 : null,
  }))

  return [...baseVisits, ...syntheticVisits]
}

// GET /api/worklist/doctor?date=&doctorId= — the doctor's day-sheet queue.
// A doctor gets their own sheet: their visits and the standalone estimates they
// wrote. Only an admin may name a doctor with ?doctorId, or omit it to see every
// doctor's (F16); anyone else naming a doctor but themselves is refused.
worklistApp.get('/doctor', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const { start, end, iso } = dayRange(c.req.query('date'))
  // roleId, not role: `user.role` is Better Auth's column and is nullable, so
  // an admin whose account predates Access Management reads as non-admin here
  // — which sent this handler down the "find this user's doctors row" path and
  // returned an empty worklist to the Activity page.
  const isAdmin = user.roleId === 'admin'

  const requestedDoctorId = c.req.query('doctorId') || undefined
  if (requestedDoctorId && !z.string().uuid().safeParse(requestedDoctorId).success) {
    return c.json({ error: 'Invalid doctorId' }, 400)
  }

  try {
    let doctorId = requestedDoctorId
    let standalone: StandaloneScope

    if (isAdmin) {
      if (doctorId) {
        // One doctor's sheet: the estimates written by the account behind that row.
        const owner = await resolveLoginUserIdForDoctor(db, doctorId)
        standalone = owner ? { kind: 'createdBy', userId: owner } : { kind: 'none' }
      } else {
        standalone = { kind: 'all' }
      }
    } else {
      // Resolves BOTH linkage shapes. This used to check doctors.userId alone,
      // which is null for every doctor created through the portal's
      // add-specialist flow — so correctly-linked doctors were told their
      // account was unlinked.
      const doc = await resolveDoctorForUser(db, user.id)
      // Naming a doctor used to skip the lookup above, so any holder of
      // appointments:read could read any doctor's whole day-sheet by passing an id.
      if (doctorId && doctorId !== doc?.id) {
        return c.json({ error: 'You can only view your own day-sheet' }, 403)
      }
      // No doctor profile is linked to this account, so there is no day-sheet to
      // show. `unlinked` distinguishes that from a genuinely empty day — without
      // it the UI renders "no visits today" and the misconfiguration stays hidden.
      if (!doc) return c.json({ success: true, data: { date: iso, visits: [], unlinked: true } })
      doctorId = doc.id
      standalone = { kind: 'createdBy', userId: user.id }
    }

    const canReadPayments = await checkPermission(
      c,
      user.id,
      MODULES.PAYMENTS as string,
      ACTIONS.READ as string
    )
    const visits = await loadVisits(db, {
      start,
      end,
      doctorId,
      standalone,
      canReadPayments,
      viewer: user,
    })
    return c.json({ success: true, data: { date: iso, visits, unlinked: false } })
  } catch (error) {
    logError(error, { context: 'Worklist doctor lens' })
    return c.json({ error: 'Failed to load worklist' }, 500)
  }
})

// ── Doctor weekly report ─────────────────────────────────────────────────────
// GET /api/worklist/doctor/weekly?weekStart=YYYY-MM-DD&doctorId=
// A week's compilation of one doctor's clinical activity: appointment outcomes,
// unique patients, estimate routing, clinical notes, prescriptions and treatment
// plans authored — plus a per-day appointment breakdown. Read-only; no money.
// Registered before the parameterless `/doctor` handler's siblings so the literal
// sub-path is unambiguous.

/** Monday-anchored week containing `dateStr` (or today). */
function weekRange(dateStr?: string): { start: Date; end: Date; iso: string } {
  const base = dateStr ? new Date(`${dateStr}T00:00:00`) : new Date()
  const day = base.getDay() // 0 = Sunday
  const mondayOffset = day === 0 ? -6 : 1 - day
  const start = new Date(base.getFullYear(), base.getMonth(), base.getDate() + mondayOffset)
  const end = new Date(start)
  end.setDate(end.getDate() + 7)
  const iso = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`
  return { start, end, iso }
}

const COMPLETED_STATUSES = new Set(['completed'])
const NO_SHOW_STATUSES = new Set(['no_show', 'no-show'])
const CANCELLED_STATUSES = new Set(['cancelled'])

export interface DoctorWeeklySummary {
  weekStart: string
  weekEnd: string
  doctorId: string | null
  doctorName: string | null
  totals: {
    appointments: number
    completed: number
    noShow: number
    cancelled: number
    remaining: number
    uniquePatients: number
    estimatesRequested: number
    estimatesReady: number
    estimatesInvoiced: number
    clinicalNotes: number
    prescriptions: number
    treatmentPlans: number
    treatmentPlansAccepted: number
  }
  days: Array<{
    date: string
    appointments: number
    completed: number
    noShow: number
    cancelled: number
  }>
}

worklistApp.get('/doctor/weekly', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const { start, end, iso } = weekRange(c.req.query('weekStart'))
  // roleId, not role: `user.role` is Better Auth's column and is nullable, so
  // an admin whose account predates Access Management reads as non-admin here
  // — which sent this handler down the "find this user's doctors row" path and
  // returned an empty worklist to the Activity page.
  const isAdmin = user.roleId === 'admin'
  const weekEndIso = (() => {
    const last = new Date(end)
    last.setDate(last.getDate() - 1)
    return `${last.getFullYear()}-${String(last.getMonth() + 1).padStart(2, '0')}-${String(last.getDate()).padStart(2, '0')}`
  })()

  const empty = (doctorId: string | null, doctorName: string | null): DoctorWeeklySummary => ({
    weekStart: iso,
    weekEnd: weekEndIso,
    doctorId,
    doctorName,
    totals: {
      appointments: 0,
      completed: 0,
      noShow: 0,
      cancelled: 0,
      remaining: 0,
      uniquePatients: 0,
      estimatesRequested: 0,
      estimatesReady: 0,
      estimatesInvoiced: 0,
      clinicalNotes: 0,
      prescriptions: 0,
      treatmentPlans: 0,
      treatmentPlansAccepted: 0,
    },
    days: Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start)
      d.setDate(d.getDate() + i)
      return {
        date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
        appointments: 0,
        completed: 0,
        noShow: 0,
        cancelled: 0,
      }
    }),
  })

  try {
    // Resolve the doctor whose week we're reporting on. Admins may target another
    // doctor via ?doctorId; everyone else gets their own row.
    const requestedDoctorId = c.req.query('doctorId') || undefined
    // Same two-shape resolution as the day-sheet above: an admin may request a
    // specific doctor, otherwise resolve the caller's own profile by either link.
    const ownDoctorId =
      requestedDoctorId && isAdmin ? null : await resolveDoctorIdForUser(db, user.id)
    const targetDoctorId = requestedDoctorId && isAdmin ? requestedDoctorId : ownDoctorId

    // The doctor and the three names `doctorDisplayName` chooses from: a doctor made by Add specialist has
    // no login on his own row (`doctors.userId` is empty), so his name used to be missing here.
    const [doctorRow] = targetDoctorId
      ? await db
          .select({
            id: doctors.id,
            userName: userTable.name,
            specialistName: specialists.name,
            specialistUserName: specialistUser.name,
          })
          .from(doctors)
          .leftJoin(userTable, eq(userTable.id, doctors.userId))
          .leftJoin(specialists, eq(specialists.id, doctors.specialistId))
          .leftJoin(specialistUser, eq(specialistUser.id, specialists.userId))
          .where(eq(doctors.id, targetDoctorId))
          .limit(1)
      : []

    // A caller with no doctor row has no clinical week of their own.
    if (!doctorRow) return c.json({ success: true, data: empty(null, null) })

    const summary = empty(
      doctorRow.id,
      doctorDisplayName({
        user: { name: doctorRow.userName },
        specialist: {
          name: doctorRow.specialistName,
          user: { name: doctorRow.specialistUserName },
        },
      })
    )

    // ── Appointments (the doctor's whole week, every status) ──────────────────
    const appts = await db
      .select({
        patientId: appointments.patientId,
        date: appointments.date,
        status: appointments.status,
        requiresEstimate: appointments.requiresEstimate,
        estimateStatus: appointments.estimateStatus,
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.doctorId, doctorRow.id),
          gte(appointments.date, start),
          lt(appointments.date, end)
        )
      )

    const dayIndex = new Map(summary.days.map((d, i) => [d.date, i]))
    const seenPatients = new Set<string>()

    for (const a of appts) {
      const when = a.date instanceof Date ? a.date : new Date(a.date as unknown as string)
      const key = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}-${String(when.getDate()).padStart(2, '0')}`
      const bucket = summary.days[dayIndex.get(key) ?? -1]

      summary.totals.appointments++
      if (bucket) bucket.appointments++

      if (COMPLETED_STATUSES.has(a.status)) {
        summary.totals.completed++
        if (bucket) bucket.completed++
      } else if (NO_SHOW_STATUSES.has(a.status)) {
        summary.totals.noShow++
        if (bucket) bucket.noShow++
      } else if (CANCELLED_STATUSES.has(a.status)) {
        summary.totals.cancelled++
        if (bucket) bucket.cancelled++
      } else {
        summary.totals.remaining++
      }

      // "Seen" excludes visits the patient never attended.
      if (!NO_SHOW_STATUSES.has(a.status) && !CANCELLED_STATUSES.has(a.status)) {
        seenPatients.add(a.patientId)
      }

      if (a.requiresEstimate) summary.totals.estimatesRequested++
      if (a.estimateStatus === 'estimate_ready') summary.totals.estimatesReady++
      // Only a visit that went through an estimate: a walk-in and Create invoice stamp a visit
      // `invoiced` too, with no estimate behind it (Task 8.15).
      if (a.requiresEstimate && a.estimateStatus === 'invoiced') summary.totals.estimatesInvoiced++
    }
    summary.totals.uniquePatients = seenPatients.size

    // ── Authored clinical artefacts ───────────────────────────────────────────
    // What the doctor wrote is recorded under his LOGIN, and his doctor row reaches it by either shape
    // (a login, or a specialist: `doctors.userId` is empty for every doctor Add specialist makes, which
    // is why prescriptions and plans used to read 0). A doctor with no login has written nothing.
    //   notes         live case stages he saved, `visitDate` in the week, other than prescriptions and plans
    //   prescriptions live `prescription` stages, one per document, as the Prescriptions tab lists them
    //   plans         the plans he created in the week
    const loginUserId = await resolveLoginUserIdForDoctor(db, doctorRow.id)
    const stagesOfTheWeek = (stageTypes: { not?: string[]; only?: string }) =>
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(caseStages)
        .innerJoin(patientCases, eq(caseStages.caseId, patientCases.id))
        .where(
          and(
            eq(caseStages.createdById, loginUserId as string),
            isNull(caseStages.deletedAt),
            isNull(patientCases.deletedAt),
            gte(caseStages.visitDate, iso),
            lte(caseStages.visitDate, weekEndIso),
            stageTypes.only ? eq(caseStages.stageType, stageTypes.only) : undefined,
            stageTypes.not ? notInArray(caseStages.stageType, stageTypes.not) : undefined
          )
        )
    const [[notes], [scripts], plans] = loginUserId
      ? await Promise.all([
          stagesOfTheWeek({ not: ['prescription', 'treatment_plan'] }),
          stagesOfTheWeek({ only: 'prescription' }),
          db
            .select({ status: treatmentPlans.status, acceptedAt: treatmentPlans.acceptedAt })
            .from(treatmentPlans)
            .where(
              and(
                eq(treatmentPlans.createdById, loginUserId),
                gte(treatmentPlans.createdAt, start),
                lt(treatmentPlans.createdAt, end)
              )
            ),
        ])
      : [[{ count: 0 }], [{ count: 0 }], [] as Array<{ status: string; acceptedAt: Date | null }>]

    summary.totals.clinicalNotes = notes?.count ?? 0
    summary.totals.prescriptions = scripts?.count ?? 0
    summary.totals.treatmentPlans = plans.length
    // Accepted: the patient said yes. A plan made from an estimate is `created` with `acceptedAt` set the
    // moment reception confirms, so the date counts as much as the status.
    summary.totals.treatmentPlansAccepted = plans.filter(
      (p) =>
        p.acceptedAt !== null ||
        p.status === 'accepted' ||
        p.status === 'in_progress' ||
        p.status === 'completed'
    ).length

    return c.json({ success: true, data: summary })
  } catch (error) {
    logError(error, { context: 'Worklist doctor weekly summary' })
    return c.json({ error: 'Failed to load weekly summary' }, 500)
  }
})

// GET /api/worklist/reception?date= — all of the day's visits, billing lens.
worklistApp.get('/reception', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const { start, end, iso } = dayRange(c.req.query('date'))

  try {
    const canReadPayments = await checkPermission(
      c,
      user.id,
      MODULES.PAYMENTS as string,
      ACTIONS.READ as string
    )
    const visits = await loadVisits(db, {
      start,
      end,
      standalone: { kind: 'all' },
      canReadPayments,
      viewer: user,
    })
    return c.json({ success: true, data: { date: iso, visits } })
  } catch (error) {
    logError(error, { context: 'Worklist reception lens' })
    return c.json({ error: 'Failed to load worklist' }, 500)
  }
})

// ── P3: POST /api/worklist/:id/estimate — doctor builds the estimate ──────────
// Body: { lines: [{ serviceId, quantity?, variantName?, toothClassId?, specialistId?,
//   discount? }], note? }. Creates/replaces a draft invoice priced from the matrix
// and stamps the visit `estimate_ready`. Gated on APPOINTMENTS.UPDATE (doctor task).
worklistApp.post('/:id/estimate', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.UPDATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const id = c.req.param('id')
  const body = await c.req.json().catch(() => ({}))
  if (!Array.isArray(body.lines) || body.lines.length === 0)
    return c.json({ error: 'At least one line is required' }, 400)

  try {
    const result = await createEstimateDraft(
      db,
      {
        appointmentId: id,
        lines: body.lines,
        note: body.note ?? null,
        visitFrequency: body.visitFrequency ?? 'single',
      },
      user.id
    )
    return c.json({
      success: true,
      data: {
        invoiceId: result.invoice.id,
        total: Number(result.invoice.total),
        lineCount: result.lineCount,
      },
    })
  } catch (error) {
    // Same split as the standalone route: caller-fixable → 400 with the reason.
    if (error instanceof EstimateValidationError) {
      return c.json({ error: error.message }, 400)
    }
    logError(error, { context: 'Worklist estimate create', appointmentId: id })
    return c.json({ error: 'Failed to create estimate' }, 500)
  }
})

/** A line whose doctor the confirm changed: the doctor it had (`from`) and the one it has now (`to`), by id. */
type DoctorChange = {
  lineId: string
  serviceId: string | null
  from: string | null
  to: string | null
}

/**
 * `lineDoctors` of a confirm body (Task 8.3): estimate line id → the specialist who should have that line
 * (`specialists.id`), or null for no doctor. Null when the body is not that shape.
 */
function parseLineDoctors(raw: unknown): Map<string, string | null> | null {
  const parsed = new Map<string, string | null>()
  if (raw === undefined) return parsed
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  for (const [lineId, doctorId] of Object.entries(raw)) {
    if (!isUuid(lineId)) return null
    if (doctorId !== null && !isUuid(doctorId)) return null
    parsed.set(lineId, doctorId)
  }
  return parsed
}

// ── P4: POST /api/worklist/:id/confirm — reception issues + optionally pays ────
// Body: { payment?: { method, amount, externalReference? }, sendSms?: boolean, lineDoctors? }. Issues the
// draft estimate (draft → issued, posts AR) and, if a payment is supplied, records it; with `sendSms`, the
// patient is texted a confirmation of what was paid (G08), once, after the commit. `lineDoctors` (line id
// → specialist id, null = none; Task 8.3) changes the doctor of a line before it is issued, through the
// same rule every line follows (`resolveLineCommission`): the commission accrues at issue for the doctor
// the line has THEN, and no price moves. A line left out of this confirm (split off) is left as it is.
// Gated on PAYMENTS.UPDATE (reception authorizes billing).
worklistApp.post('/:id/confirm', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.PAYMENTS as string, ACTIONS.UPDATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const id = c.req.param('id')
  const body = await c.req.json().catch(() => ({}))

  const lineDoctors = parseLineDoctors(body?.lineDoctors)
  if (!lineDoctors) {
    return c.json(
      { error: 'The doctors changed for the lines are not in a form this page understands.' },
      400
    )
  }

  // Support the new multi-method array and the legacy single-payment object.
  const rawPayments = Array.isArray(body.payments)
    ? (body.payments as { method: string; amount: number; externalReference?: string | null }[])
    : body.payment
      ? [body.payment as { method: string; amount: number; externalReference?: string | null }]
      : []

  const acceptedLineItemIds = body.acceptedLineItemIds as string[] | undefined

  try {
    // `:id` is normally an appointment id. But `loadVisits` also emits SYNTHETIC
    // visits for standalone estimates — draft one-time invoices with no
    // appointment — using the invoice id as the visit key ("dummy appointment
    // key for the frontend"). So the same fallback `/cancel` already does is
    // required here, or every standalone estimate 404s on confirm and can be
    // cancelled but never accepted.
    let [draft] = await db
      .select()
      .from(invoices)
      .where(and(eq(invoices.appointmentId, id), eq(invoices.status, 'draft')))
      .limit(1)

    if (!draft) {
      ;[draft] = await db
        .select()
        .from(invoices)
        .where(
          and(eq(invoices.id, id), isNull(invoices.appointmentId), eq(invoices.status, 'draft'))
        )
        .limit(1)
    }
    if (!draft) return c.json({ error: 'No draft estimate found for this visit' }, 404)

    // Every line a doctor was changed for must be on a draft of THIS visit (the estimate being confirmed,
    // or another draft of the same visit, such as a remainder an earlier confirm split off): reception
    // cannot give another patient's line a doctor from here. Nothing is written before this passes.
    if (lineDoctors.size > 0) {
      const named = await db
        .select({
          id: invoiceLines.id,
          invoiceId: invoiceLines.invoiceId,
          appointmentId: invoices.appointmentId,
          status: invoices.status,
        })
        .from(invoiceLines)
        .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
        .where(inArray(invoiceLines.id, [...lineDoctors.keys()]))
      const ofThisVisit = (line: (typeof named)[number]) =>
        line.status === 'draft' &&
        (line.invoiceId === draft.id ||
          (draft.appointmentId !== null && line.appointmentId === draft.appointmentId))
      if (named.length !== lineDoctors.size || !named.every(ofThisVisit)) {
        return c.json(
          {
            error:
              'A doctor was changed for a service that is not on this estimate, so nothing was confirmed. Reload the list and try again.',
          },
          400
        )
      }
    }

    const result = await db.transaction(async (tx) => {
      const now = new Date()

      // The estimate's row is locked FIRST, before anything is written, and its status is read under the lock
      // (Task 8.21-B, fix round 1). `issueInvoice` does not refuse an invoice that is already issued: it hands
      // back the entry it posted. So a second confirm of the same estimate that waited behind the first used to
      // go on regardless: it split the lines again, built its plan again and took its payment again (the invoice
      // was paid, so the second payment had nothing to settle and became patient credit). An estimate that is not
      // a draft any more was confirmed by another request: 409, from inside the transaction, so nothing of this
      // request is kept.
      const beforeIssue = await lockInvoice(tx as DB, draft.id)
      if (!beforeIssue) {
        throw new VisitRefusal(404, {
          error: 'No draft estimate found for this visit',
          code: 'ESTIMATE_NOT_FOUND',
        })
      }
      if (beforeIssue.status !== 'draft') {
        throw new VisitRefusal(409, {
          error: 'This estimate was already confirmed.',
          code: 'ESTIMATE_ALREADY_CONFIRMED',
        })
      }

      // ── Handle Line Splitting ──
      if (acceptedLineItemIds && acceptedLineItemIds.length > 0) {
        const lines = await tx.query.invoiceLines.findMany({
          where: eq(invoiceLines.invoiceId, draft.id),
        })
        const rejectedLines = lines.filter((l) => !acceptedLineItemIds.includes(l.id))

        if (rejectedLines.length > 0) {
          const { generateInvoiceNumber } = await import('../lib/ledger-service')
          const num = await generateInvoiceNumber(tx as any)

          let newSub = Money.zero(),
            newSur = Money.zero(),
            newDis = Money.zero(),
            newTax = Money.zero(),
            newTot = Money.zero()
          for (const l of rejectedLines) {
            newSub = newSub.add(l.lineSubtotal)
            newSur = newSur.add(l.surchargeAmount)
            newDis = newDis.add(l.discountAmount)
            newTax = newTax.add(l.taxAmount)
            newTot = newTot.add(l.lineTotal)
          }

          const [newDraft] = await tx
            .insert(invoices)
            .values({
              invoiceNumber: num,
              patientId: draft.patientId,
              appointmentId: draft.appointmentId,
              type: draft.type,
              status: 'draft',
              amount: newTot.toDbValue(),
              total: newTot.toDbValue(),
              subtotal: newSub.toDbValue(),
              surchargeTotal: newSur.toDbValue(),
              discountTotal: newDis.toDbValue(),
              taxTotal: newTax.toDbValue(),
              currency: draft.currency,
              visitFrequency: draft.visitFrequency,
              // The lines left out of this confirm still supplement the plan the estimate named.
              treatmentPlanId: draft.treatmentPlanId,
            })
            .returning()

          const rejectedLineIds = rejectedLines.map((l) => l.id)
          await tx
            .update(invoiceLines)
            .set({ invoiceId: newDraft.id })
            .where(inArray(invoiceLines.id, rejectedLineIds))
        }
      }

      // ── The doctors reception changed (Task 8.3) ──
      // After the split, so a line left out of this confirm (now on its own draft) is left as it is, and
      // before the issue, so the commission accrues for the doctor the line has when it is issued. Each
      // line goes through the rule every line follows: the doctor↔service link's rate, 0 for a service
      // that earns nothing, else NULL (the doctor's own default, read at issue). No price is touched.
      // The doctor a line HAD is kept before it is overwritten, for the audit row written after the commit.
      const doctorChanges: DoctorChange[] = []
      if (lineDoctors.size > 0) {
        const kept = await tx.query.invoiceLines.findMany({
          where: eq(invoiceLines.invoiceId, draft.id),
          orderBy: [asc(invoiceLines.lineNumber)],
        })
        const changed = kept.filter((line) => lineDoctors.has(line.id))
        const serviceIds = [...new Set(changed.map((l) => l.serviceId).filter(isUuid))]
        const serviceRows = serviceIds.length
          ? await tx
              .select({
                id: services.id,
                category: services.category,
                earnsCommission: services.earnsCommission,
              })
              .from(services)
              .where(inArray(services.id, serviceIds))
          : []
        const serviceById = new Map(serviceRows.map((s) => [s.id, s]))
        for (const line of changed) {
          const service = (line.serviceId ? serviceById.get(line.serviceId) : undefined) ?? {
            id: null,
            category: 'clinic',
            earnsCommission: true,
          }
          const doctor = await resolveLineCommission(tx as DB, {
            service,
            chosenSpecialistId: lineDoctors.get(line.id) ?? null,
            visitSpecialistId: null,
          })
          await tx
            .update(invoiceLines)
            .set({ specialistId: doctor.specialistId, commissionRate: doctor.commissionRate })
            .where(eq(invoiceLines.id, line.id))
          // A doctor sent that the line already has changes nothing, so it is not a change.
          if ((line.specialistId ?? null) !== doctor.specialistId) {
            doctorChanges.push({
              lineId: line.id,
              serviceId: line.serviceId,
              from: line.specialistId ?? null,
              to: doctor.specialistId,
            })
          }
        }
      }

      const { invoice } = await issueInvoice(tx, draft.id, user.id, { entryDate: now })

      // ── Auto Create Treatment Plan & Case ──
      // Skip when this estimate already has a plan (0208). The doctor can build
      // one from the day-sheet before reception confirms, and confirm used to
      // create a second regardless — live data carries three plans for one
      // estimate from exactly that. Only checkable now the link is a real
      // column rather than a title string.
      const existingPlan = await tx
        .select({ id: treatmentPlans.id })
        .from(treatmentPlans)
        .where(eq(treatmentPlans.sourceInvoiceId, draft.id))
        .limit(1)

      const acceptedLines = existingPlan.length
        ? []
        : await tx.query.invoiceLines.findMany({
            where: eq(invoiceLines.invoiceId, draft.id),
            orderBy: [asc(invoiceLines.lineNumber)],
          })

      // A supplemental estimate names the plan it adds to (`treatmentPlanId`, set by the doctor's "Create
      // Supplemental Estimate"): its lines join THAT plan, and no new plan or case is made for it. A plan
      // that cannot take them (another patient's, declined, completed, missing) answers null: the estimate
      // gets a plan of its own, as before. Only one request gets here for an estimate (the lock and the status
      // check at the top of the transaction), so its lines are added once.
      const supplemented =
        acceptedLines.length > 0 && invoice.treatmentPlanId !== null
          ? await appendInvoiceToPlan(tx as DB, {
              invoice: {
                id: invoice.id,
                patientId: invoice.patientId,
                treatmentPlanId: invoice.treatmentPlanId,
              },
              lines: acceptedLines,
            })
          : null
      if (acceptedLines.length > 0 && !supplemented) {
        const [plan] = await tx
          .insert(treatmentPlans)
          .values({
            patientId: invoice.patientId as string,
            title: `Plan from Estimate ${invoice.invoiceNumber}`,
            // The real link (0208). The title stays a display string.
            sourceInvoiceId: invoice.id,
            totalEstimated: invoice.total,
            status: 'created',
            acceptedAt: now,
            createdById: draft.createdBy || user.id,
          })
          .returning()

        const planItemsToInsert = acceptedLines.map((line, i) => ({
          planId: plan.id,
          procedureName: line.description || 'Unknown Procedure',
          serviceId: line.serviceId,
          estimatedCost: line.lineTotal,
          status: 'pending',
          sortOrder: i,
        }))
        await tx.insert(treatmentPlanItems).values(planItemsToInsert)

        // One visit, one case (Task 8.15, P2-17): the plan joins the case the doctor opened for the
        // visit's day, and opens one only when there is none. A standalone estimate has no visit: today.
        await attachPlanToVisitCase(tx as DB, {
          planId: plan.id,
          patientId: invoice.patientId as string,
          createdById: draft.createdBy || user.id,
          visitDay: await visitClinicDay(tx as DB, draft.appointmentId, now),
        })
      }

      let paymentId: string | null = null
      const paymentSources = rawPayments.filter((p) => Number(p.amount) > 0)
      const paymentGroupId = paymentSources.length > 1 ? randomUUID() : null
      let remainingInvoiceBalance = Money.from(invoice.balance)

      for (const src of paymentSources) {
        const amount = Money.from(src.amount)
        const alloc = amount.gt(remainingInvoiceBalance) ? remainingInvoiceBalance : amount
        const { payment: draftPayment } = await createDraftPayment(
          tx,
          {
            patientId: invoice.patientId as string,
            amount,
            method: src.method as PaymentMethod,
            // NOT the route param: for a standalone estimate `id` is an invoice
            // id, and `payments.appointmentId` is a real FK to `appointments`,
            // so passing it through raised a foreign-key violation. Null is
            // correct for an estimate with no visit behind it.
            appointmentId: draft.appointmentId,
            externalReference: src.externalReference ?? null,
            paymentGroupId,
            allocations: alloc.isPositive()
              ? [{ targetType: 'invoice', targetId: invoice.id, amount: alloc.toDbValue() }]
              : [],
          },
          user.id
        )
        const posted = await postPayment(tx, draftPayment.id, user.id)
        paymentId = posted.payment.id
        remainingInvoiceBalance = remainingInvoiceBalance.sub(alloc)
      }

      // Only for a real visit: a standalone estimate has no appointment, and
      // `id` is then an invoice id that matches no appointment row.
      if (draft.appointmentId) {
        await tx
          .update(appointments)
          .set({ estimateStatus: 'invoiced', updatedAt: now })
          .where(eq(appointments.id, draft.appointmentId))
      }

      return {
        invoiceId: invoice.id,
        paymentId,
        invoiceNumber: invoice.invoiceNumber,
        doctorChanges,
        // The plan the estimate's lines were added to, with the lines, for the audit row below.
        supplement: supplemented
          ? { plan: supplemented, lines: acceptedLines, invoiceId: invoice.id }
          : null,
      }
    })
    // What the browser is told is as it always was; the rest is for the audit rows below.
    const { doctorChanges, invoiceNumber, supplement, ...data } = result

    // Committed. The lines went onto a plan: ONE audit row names the plan whose items and total changed (ids and
    // numbers only, as the plan's own routes write theirs). `createAuditLog` swallows its own errors.
    if (supplement) {
      await createAuditLog(db, {
        userId: user.id,
        action: 'update',
        module: 'medical_records',
        entityId: supplement.plan.id,
        entityName: `Treatment Plan: ${supplement.plan.title}`,
        changes: supplementChanges(supplement.invoiceId, supplement.lines, supplement.plan),
      })
    }

    // Committed. Reception moved commission from one doctor to another: ONE audit row names each line
    // whose doctor really changed, who it was and who it is now (ids only), so the old doctor is not lost
    // with the overwrite. Only when something changed; the confirm's own generic row stays (no
    // `skipAudit`). `createAuditLog` swallows its own errors: nothing in it can undo the confirm.
    if (doctorChanges.length > 0) {
      await createAuditLog(db, {
        userId: user.id,
        action: 'update',
        module: 'payments',
        entityId: data.invoiceId,
        entityName: `Invoice ${invoiceNumber}: doctor changed on ${doctorChanges.length} ${doctorChanges.length === 1 ? 'line' : 'lines'}`,
        changes: { appointmentId: draft.appointmentId, invoiceNumber, lines: doctorChanges },
      })
    }

    // The text names what was posted (every method of a split, once) and cannot undo
    // the confirm: it never throws, and a failure rides along as `smsError` (F31).
    let smsError: string | undefined
    if (body.sendSms === true && data.paymentId) {
      smsError = (
        await sendPaymentConfirmationSms(db, { paymentId: data.paymentId, userId: user.id })
      ).error
    }
    return c.json({ success: true, data, ...(smsError ? { smsError } : {}) })
  } catch (error) {
    // The estimate was confirmed by another request, or is gone: its sentence, nothing recorded.
    if (error instanceof VisitRefusal) return c.json(error.body, error.status)
    // A doctor that does not exist is the cashier's to fix: its sentence, nothing recorded.
    if (error instanceof LineDoctorError) return c.json({ error: error.message }, 400)
    logError(error, { context: 'Worklist estimate confirm' })
    // A Drizzle failure's `message` is the entire SQL statement plus bound
    // params — it reached the browser as an unreadable wall of text that also
    // leaked the schema and a patient id. The detail belongs in the log; the
    // client gets a sentence. Errors we raise ourselves are still passed
    // through, since those are written to be read.
    const raw = error instanceof Error ? error.message : ''
    const isDbError = raw.startsWith('Failed query:') || raw.includes('\nparams:')
    return c.json({ error: isDbError || !raw ? 'Failed to confirm estimate' : raw }, 500)
  }
})

// ── Task 8.1: POST /api/worklist/:id/invoice — "Create invoice" for a visit with no estimate ─────────
// Body: { lines, sources?, description?, sendSms? }. A visit that came without an estimate could be billed
// only by a one-time payment or a walk-in. This prices the services on the server, issues an invoice for
// them, links it to the visit (`invoices.appointmentId`, and the visit reads `invoiced`) and — when
// `sources` are given — takes the payment, a part payment included (an overpayment is refused). It is all
// ONE transaction on the visit's locked row, so a double click makes one invoice and one payment: the
// second request waits for the first, finds its invoice, and is answered 409 VISIT_ALREADY_INVOICED.
// Needs payments:create AND appointments:update (reception holds both, a doctor only the second).
// Answers 409 VISIT_NOT_BILLABLE unless the patient has arrived (checked in or in the chair) or the visit is
// done (`completed`: the Done section keeps "Create invoice" for a bill that was forgotten), 409
// ESTIMATE_PENDING while a doctor's estimate is awaited, ready or still a draft on the visit, and 409
// VISIT_ALREADY_INVOICED (naming the invoice) when it already has one.
const BILLABLE_VISIT_STATUSES: ReadonlySet<string> = new Set([
  'checked_in',
  'in_chair',
  'completed',
])

const visitInvoiceBodySchema = z.object({
  lines: visitInvoiceLinesSchema,
  // Parsed afterwards by `parsePaymentSources`, so the sentences are the ones every payment route uses.
  sources: z.array(z.unknown(), 'send the methods as a list (sources)').nullish(),
  description: z.string().nullish(),
  sendSms: z.boolean().optional(),
})

/** A refusal decided inside the transaction, answered once it has ended. */
class VisitRefusal extends Error {
  constructor(
    readonly status: 404 | 409,
    readonly body: { error: string; code: string; invoiceNumber?: string }
  ) {
    super(body.error)
    this.name = 'VisitRefusal'
  }
}

worklistApp.post('/:id/invoice', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  // Both are needed: taking money is a payments action, and invoicing changes the visit.
  const noMoney = await denyUnless(c, user.id, {
    apps: ['portal'],
    anyOf: [[MODULES.PAYMENTS, ACTIONS.CREATE]],
  })
  if (noMoney) return noMoney
  const noVisits = await denyUnless(c, user.id, {
    apps: ['portal'],
    anyOf: [[MODULES.APPOINTMENTS, ACTIONS.UPDATE]],
  })
  if (noVisits) return noVisits

  const parsedId = z.string().uuid().safeParse(c.req.param('id'))
  if (!parsedId.success) {
    return c.json({ error: 'Appointment not found', code: 'APPOINTMENT_NOT_FOUND' }, 404)
  }
  const id = parsedId.data

  const parsed = visitInvoiceBodySchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid request', issues: parsed.error.issues },
      400
    )
  }
  const body = parsed.data
  // No methods (or an empty list) is "bill now, collect later": the invoice is issued and left open.
  let sources: LegacyPaymentSource[] | undefined
  if (body.sources && body.sources.length > 0) {
    const methods = parsePaymentSources(body.sources)
    if ('error' in methods) return c.json({ error: methods.error }, 400)
    // Methods are admin-defined lookup slugs, so they are cast at this boundary; the ledger refuses one
    // nobody has set up.
    sources = methods.sources as LegacyPaymentSource[]
  }

  const db = getDb(process.env.DATABASE_URL as string)
  try {
    const done = await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as DB
      const visit = await lockVisit(tx, id)
      if (!visit) {
        throw new VisitRefusal(404, {
          error: 'Appointment not found',
          code: 'APPOINTMENT_NOT_FOUND',
        })
      }
      // A patient who is here, or whose visit is done (a forgotten bill can still be raised from the Done
      // section, Task 8.8). A booking not yet arrived, and a cancelled or no-show visit, are not billable.
      if (!BILLABLE_VISIT_STATUSES.has(visit.status)) {
        throw new VisitRefusal(409, {
          error: 'Only a patient who has arrived can be invoiced here: check them in first.',
          code: 'VISIT_NOT_BILLABLE',
        })
      }
      const linked = await invoicesOfVisit(tx, id)
      if (
        visit.estimateStatus === 'awaiting_estimate' ||
        visit.estimateStatus === 'estimate_ready' ||
        linked.some((i) => i.status === 'draft')
      ) {
        throw new VisitRefusal(409, {
          error:
            'This visit has an estimate that is not confirmed yet. Confirm it (or cancel it) instead of raising another invoice.',
          code: 'ESTIMATE_PENDING',
        })
      }
      if (linked.length > 0) {
        throw new VisitRefusal(409, {
          error: `This visit already has invoice ${linked[0].invoiceNumber}.`,
          code: 'VISIT_ALREADY_INVOICED',
          invoiceNumber: linked[0].invoiceNumber,
        })
      }
      return invoiceAndPay(
        tx,
        {
          patientId: visit.patientId,
          appointmentId: id,
          linkToVisit: true,
          lines: body.lines,
          sources,
          coverage: 'up_to_total',
          description: body.description ?? null,
        },
        user.id
      )
    })

    const paymentIds = done.payments.map((p) => p.payment.id)
    // Committed. The text names what was posted (every method of a split, once) and cannot undo the
    // invoice: it never throws, and a failure rides along as `smsError`.
    let smsError: string | undefined
    const lastPaymentId = paymentIds[paymentIds.length - 1]
    if (body.sendSms === true && lastPaymentId) {
      smsError = (
        await sendPaymentConfirmationSms(db, { paymentId: lastPaymentId, userId: user.id })
      ).error
    }

    c.set('skipAudit', true)
    await createAuditLog(db, {
      userId: user.id,
      action: 'create',
      module: 'payments',
      entityId: done.invoice.id,
      entityName: `Invoice ${done.invoice.invoiceNumber} for a visit`,
      changes: {
        appointmentId: id,
        invoiceNumber: done.invoice.invoiceNumber,
        total: done.invoice.total,
        status: done.invoice.status,
        paymentIds,
        paymentGroupId: done.paymentGroupId,
      },
    })

    return c.json({
      success: true,
      data: {
        invoiceId: done.invoice.id,
        invoiceNumber: done.invoice.invoiceNumber,
        total: done.invoice.total,
        status: done.invoice.status,
        paymentIds,
        paymentGroupId: done.paymentGroupId,
      },
      ...(smsError ? { smsError } : {}),
    })
  } catch (error) {
    if (error instanceof VisitRefusal) return c.json(error.body, error.status)
    if (error instanceof VisitAlreadyInvoicedError) {
      return c.json(
        {
          error: error.message,
          code: 'VISIT_ALREADY_INVOICED',
          invoiceNumber: error.invoiceNumber,
        },
        409
      )
    }
    // A refusal the cashier can fix (the methods do not add up, a method nobody set up, a service that
    // cannot be billed) is shown as written; anything else is ours and stays in the log.
    if (error instanceof PaymentInputError) return c.json({ error: error.message }, 400)
    logError(error, { context: 'Worklist visit invoice', appointmentId: id })
    return c.json({ error: 'Failed to create the invoice' }, 500)
  }
})

// ── P5: POST /api/worklist/:id/route — escape hatch: flip requires-estimate ────
// Body: { requiresEstimate: boolean }. Re-routes a checked-in visit between
// doctor-first (estimate) and reception-direct after the fact. Turning it off
// discards any un-issued draft estimate.
//
// Sending a visit TO the doctor (Task 8.21-B, P2-163) is refused while the visit has an invoice: the visit
// would go back to `awaiting_estimate`, lose View invoice / Collect Payment, and let the doctor bill it a
// second time. As `POST /:id/invoice` does, the check runs in a transaction on the visit's locked row, over the
// invoices of the visit that are not void (`invoicesOfVisit`); an invoice written off is no invoice either.
// 409 VISIT_ALREADY_INVOICED names the newest one. A draft estimate counts: that visit goes back by cancelling
// its estimate. The doctor's Skip (`requiresEstimate: false`) is never refused.
worklistApp.post('/:id/route', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.UPDATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const id = c.req.param('id')
  const body = await c.req.json().catch(() => ({}))
  const requiresEstimate = body.requiresEstimate === true

  try {
    if (requiresEstimate) {
      await db.transaction(async (rawTx) => {
        const tx = rawTx as unknown as DB
        const appt = await lockVisit(tx, id)
        if (!appt) {
          throw new VisitRefusal(404, {
            error: 'Appointment not found',
            code: 'APPOINTMENT_NOT_FOUND',
          })
        }
        const [invoiced] = (await invoicesOfVisit(tx, id)).filter((i) => i.status !== 'written_off')
        if (invoiced) {
          throw new VisitRefusal(409, {
            error: `This visit already has invoice ${invoiced.invoiceNumber}, so it cannot go back to the doctor for an estimate.`,
            code: 'VISIT_ALREADY_INVOICED',
            invoiceNumber: invoiced.invoiceNumber,
          })
        }
        // Route to the doctor. A checked-in visit is immediately actionable.
        const estimateStatus =
          appt.status === 'checked_in' || appt.status === 'in_chair' ? 'awaiting_estimate' : null
        await tx
          .update(appointments)
          .set({ requiresEstimate: true, estimateStatus, updatedAt: new Date() })
          .where(eq(appointments.id, id))
      })
      return c.json({ success: true, data: { requiresEstimate } })
    }

    const appt = await db.query.appointments.findFirst({ where: eq(appointments.id, id) })
    if (!appt) return c.json({ error: 'Appointment not found' }, 404)

    // Back to reception-direct. Discard any un-issued draft estimate first.
    const drafts = await db
      .select({ id: invoices.id })
      .from(invoices)
      .where(and(eq(invoices.appointmentId, id), eq(invoices.status, 'draft')))
    for (const d of drafts) await db.delete(invoices).where(eq(invoices.id, d.id))
    await db
      .update(appointments)
      .set({ requiresEstimate: false, estimateStatus: null, updatedAt: new Date() })
      .where(eq(appointments.id, id))
    return c.json({ success: true, data: { requiresEstimate } })
  } catch (error) {
    if (error instanceof VisitRefusal) return c.json(error.body, error.status)
    logError(error, { context: 'Worklist route flip' })
    return c.json({ error: 'Failed to change routing' }, 500)
  }
})

// ── P4: POST /api/worklist/:id/cancel — reception cancels the estimate draft ───
// Deletes the un-issued draft and returns the visit to `awaiting_estimate`.
worklistApp.post('/:id/cancel', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.UPDATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const parsedId = z.string().uuid().safeParse(c.req.param('id'))
  if (!parsedId.success) return c.json({ error: 'Not found' }, 404)
  const id = parsedId.data

  try {
    let drafts = await db
      .select({ id: invoices.id, createdBy: invoices.createdBy })
      .from(invoices)
      .where(and(eq(invoices.appointmentId, id), eq(invoices.status, 'draft')))

    if (drafts.length === 0) {
      // Standalone estimates are keyed by their invoice id (see loadVisits). Only a
      // standalone one-time draft qualifies: this used to match ANY draft invoice
      // with that id, so a doctor (appointments:update) could delete a draft plan
      // instalment, or another doctor's estimate, by id.
      drafts = await db
        .select({ id: invoices.id, createdBy: invoices.createdBy })
        .from(invoices)
        .where(
          and(
            eq(invoices.id, id),
            isNull(invoices.appointmentId),
            eq(invoices.type, 'one_time'),
            eq(invoices.status, 'draft')
          )
        )
    }

    // Reception (who confirm billing) may cancel any estimate; anyone else only their own.
    if (
      drafts.some((d) => d.createdBy !== user.id) &&
      !(await checkPermission(c, user.id, MODULES.PAYMENTS as string, ACTIONS.UPDATE as string))
    ) {
      return c.json({ error: 'You can only cancel estimates you created' }, 403)
    }

    for (const d of drafts) {
      await db.delete(invoices).where(eq(invoices.id, d.id))
    }

    await db
      .update(appointments)
      .set({ estimateStatus: 'awaiting_estimate', updatedAt: new Date() })
      .where(eq(appointments.id, id))

    return c.json({ success: true, data: { cancelled: drafts.length } })
  } catch (error) {
    logError(error, { context: 'Worklist estimate cancel' })
    return c.json({ error: 'Failed to cancel estimate' }, 500)
  }
})
