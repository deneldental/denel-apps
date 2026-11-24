/**
 * Task 8.20-B2a — the screens people work in every day leave an ARCHIVED patient out (DB-free).
 *
 * The owner's rule (2026-11-23): an archived patient is visible only to an Administrator. B1 built the rule
 * and the guard for the doors that name a patient in a path or a query; this task puts the condition into the
 * LISTS, COUNTS and by-id reads the guard cannot see. Two tiers (the controller's ruling):
 *
 *  - EVERYONE, the administrator too: an alert or a count is a to-do prompt, so the Overview's counts, the
 *    upcoming-visits card, the doctor's latest stages, the birthday and follow-up alerts and the receptionist's
 *    bell leave an archived patient out whoever asks (the administrator reaches one from Patient Records). The
 *    condition does not depend on the caller, so the stats caches keep their keys.
 *  - NON-ADMINISTRATORS only: the calendar and list view, a visit read by its own id, the day's lists, the
 *    notes to write, the patient reminders, the overdue-plans card and the door that texts a patient the
 *    payment reminder. The administrator keeps seeing those rows.
 *
 * Here the database is a stand-in that records the condition of every read, so the SQL itself is read: the
 * archived condition is in it for the caller it is meant for and absent for the one it is not. The same rules
 * run against a real Postgres in tests/integration/archived-patient-overview.test.ts, which proves they leave
 * the right ROWS.
 */
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'
import type { HonoEnv } from '../../src/lib/types'

const seen = vi.hoisted(() => ({
  /** The condition of every read the routes made, in order, and how it was made. */
  reads: [] as Array<{ via: string; where: unknown }>,
  /** What a relational `findFirst` answers: nothing, so a route that finds no row answers its own 404. */
  first: undefined as unknown,
}))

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
  syncAppointmentDeleted: vi.fn(async () => null),
  syncAppointmentUpdated: vi.fn(async () => null),
}))
// Which doctor the signed-in login is has its own tests; here a doctor is "doc-1".
vi.mock('../../src/lib/doctor-identity', () => ({
  resolveDoctorIdForUser: vi.fn(async () => 'doc-1'),
  resolveDoctorForUser: vi.fn(async () => ({ id: 'doc-1', specialty: null, via: 'direct' })),
  resolveLoginUserIdForDoctor: vi.fn(async () => 'u-doctor'),
}))

/**
 * A database that answers every read with nothing and remembers the condition each read was given: the
 * `where(…)` of a `select` chain (named by its table) and the `where` option of a relational read.
 */
