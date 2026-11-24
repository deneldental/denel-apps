/**
 * Task 8.20-B2b, part 2 — labs, recall plans, scheduled reminders, insurance, web bookings, the refund list
 * and the patient analytics leave an ARCHIVED patient out (DB-free).
 *
 * The owner's rule (2026-11-23): an archived patient is visible only to an Administrator. Two tiers, as in
 * Task 8.20-B2a:
 *
 *  - NON-ADMINISTRATORS only (the Administrator keeps the rows): the lab case list and a case by its id
 *    (the Team app's lab technician is a non-administrator, the same rule), the recall plans, the scheduled
 *    reminders, the insurance reconciliation entries and claims, the web bookings of a patient-app request,
 *    a booking converted into a visit, and the refund list (`patients-with-credit`).
 *  - EVERYONE, the Administrator too (an aggregate figure: the administrator reaches an archived patient from
 *    Patient Records): the patient analytics, every count and the inactive list.
 *
 * One ruled EXCEPTION: `GET /api/labs/cases/expense-ready`, the daily report's "Lab bills to pay", KEEPS every
 * case (the lab must still be paid, or account 2150 stays standing); for a non-administrator the case of an
 * archived patient comes with `patient: null`.
 *
 * Here the database is a stand-in that records the condition of every read (tests/routes/_archived-recording-db.ts):
 * the archived condition is in the SQL for the callers it is meant for and absent for the others, whose read is
 * asserted to have been MADE. The same rules run against a real Postgres in
 * tests/integration/archived-patient-lists.test.ts, which proves the ROWS.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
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
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => fakeDb()) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(), recordDiffAudit: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
  getHubtelCredentials: vi.fn(async () => null),
}))
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn(async () => null),
  syncAppointmentCreated: vi.fn(async () => null),
}))
vi.mock('../../src/lib/doctor-availability', () => ({
  checkDoctorAvailable: vi.fn(async () => null),
}))
vi.mock('../../src/lib/lab-case-service', () => ({ insertLabCase: vi.fn() }))
vi.mock('../../src/lib/lab-case-billing', () => ({
  createInternalLabInvoice: vi.fn(),
  createExternalLabInvoice: vi.fn(),
}))
vi.mock('../../src/lib/lab-cost-accrual', () => ({
  bookLabCaseCost: vi.fn(),
  clearLabCaseExpense: vi.fn(),
  reverseLabCaseCost: vi.fn(),
  syncLabCaseCostAfterEdit: vi.fn(),
}))
vi.mock('../../src/lib/analytics-audit', () => ({ logAnalyticsAccess: vi.fn() }))

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { analyticsApp } from '../../src/routes/analytics'
import analyticsCrmApp from '../../src/routes/analytics-crm'
import analyticsDataIntegrityApp from '../../src/routes/analytics-data-integrity'
import { insuranceApp } from '../../src/routes/insurance'
import { insuranceClaimsApp } from '../../src/routes/insurance-claims'
import { LAB_CASE_PATIENT_COLUMNS, labsApp } from '../../src/routes/labs'
import { paymentsApp } from '../../src/routes/payments'
import { recareApp } from '../../src/routes/recare'
import { scheduledRemindersApp } from '../../src/routes/scheduled-reminders'
import { syncPreviewApp } from '../../src/routes/sync-preview'
import { websiteBookingsApp } from '../../src/routes/website-bookings'
import {
  ACTIVE_PATIENT,
  fakeDb,
  hidesChildOf,
  NO_ARCHIVED_CONDITION,
  optionsOf,
  resetSeen,
  seen,
  whereOf,
  wheresOf,
} from './_archived-recording-db'

const app = new Hono<HonoEnv>()
  .route('/api/labs', labsApp)
  .route('/api/recare', recareApp)
  .route('/api/scheduled-reminders', scheduledRemindersApp)
  .route('/api/insurance', insuranceApp)
  .route('/api/insurance', insuranceClaimsApp)
  .route('/api/website-bookings', websiteBookingsApp)
  .route('/api/payments', paymentsApp)
  .route('/api/analytics', analyticsApp)
  .route('/api/analytics', analyticsCrmApp)
  .route('/api/analytics', analyticsDataIntegrityApp)
  .route('/api/sync-preview', syncPreviewApp)

const CSRF = 'e'.repeat(64)
const csrf = {
  cookie: `csrf_token=${CSRF}`,
  'x-csrf-token': CSRF,
  'content-type': 'application/json',
}
const ID = '11111111-1111-4111-8111-111111111111'

type Role = 'admin' | 'receptionist' | 'doctor' | 'lab_technician'
const NON_ADMINS: Role[] = ['receptionist', 'doctor', 'lab_technician']

function signInAs(role: Role) {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: `u-${role}`,
    email: `${role}@deneldental.com`,
    name: role,
    role: null,
    roleId: role,
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
}

beforeEach(() => resetSeen())
afterEach(() => vi.clearAllMocks())

/** A read the route made: it was made, once, and says nothing about an archived patient. */
function expectWholeRead(via: string, who: string) {
  expect(wheresOf(via), `${who}: the read was made`).toHaveLength(1)
  expect(whereOf(via), `${who}: and carries no archived condition`).not.toMatch(
    NO_ARCHIVED_CONDITION
  )
}

