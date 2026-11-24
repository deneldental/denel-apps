/**
 * Task 8.20-B2b — an ARCHIVED patient leaves the clinic-wide lists, the by-id reads, the lab bench, the consent
 * forms, the kiosk-adjacent lookups and the patient analytics (real Postgres).
 *
 * The owner decided it on 2026-11-23: an archived patient is visible only to an Administrator. B1 built the rule
 * and the guard for a patient id in a PATH or a QUERY; B2a did the daily-work screens (Overview, calendar,
 * day lists, bell, notes); this proves the rest with real rows, in two tiers (the controller's ruling):
 *
 *  - NON-ADMINISTRATORS only (the Administrator keeps seeing the rows): the clinic-wide lists of cases,
 *    prescriptions, treatment plans and estimates, X-rays, lab cases, signed consent forms and "Consent due", recall
 *    plans, scheduled reminders, insurance entries and claims, web bookings, document instances, the
 *    orthodontic consent list and the refund list, and the reads of a row by its OWN id (a case, a plan, an
 *    X-ray, a lab case, a signed form, a document, a medical record): the route's own 404.
 *  - EVERYONE, the Administrator too: the patient analytics (every count and the inactive list).
 *
 * Two EXCEPTIONS that keep a row on purpose (the controller's rulings):
 *  - `GET /api/labs/cases/expense-ready`, the daily report's "Lab bills to pay", keeps every bill (the lab must
 *    still be paid, or account 2150 stays standing): for a non-administrator the archived patient's bill comes
 *    with `patient: null`, for the Administrator with the patient.
 *  - the MONEY reads (the payments table, an invoice, the invoice, outstanding and plan lists) keep the
 *    patient's name (the till and the ledger must reconcile) but send a non-administrator an archived patient
 *    as `{ id, name, patientId }` only (review M-2 of B1): no phone, no date of birth, no guardian, no flags.
 *
 * The bills list hands every `labs:read` holder an archived patient's lab case id, so the seven lab doors that
 * name a case (or a photo of one) by its id are proved here too (Task 8.21-E): the receptionist is answered the
 * route's 404 and nothing is texted or changed, the Administrator keeps every door, and paying the lab
 * (`clear-expense`) stays open to every bill.
 *
 * Every test builds its world in a `withRollback` sandbox that the routes' `getDb` also sees, so nothing is
 * committed and nothing is left behind: an ACTIVE and an ARCHIVED patient, each with the same rows, so each
 * answer can be read as a difference. Only SMS and Google Calendar are stubbed (a test here never sends a text).
 *
 *   cd backend && node ../.superpowers/sdd/production-walkthrough-plan/db-serial.cjs -- node scripts/dev-local.mjs vitest run tests/integration/archived-patient-lists.test.ts
 */
import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'

// The routes call `getDb(...)` themselves. While a test is inside its sandbox, hand them the sandbox's
// transaction, so they see the rows the test inserted and everything is rolled back at the end.
const sandbox = vi.hoisted(() => ({ db: null as unknown }))
const auth = vi.hoisted(() => ({ userId: 'u', roleId: 'receptionist' as string }))
vi.mock('../../src/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/db')>()
  return { ...actual, getDb: (url: string) => (sandbox.db as DB | null) ?? actual.getDb(url) }
})
vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://localhost:5433/framada',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
  isSelfHealEnabled: () => false,
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/lib/rbac')
// patient-cases authenticates with the session middleware, not `lib/rbac`.
vi.mock('../../src/rbac/middleware/verifySession', () => ({
  verifySession:
    () => async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
      c.set('user', {
        id: auth.userId,
        email: `${auth.roleId}@deneldental.com`,
        name: auth.roleId,
        role: null,
        roleId: auth.roleId,
      })
      await next()
    },
}))
vi.mock('../../src/rbac/middleware/checkPermission', () => ({
  checkPermission: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../src/lib/audit', () => ({
  createAuditLog: vi.fn(),
  recordDiffAudit: vi.fn(),
  computeChangedFields: vi.fn(() => ({})),
  redactForAudit: vi.fn((row: unknown) => row),
  auditMiddleware: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../src/lib/analytics-audit', () => ({ logAnalyticsAccess: vi.fn() }))
vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
  getHubtelCredentials: vi.fn(async () => null),
}))
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn(async () => null),
  syncAppointmentCreated: vi.fn(async () => null),
  syncAppointmentDeleted: vi.fn(async () => null),
  syncAppointmentUpdated: vi.fn(async () => null),
}))
vi.mock('../../src/lib/doctor-identity', () => ({
  resolveDoctorIdForUser: vi.fn(async () => null),
}))
// A share link's address is built from PORTAL_URL, which a test environment does not set.
vi.mock('../../src/lib/public-urls', () => ({
  portalLink: (path: string) => `https://portal.test${path}`,
  patientAppUrl: () => 'https://patient.test',
  portalUrl: () => 'https://portal.test',
}))

import {
  appointments,
  caseStages,
  consentFormTemplates,
  documentInstances,
  insuranceClaims,
  insuranceCompanies,
  insuranceReconciliation,
  invoices,
  labCasePhotos,
  labCaseStatusHistory,
  labCases,
  medicalRecords,
  orthoConsentForms,
  patientSessions,
  patients,
  patientTagLinks,
  patientTags,
  patientWallets,
  paymentPlans,
  payments,
  recarePlans,
  reminderTemplates,
  scheduledReminders,
  signedConsentForms,
  treatmentPlans,
  websiteBookings,
  xrayRecords,
  xrayShareLinks,
} from '../../src/db/schema'
import { insertCase } from '../../src/lib/patient-case-service'
import { getOrCreatePeriodFor } from '../../src/lib/period-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { sendSMS } from '../../src/lib/sms'
import type { HonoEnv } from '../../src/lib/types'
import { accessManagementApp } from '../../src/routes/access-management'
import { analyticsApp } from '../../src/routes/analytics'
import analyticsCrmApp from '../../src/routes/analytics-crm'
import analyticsDataIntegrityApp from '../../src/routes/analytics-data-integrity'
import { clinicLedgerApp } from '../../src/routes/clinic-ledger'
import { consentFormsApp } from '../../src/routes/consent-forms'
import { documentsApp } from '../../src/routes/documents'
import { insuranceApp } from '../../src/routes/insurance'
import { insuranceClaimsApp } from '../../src/routes/insurance-claims'
import { invoicesApp } from '../../src/routes/invoices'
import { labsApp } from '../../src/routes/labs'
import { medicalRecordsApp } from '../../src/routes/medical-records'
import { orthoConsentApp } from '../../src/routes/ortho-consent'
import { patientCasesApp } from '../../src/routes/patient-cases'
import { paymentPlansApp } from '../../src/routes/payment-plans'
import { paymentsApp } from '../../src/routes/payments'
import { recareApp } from '../../src/routes/recare'
import { scheduledRemindersApp } from '../../src/routes/scheduled-reminders'
import { syncPreviewApp } from '../../src/routes/sync-preview'
import { treatmentPlansApp } from '../../src/routes/treatment-plans'
import { websiteBookingsApp } from '../../src/routes/website-bookings'
import { xraysApp } from '../../src/routes/xrays'
import {
  accountIdByCode,
  anyUserId,
  makeAppointment,
  makeDoctor,
  makeDraftInvoice,
  makePatient,
} from './_fixtures'
import { caseRow, makeLabCase } from './_lab-ledger'
import { noDb, withRollback } from './_setup'