function fakeDb(): DB {
  const chain = () => {
    let table = 'unknown'
    const builder: Record<string, unknown> = {}
    for (const method of ['innerJoin', 'leftJoin', 'groupBy', 'orderBy', 'limit', 'offset', 'for'])
      builder[method] = () => builder
    builder.from = (from: unknown) => {
      table = getTableName(from as never)
      return builder
    }
    builder.where = (condition: unknown) => {
      seen.reads.push({ via: `select:${table}`, where: condition })
      return builder
    }
    // biome-ignore lint/suspicious/noThenProperty: the stand-in is drizzle's awaitable query builder
    builder.then = (resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve([]).then(resolve, reject)
    return builder
  }
  const relational = (table: string) => ({
    findMany: async (options?: { where?: unknown }) => {
      seen.reads.push({ via: `query:${table}.findMany`, where: options?.where })
      return []
    },
    findFirst: async (options?: { where?: unknown }) => {
      seen.reads.push({ via: `query:${table}.findFirst`, where: options?.where })
      return seen.first
    },
  })
  return {
    select: chain,
    query: new Proxy({}, { get: (_target, table) => relational(String(table)) }),
  } as unknown as DB
}

import { cache } from '../../src/lib/cache'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { appointmentsApp } from '../../src/routes/appointments'
import { dashboardApp } from '../../src/routes/dashboard'
import { medicalRecordsApp } from '../../src/routes/medical-records'
import { patientRemindersApp } from '../../src/routes/patient-reminders'
import { paymentPlansApp } from '../../src/routes/payment-plans'
import { remindersApp } from '../../src/routes/reminders'
import { worklistApp } from '../../src/routes/worklist'

const app = new Hono<HonoEnv>()
  .route('/api/dashboard', dashboardApp)
  .route('/api/appointments', appointmentsApp)
  .route('/api/worklist', worklistApp)
  .route('/api/medical-records', medicalRecordsApp)
  .route('/api/patient-reminders', patientRemindersApp)
  .route('/api/payment-plans', paymentPlansApp)
  .route('/api/reminders', remindersApp)

const CSRF = 'e'.repeat(64)
const csrf = {
  cookie: `csrf_token=${CSRF}`,
  'x-csrf-token': CSRF,
  'content-type': 'application/json',
}

type Role = 'admin' | 'receptionist' | 'doctor'
const NON_ADMINS: Role[] = ['receptionist', 'doctor']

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

const sqlOf = (where: unknown): string =>
  where === undefined ? '' : new PgDialect().sqlToQuery(where as never).sql

/** The conditions of every read made `via` this table or relation. */
const wheresOf = (via: string) => seen.reads.filter((r) => r.via === via).map((r) => sqlOf(r.where))
/** The condition of the FIRST read made `via` it: empty text for a read that had none (or no read at all). */
const whereOf = (via: string) => wheresOf(via)[0] ?? ''

/** The visit-style condition on a CHILD table: the row's patient is not archived (`patientVisibleSql`). */
const hidesChildOf = (table: string) =>
  new RegExp(
    `not exists \\(select 1 from "patients" archived_patient where archived_patient\\.id = "${table}"\\."patientId" and archived_patient\\.archived\\)`
  )
/** The condition on a query that reads `patients` itself (`visiblePatientsWhere`, `activePatientsOnly`). */
const ACTIVE_PATIENT = /"patients"\."archived" = \$\d+/
/** Neither form: the archived patient is not asked about at all. */
const NO_ARCHIVED_CONDITION = /archived_patient|"patients"\."archived"/

const STATS_KEYS = [
  'dashboard:stats:admin:month',
  'dashboard:stats:admin:day',
  'dashboard:stats:receptionist:day',
  'dashboard:stats:doctor:all',
  'dashboard:stats:doctor:doc-1',
]

beforeEach(() => {
  seen.reads.length = 0
  seen.first = undefined
  for (const key of STATS_KEYS) cache.delete(key)
})
afterEach(() => vi.clearAllMocks())

// ── The Overview: counts, cards and alerts leave an archived patient out for EVERYONE ──────────────

describe('the Overview leaves an archived patient out of every count, card and alert, for everyone', () => {
  it("the administrator's stats: new patients and the visit counts, never the money", async () => {
    signInAs('admin')

    const res = await app.request('/api/dashboard/stats?period=month')

    expect(res.status).toBe(200)
    // "New patients" reads `patients`: archived = false. The visit counts read `appointments`: no archived patient.
    expect(wheresOf('select:patients')).toHaveLength(1)
    expect(whereOf('select:patients')).toMatch(ACTIVE_PATIENT)
    expect(wheresOf('select:appointments')).toHaveLength(1)
    expect(whereOf('select:appointments')).toMatch(hidesChildOf('appointments'))
    // Money is not a patient list: received payments and expenses are untouched (and were read: an empty
    // loop would pass for nothing).
    for (const money of ['select:payments', 'select:expenses']) {
      expect(wheresOf(money), money).toHaveLength(1)
      for (const where of wheresOf(money)) expect(where, money).not.toMatch(NO_ARCHIVED_CONDITION)
    }
  })

  it("the receptionist's Total Patients counts active patients, and her visit counts leave archived patients out", async () => {
    signInAs('receptionist')

    const res = await app.request('/api/dashboard/receptionist/stats')

    expect(res.status).toBe(200)
    // `count(*) from patients` had NO condition: the Overview said 8 where the list held 7.
    expect(wheresOf('select:patients')).toHaveLength(1)
    expect(whereOf('select:patients')).toMatch(ACTIVE_PATIENT)
    expect(whereOf('select:appointments')).toMatch(hidesChildOf('appointments'))
  })

  it("the administrator's receptionist stats are counted the same way (the answer does not depend on the caller)", async () => {
    signInAs('admin')

    const res = await app.request('/api/dashboard/receptionist/stats')

    expect(res.status).toBe(200)
    expect(whereOf('select:patients')).toMatch(ACTIVE_PATIENT)
    expect(whereOf('select:appointments')).toMatch(hidesChildOf('appointments'))
  })

  it('the doctor stats count new patients, signed consent forms, notes to write and visits without archived patients', async () => {
    signInAs('admin')

    const res = await app.request('/api/dashboard/doctor/stats')

    expect(res.status).toBe(200)
    expect(whereOf('select:patients')).toMatch(ACTIVE_PATIENT)
    expect(whereOf('select:ortho_consent_forms')).toMatch(hidesChildOf('ortho_consent_forms'))
    expect(whereOf('select:pending_medical_records')).toMatch(
      hidesChildOf('pending_medical_records')
    )
    expect(whereOf('select:appointments')).toMatch(hidesChildOf('appointments'))
  })

  it("a doctor's own notes-to-write count and visits leave archived patients out too, and keep his own filters", async () => {
    signInAs('doctor')

    const res = await app.request('/api/dashboard/doctor/stats')

    expect(res.status).toBe(200)
    const notes = whereOf('select:pending_medical_records')
    expect(notes).toMatch(hidesChildOf('pending_medical_records'))
    expect(notes).toContain('"pending_medical_records"."status" = $')
    expect(notes).toContain('"pending_medical_records"."doctorId" = $')
    const visits = whereOf('select:appointments')
    expect(visits).toMatch(hidesChildOf('appointments'))
    expect(visits).toContain('"appointments"."doctorId" = $')
  })

  it.each([
    'admin',
    'receptionist',
    'doctor',
  ] as const)('the upcoming-visits card leaves archived patients out for the %s', async (role) => {
    signInAs(role)

    const res = await app.request('/api/dashboard/upcoming-appointments')

    expect(res.status).toBe(200)
    expect(whereOf('query:appointments.findMany')).toMatch(hidesChildOf('appointments'))
  })

  it("the doctor's latest stages leave archived patients out, for the administrator and the doctor alike", async () => {
    for (const role of ['admin', 'doctor'] as const) {
      seen.reads.length = 0
      signInAs(role)

      const res = await app.request('/api/dashboard/recent-medical-records')

      expect(res.status, role).toBe(200)
      // The stages query joins `patients` (the card links to the patient): archived = false.
      expect(whereOf('select:case_stages'), role).toMatch(ACTIVE_PATIENT)
    }
  })

  it.each([
    'admin',
    'receptionist',
  ] as const)('the birthday and follow-up alerts leave archived patients out for the %s', async (role) => {
    signInAs(role)

    const res = await app.request('/api/dashboard/alerts')

    expect(res.status).toBe(200)
    expect(whereOf('select:patients')).toMatch(ACTIVE_PATIENT)
    expect(whereOf('query:appointments.findMany')).toMatch(hidesChildOf('appointments'))
  })

  it("the birthday window and the placeholder-date rule are still in the alerts' condition", async () => {
    signInAs('receptionist')

    await app.request('/api/dashboard/alerts')

    const birthdays = whereOf('select:patients')
    expect(birthdays).toContain(`to_char("patients"."dob", 'MM-DD')`)
    expect(birthdays).toContain('EXTRACT(YEAR FROM "patients"."dob") > $')
  })

  it('the bell rings for active patients only, for the administrator as for the receptionist', async () => {
    for (const role of ['admin', 'receptionist'] as const) {
      seen.reads.length = 0
      signInAs(role)

      const res = await app.request('/api/appointments/upcoming-alerts')

      expect(res.status, role).toBe(200)
      const where = whereOf('query:appointments.findMany')
      expect(where, role).toMatch(hidesChildOf('appointments'))
      // Its own rules stay: the next minutes, and only visits that have not started.
      expect(where, role).toContain('"appointments"."date" >= $')
      expect(where, role).toContain('"appointments"."status" in (')
    }
  })
})

// ── The calendar, the list view and a visit read by its own id: non-administrators only ──────────────

describe('the calendar, the list view and a visit by its id hide an archived patient from a non-administrator', () => {
  it.each(
    NON_ADMINS
  )('the list leaves archived patients out for the %s, and so does its total', async (role) => {
    signInAs(role)

    const res = await app.request(
      '/api/appointments?from=2026-11-23T00:00:00.000Z&limit=50&offset=0'
    )

    expect(res.status).toBe(200)
    expect(whereOf('query:appointments.findMany')).toMatch(hidesChildOf('appointments'))
    // The page's total counts what the page lists.
    expect(whereOf('select:appointments')).toMatch(hidesChildOf('appointments'))
    // The caller's own filters are still there.
    expect(whereOf('query:appointments.findMany')).toContain('"appointments"."date" >= $')
  })

  it('the Administrator keeps the whole list, and its total', async () => {
    signInAs('admin')

    const res = await app.request(
      '/api/appointments?from=2026-11-23T00:00:00.000Z&limit=50&offset=0'
    )

    expect(res.status).toBe(200)
    // Both reads were made, and neither asks about an archived patient.
    expect(wheresOf('query:appointments.findMany')).toHaveLength(1)
    expect(wheresOf('select:appointments')).toHaveLength(1)
    expect(whereOf('query:appointments.findMany')).not.toMatch(NO_ARCHIVED_CONDITION)
    expect(whereOf('select:appointments')).not.toMatch(NO_ARCHIVED_CONDITION)
  })

  it('an unfiltered list for a non-administrator still carries the condition (no other filter to hang it on)', async () => {
    signInAs('receptionist')

    const res = await app.request('/api/appointments')

    expect(res.status).toBe(200)
    expect(whereOf('query:appointments.findMany')).toMatch(hidesChildOf('appointments'))
  })

  it.each(
    NON_ADMINS
  )('GET /:id reads the visit through the condition for the %s, and a hidden visit is the route’s own 404', async (role) => {
    signInAs(role)

    const res = await app.request('/api/appointments/11111111-1111-4111-8111-111111111111')

    expect(whereOf('query:appointments.findFirst')).toMatch(hidesChildOf('appointments'))
    expect(whereOf('query:appointments.findFirst')).toContain('"appointments"."id" = $')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  it('GET /:id for the Administrator is the plain read by id', async () => {
    signInAs('admin')

    await app.request('/api/appointments/11111111-1111-4111-8111-111111111111')

    expect(whereOf('query:appointments.findFirst')).toContain('"appointments"."id" = $')
    expect(whereOf('query:appointments.findFirst')).not.toMatch(NO_ARCHIVED_CONDITION)
  })

  it.each(
    NON_ADMINS
  )('PATCH /:id finds the visit through the condition for the %s: a hidden visit is the route’s own 404 and nothing is written', async (role) => {
    signInAs(role)

    const res = await app.request('/api/appointments/11111111-1111-4111-8111-111111111111', {
      method: 'PATCH',
      headers: csrf,
      body: JSON.stringify({ data: { notes: 'a note' } }),
    })

    expect(whereOf('query:appointments.findFirst')).toMatch(hidesChildOf('appointments'))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Appointment not found' })
  })

  it('PATCH /:id for the Administrator reads the visit by id alone', async () => {
    signInAs('admin')

    await app.request('/api/appointments/11111111-1111-4111-8111-111111111111', {
      method: 'PATCH',
      headers: csrf,
      body: JSON.stringify({ data: { notes: 'a note' } }),
    })

    // The read was really made: a route that stopped before it (a body that no longer parses, say) would
    // leave no condition to inspect, and the absence below would pass for nothing.
    expect(wheresOf('query:appointments.findFirst')).toHaveLength(1)
    expect(whereOf('query:appointments.findFirst')).toContain('"appointments"."id" = $')
    expect(whereOf('query:appointments.findFirst')).not.toMatch(NO_ARCHIVED_CONDITION)
  })

  it.each(
    NON_ADMINS
  )('DELETE /:id finds the visit through the condition for the %s: a hidden visit is the route’s own 404', async (role) => {
    signInAs(role)

    const res = await app.request('/api/appointments/11111111-1111-4111-8111-111111111111', {
      method: 'DELETE',
      headers: csrf,
    })

    expect(whereOf('query:appointments.findFirst')).toMatch(hidesChildOf('appointments'))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({
      error: 'Appointment not found',
      code: 'APPOINTMENT_NOT_FOUND',
    })
  })

  it('DELETE /:id for the Administrator reads the visit by id alone', async () => {
    signInAs('admin')

    await app.request('/api/appointments/11111111-1111-4111-8111-111111111111', {
      method: 'DELETE',
      headers: csrf,
    })

    // The read was really made, as in the PATCH control above.
    expect(wheresOf('query:appointments.findFirst')).toHaveLength(1)
    expect(whereOf('query:appointments.findFirst')).toContain('"appointments"."id" = $')
    expect(whereOf('query:appointments.findFirst')).not.toMatch(NO_ARCHIVED_CONDITION)
  })
})

// ── The day's lists ────────────────────────────────────────────────────────────

describe("the day's lists (loadVisits) hide an archived patient from a non-administrator", () => {
  it('the reception lens leaves archived patients out of the visits and of the standalone estimates', async () => {
    signInAs('receptionist')

    const res = await app.request('/api/worklist/reception')

    expect(res.status).toBe(200)
    // The visits join `patients`: archived = false. So do the standalone estimates (draft invoices with no visit).
    expect(whereOf('select:appointments')).toMatch(ACTIVE_PATIENT)
    expect(whereOf('select:appointments')).toContain('"appointments"."status" in (')
    expect(whereOf('select:invoices')).toMatch(ACTIVE_PATIENT)
    expect(whereOf('select:invoices')).toContain('"invoices"."status" = $')
  })

  it('the Administrator’s reception lens keeps every patient', async () => {
    signInAs('admin')

    const res = await app.request('/api/worklist/reception')

    expect(res.status).toBe(200)
    expect(wheresOf('select:appointments')).toHaveLength(1)
    expect(wheresOf('select:invoices')).toHaveLength(1)
    expect(whereOf('select:appointments')).not.toMatch(NO_ARCHIVED_CONDITION)
    expect(whereOf('select:invoices')).not.toMatch(NO_ARCHIVED_CONDITION)
  })

  it("a doctor's own lens leaves archived patients out too", async () => {
    signInAs('doctor')

    const res = await app.request('/api/worklist/doctor')

    expect(res.status).toBe(200)
    expect(whereOf('select:appointments')).toMatch(ACTIVE_PATIENT)
    expect(whereOf('select:appointments')).toContain('"appointments"."doctorId" = $')
    expect(whereOf('select:invoices')).toMatch(ACTIVE_PATIENT)
  })

  it("the Administrator's doctor lens keeps every patient", async () => {
    signInAs('admin')

    const res = await app.request('/api/worklist/doctor')

    expect(res.status).toBe(200)
    expect(wheresOf('select:appointments')).toHaveLength(1)
    expect(wheresOf('select:invoices')).toHaveLength(1)
    expect(whereOf('select:appointments')).not.toMatch(NO_ARCHIVED_CONDITION)
    expect(whereOf('select:invoices')).not.toMatch(NO_ARCHIVED_CONDITION)
  })
})

// ── Notes to write ────────────────────────────────────────────────────────────

describe('the notes to write (and the legacy record list) hide an archived patient from a non-administrator', () => {
  it.each(
    NON_ADMINS
  )('GET /pending leaves archived patients out for the %s and keeps the status and doctor filters', async (role) => {
    signInAs(role)

    const res = await app.request('/api/medical-records/pending')

    expect(res.status).toBe(200)
    const where = whereOf('query:pendingMedicalRecords.findMany')
    expect(where).toMatch(hidesChildOf('pending_medical_records'))
    expect(where).toContain('"pending_medical_records"."status" = $')
    expect(where).toContain('"pending_medical_records"."doctorId" = $')
  })

  it('GET /pending for the Administrator keeps every note', async () => {
    signInAs('admin')

    const res = await app.request(
      '/api/medical-records/pending?doctorId=22222222-2222-4222-8222-222222222222'
    )

    expect(res.status).toBe(200)
    const where = whereOf('query:pendingMedicalRecords.findMany')
    expect(where).not.toMatch(NO_ARCHIVED_CONDITION)
    expect(where).toContain('"pending_medical_records"."doctorId" = $')
  })

  it.each(
    NON_ADMINS
  )('GET / (the legacy list) leaves archived patients out for the %s, and so does its total', async (role) => {
    signInAs(role)

    const res = await app.request('/api/medical-records')

    expect(res.status).toBe(200)
    expect(whereOf('query:medicalRecords.findMany')).toMatch(hidesChildOf('medical_records'))
    expect(whereOf('select:medical_records')).toMatch(hidesChildOf('medical_records'))
  })

  it('GET / for the Administrator keeps every record', async () => {
    signInAs('admin')

    const res = await app.request('/api/medical-records')

    expect(res.status).toBe(200)
    expect(wheresOf('query:medicalRecords.findMany')).toHaveLength(1)
    // The total is read through the same (empty) condition: a read was made, and it has no archived clause.
    expect(wheresOf('select:medical_records')).toHaveLength(1)
    expect(whereOf('query:medicalRecords.findMany')).not.toMatch(NO_ARCHIVED_CONDITION)
    expect(whereOf('select:medical_records')).not.toMatch(NO_ARCHIVED_CONDITION)
  })
})

// ── Activities: patient reminders and the overdue payments card ──────────────────────────────────────

describe('the Activities feeds hide an archived patient from a non-administrator', () => {
  it.each(
    NON_ADMINS
  )('GET /api/patient-reminders leaves archived patients out for the %s, and so does its total', async (role) => {
    signInAs(role)

    const res = await app.request('/api/patient-reminders?status=pending')

    expect(res.status).toBe(200)
    const where = whereOf('query:patientReminders.findMany')
    expect(where).toMatch(hidesChildOf('patient_reminders'))
    expect(where).toContain('"patient_reminders"."status" = $')
    expect(whereOf('select:patient_reminders')).toMatch(hidesChildOf('patient_reminders'))
  })

  it('GET /api/patient-reminders for the Administrator keeps every reminder', async () => {
    signInAs('admin')

    const res = await app.request('/api/patient-reminders?status=pending')

    expect(res.status).toBe(200)
    expect(wheresOf('query:patientReminders.findMany')).toHaveLength(1)
    expect(wheresOf('select:patient_reminders')).toHaveLength(1)
    expect(whereOf('query:patientReminders.findMany')).not.toMatch(NO_ARCHIVED_CONDITION)
    expect(whereOf('select:patient_reminders')).not.toMatch(NO_ARCHIVED_CONDITION)
  })

  it.each(
    NON_ADMINS
  )('GET /api/payment-plans/overdue (the Overview and Reminders cards) leaves archived patients out for the %s', async (role) => {
    signInAs(role)

    const res = await app.request('/api/payment-plans/overdue')

    expect(res.status).toBe(200)
    const where = whereOf('query:paymentPlans.findMany')
    expect(where).toMatch(hidesChildOf('payment_plans'))
    expect(where).toContain('"payment_plans"."status" in (')
  })

  it('GET /api/payment-plans/overdue for the Administrator keeps every plan', async () => {
    signInAs('admin')

    const res = await app.request('/api/payment-plans/overdue')

    expect(res.status).toBe(200)
    expect(wheresOf('query:paymentPlans.findMany')).toHaveLength(1)
    expect(whereOf('query:paymentPlans.findMany')).not.toMatch(NO_ARCHIVED_CONDITION)
  })

  it('the Payments page’s own lists stay money history: ?status= and /outstanding keep every plan', async () => {
    signInAs('receptionist')

    for (const path of [
      '/api/payment-plans/overdue?status=overdue',
      '/api/payment-plans/overdue?status=outstanding',
      '/api/payment-plans/outstanding',
    ]) {
      seen.reads.length = 0
      const res = await app.request(path)

      expect(res.status, path).toBe(200)
      expect(wheresOf('query:paymentPlans.findMany'), path).toHaveLength(1)
      expect(whereOf('query:paymentPlans.findMany'), path).not.toMatch(NO_ARCHIVED_CONDITION)
    }
  })
})

// ── The door that texts a patient ───────────────────────────────────────────────────────────────────

describe('the payment reminder (it TEXTS the patient) will not find an archived patient for a non-administrator', () => {
  const remind = () =>
    app.request('/api/reminders/payment', {
      method: 'POST',
      headers: csrf,
      body: JSON.stringify({ patientId: '33333333-3333-4333-8333-333333333333' }),
    })

  it.each(
    NON_ADMINS
  )('reads the patient through the condition for the %s: an archived one is the route’s own "Patient not found"', async (role) => {
    signInAs(role)

    const res = await remind()

    expect(whereOf('query:patients.findFirst')).toMatch(ACTIVE_PATIENT)
    expect(whereOf('query:patients.findFirst')).toContain('"patients"."id" = $')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Patient not found' })
  })

  it('the Administrator reads the patient by id alone', async () => {
    signInAs('admin')

    const res = await remind()

    expect(whereOf('query:patients.findFirst')).toContain('"patients"."id" = $')
    expect(whereOf('query:patients.findFirst')).not.toMatch(NO_ARCHIVED_CONDITION)
    expect(res.status).toBe(404) // the stand-in has no patient: the route's own answer, not a refusal
  })
})