// ── Labs ─────────────────────────────────────────────────────────────────────

describe('labs: the case list and a case by its id hide an archived patient from a non-administrator', () => {
  it.each(
    NON_ADMINS
  )('GET /api/labs/cases leaves archived patients’ cases out for the %s, and so does its total', async (role) => {
    signInAs(role)

    const res = await app.request('/api/labs/cases?status=sent')

    expect(res.status).toBe(200)
    const where = whereOf('query:labCases.findMany')
    expect(where).toMatch(hidesChildOf('lab_cases'))
    expect(where).toContain('"lab_cases"."status" = $')
    expect(whereOf('select:lab_cases')).toMatch(hidesChildOf('lab_cases'))
  })

  it('the Team app’s lab technician (X-App-Id: pwa) gets the same rule, beside the in-house filter', async () => {
    signInAs('lab_technician')
    seen.answers['select:lab_vendors'] = [{ id: 'v-internal' }]

    const res = await app.request('/api/labs/cases', { headers: { 'X-App-Id': 'pwa' } })

    expect(res.status).toBe(200)
    const where = whereOf('query:labCases.findMany')
    expect(where).toMatch(hidesChildOf('lab_cases'))
    expect(where).toContain('"lab_cases"."vendorId" in (')
    expect(whereOf('select:lab_cases')).toMatch(hidesChildOf('lab_cases'))
  })

  it('GET /api/labs/cases for the Administrator keeps every patient, and its total', async () => {
    signInAs('admin')

    const res = await app.request('/api/labs/cases')

    expect(res.status).toBe(200)
    expectWholeRead('query:labCases.findMany', 'admin')
    expectWholeRead('select:lab_cases', 'admin')
  })

  it.each(
    NON_ADMINS
  )('GET /api/labs/cases/:id reads the case through the condition for the %s: a hidden one is the route’s own 404', async (role) => {
    signInAs(role)

    const res = await app.request(`/api/labs/cases/${ID}`)

    const where = whereOf('query:labCases.findFirst')
    expect(where).toMatch(hidesChildOf('lab_cases'))
    expect(where).toContain('"lab_cases"."id" = $')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  it('GET /api/labs/cases/:id for the Administrator is the plain read by id', async () => {
    signInAs('admin')

    await app.request(`/api/labs/cases/${ID}`)

    expect(whereOf('query:labCases.findFirst')).toContain('"lab_cases"."id" = $')
    expectWholeRead('query:labCases.findFirst', 'admin')
  })
})

describe('labs: "Lab bills to pay" (expense-ready) keeps every case, and hides only the archived patient', () => {
  const vendor = { id: 'v-1', name: 'Lab Ltd', type: 'external' }
  const caseRow = (id: string, patient: Record<string, unknown> | null, over = {}) => ({
    id,
    caseNumber: `LC-${id}`,
    serviceName: 'Crown',
    status: 'sent',
    labCost: 40000,
    cost: 40000,
    externalExpenseId: null,
    patientId: patient ? (patient.id as string) : null,
    externalPatientName: patient ? null : 'A walk-in',
    patient,
    vendor,
    ...over,
  })
  const ACTIVE = {
    id: 'p-1',
    name: 'Ama Mensah',
    phone: '0244000001',
    doNotContact: false,
    archived: false,
  }
  const ARCHIVED = {
    id: 'p-2',
    name: 'Sarah Sackey',
    phone: '0244000002',
    doNotContact: false,
    archived: true,
  }

  type Row = { id: string; caseNumber: string; patient: Record<string, unknown> | null }
  const rowsOf = async (res: Response) => ((await res.json()) as { data: Row[] }).data

  it.each([
    'admin',
    ...NON_ADMINS,
  ] as const)('the read for the %s carries NO archived-patient condition: every lab bill stays payable', async (role) => {
    signInAs(role)

    const res = await app.request('/api/labs/cases/expense-ready')

    expect(res.status).toBe(200)
    expectWholeRead('query:labCases.findMany', role)
    // Its own rules stay: not paid yet, not cancelled, a cost above zero.
    const where = whereOf('query:labCases.findMany')
    expect(where).toContain('"lab_cases"."externalExpenseId" is null')
    expect(where).toContain('"lab_cases"."status" <> $')
  })

  it('asks the patient relation for the archived flag (to decide with) and never answers it', async () => {
    signInAs('receptionist')
    seen.answers['query:labCases.findMany'] = [caseRow('1', ACTIVE), caseRow('2', ARCHIVED)]

    const res = await app.request('/api/labs/cases/expense-ready')

    const asked = optionsOf('query:labCases.findMany') as {
      with: { patient: { columns: Record<string, boolean> } }
    }
    expect(asked.with.patient.columns).toEqual({ ...LAB_CASE_PATIENT_COLUMNS, archived: true })
    for (const row of await rowsOf(res)) expect(row.patient ?? {}).not.toHaveProperty('archived')
  })

  it.each(
    NON_ADMINS
  )('the %s reads the archived patient’s bill with patient: null, and the others whole', async (role) => {
    signInAs(role)
    seen.answers['query:labCases.findMany'] = [
      caseRow('1', ACTIVE),
      caseRow('2', ARCHIVED),
      caseRow('3', null),
    ]

    const res = await app.request('/api/labs/cases/expense-ready')

    const rows = await rowsOf(res)
    // Every bill is still listed: the lab must be paid.
    expect(rows.map((r) => r.id)).toEqual(['1', '2', '3'])
    expect(rows[0].patient).toEqual({
      id: 'p-1',
      name: 'Ama Mensah',
      phone: '0244000001',
      doNotContact: false,
    })
    expect(rows[1].patient).toBeNull()
    // The rest of the case is untouched, so the lab can be paid from the row. The row's patient id goes with the
    // patient (Fix round 1, M-5): a UUID of an archived patient is not for a non-administrator either, and no
    // screen reads it (the daily report's bill row shows the name, the case number and the cost).
    expect(rows[1]).toMatchObject({ caseNumber: 'LC-2', labCost: 40000, patientId: null })
    // An external case has no patient row and says the same as before.
    expect(rows[2].patient).toBeNull()
    expect(JSON.stringify(rows[1])).not.toContain('Sarah')
    expect(JSON.stringify(rows[1])).not.toContain('0244000002')
    expect(JSON.stringify(rows[1])).not.toContain('p-2')
    // The active patient's row keeps its patient id.
    expect(rows[0]).toMatchObject({ caseNumber: 'LC-1', patientId: 'p-1' })
  })

  it('the Administrator reads the archived patient on the bill', async () => {
    signInAs('admin')
    seen.answers['query:labCases.findMany'] = [caseRow('1', ACTIVE), caseRow('2', ARCHIVED)]

    const res = await app.request('/api/labs/cases/expense-ready')

    const rows = await rowsOf(res)
    expect(rows[1].patient).toEqual({
      id: 'p-2',
      name: 'Sarah Sackey',
      phone: '0244000002',
      doNotContact: false,
    })
    expect(rows[1]).toMatchObject({ patientId: 'p-2' })
  })
})

// ── Recall plans, scheduled reminders ────────────────────────────────────────

describe('recall plans and scheduled reminders hide an archived patient from a non-administrator', () => {
  it.each(
    NON_ADMINS
  )('GET /api/recare leaves archived patients’ plans out for the %s, keeping its own filters', async (role) => {
    signInAs(role)

    const res = await app.request('/api/recare?status=pending')

    expect(res.status).toBe(200)
    const where = whereOf('query:recarePlans.findMany')
    expect(where).toMatch(hidesChildOf('recare_plans'))
    expect(where).toContain('"recare_plans"."status" = $')
  })

  it('GET /api/recare with no filter still carries the condition', async () => {
    signInAs('receptionist')

    await app.request('/api/recare')

    expect(whereOf('query:recarePlans.findMany')).toMatch(hidesChildOf('recare_plans'))
  })

  it('GET /api/recare for the Administrator keeps every plan', async () => {
    signInAs('admin')

    const res = await app.request('/api/recare')

    expect(res.status).toBe(200)
    expectWholeRead('query:recarePlans.findMany', 'admin')
  })

  it.each(
    NON_ADMINS
  )('GET /api/scheduled-reminders leaves archived patients’ reminders out for the %s', async (role) => {
    signInAs(role)

    const res = await app.request('/api/scheduled-reminders')

    expect(res.status).toBe(200)
    expect(whereOf('query:scheduledReminders.findMany')).toMatch(
      hidesChildOf('scheduled_reminders')
    )
  })

  it('GET /api/scheduled-reminders for the Administrator keeps every reminder', async () => {
    signInAs('admin')

    const res = await app.request('/api/scheduled-reminders')

    expect(res.status).toBe(200)
    expectWholeRead('query:scheduledReminders.findMany', 'admin')
  })
})

// ── Insurance ────────────────────────────────────────────────────────────────

describe('insurance: the reconciliation entries and the claims hide an archived patient from a non-administrator', () => {
  it.each(
    NON_ADMINS
  )('GET /api/insurance/reconciliation leaves archived patients’ entries out for the %s, keeping its own filters', async (role) => {
    signInAs(role)

    const res = await app.request(`/api/insurance/reconciliation?companyId=${ID}`)

    expect(res.status).toBe(200)
    const where = whereOf('query:insuranceReconciliation.findMany')
    expect(where).toMatch(hidesChildOf('insurance_reconciliation_entries'))
    expect(where).toContain('"insurance_reconciliation_entries"."companyId" = $')
  })

  it('GET /api/insurance/reconciliation for the Administrator keeps every entry', async () => {
    signInAs('admin')

    const res = await app.request('/api/insurance/reconciliation')

    expect(res.status).toBe(200)
    expectWholeRead('query:insuranceReconciliation.findMany', 'admin')
  })

  it.each(
    NON_ADMINS
  )('GET /api/insurance/claims leaves archived patients’ claims out for the %s, keeping its own filters', async (role) => {
    signInAs(role)

    const res = await app.request('/api/insurance/claims?status=pending')

    expect(res.status).toBe(200)
    const where = whereOf('select:insurance_claims')
    expect(where).toMatch(hidesChildOf('insurance_claims'))
    expect(where).toContain('"insurance_claims"."status" = $')
  })

  it('GET /api/insurance/claims for the Administrator keeps every claim', async () => {
    signInAs('admin')

    const res = await app.request('/api/insurance/claims')

    expect(res.status).toBe(200)
    expectWholeRead('select:insurance_claims', 'admin')
  })
})

// ── Web bookings ─────────────────────────────────────────────────────────────

describe('web bookings: a booking linked to an archived patient is the Administrator’s', () => {
  it.each(
    NON_ADMINS
  )('GET /api/website-bookings leaves out a patient-app request of an archived patient for the %s, and keeps the visitors’ bookings', async (role) => {
    signInAs(role)

    const res = await app.request('/api/website-bookings')

    expect(res.status).toBe(200)
    // A visitor's booking has no patient (a NULL id), which the condition leaves visible.
    expect(whereOf('select:website_bookings')).toMatch(hidesChildOf('website_bookings'))
  })

  it('GET /api/website-bookings for the Administrator keeps every booking', async () => {
    signInAs('admin')

    const res = await app.request('/api/website-bookings')

    expect(res.status).toBe(200)
    expectWholeRead('select:website_bookings', 'admin')
  })

  it.each(
    NON_ADMINS
  )('converting a booking finds it through the condition for the %s: a booking of an archived patient is the route’s own 404', async (role) => {
    signInAs(role)

    const res = await app.request('/api/website-bookings/wb-1/convert-to-appointment', {
      method: 'POST',
      headers: csrf,
      body: JSON.stringify({ doctorId: ID, date: '2099-01-01', time: '10:00' }),
    })

    const where = whereOf('query:websiteBookings.findFirst')
    expect(where).toMatch(hidesChildOf('website_bookings'))
    expect(where).toContain('"website_bookings"."id" = $')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Booking not found' })
  })

  it('converting a booking for the Administrator finds it by id alone', async () => {
    signInAs('admin')

    await app.request('/api/website-bookings/wb-1/convert-to-appointment', {
      method: 'POST',
      headers: csrf,
      body: JSON.stringify({ doctorId: ID, date: '2099-01-01', time: '10:00' }),
    })

    expectWholeRead('query:websiteBookings.findFirst', 'admin')
  })
})

// ── The refund list ──────────────────────────────────────────────────────────

describe('GET /api/payments/patients-with-credit: the refund list is the Administrator’s for an archived patient', () => {
  it.each(
    NON_ADMINS
  )('leaves archived patients out for the %s, keeping the credit filter', async (role) => {
    signInAs(role)

    const res = await app.request('/api/payments/patients-with-credit')

    expect(res.status).toBe(200)
    const where = whereOf('select:patient_wallets')
    expect(where).toMatch(ACTIVE_PATIENT)
    expect(where).toContain('"patient_wallets"."creditBalance" > $')
  })

  it('keeps every patient with credit for the Administrator', async () => {
    signInAs('admin')

    const res = await app.request('/api/payments/patients-with-credit')

    expect(res.status).toBe(200)
    expect(whereOf('select:patient_wallets')).toContain('"patient_wallets"."creditBalance" > $')
    expectWholeRead('select:patient_wallets', 'admin')
  })
})

// ── The sync preview (Fix round 1, I-2) ──────────────────────────────────────

describe('GET /api/sync-preview: the medical-record list and a record by its id hide an archived patient from a non-administrator', () => {
  const PREVIEW_NON_ADMINS = ['receptionist', 'doctor'] as const

  it.each(
    PREVIEW_NON_ADMINS
  )('the list leaves archived patients’ records (and their names) out for the %s', async (role) => {
    signInAs(role)

    const res = await app.request('/api/sync-preview/medical-records')

    expect(res.status).toBe(200)
    expect(whereOf('select:medical_records')).toMatch(hidesChildOf('medical_records'))
  })

  it('the list for the Administrator keeps every record', async () => {
    signInAs('admin')

    const res = await app.request('/api/sync-preview/medical-records')

    expect(res.status).toBe(200)
    expectWholeRead('select:medical_records', 'admin')
  })

  it.each(
    PREVIEW_NON_ADMINS
  )('a record by its id is read through the condition for the %s: a hidden one is the route’s own 404', async (role) => {
    signInAs(role)

    const res = await app.request(`/api/sync-preview/${ID}?patients=true&treatments=true`)

    const where = whereOf('query:medicalRecords.findFirst')
    expect(where).toMatch(hidesChildOf('medical_records'))
    expect(where).toContain('"medical_records"."id" = $')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
    // Nothing else was read once the record was not found.
    expect(wheresOf('query:patients.findFirst')).toEqual([])
  })

  it('a record by its id for the Administrator is the plain read by id', async () => {
    signInAs('admin')

    await app.request(`/api/sync-preview/${ID}`)

    expect(whereOf('query:medicalRecords.findFirst')).toContain('"medical_records"."id" = $')
    expectWholeRead('query:medicalRecords.findFirst', 'admin')
  })

  it.each([
    'receptionist',
    'doctor',
  ] as const)('the Patient item of a preview asks for an active patient for the %s', async (role) => {
    signInAs(role)
    seen.answers['query:medicalRecords.findFirst'] = {
      id: ID,
      patientId: 'p-1',
      treatment: 'Scaling',
      date: new Date('2026-11-01T10:00:00Z'),
    }
    seen.answers['query:patients.findFirst'] = { id: 'p-1', name: 'Ama Mensah' }

    const res = await app.request(`/api/sync-preview/${ID}?patients=true`)

    expect(res.status).toBe(200)
    expect(whereOf('query:patients.findFirst')).toMatch(ACTIVE_PATIENT)
  })

  it('the Patient item for the Administrator is read by id alone', async () => {
    signInAs('admin')
    seen.answers['query:medicalRecords.findFirst'] = {
      id: ID,
      patientId: 'p-1',
      treatment: 'Scaling',
      date: new Date('2026-11-01T10:00:00Z'),
    }
    seen.answers['query:patients.findFirst'] = { id: 'p-1', name: 'Ama Mensah' }

    await app.request(`/api/sync-preview/${ID}?patients=true`)

    expectWholeRead('query:patients.findFirst', 'admin')
  })
})

// ── Patient analytics: active patients only, for everyone ────────────────────

describe('GET /api/analytics/patient counts active patients only, the Administrator included', () => {
  const NOT_EXISTS_ON_P =
    'not exists (select 1 from "patients" archived_patient where archived_patient.id = p.id and archived_patient.archived)'

  it.each([
    'admin',
    'receptionist',
    'doctor',
  ] as const)('every count of patients, the LTV, the app sessions, the active visits and the inactive list leave archived patients out for the %s', async (role) => {
    signInAs(role)

    const res = await app.request('/api/analytics/patient')

    expect(res.status).toBe(200)
    // The ten reads of `patients` (total, new, trend, ages, gender, category, ortho, children, ortho children,
    // app access): each one asks for active patients.
    const onPatients = wheresOf('select:patients')
    expect(onPatients).toHaveLength(10)
    for (const where of onPatients) expect(where).toMatch(ACTIVE_PATIENT)
    // The reads of a child table that count patients carry the child form.
    expect(whereOf('select:payments')).toMatch(hidesChildOf('payments'))
    expect(whereOf('select:payments')).toContain('"payments"."status" = $')
    expect(whereOf('select:patient_sessions')).toMatch(hidesChildOf('patient_sessions'))
    expect(whereOf('select:patient_sessions')).toContain('"patient_sessions"."lastUsedAt" >= $')
    expect(whereOf('select:appointments')).toMatch(hidesChildOf('appointments'))
    expect(whereOf('select:appointments')).toContain('"appointments"."status" = $')
    // The inactive list and its total are raw SQL over `patients p`.
    const raw = wheresOf('execute')
    expect(raw).toHaveLength(2)
    for (const statement of raw) {
      expect(statement).toContain(NOT_EXISTS_ON_P)
      expect(statement).toContain('LEFT JOIN "appointments" a ON a."patientId" = p.id')
    }
    // The tiles, the window and the inactive cut-off are unchanged: the condition sits before the grouping.
    expect(raw[0]).toMatch(/where\s+not exists[\s\S]*group by p\.id/i)
    expect(raw[1]).toMatch(/where\s+not exists[\s\S]*group by p\.id/i)
  })
})

// ── The patient-population figures (Fix round 1) ─────────────────────────────

// The controller's rule: a count of the CURRENT patient population, or a to-do list of records to fix, leaves
// archived patients out for EVERYONE (the Administrator reaches an archived patient from Patient Records, as
// `GET /api/analytics/patient` already says); a count of ACTIVITY or HISTORY keeps them, because it records what
// happened. These three pages each held one figure of the population.
describe('patient-population figures count active patients only, the Administrator included', () => {
  const NOT_EXISTS_ON_P =
    'not exists (select 1 from "patients" archived_patient where archived_patient.id = p.id and archived_patient.archived)'
  const EVERYONE = ['admin', 'receptionist', 'doctor'] as const

  it.each(
    EVERYONE
  )('the Executive Overview’s data-completeness ratio is worked out over active patients only, for the %s', async (role) => {
    signInAs(role)

    const res = await app.request('/api/analytics/executive-overview')

    expect(res.status).toBe(200)
    const completeness = wheresOf('execute').filter((statement) => statement.includes('with_phone'))
    expect(completeness, 'the completeness read was made, once').toHaveLength(1)
    expect(completeness[0]).toContain(NOT_EXISTS_ON_P)
    expect(completeness[0]).toMatch(/where\s+not exists/i)
  })

  it.each(
    EVERYONE
  )('the CRM patient-app funnel counts active patients on every stage, for the %s', async (role) => {
    signInAs(role)

    const res = await app.request('/api/analytics/crm')

    expect(res.status).toBe(200)
    // Two reads of `patients`: the app-enabled count and the total (the denominator). Both ask for active patients.
    const onPatients = wheresOf('select:patients')
    expect(onPatients).toHaveLength(2)
    for (const where of onPatients) expect(where).toMatch(ACTIVE_PATIENT)
    expect(onPatients.some((where) => where.includes('"patients"."pwaAccessEnabled" = $'))).toBe(
      true
    )
    // The "active in period" stage is a count of sessions: it stays on the same footing as the stage before it
    // (an archived patient's recent session cannot make a funnel stage larger than the one it comes from).
    const sessions = whereOf('select:patient_sessions')
    expect(sessions).toMatch(hidesChildOf('patient_sessions'))
    expect(sessions).toContain('"patient_sessions"."lastUsedAt" >= $')
  })

  it.each(
    EVERYONE
  )('the data-integrity patient completeness scorecard and late-arriving rows leave archived patients out, for the %s', async (role) => {
    signInAs(role)

    const res = await app.request('/api/analytics/data-integrity')

    expect(res.status).toBe(200)
    // Two reads of `patients`: the completeness scorecard (no filter of its own) and the late-arriving rows.
    const onPatients = wheresOf('select:patients')
    expect(onPatients).toHaveLength(2)
    for (const where of onPatients) expect(where).toMatch(ACTIVE_PATIENT)
    // The late-arriving rows keep their own window and cut-off beside the condition.
    expect(onPatients.some((where) => where.includes('"patients"."createdAt" >= $'))).toBe(true)
  })
})