const app = new Hono<HonoEnv>()
  .route('/api/patient-cases', patientCasesApp)
  .route('/api/treatment-plans', treatmentPlansApp)
  .route('/api/xrays', xraysApp)
  .route('/api/labs', labsApp)
  .route('/api/consent-forms', consentFormsApp)
  .route('/api/recare', recareApp)
  .route('/api/scheduled-reminders', scheduledRemindersApp)
  .route('/api/insurance', insuranceApp)
  .route('/api/insurance', insuranceClaimsApp)
  .route('/api/website-bookings', websiteBookingsApp)
  .route('/api/documents', documentsApp)
  .route('/api/ortho-consent', orthoConsentApp)
  .route('/api/medical-records', medicalRecordsApp)
  .route('/api/payments', paymentsApp)
  .route('/api/invoices', invoicesApp)
  .route('/api/payment-plans', paymentPlansApp)
  .route('/api/clinic-ledger', clinicLedgerApp)
  .route('/api/analytics', analyticsApp)
  .route('/api/analytics', analyticsCrmApp)
  .route('/api/analytics', analyticsDataIntegrityApp)
  .route('/api/sync-preview', syncPreviewApp)
  .route('/api/access-management', accessManagementApp)

/** Run `fn` in a sandbox that the routes' `getDb` also sees. */
async function inSandbox<T>(fn: (tx: DB) => Promise<T>): Promise<T> {
  return withRollback(async (tx) => {
    sandbox.db = tx
    try {
      return await fn(tx)
    } finally {
      sandbox.db = null
    }
  })
}

type Json = Record<string, unknown>
type Role = 'admin' | 'receptionist'

function signInAs(userId: string, role: Role) {
  auth.userId = userId
  auth.roleId = role
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: userId,
    email: `${role}@deneldental.com`,
    name: role,
    role: role,
    roleId: role,
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true as never)
}

async function request(
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: unknown
) {
  const res = await app.request(path, {
    method,
    headers: { Origin: 'http://localhost:5173', 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await res.text()
  return { status: res.status, json: (text ? JSON.parse(text) : null) as Json | null }
}
const get = (path: string) => request('GET', path)
const post = (path: string, body: unknown) => request('POST', path, {}, body)

/** The rows of an answer shaped `{ success, data: [...] }`. */
const dataOf = <T = Json>(res: { json: Json | null }) => (res.json?.data ?? []) as T[]
const idsOf = (rows: Array<{ id?: unknown }>) => rows.map((r) => r.id)

// ── The world ────────────────────────────────────────────────────────────────

interface Side {
  patientId: string
  patientName: string
  caseId: string
  stageId: string
  planId: string
  estimateId: string
  xrayId: string
  labCaseId: string
  signedFormId: string
  recareId: string
  reminderId: string
  reconciliationId: string
  claimId: string
  bookingId: string
  documentId: string
  recordId: string
  invoiceId: string
  paymentId: string
  paymentPlanId: string
}

interface World {
  adminId: string
  doctorId: string
  /** Two required templates: one both patients signed, one nobody signed ("Consent due"). */
  signedTemplateId: string
  unsignedTemplateName: string
  active: Side
  archived: Side
}

/** The orthodontic tag's id: the system one when the clinic has it, else one made inside the sandbox. */
async function orthoTagId(tx: DB): Promise<string> {
  const [existing] = await tx
    .select({ id: patientTags.id })
    .from(patientTags)
    .where(eq(patientTags.systemKey, 'ortho'))
  if (existing) return existing.id
  const [made] = await tx
    .insert(patientTags)
    .values({ name: `IT Ortho ${randomUUID().slice(0, 6)}`, systemKey: 'ortho' })
    .returning({ id: patientTags.id })
  return made.id
}

async function buildWorld(tx: DB): Promise<World> {
  const adminId = await anyUserId(tx)
  const doctorId = await makeDoctor(tx)
  const revenueAccountId = await accountIdByCode(tx, '4100')
  const ortho = await orthoTagId(tx)
  const stamp = randomUUID().slice(0, 6)

  const [signedTemplate] = await tx
    .insert(consentFormTemplates)
    .values({ name: `IT signed template ${stamp}`, content: 'IT consent', requiresSignature: true })
    .returning({ id: consentFormTemplates.id })
  const unsignedTemplateName = `IT unsigned template ${stamp}`
  await tx
    .insert(consentFormTemplates)
    .values({ name: unsignedTemplateName, content: 'IT consent', requiresSignature: true })
  const [company] = await tx
    .insert(insuranceCompanies)
    .values({ name: `IT Insurer ${stamp}` })
    .returning({ id: insuranceCompanies.id })

  const side = async (label: 'active' | 'archived'): Promise<Side> => {
    const patientName = `IT Archived lists ${label} ${stamp}`
    const patientId = await makePatient(tx, patientName)
    await tx
      .update(patients)
      .set({
        phone: '0240000199',
        address: '12 Palm Street, Accra',
        guardianName: 'Efua Sackey',
        guardianPhone: '0240000198',
        isChild: true,
        pwaAccessEnabled: true,
        ...(label === 'archived'
          ? { archived: true, archivedAt: new Date(), archivedBy: adminId }
          : {}),
      })
      .where(eq(patients.id, patientId))
    await tx.insert(patientTagLinks).values({ patientId, tagId: ortho })

    const kase = await insertCase(tx, { patientId, status: 'open', createdById: adminId })
    const [stage] = await tx
      .insert(caseStages)
      .values({
        caseId: kase.id,
        stageType: 'prescription',
        data: { medications: [{ medication: `IT drug ${label}`, quantity: 1 }] },
        createdById: adminId,
      })
      .returning({ id: caseStages.id })
    const [plan] = await tx
      .insert(treatmentPlans)
      .values({ patientId, title: `IT plan ${label} ${stamp}`, createdById: adminId })
      .returning({ id: treatmentPlans.id })
    const { invoiceId: estimateId } = await makeDraftInvoice(tx, {
      patientId,
      userId: adminId,
      amount: 5_000,
      revenueAccountId,
    })
    const [xray] = await tx
      .insert(xrayRecords)
      .values({
        patientId,
        origin: 'internal',
        imageUrl: 'https://example.test/x.png',
        uploadedById: adminId,
      })
      .returning({ id: xrayRecords.id })
    const labCase = await makeLabCase(tx, { patientId })
    const [signed] = await tx
      .insert(signedConsentForms)
      .values({
        templateId: signedTemplate.id,
        patientId,
        signatureData: 'data:image/png;base64,AAAA',
        signedByName: label,
        contentSnapshot: 'IT consent',
      })
      .returning({ id: signedConsentForms.id })
    await tx.insert(orthoConsentForms).values({ patientId, status: 'signed' })
    const [recare] = await tx
      .insert(recarePlans)
      .values({
        patientId,
        scopeType: 'patient',
        durationValue: 6,
        durationUnit: 'months',
        recurrence: 'one_time',
        nextAlertDate: new Date(Date.now() + 86_400_000),
        createdById: adminId,
      })
      .returning({ id: recarePlans.id })
    const [reminder] = await tx
      .insert(scheduledReminders)
      .values({
        name: `IT reminder ${label}`,
        type: 'custom',
        triggerType: 'on_date',
        messageTemplate: 'IT text',
        patientId,
        createdById: adminId,
      })
      .returning({ id: scheduledReminders.id })
    const [reconciliation] = await tx
      .insert(insuranceReconciliation)
      .values({
        companyId: company.id,
        patientId,
        cardNumber: `IT-${label}`,
        treatmentSourceType: 'invoice',
        treatmentSourceId: randomUUID(),
        chargedAmount: 1_000,
        recordedById: adminId,
      })
      .returning({ id: insuranceReconciliation.id })
    const [claim] = await tx
      .insert(insuranceClaims)
      .values({ companyId: company.id, patientId, chargedAmount: 1_000, createdById: adminId })
      .returning({ id: insuranceClaims.id })
    const [booking] = await tx
      .insert(websiteBookings)
      .values({ name: patientName, phone: '0240000199', patientId, status: 'new' })
      .returning({ id: websiteBookings.id })
    const [document] = await tx
      .insert(documentInstances)
      .values({
        title: `IT document ${label}`,
        subjectType: 'patient',
        subjectId: patientId,
        mode: 'uploaded',
        status: 'completed',
      })
      .returning({ id: documentInstances.id })
    const [record] = await tx
      .insert(medicalRecords)
      .values({ patientId, doctorId, createdById: adminId, notes: `IT ${label}` })
      .returning({ id: medicalRecords.id })
    // A visit to come (for "Consent due"), and a visit done long ago (the inactive list orders by it, oldest
    // first, so both patients sit at the top of it whatever else the clinic holds).
    await makeAppointment(tx, {
      patientId,
      doctorId,
      status: 'scheduled',
      date: new Date(Date.now() + 3 * 86_400_000),
    })
    await makeAppointment(tx, {
      patientId,
      doctorId,
      status: 'completed',
      date: new Date('2000-01-01T10:00:00Z'),
    })
    await tx.insert(patientWallets).values({ patientId, creditBalance: 12_345 })
    await tx
      .insert(patientSessions)
      .values({ patientId, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 86_400_000) })
    // Money rows: an issued invoice that is still owed (the outstanding list), a posted payment and a plan.
    const { invoiceId } = await makeDraftInvoice(tx, {
      patientId,
      userId: adminId,
      amount: 7_000,
      revenueAccountId,
    })
    await tx
      .update(invoices)
      .set({ amount: 7_000, status: 'issued' })
      .where(eq(invoices.id, invoiceId))
    const [payment] = await tx
      .insert(payments)
      // The amount is all unallocated (credit): the table holds allocated + unallocated = amount.
      .values({
        patientId,
        amount: 3_000,
        method: 'cash',
        status: 'posted',
        unallocatedAmount: 3_000,
      })
      .returning({ id: payments.id })
    const [paymentPlan] = await tx
      .insert(paymentPlans)
      .values({
        patientId,
        originalAmount: 100_000,
        totalAmount: 100_000,
        startDate: new Date(Date.now() - 40 * 86_400_000),
        status: 'outstanding',
        type: 'flexible',
      })
      .returning({ id: paymentPlans.id })

    return {
      patientId,
      patientName,
      caseId: kase.id,
      stageId: stage.id,
      planId: plan.id,
      estimateId,
      xrayId: xray.id,
      labCaseId: labCase.id,
      signedFormId: signed.id,
      recareId: recare.id,
      reminderId: reminder.id,
      reconciliationId: reconciliation.id,
      claimId: claim.id,
      bookingId: booking.id,
      documentId: document.id,
      recordId: record.id,
      invoiceId,
      paymentId: payment.id,
      paymentPlanId: paymentPlan.id,
    }
  }

  const active = await side('active')
  const archived = await side('archived')
  return {
    adminId,
    doctorId,
    signedTemplateId: signedTemplate.id,
    unsignedTemplateName,
    active,
    archived,
  }
}

const inWorld = <T>(fn: (world: World, tx: DB) => Promise<T>) =>
  inSandbox(async (tx) => fn(await buildWorld(tx), tx))

beforeEach(() => vi.clearAllMocks())
afterEach(() => {
  sandbox.db = null
})

describe.skipIf(noDb)(
  'an archived patient leaves the clinic-wide lists and by-id reads [Task 8.20-B2b]',
  () => {
    /**
     * One list, asked as the receptionist and as the Administrator: the receptionist's holds the active patient's
     * row and not the archived patient's, the Administrator's holds both.
     */
    async function listsFor(
      world: World,
      tx: DB,
      path: string,
      pick: (row: Json) => unknown,
      wanted: { active: unknown; archived: unknown }
    ) {
      signInAs(await anyUserId(tx), 'receptionist')
      const receptionist = await get(path)
      expect(receptionist.status, `receptionist ${path}`).toBe(200)
      const seenByReceptionist = dataOf(receptionist).map(pick)
      expect(seenByReceptionist, `receptionist ${path}: the active patient's row`).toContain(
        wanted.active
      )
      expect(
        seenByReceptionist,
        `receptionist ${path}: never the archived patient's`
      ).not.toContain(wanted.archived)

      signInAs(await anyUserId(tx), 'admin')
      const admin = await get(path)
      expect(admin.status, `admin ${path}`).toBe(200)
      const seenByAdmin = dataOf(admin).map(pick)
      expect(seenByAdmin, `admin ${path}: the active patient's row`).toContain(wanted.active)
      expect(seenByAdmin, `admin ${path}: and the archived patient's`).toContain(wanted.archived)
      expect(world.adminId).toBeTruthy()
    }

    /** A row read by its own id: 200 for the active patient's, the route's 404 for the archived patient's, 200 for the Administrator. */
    async function byIdFor(
      tx: DB,
      path: (id: string) => string,
      ids: { active: string; archived: string }
    ) {
      signInAs(await anyUserId(tx), 'receptionist')
      const active = await get(path(ids.active))
      expect(active.status, `receptionist ${path(ids.active)}`).toBe(200)
      const hidden = await get(path(ids.archived))
      expect(hidden.status, `receptionist ${path(ids.archived)}`).toBe(404)
      // The route's own answer for a row that does not exist: nothing says "archived".
      expect(JSON.stringify(hidden.json)).not.toMatch(/archiv/i)

      signInAs(await anyUserId(tx), 'admin')
      const admin = await get(path(ids.archived))
      expect(admin.status, `admin ${path(ids.archived)}`).toBe(200)
    }

    // ── Cases, plans, X-rays, records ───────────────────────────────────────────

    it('the clinic-wide list of cases, and the prescriptions, hold the active patient’s only; a case by its id is the route’s 404', async () => {
      await inWorld(async (world, tx) => {
        await listsFor(world, tx, '/api/patient-cases?limit=100', (r) => r.id, {
          active: world.active.caseId,
          archived: world.archived.caseId,
        })
        await listsFor(
          world,
          tx,
          '/api/patient-cases/prescription-stages/all?limit=100',
          (r) => r.id,
          {
            active: world.active.stageId,
            archived: world.archived.stageId,
          }
        )
        await byIdFor(tx, (id) => `/api/patient-cases/${id}`, {
          active: world.active.caseId,
          archived: world.archived.caseId,
        })
      })
    })

    it('the clinic-wide list of treatment plans AND estimates, and a plan by its id', async () => {
      await inWorld(async (world, tx) => {
        await listsFor(world, tx, '/api/treatment-plans', (r) => r.id, {
          active: world.active.planId,
          archived: world.archived.planId,
        })
        // The estimates are draft one-time invoices listed with the plans.
        await listsFor(world, tx, '/api/treatment-plans', (r) => r.id, {
          active: world.active.estimateId,
          archived: world.archived.estimateId,
        })
        await byIdFor(tx, (id) => `/api/treatment-plans/${id}`, {
          active: world.active.planId,
          archived: world.archived.planId,
        })
      })
    })

    it('the clinic-wide list of X-rays, and an X-ray by its id', async () => {
      await inWorld(async (world, tx) => {
        await listsFor(world, tx, '/api/xrays?limit=200', (r) => r.id, {
          active: world.active.xrayId,
          archived: world.archived.xrayId,
        })
        await byIdFor(tx, (id) => `/api/xrays/${id}`, {
          active: world.active.xrayId,
          archived: world.archived.xrayId,
        })
      })
    })

    it('a medical record by its id', async () => {
      await inWorld(async (world, tx) => {
        await byIdFor(tx, (id) => `/api/medical-records/${id}`, {
          active: world.active.recordId,
          archived: world.archived.recordId,
        })
      })
    })

    it('the sync preview’s medical-record list and a preview by its record id hold the active patient’s only [Fix round 1, I-2]', async () => {
      await inWorld(async (world, tx) => {
        await listsFor(world, tx, '/api/sync-preview/medical-records', (r) => r.id, {
          active: world.active.recordId,
          archived: world.archived.recordId,
        })
        await byIdFor(tx, (id) => `/api/sync-preview/${id}`, {
          active: world.active.recordId,
          archived: world.archived.recordId,
        })
        // The list names the patient: the receptionist's rows never carry the archived patient's name.
        signInAs(await anyUserId(tx), 'receptionist')
        const list = await get('/api/sync-preview/medical-records')
        expect(JSON.stringify(list.json)).not.toContain(world.archived.patientName)
        expect(JSON.stringify(list.json)).toContain(world.active.patientName)
        // The Patient item of a preview is the active patient's, and the Administrator's names the archived one.
        const item = await get(`/api/sync-preview/${world.active.recordId}?patients=true`)
        expect(JSON.stringify(item.json)).toContain(world.active.patientName)
        signInAs(await anyUserId(tx), 'admin')
        const adminItem = await get(`/api/sync-preview/${world.archived.recordId}?patients=true`)
        expect(JSON.stringify(adminItem.json)).toContain(world.archived.patientName)
      })
    })

    it('the combined access table lists the active patient only for the receptionist, both for the Administrator [Fix round 1, I-3]', async () => {
      await inWorld(async (world, tx) => {
        const table = async (role: Role) => {
          signInAs(await anyUserId(tx), role)
          const res = await get('/api/access-management')
          expect(res.status, role).toBe(200)
          const data = res.json?.data as { staff: unknown[]; patients: Array<{ id: string }> }
          expect(Array.isArray(data.staff), `${role}: the staff half is still there`).toBe(true)
          return data.patients.map((p) => p.id)
        }

        const receptionist = await table('receptionist')
        expect(receptionist).toContain(world.active.patientId)
        expect(receptionist).not.toContain(world.archived.patientId)
        const admin = await table('admin')
        expect(admin).toEqual(
          expect.arrayContaining([world.active.patientId, world.archived.patientId])
        )
      })
    })

    // ── Fix round 1, I-1: a share link is made only from X-rays that were FOUND ─────

    it('POST /api/xrays/share: a mixed list is refused whole for the receptionist, and a link never holds an id that was not read', async () => {
      await inWorld(async (world, tx) => {
        const linksOf = (patientId: string) =>
          tx.select().from(xrayShareLinks).where(eq(xrayShareLinks.patientId, patientId))
        const share = (ids: string[]) =>
          post('/api/xrays/share', { xrayRecordIds: ids, recipientName: 'Dr Mensah' })

        // The receptionist sends a visible X-ray AND the archived patient's.
        signInAs(await anyUserId(tx), 'receptionist')
        const mixed = await share([world.active.xrayId, world.archived.xrayId])
        expect(mixed.status).toBe(404)
        expect(mixed.json).toEqual({ error: 'No X-ray records found' })
        expect(
          await linksOf(world.active.patientId),
          'no link was made for the visible X-ray'
        ).toEqual([])
        expect(await linksOf(world.archived.patientId), 'and none for the archived one').toEqual([])
        // The archived patient's X-ray alone is the same refusal.
        const alone = await share([world.archived.xrayId])
        expect(alone.status).toBe(404)
        expect(alone.json).toEqual({ error: 'No X-ray records found' })

        // Two X-rays of the ACTIVE patient are shared, and the link holds exactly those two.
        const [second] = await tx
          .insert(xrayRecords)
          .values({
            patientId: world.active.patientId,
            origin: 'internal',
            imageUrl: 'https://example.test/second.png',
            uploadedById: world.adminId,
          })
          .returning({ id: xrayRecords.id })
        const shared = await share([world.active.xrayId, second.id])
        expect(shared.status).toBe(200)
        const [link] = await linksOf(world.active.patientId)
        expect([...(link.xrayRecordIds as string[])].sort()).toEqual(
          [world.active.xrayId, second.id].sort()
        )
        // The outside recipient opens the link: the two X-rays, and nothing of the archived patient's.
        const { shareUrl, accessCode } = shared.json?.data as {
          shareUrl: string
          accessCode: string
        }
        const token = shareUrl.split('/').pop()
        const opened = await post(`/api/xrays/public/share/${token}/verify`, { code: accessCode })
        expect(opened.status).toBe(200)
        expect(idsOf(dataOf(opened)).sort()).toEqual([world.active.xrayId, second.id].sort())
        expect(JSON.stringify(opened.json)).not.toContain(world.archived.xrayId)

        // The Administrator's mixed list is two patients' X-rays: the route's own same-patient rule refuses it,
        // and nothing is stored (it is not a 200 that would hand both out).
        signInAs(await anyUserId(tx), 'admin')
        const adminMixed = await share([world.active.xrayId, world.archived.xrayId])
        expect(adminMixed.status).toBe(400)
        expect(adminMixed.json).toEqual({ error: 'All X-rays must belong to the same patient' })
        expect(await linksOf(world.archived.patientId)).toEqual([])
        // The Administrator may share the archived patient's own X-ray: the link holds that id alone.
        const adminAlone = await share([world.archived.xrayId])
        expect(adminAlone.status).toBe(200)
        const [adminLink] = await linksOf(world.archived.patientId)
        expect(adminLink.xrayRecordIds).toEqual([world.archived.xrayId])
      })
    })

    // ── Labs ────────────────────────────────────────────────────────────────────

    it('the lab case list and a lab case by its id hold the active patient’s only', async () => {
      await inWorld(async (world, tx) => {
        await listsFor(world, tx, '/api/labs/cases?limit=200', (r) => r.id, {
          active: world.active.labCaseId,
          archived: world.archived.labCaseId,
        })
        await byIdFor(tx, (id) => `/api/labs/cases/${id}`, {
          active: world.active.labCaseId,
          archived: world.archived.labCaseId,
        })
      })
    })

    it('"Lab bills to pay" keeps the archived patient’s bill: patient null for the receptionist, the patient for the Administrator', async () => {
      await inWorld(async (world, tx) => {
        const bills = async (role: Role) => {
          signInAs(await anyUserId(tx), role)
          const res = await get('/api/labs/cases/expense-ready')
          expect(res.status, role).toBe(200)
          const rows = dataOf<{ id: string; patientId: string | null; patient: Json | null }>(res)
          return new Map(rows.map((r) => [r.id, r]))
        }

        const receptionist = await bills('receptionist')
        // Both bills are on the list: the lab must be paid.
        expect([...receptionist.keys()]).toEqual(
          expect.arrayContaining([world.active.labCaseId, world.archived.labCaseId])
        )
        expect(receptionist.get(world.active.labCaseId)?.patient).toMatchObject({
          id: world.active.patientId,
          name: world.active.patientName,
        })
        expect(receptionist.get(world.archived.labCaseId)?.patient).toBeNull()
        // The row says nothing about who it was: no name, no phone, no flag, and (Fix round 1, M-5) no id.
        const archivedRow = JSON.stringify(receptionist.get(world.archived.labCaseId))
        expect(archivedRow).not.toContain(world.archived.patientName)
        expect(archivedRow).not.toContain('0240000199')
        expect(archivedRow).not.toContain(world.archived.patientId)
        expect(receptionist.get(world.archived.labCaseId)?.patientId).toBeNull()
        expect(receptionist.get(world.active.labCaseId)?.patientId).toBe(world.active.patientId)
        // And the answer never carries the flag it decided with.
        expect(receptionist.get(world.active.labCaseId)?.patient).not.toHaveProperty('archived')

        const admin = await bills('admin')
        expect(admin.get(world.archived.labCaseId)?.patient).toMatchObject({
          id: world.archived.patientId,
          name: world.archived.patientName,
        })
        expect(admin.get(world.archived.labCaseId)?.patientId).toBe(world.archived.patientId)
        expect(admin.get(world.archived.labCaseId)?.patient).not.toHaveProperty('archived')
      })
    })

    // ── The lab doors that name a case by its id (Task 8.21-E) ──────────────────

    // "Lab bills to pay" lists the archived patient's bill (the lab must be paid), so every labs:read holder holds
    // that case's id: until Task 8.21-E the seven doors below answered for it. The child's guardian is the number
    // the text goes to (`contactPhoneOf`).
    const GUARDIAN_PHONE = '0240000198'

    /**
     * What the seven doors need to have something to touch: a text the preview can compose (under a status of its
     * own, so the clinic's templates are not needed), and a progress row and a photo on the archived patient's case.
     */
    async function labDoorFixtures(world: World, tx: DB) {
      const stamp = randomUUID().slice(0, 8)
      const status = `it-door-${stamp}`
      await tx.insert(reminderTemplates).values({
        name: `IT lab text ${stamp}`,
        key: `lab_status:${status}`,
        messageTemplate:
          'Hi {recipientFirstName}, your {service}{forPatient} is ready. - {clinicName}',
        isActive: true,
      })
      await tx.insert(labCaseStatusHistory).values({
        labCaseId: world.archived.labCaseId,
        fromStatus: 'ordered',
        toStatus: 'sent',
        changedById: world.adminId,
        source: 'portal',
      })
      const [photo] = await tx
        .insert(labCasePhotos)
        .values({
          labCaseId: world.archived.labCaseId,
          photoUrl: 'https://example.test/impression.png',
          photoType: 'impression',
          uploadedById: world.adminId,
        })
        .returning({ id: labCasePhotos.id })
      return { status, photoId: photo.id }
    }

    const photosOf = async (tx: DB, caseId: string) =>
      (
        await tx
          .select({ id: labCasePhotos.id })
          .from(labCasePhotos)
          .where(eq(labCasePhotos.labCaseId, caseId))
      ).map((p) => p.id)
    const historyOf = async (tx: DB, caseId: string) =>
      (
        await tx
          .select({ id: labCaseStatusHistory.id })
          .from(labCaseStatusHistory)
          .where(eq(labCaseStatusHistory.labCaseId, caseId))
      ).length
    const caseExists = async (tx: DB, caseId: string) => {
      const rows = await tx
        .select({ id: labCases.id })
        .from(labCases)
        .where(eq(labCases.id, caseId))
      return rows.length > 0
    }
    const patch = (id: string, body: unknown) => request('PATCH', `/api/labs/cases/${id}`, {}, body)
    const del = (path: string) => request('DELETE', path)
    const photoBody = { photoUrl: 'https://example.test/new.png', photoType: 'impression' }

    it('the lab doors that name a case by its id answer the route’s 404 for the archived patient’s case: nothing is read, texted or changed', async () => {
      await inWorld(async (world, tx) => {
        const { status, photoId } = await labDoorFixtures(world, tx)
        const hidden = world.archived.labCaseId
        const before = await caseRow(tx, hidden)
        signInAs(await anyUserId(tx), 'receptionist')

        // The way to the id: the bills list names the case, so the receptionist holds it.
        const bills = await get('/api/labs/cases/expense-ready')
        expect(idsOf(dataOf(bills))).toContain(hidden)

        // The destructive door goes last: a door that is open must not take the case away from the next one.
        const answers = {
          'GET sms-preview': await get(`/api/labs/cases/${hidden}/sms-preview?status=${status}`),
          'POST notify-patient': await post(`/api/labs/cases/${hidden}/notify-patient`, { status }),
          'PATCH case': await patch(hidden, { status: 'delayed', notes: 'edited by reception' }),
          'GET status-history': await get(`/api/labs/cases/${hidden}/status-history`),
          'POST photos': await post(`/api/labs/cases/${hidden}/photos`, photoBody),
          'DELETE photo': await del(`/api/labs/photos/${photoId}`),
          'DELETE case': await del(`/api/labs/cases/${hidden}`),
        }
        // Every door at once, so a failure names each one that is still open.
        expect(
          Object.fromEntries(Object.entries(answers).map(([door, res]) => [door, res.status]))
        ).toEqual(Object.fromEntries(Object.keys(answers).map((door) => [door, 404])))
        for (const [door, res] of Object.entries(answers)) {
          // The answer of a case that does not exist: nothing of the patient, nothing says "archived".
          expect(res.json, door).toEqual({ error: 'Not found' })
        }
        const everything = JSON.stringify(Object.values(answers).map((res) => res.json))
        for (const secret of [
          '0240000199',
          GUARDIAN_PHONE,
          'Efua',
          world.archived.patientName,
          world.archived.patientId,
        ])
          expect(everything).not.toContain(secret)

        // No text went out; the case, its progress log and its photos are as they were, and the case is still there.
        expect(sendSMS).not.toHaveBeenCalled()
        expect(await caseRow(tx, hidden)).toEqual(before)
        expect(await historyOf(tx, hidden)).toBe(1)
        expect(await photosOf(tx, hidden)).toEqual([photoId])
      })
    })

    it('the same doors serve the receptionist for an active patient’s case', async () => {
      await inWorld(async (world, tx) => {
        const { status } = await labDoorFixtures(world, tx)
        const shown = world.active.labCaseId
        signInAs(await anyUserId(tx), 'receptionist')

        const preview = await get(`/api/labs/cases/${shown}/sms-preview?status=${status}`)
        expect(preview.status).toBe(200)
        expect(preview.json?.data).toMatchObject({
          hasTemplate: true,
          phone: GUARDIAN_PHONE,
          hasPhone: true,
        })
        const notify = await post(`/api/labs/cases/${shown}/notify-patient`, { status })
        expect(notify.status).toBe(200)
        expect(sendSMS).toHaveBeenCalledTimes(1)
        expect(vi.mocked(sendSMS).mock.calls[0][0]).toEqual([
          expect.objectContaining({ phone: GUARDIAN_PHONE, patientId: world.active.patientId }),
        ])
        const history = await get(`/api/labs/cases/${shown}/status-history`)
        expect(history.status).toBe(200)
        expect(history.json?.total).toBe(0)
        const patched = await patch(shown, { notes: 'edited by reception' })
        expect(patched.status).toBe(200)
        expect((await caseRow(tx, shown)).notes).toBe('edited by reception')
        const added = await post(`/api/labs/cases/${shown}/photos`, photoBody)
        expect(added.status).toBe(200)
        const addedId = (added.json?.data as { id: string }).id
        expect(await photosOf(tx, shown)).toEqual([addedId])
        expect((await del(`/api/labs/photos/${addedId}`)).status).toBe(200)
        expect(await photosOf(tx, shown)).toEqual([])
        expect((await del(`/api/labs/cases/${shown}`)).status).toBe(200)
        expect(await caseExists(tx, shown)).toBe(false)

        // A case with no patient at all (an external one, billed to the referring doctor) stays reachable: the rule
        // hides the case of an ARCHIVED patient, and a NULL patient id is nobody's.
        const external = await makeLabCase(tx, {
          domain: 'external',
          externalPatientName: 'IT walk-in',
        })
        expect((await patch(external.id, { notes: 'edited by reception' })).status).toBe(200)
        expect((await get(`/api/labs/cases/${external.id}/status-history`)).status).toBe(200)
        expect((await post(`/api/labs/cases/${external.id}/photos`, photoBody)).status).toBe(200)
        expect((await del(`/api/labs/cases/${external.id}`)).status).toBe(200)
      })
    })

    it('the Administrator keeps every one of those doors for the archived patient’s case', async () => {
      await inWorld(async (world, tx) => {
        const { status, photoId } = await labDoorFixtures(world, tx)
        const hidden = world.archived.labCaseId
        signInAs(await anyUserId(tx), 'admin')

        const preview = await get(`/api/labs/cases/${hidden}/sms-preview?status=${status}`)
        expect(preview.status).toBe(200)
        expect(preview.json?.data).toMatchObject({
          hasTemplate: true,
          phone: GUARDIAN_PHONE,
          hasPhone: true,
        })
        const notify = await post(`/api/labs/cases/${hidden}/notify-patient`, { status })
        expect(notify.status).toBe(200)
        expect(sendSMS).toHaveBeenCalledTimes(1)
        expect(vi.mocked(sendSMS).mock.calls[0][0]).toEqual([
          expect.objectContaining({ phone: GUARDIAN_PHONE, patientId: world.archived.patientId }),
        ])
        const history = await get(`/api/labs/cases/${hidden}/status-history`)
        expect(history.status).toBe(200)
        expect(dataOf<{ toStatus: string }>(history).map((row) => row.toStatus)).toEqual(['sent'])
        const patched = await patch(hidden, { notes: 'edited by the administrator' })
        expect(patched.status).toBe(200)
        expect((await caseRow(tx, hidden)).notes).toBe('edited by the administrator')
        const added = await post(`/api/labs/cases/${hidden}/photos`, photoBody)
        expect(added.status).toBe(200)
        const addedId = (added.json?.data as { id: string }).id
        expect(await photosOf(tx, hidden)).toEqual(expect.arrayContaining([photoId, addedId]))
        expect((await del(`/api/labs/photos/${photoId}`)).status).toBe(200)
        expect(await photosOf(tx, hidden)).toEqual([addedId])
        expect((await del(`/api/labs/cases/${hidden}`)).status).toBe(200)
        expect(await caseExists(tx, hidden)).toBe(false)
      })
    })

    it('paying the lab stays open: the receptionist pays the archived patient’s bill, and the answer carries no patient', async () => {
      await inWorld(async (world, tx) => {
        // Paying books the cost and the payment: they need an open accounting month.
        await getOrCreatePeriodFor(tx, new Date())
        const hidden = world.archived.labCaseId
        signInAs(await anyUserId(tx), 'receptionist')

        const res = await post(`/api/labs/cases/${hidden}/clear-expense`, { paymentMethod: 'cash' })

        expect(res.status).toBe(200)
        const data = res.json?.data as { caseId: string; expense: { id: string; category: string } }
        // The expense and the case id, and nothing more.
        expect(Object.keys(res.json?.data ?? {}).sort()).toEqual(['caseId', 'expense'])
        expect(data.caseId).toBe(hidden)
        expect(data.expense.category).toBe('lab_work')
        const answer = JSON.stringify(res.json)
        for (const secret of ['0240000199', GUARDIAN_PHONE, world.archived.patientName])
          expect(answer).not.toContain(secret)
        expect((await caseRow(tx, hidden)).externalExpenseId).toBe(data.expense.id)
      })
    })

    // `DELETE /photos/:id` is the one door whose condition is a JOIN (the photo is found through its case): its
    // NULL-patient branch, and the three answers it gives, are proved here on real SQL (Task 8.21-E, fix round 1).
    it('DELETE /photos/:id: the receptionist deletes a photo of an external case (no patient): the join keeps a NULL patient id', async () => {
      await inWorld(async (world, tx) => {
        await labDoorFixtures(world, tx)
        const external = await makeLabCase(tx, {
          domain: 'external',
          externalPatientName: 'IT walk-in',
        })
        const [externalPhoto] = await tx
          .insert(labCasePhotos)
          .values({
            labCaseId: external.id,
            photoUrl: 'https://example.test/external.png',
            photoType: 'impression',
            uploadedById: world.adminId,
          })
          .returning({ id: labCasePhotos.id })
        signInAs(await anyUserId(tx), 'receptionist')

        // A NULL patient id is nobody's: the case is visible, so the photo goes.
        const removed = await del(`/api/labs/photos/${externalPhoto.id}`)

        expect(removed.status).toBe(200)
        expect(removed.json).toEqual({ success: true })
        expect(await photosOf(tx, external.id)).toEqual([])
      })
    })

    it('DELETE /photos/:id: the photo of an archived patient’s case is the route’s 404 for the receptionist, and it is still there', async () => {
      await inWorld(async (world, tx) => {
        const { photoId } = await labDoorFixtures(world, tx)
        signInAs(await anyUserId(tx), 'receptionist')

        // The photo EXISTS, so it is told from a missing one (that is a 200, below): the 404, and nothing deleted.
        const hidden = await del(`/api/labs/photos/${photoId}`)

        expect(hidden.status).toBe(404)
        expect(hidden.json).toEqual({ error: 'Not found' })
        expect(await photosOf(tx, world.archived.labCaseId)).toEqual([photoId])
      })
    })

    it('DELETE /photos/:id for a photo that is not there at all keeps its old 200, for the receptionist and the Administrator alike', async () => {
      await inWorld(async (world, tx) => {
        await labDoorFixtures(world, tx)
        const external = await makeLabCase(tx, {
          domain: 'external',
          externalPatientName: 'IT walk-in',
        })
        const [photo] = await tx
          .insert(labCasePhotos)
          .values({
            labCaseId: external.id,
            photoUrl: 'https://example.test/stale.png',
            photoType: 'impression',
            uploadedById: world.adminId,
          })
          .returning({ id: labCasePhotos.id })

        for (const role of ['receptionist', 'admin'] as const) {
          signInAs(await anyUserId(tx), role)
          // An id nobody ever had.
          const never = await del(`/api/labs/photos/${randomUUID()}`)
          expect(never.status, `${role}: a photo that never existed`).toBe(200)
          expect(never.json, role).toEqual({ success: true })
        }
        // A stale list: the photo is deleted, and the same delete again (another tab, a double click) is still a 200.
        signInAs(await anyUserId(tx), 'receptionist')
        expect((await del(`/api/labs/photos/${photo.id}`)).status).toBe(200)
        expect(await photosOf(tx, external.id)).toEqual([])
        const again = await del(`/api/labs/photos/${photo.id}`)
        expect(again.status).toBe(200)
        expect(again.json).toEqual({ success: true })
      })
    })

    it('sms-preview for an external case (no patient) on real SQL: the receptionist is served, with no number to text', async () => {
      await inWorld(async (world, tx) => {
        const { status } = await labDoorFixtures(world, tx)
        const external = await makeLabCase(tx, {
          domain: 'external',
          externalPatientName: 'IT walk-in',
        })
        signInAs(await anyUserId(tx), 'receptionist')

        const preview = await get(`/api/labs/cases/${external.id}/sms-preview?status=${status}`)

        expect(preview.status).toBe(200)
        expect(preview.json?.data).toMatchObject({
          hasTemplate: true,
          phone: null,
          hasPhone: false,
        })
      })
    })

    // ── Consent forms, documents, the orthodontic list ──────────────────────────

    it('the signed consent forms and a signed form by its id', async () => {
      await inWorld(async (world, tx) => {
        await listsFor(world, tx, '/api/consent-forms/signed', (r) => r.id, {
          active: world.active.signedFormId,
          archived: world.archived.signedFormId,
        })
        await byIdFor(tx, (id) => `/api/consent-forms/signed/${id}`, {
          active: world.active.signedFormId,
          archived: world.archived.signedFormId,
        })
      })
    })

    it('"Consent due" lists the active patient only for the receptionist, both for the Administrator', async () => {
      await inWorld(async (world, tx) => {
        const due = async (role: Role) => {
          signInAs(await anyUserId(tx), role)
          const res = await get('/api/consent-forms/pending')
          expect(res.status, role).toBe(200)
          return dataOf<{ patientId: string; pending: Array<{ templateName: string }> }>(res)
        }

        const receptionist = await due('receptionist')
        const mine = receptionist.find((r) => r.patientId === world.active.patientId)
        expect(mine?.pending.map((p) => p.templateName)).toContain(world.unsignedTemplateName)
        expect(receptionist.map((r) => r.patientId)).not.toContain(world.archived.patientId)

        const admin = await due('admin')
        expect(admin.map((r) => r.patientId)).toEqual(
          expect.arrayContaining([world.active.patientId, world.archived.patientId])
        )
      })
    })

    it('the document instances and a document by its id', async () => {
      await inWorld(async (world, tx) => {
        await listsFor(world, tx, '/api/documents/instances', (r) => r.id, {
          active: world.active.documentId,
          archived: world.archived.documentId,
        })
        await byIdFor(tx, (id) => `/api/documents/instances/${id}`, {
          active: world.active.documentId,
          archived: world.archived.documentId,
        })
      })
    })

    it('the orthodontic consent list names the active patient only for the receptionist', async () => {
      await inWorld(async (world, tx) => {
        await listsFor(world, tx, '/api/ortho-consent', (r) => r.id, {
          active: world.active.patientId,
          archived: world.archived.patientId,
        })
      })
    })

    // ── Recall, reminders, insurance, web bookings ──────────────────────────────

    it('the recall plans and the scheduled reminders', async () => {
      await inWorld(async (world, tx) => {
        await listsFor(world, tx, '/api/recare', (r) => r.id, {
          active: world.active.recareId,
          archived: world.archived.recareId,
        })
        await listsFor(world, tx, '/api/scheduled-reminders', (r) => r.id, {
          active: world.active.reminderId,
          archived: world.archived.reminderId,
        })
      })
    })

    it('the insurance reconciliation entries and claims', async () => {
      await inWorld(async (world, tx) => {
        await listsFor(world, tx, '/api/insurance/reconciliation', (r) => r.id, {
          active: world.active.reconciliationId,
          archived: world.archived.reconciliationId,
        })
        await listsFor(world, tx, '/api/insurance/claims', (r) => r.id, {
          active: world.active.claimId,
          archived: world.archived.claimId,
        })
      })
    })

    it('the web bookings: a patient-app request of an archived patient is the Administrator’s, a visitor’s stays', async () => {
      await inWorld(async (world, tx) => {
        const visitor = await tx
          .insert(websiteBookings)
          .values({ name: 'IT visitor', phone: '0240000197', status: 'new' })
          .returning({ id: websiteBookings.id })
        await listsFor(world, tx, '/api/website-bookings', (r) => r.id, {
          active: world.active.bookingId,
          archived: world.archived.bookingId,
        })
        signInAs(await anyUserId(tx), 'receptionist')
        const list = dataOf(await get('/api/website-bookings'))
        expect(idsOf(list)).toContain(visitor[0].id)
      })
    })

    it('the refund list names the active patient’s credit only for the receptionist', async () => {
      await inWorld(async (world, tx) => {
        await listsFor(world, tx, '/api/payments/patients-with-credit', (r) => r.patientId, {
          active: world.active.patientId,
          archived: world.archived.patientId,
        })
      })
    })

    // ── The money reads: the name stays, the rest of an archived patient goes ───

    it('the payments table, an invoice by its id, and the invoice, outstanding and plan lists send an archived patient as its name and code only', async () => {
      await inWorld(async (world, tx) => {
        const shown = (patient: Json | null) => ({
          id: patient?.id,
          name: patient?.name,
          patientId: patient?.patientId,
        })
        /** The nested patient of the row `rowId` in a list. */
        const nestedIn = (res: { json: Json | null }, rowId: unknown, key = 'id') => {
          const row = dataOf<Json>(res).find((r) => r[key] === rowId)
          expect(row, `row ${String(rowId)} is listed`).toBeDefined()
          return (row as Json).patient as Json
        }

        signInAs(await anyUserId(tx), 'receptionist')
        const payments_ = await get('/api/payments?limit=200')
        const invoice = await get(`/api/invoices/${world.archived.invoiceId}`)
        const invoiceList = await get('/api/invoices?limit=200')
        const outstanding = await get('/api/clinic-ledger/outstanding?limit=200')
        const plans = await get('/api/payment-plans')
        const overdueTab = await get('/api/payment-plans/outstanding')

        // The printed code the screens show (a patient made by a fixture may have none: null stays null).
        const [{ code }] = await tx
          .select({ code: patients.patientId })
          .from(patients)
          .where(eq(patients.id, world.archived.patientId))
        const archivedPatients = [
          nestedIn(payments_, world.archived.paymentId),
          (invoice.json?.data as Json).patient as Json,
          nestedIn(invoiceList, world.archived.invoiceId),
          nestedIn(outstanding, world.archived.invoiceId),
          nestedIn(plans, world.archived.paymentPlanId),
          nestedIn(overdueTab, world.archived.paymentPlanId),
        ]
        for (const patient of archivedPatients) {
          // The name is still there (the money rows reconcile) and nothing else is.
          expect(patient).toEqual({
            id: world.archived.patientId,
            name: world.archived.patientName,
            patientId: code,
          })
          expect(Object.keys(patient).sort()).toEqual(['id', 'name', 'patientId'])
          // (Not "archiv": the fixture's NAME says archived. The flags are asserted as missing keys above.)
          expect(JSON.stringify(patient)).not.toMatch(/0240000199|0240000198|Palm Street|Efua/)
        }
        // The ACTIVE patient on the same lists is as it always was.
        const active = nestedIn(payments_, world.active.paymentId)
        expect(active).toMatchObject({
          id: world.active.patientId,
          phone: '0240000199',
          address: '12 Palm Street, Accra',
          archived: false,
        })
        expect(shown(active).name).toBe(world.active.patientName)

        // The Administrator reads the archived patient on every one of them.
        signInAs(await anyUserId(tx), 'admin')
        const adminPayments = await get('/api/payments?limit=200')
        expect(nestedIn(adminPayments, world.archived.paymentId)).toMatchObject({
          id: world.archived.patientId,
          phone: '0240000199',
          archived: true,
        })
        const adminInvoice = await get(`/api/invoices/${world.archived.invoiceId}`)
        expect((adminInvoice.json?.data as Json).patient).toMatchObject({
          phone: '0240000199',
          archived: true,
        })
        const adminPlans = await get('/api/payment-plans')
        expect(nestedIn(adminPlans, world.archived.paymentPlanId)).toMatchObject({
          id: world.archived.patientId,
          phone: '0240000199',
          archived: true,
        })
      })
    })

    // ── The patient analytics: active patients only, for everyone ───────────────

    it('the patient analytics count the active patient only, and list it (not the archived one) as inactive, for the receptionist AND the Administrator', async () => {
      await inSandbox(async (tx) => {
        const tiles = async (role: Role) => {
          signInAs(await anyUserId(tx), role)
          const res = await get('/api/analytics/patient')
          expect(res.status, role).toBe(200)
          return res.json?.data as {
            tiles: Record<string, number>
            ltv: { payerCount: number }
            inactiveList: Array<{ id: string }>
          }
        }
        const before = { receptionist: await tiles('receptionist'), admin: await tiles('admin') }

        const world = await buildWorld(tx)
        const after = { receptionist: await tiles('receptionist'), admin: await tiles('admin') }

        for (const role of ['receptionist', 'admin'] as const) {
          const delta = (key: string) => after[role].tiles[key] - before[role].tiles[key]
          // One active patient and one archived: every count rose by ONE.
          expect(delta('totalPatients'), `${role}: total patients`).toBe(1)
          expect(delta('newThisMonth'), `${role}: new patients`).toBe(1)
          expect(delta('inactive12mo'), `${role}: inactive patients`).toBe(1)
          expect(delta('pwaEnabled'), `${role}: patients with the app`).toBe(1)
          expect(delta('childCount'), `${role}: children`).toBe(1)
          expect(delta('orthoCount'), `${role}: orthodontic patients`).toBe(1)
          expect(
            after[role].ltv.payerCount - before[role].ltv.payerCount,
            `${role}: patients who paid`
          ).toBe(1)
          // Both patients were last seen in the year 2000, so both would head the list: only the active one does.
          const listed = after[role].inactiveList.map((p) => p.id)
          expect(listed, `${role}: the active patient is inactive`).toContain(
            world.active.patientId
          )
          expect(listed, `${role}: the archived patient is not listed`).not.toContain(
            world.archived.patientId
          )
        }
      })
    })

    // ── The patient-population figures (Fix round 1): active patients only, for everyone ──────────────

    it('the Executive Overview’s completeness, the CRM patient-app funnel and the data-integrity scorecard count the active patient only, for the receptionist AND the Administrator', async () => {
      await inSandbox(async (tx) => {
        interface Figures {
          completenessTotal: number
          funnel: Record<string, number>
          scorecardTotal: number
          lateArrivals: number
        }
        const figures = async (role: Role): Promise<Figures> => {
          signInAs(await anyUserId(tx), role)
          const overview = await get('/api/analytics/executive-overview')
          const crm = await get('/api/analytics/crm')
          const integrity = await get('/api/analytics/data-integrity')
          expect(overview.status, `${role}: overview`).toBe(200)
          expect(crm.status, `${role}: CRM`).toBe(200)
          expect(integrity.status, `${role}: data integrity`).toBe(200)
          const overviewData = overview.json?.data as {
            tiles: { patientCompletenessPct: { total: number } }
          }
          const funnel = (crm.json?.data as { pwaFunnel: Array<{ stage: string; count: number }> })
            .pwaFunnel
          const integrityData = integrity.json?.data as {
            completeness: { patients: { total: number } }
            lateArrivals: Array<{ count: number }>
          }
          return {
            completenessTotal: overviewData.tiles.patientCompletenessPct.total,
            funnel: Object.fromEntries(funnel.map((stage) => [stage.stage, stage.count])),
            scorecardTotal: integrityData.completeness.patients.total,
            lateArrivals: integrityData.lateArrivals.reduce((n, row) => n + row.count, 0),
          }
        }
        const before = {
          receptionist: await figures('receptionist'),
          admin: await figures('admin'),
        }

        const world = await buildWorld(tx)
        // Both patients arrived late (created twenty days ago, last updated now), so both would be late-arriving
        // rows; both have the patient app on and a session used just now.
        await tx
          .update(patients)
          .set({ createdAt: new Date(Date.now() - 20 * 86_400_000) })
          .where(inArray(patients.id, [world.active.patientId, world.archived.patientId]))
        const after = { receptionist: await figures('receptionist'), admin: await figures('admin') }

        for (const role of ['receptionist', 'admin'] as const) {
          const was = before[role]
          const now = after[role]
          // One active patient and one archived: every figure of the population rose by ONE.
          expect(now.completenessTotal - was.completenessTotal, `${role}: Executive Overview`).toBe(
            1
          )
          expect(now.scorecardTotal - was.scorecardTotal, `${role}: data-integrity scorecard`).toBe(
            1
          )
          expect(now.lateArrivals - was.lateArrivals, `${role}: late-arriving patients`).toBe(1)
          expect(
            now.funnel['Total patients'] - was.funnel['Total patients'],
            `${role}: funnel total`
          ).toBe(1)
          expect(
            now.funnel['Patient app enabled'] - was.funnel['Patient app enabled'],
            `${role}: funnel enabled`
          ).toBe(1)
          // The session count (activity) stays on the same footing: the archived patient's session is not in it,
          // so the funnel never grows from one stage to the next.
          expect(
            now.funnel['Active in period'] - was.funnel['Active in period'],
            `${role}: funnel active`
          ).toBe(1)
        }
      })
    })

    it('the first sign of a stale fixture: both patients exist, one archived (so the checks above are not vacuous)', async () => {
      await inWorld(async (world, tx) => {
        const rows = await tx
          .select({ id: patients.id, archived: patients.archived })
          .from(patients)
          .where(eq(patients.name, world.archived.patientName))
        expect(rows).toEqual([{ id: world.archived.patientId, archived: true }])
        const consent = await tx
          .select({ id: appointments.id })
          .from(appointments)
          .where(eq(appointments.patientId, world.archived.patientId))
        expect(consent).toHaveLength(2)
      })
    })
  }
)
