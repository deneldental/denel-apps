/**
 * Task 8.20-B2b, part 1 — the CLINICAL lists and by-id reads leave an ARCHIVED patient out for a
 * non-administrator (DB-free): cases and their stages, treatment plans and estimates, X-rays, medical records,
 * consent forms ("Consent due" included), the orthodontic consent list and the document instances.
 *
 * The owner's rule (2026-11-23): an archived patient is visible only to an Administrator. B1 built the rule and
 * the guard for a patient id in a PATH or a QUERY; B2a did the daily-work screens; this puts the same condition
 * into the clinic-wide LISTS and the by-id reads of these routes, which show a patient's name or clinical row to
 * whoever asks. The condition is folded into the query each route already made (no extra round trip), so a read
 * of a hidden row is the route's OWN "not found" answer and says nothing about an archive.
 *
 * Here the database is a stand-in that records the condition of every read (tests/routes/_archived-recording-db.ts),
 * so the SQL itself is read: the archived condition is in it for the callers it is meant for and absent for the
 * Administrator, whose read is asserted to have been MADE so an absent condition is not a missing read. The same
 * rules run against a real Postgres in tests/integration/archived-patient-lists.test.ts, which proves the ROWS.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const auth = vi.hoisted(() => ({ roleId: 'receptionist' as string }))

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
// patient-cases authenticates with the session middleware, not `lib/rbac`.
vi.mock('../../src/rbac/middleware/verifySession', () => ({
  verifySession:
    () => async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
      c.set('user', {
        id: `u-${auth.roleId}`,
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
vi.mock('../../src/lib/doctor-identity', () => ({
  resolveDoctorIdForUser: vi.fn(async () => null),
}))
// The share link's address is built from PORTAL_URL, which a test environment does not set.
vi.mock('../../src/lib/public-urls', () => ({
  portalLink: (path: string) => `https://portal.test${path}`,
  patientAppUrl: () => 'https://patient.test',
  portalUrl: () => 'https://portal.test',
}))

import { createAuditLog } from '../../src/lib/audit'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { consentFormsApp } from '../../src/routes/consent-forms'
import { documentsApp } from '../../src/routes/documents'
import { medicalRecordsApp } from '../../src/routes/medical-records'
import { orthoConsentApp } from '../../src/routes/ortho-consent'
import { patientCasesApp } from '../../src/routes/patient-cases'
import { treatmentPlansApp } from '../../src/routes/treatment-plans'
import { xraysApp } from '../../src/routes/xrays'
import {
  ACTIVE_PATIENT,
  fakeDb,
  hidesChildOf,
  NO_ARCHIVED_CONDITION,
  resetSeen,
  seen,
  valuesOf,
  whereOf,
  wheresOf,
} from './_archived-recording-db'

const app = new Hono<HonoEnv>()
  .route('/api/patient-cases', patientCasesApp)
  .route('/api/treatment-plans', treatmentPlansApp)
  .route('/api/xrays', xraysApp)
  .route('/api/medical-records', medicalRecordsApp)
  .route('/api/consent-forms', consentFormsApp)
  .route('/api/ortho-consent', orthoConsentApp)
  .route('/api/documents', documentsApp)

const CSRF = 'e'.repeat(64)
const csrf = {
  cookie: `csrf_token=${CSRF}`,
  'x-csrf-token': CSRF,
  'content-type': 'application/json',
}
const ID = '11111111-1111-4111-8111-111111111111'

type Role = 'admin' | 'receptionist' | 'doctor'
const NON_ADMINS: Role[] = ['receptionist', 'doctor']

function signInAs(role: Role) {
  auth.roleId = role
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
function expectWholeRead(via: string, role: string) {
  expect(wheresOf(via), `${role}: the read was made`).toHaveLength(1)
  expect(whereOf(via), `${role}: and carries no archived condition`).not.toMatch(
    NO_ARCHIVED_CONDITION
  )
}

// ── Cases ────────────────────────────────────────────────────────────────────

describe('cases: the clinic-wide list and the reads by a case’s own id hide an archived patient from a non-administrator', () => {
  it.each(
    NON_ADMINS
  )('GET /api/patient-cases leaves archived patients out for the %s, keeping its own filters', async (role) => {
    signInAs(role)

    const res = await app.request('/api/patient-cases?status=open')

    expect(res.status).toBe(200)
    const where = whereOf('select:patient_cases')
    expect(where).toMatch(hidesChildOf('patient_cases'))
    expect(where).toContain('"patient_cases"."deletedAt" is null')
    expect(where).toContain('"patient_cases"."status" = $')
  })

  it('GET /api/patient-cases for the Administrator keeps every patient', async () => {
    signInAs('admin')

    const res = await app.request('/api/patient-cases')

    expect(res.status).toBe(200)
    expectWholeRead('select:patient_cases', 'admin')
  })

  it.each(
    NON_ADMINS
  )('GET /api/patient-cases/prescription-stages/all leaves archived patients out for the %s', async (role) => {
    signInAs(role)

    const res = await app.request('/api/patient-cases/prescription-stages/all')

    expect(res.status).toBe(200)
    const where = whereOf('select:case_stages')
    expect(where).toMatch(hidesChildOf('patient_cases'))
    expect(where).toContain('"case_stages"."stageType" = $')
  })

  it('GET /api/patient-cases/prescription-stages/all for the Administrator keeps every patient', async () => {
    signInAs('admin')

    const res = await app.request('/api/patient-cases/prescription-stages/all')

    expect(res.status).toBe(200)
    expectWholeRead('select:case_stages', 'admin')
  })

  it.each(
    NON_ADMINS
  )('GET /api/patient-cases/:id reads the case through the condition for the %s: a hidden case is the route’s own 404', async (role) => {
    signInAs(role)

    const res = await app.request(`/api/patient-cases/${ID}`)

    const where = whereOf('select:patient_cases')
    expect(where).toMatch(hidesChildOf('patient_cases'))
    expect(where).toContain('"patient_cases"."id" = $')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Case not found' })
  })

  it('GET /api/patient-cases/:id for the Administrator is the plain read by id', async () => {
    signInAs('admin')

    await app.request(`/api/patient-cases/${ID}`)

    expect(whereOf('select:patient_cases')).toContain('"patient_cases"."id" = $')
    expectWholeRead('select:patient_cases', 'admin')
  })

  it.each(
    NON_ADMINS
  )('PATCH, DELETE and a new stage find the case through the condition for the %s: the route’s own 404, nothing written', async (role) => {
    signInAs(role)

    const calls: Array<[string, string, unknown?]> = [
      ['PATCH', `/api/patient-cases/${ID}`, { chiefComplaint: 'x' }],
      ['DELETE', `/api/patient-cases/${ID}`],
      ['POST', `/api/patient-cases/${ID}/stages`, { stageType: 'review', data: {} }],
    ]
    for (const [method, path, body] of calls) {
      resetSeen()
      const res = await app.request(path, {
        method,
        headers: csrf,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })

      expect(whereOf('select:patient_cases'), `${method} ${path}`).toMatch(
        hidesChildOf('patient_cases')
      )
      expect(res.status, `${method} ${path}`).toBe(404)
      expect(await res.json(), `${method} ${path}`).toEqual({ error: 'Case not found' })
      expect(
        seen.reads.filter((r) => r.via.startsWith('update:') || r.via.startsWith('insert:'))
      ).toEqual([])
    }
  })

  it('PATCH, DELETE and a new stage for the Administrator read the case by id alone', async () => {
    signInAs('admin')

    const calls: Array<[string, string, unknown?]> = [
      ['PATCH', `/api/patient-cases/${ID}`, { chiefComplaint: 'x' }],
      ['DELETE', `/api/patient-cases/${ID}`],
      ['POST', `/api/patient-cases/${ID}/stages`, { stageType: 'review', data: {} }],
    ]
    for (const [method, path, body] of calls) {
      resetSeen()
      await app.request(path, {
        method,
        headers: csrf,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })

      expectWholeRead('select:patient_cases', `${method} ${path}`)
    }
  })
})

// ── Treatment plans and estimates ────────────────────────────────────────────

describe('treatment plans and estimates: the clinic-wide list and a plan by its id hide an archived patient from a non-administrator', () => {
  it.each(
    NON_ADMINS
  )('GET /api/treatment-plans leaves archived patients’ plans AND estimates out for the %s', async (role) => {
    signInAs(role)

    const res = await app.request('/api/treatment-plans')

    expect(res.status).toBe(200)
    expect(whereOf('select:treatment_plans')).toMatch(hidesChildOf('treatment_plans'))
    // The estimates are draft one-time invoices, listed with the plans.
    const estimates = whereOf('select:invoices')
    expect(estimates).toMatch(hidesChildOf('invoices'))
    expect(estimates).toContain('"invoices"."type" = $')
    expect(estimates).toContain('"invoices"."status" = $')
  })

  it('GET /api/treatment-plans keeps its status filter beside the condition', async () => {
    signInAs('receptionist')

    await app.request('/api/treatment-plans?status=accepted')

    const where = whereOf('select:treatment_plans')
    expect(where).toMatch(hidesChildOf('treatment_plans'))
    expect(where).toContain('"treatment_plans"."status" in (')
  })

  it('GET /api/treatment-plans for the Administrator keeps every patient’s plans and estimates', async () => {
    signInAs('admin')

    const res = await app.request('/api/treatment-plans')

    expect(res.status).toBe(200)
    expectWholeRead('select:treatment_plans', 'admin')
    expectWholeRead('select:invoices', 'admin')
  })

  it.each(
    NON_ADMINS
  )('GET, PATCH and DELETE /api/treatment-plans/:id find the plan through the condition for the %s: the route’s own 404', async (role) => {
    signInAs(role)

    const get = await app.request(`/api/treatment-plans/${ID}`)
    expect(whereOf('select:treatment_plans')).toMatch(hidesChildOf('treatment_plans'))
    expect(whereOf('select:treatment_plans')).toContain('"treatment_plans"."id" = $')
    expect(get.status).toBe(404)
    expect(await get.json()).toEqual({ error: 'Not found' })

    resetSeen()
    const patch = await app.request(`/api/treatment-plans/${ID}`, {
      method: 'PATCH',
      headers: csrf,
      body: JSON.stringify({ title: 'A new title' }),
    })
    expect(whereOf('select:treatment_plans')).toMatch(hidesChildOf('treatment_plans'))
    expect(patch.status).toBe(404)

    resetSeen()
    const remove = await app.request(`/api/treatment-plans/${ID}`, {
      method: 'DELETE',
      headers: csrf,
    })
    expect(whereOf('query:treatmentPlans.findFirst')).toMatch(hidesChildOf('treatment_plans'))
    expect(remove.status).toBe(404)
    expect(seen.reads.filter((r) => r.via.startsWith('delete:'))).toEqual([])
  })

  it('GET, PATCH and DELETE /api/treatment-plans/:id for the Administrator read the plan by id alone', async () => {
    signInAs('admin')

    await app.request(`/api/treatment-plans/${ID}`)
    expectWholeRead('select:treatment_plans', 'GET')

    resetSeen()
    await app.request(`/api/treatment-plans/${ID}`, {
      method: 'PATCH',
      headers: csrf,
      body: JSON.stringify({ title: 'A new title' }),
    })
    expectWholeRead('select:treatment_plans', 'PATCH')

    resetSeen()
    await app.request(`/api/treatment-plans/${ID}`, { method: 'DELETE', headers: csrf })
    expectWholeRead('query:treatmentPlans.findFirst', 'DELETE')
  })
})

// ── X-rays ───────────────────────────────────────────────────────────────────

describe('X-rays: the clinic-wide list, an X-ray by its id and the share door hide an archived patient from a non-administrator', () => {
  it.each(
    NON_ADMINS
  )('GET /api/xrays leaves archived patients’ X-rays out for the %s, and so does its total', async (role) => {
    signInAs(role)

    const res = await app.request('/api/xrays?origin=internal')

    expect(res.status).toBe(200)
    const where = whereOf('query:xrayRecords.findMany')
    expect(where).toMatch(hidesChildOf('xray_records'))
    expect(where).toContain('"xray_records"."origin" = $')
    expect(whereOf('select:xray_records')).toMatch(hidesChildOf('xray_records'))
  })

  it('GET /api/xrays for the Administrator keeps every patient, and its total', async () => {
    signInAs('admin')

    const res = await app.request('/api/xrays')

    expect(res.status).toBe(200)
    expectWholeRead('query:xrayRecords.findMany', 'admin')
    expectWholeRead('select:xray_records', 'admin')
  })

  it.each(
    NON_ADMINS
  )('GET /api/xrays/:id reads the X-ray through the condition for the %s: a hidden one is the route’s own 404', async (role) => {
    signInAs(role)

    const res = await app.request(`/api/xrays/${ID}`)

    const where = whereOf('query:xrayRecords.findFirst')
    expect(where).toMatch(hidesChildOf('xray_records'))
    expect(where).toContain('"xray_records"."id" = $')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  it('GET /api/xrays/:id for the Administrator is the plain read by id', async () => {
    signInAs('admin')

    await app.request(`/api/xrays/${ID}`)

    expect(whereOf('query:xrayRecords.findFirst')).toContain('"xray_records"."id" = $')
    expectWholeRead('query:xrayRecords.findFirst', 'admin')
  })

  it.each(
    NON_ADMINS
  )('PATCH and DELETE /api/xrays/:id reach only a visible X-ray for the %s', async (role) => {
    signInAs(role)

    const patch = await app.request(`/api/xrays/${ID}`, {
      method: 'PATCH',
      headers: csrf,
      body: JSON.stringify({ notes: 'a note' }),
    })
    expect(whereOf('update:xray_records')).toMatch(hidesChildOf('xray_records'))
    expect(patch.status).toBe(404)

    const remove = await app.request(`/api/xrays/${ID}`, { method: 'DELETE', headers: csrf })
    expect(whereOf('delete:xray_records')).toMatch(hidesChildOf('xray_records'))
    expect(remove.status).toBe(404)
  })

  it('PATCH and DELETE /api/xrays/:id for the Administrator reach any X-ray', async () => {
    signInAs('admin')

    await app.request(`/api/xrays/${ID}`, {
      method: 'PATCH',
      headers: csrf,
      body: JSON.stringify({ notes: 'a note' }),
    })
    await app.request(`/api/xrays/${ID}`, { method: 'DELETE', headers: csrf })

    expectWholeRead('update:xray_records', 'PATCH')
    expectWholeRead('delete:xray_records', 'DELETE')
  })

  it.each(
    NON_ADMINS
  )('POST /api/xrays/share finds the X-rays to share through the condition for the %s: a hidden one is not found', async (role) => {
    signInAs(role)

    const res = await app.request('/api/xrays/share', {
      method: 'POST',
      headers: csrf,
      body: JSON.stringify({ xrayRecordIds: [ID], recipientName: 'Dr Mensah' }),
    })

    const where = whereOf('select:xray_records')
    expect(where).toMatch(hidesChildOf('xray_records'))
    expect(where).toContain('"xray_records"."id" in (')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'No X-ray records found' })
    expect(seen.reads.filter((r) => r.via === 'insert:xray_share_links')).toEqual([])
  })

  it('POST /api/xrays/share for the Administrator finds the X-rays by id alone', async () => {
    signInAs('admin')

    await app.request('/api/xrays/share', {
      method: 'POST',
      headers: csrf,
      body: JSON.stringify({ xrayRecordIds: [ID], recipientName: 'Dr Mensah' }),
    })

    expectWholeRead('select:xray_records', 'admin')
  })

  // ── Fix round 1, I-1: the link holds the ids that were FOUND, never the ids that were asked for ────────────
  //
  // The read was filtered but the link was built from the request, so a mixed list (a visible X-ray plus an
  // archived patient's) stored BOTH ids, and the public verify route then returned the hidden image's address
  // to the outside recipient. The stand-in answers only the rows the caller may see, as the database does.
  describe('the share link is made only from X-rays that were found', () => {
    const VISIBLE_XRAY = '22222222-2222-4222-8222-222222222222'
    const HIDDEN_XRAY = '33333333-3333-4333-8333-333333333333'
    const SAME_PATIENT_XRAY = '44444444-4444-4444-8444-444444444444'
    const PATIENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const OTHER_PATIENT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

    const share = (xrayRecordIds: string[]) =>
      app.request('/api/xrays/share', {
        method: 'POST',
        headers: csrf,
        body: JSON.stringify({ xrayRecordIds, recipientName: 'Dr Mensah' }),
      })

    const linkIsMade = () => {
      seen.answers['insert:xray_share_links'] = [
        { id: 'link-1', expiresAt: new Date('2031-01-01T00:00:00Z') },
      ]
    }

    /** The ids the link was stored with. */
    const storedIds = () =>
      (valuesOf('insert:xray_share_links') as { xrayRecordIds: string[] }).xrayRecordIds

    /** The audit row the share route wrote (`createAuditLog` is a stand-in here): one call, about this link. */
    const shareAudit = () => {
      const calls = vi.mocked(createAuditLog).mock.calls
      expect(calls, 'the share link writes one audit row').toHaveLength(1)
      const [, entry] = calls[0]
      expect(entry).toMatchObject({ module: 'xrays', action: 'create', entityId: 'link-1' })
      return entry
    }

    it.each(
      NON_ADMINS
    )('a MIXED list (one X-ray the %s may see, one an archived patient’s) is refused whole: nothing is stored', async (role) => {
      signInAs(role)
      linkIsMade()
      // The database answers only the visible row: the archived patient's X-ray is not found for this caller.
      seen.answers['select:xray_records'] = [{ id: VISIBLE_XRAY, patientId: PATIENT }]

      const res = await share([VISIBLE_XRAY, HIDDEN_XRAY])

      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: 'No X-ray records found' })
      expect(seen.reads.filter((r) => r.via === 'insert:xray_share_links')).toEqual([])
    })

    it.each(
      NON_ADMINS
    )('a list of X-rays the %s may all see is still shared, and the link holds exactly those ids', async (role) => {
      signInAs(role)
      linkIsMade()
      seen.answers['select:xray_records'] = [
        { id: VISIBLE_XRAY, patientId: PATIENT },
        { id: SAME_PATIENT_XRAY, patientId: PATIENT },
      ]

      const res = await share([VISIBLE_XRAY, SAME_PATIENT_XRAY])

      expect(res.status).toBe(200)
      expect(valuesOf('insert:xray_share_links')).toMatchObject({
        patientId: PATIENT,
        xrayRecordIds: [VISIBLE_XRAY, SAME_PATIENT_XRAY],
      })
      // The audit row counts the X-rays that were stored (read from the audit call, not worked out from the request).
      expect(storedIds()).toHaveLength(2)
      expect(shareAudit().changes?.xrayCount).toBe(storedIds().length)
    })

    it('an id named twice counts once: the link holds it once, and so does the audit row’s count', async () => {
      signInAs('receptionist')
      linkIsMade()
      seen.answers['select:xray_records'] = [{ id: VISIBLE_XRAY, patientId: PATIENT }]

      const res = await share([VISIBLE_XRAY, VISIBLE_XRAY])

      expect(res.status).toBe(200)
      expect(valuesOf('insert:xray_share_links')).toMatchObject({ xrayRecordIds: [VISIBLE_XRAY] })
      // Stored once, counted once: two ids were asked for, one X-ray was found and kept.
      expect(storedIds()).toHaveLength(1)
      expect(shareAudit().changes?.xrayCount).toBe(storedIds().length)
    })

    it('an id that names no X-ray at all refuses the list for the Administrator too', async () => {
      signInAs('admin')
      linkIsMade()
      seen.answers['select:xray_records'] = [{ id: VISIBLE_XRAY, patientId: PATIENT }]

      const res = await share([VISIBLE_XRAY, HIDDEN_XRAY])

      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: 'No X-ray records found' })
      expect(seen.reads.filter((r) => r.via === 'insert:xray_share_links')).toEqual([])
    })

    it('the Administrator shares a list whose X-rays are all found, and the same-patient rule still holds', async () => {
      signInAs('admin')
      linkIsMade()
      seen.answers['select:xray_records'] = [
        { id: VISIBLE_XRAY, patientId: PATIENT },
        { id: HIDDEN_XRAY, patientId: PATIENT },
      ]

      const ok = await share([VISIBLE_XRAY, HIDDEN_XRAY])
      expect(ok.status).toBe(200)
      expect(valuesOf('insert:xray_share_links')).toMatchObject({
        xrayRecordIds: [VISIBLE_XRAY, HIDDEN_XRAY],
      })

      resetSeen()
      linkIsMade()
      seen.answers['select:xray_records'] = [
        { id: VISIBLE_XRAY, patientId: PATIENT },
        { id: HIDDEN_XRAY, patientId: OTHER_PATIENT },
      ]
      const refused = await share([VISIBLE_XRAY, HIDDEN_XRAY])
      expect(refused.status).toBe(400)
      expect(await refused.json()).toEqual({ error: 'All X-rays must belong to the same patient' })
      expect(seen.reads.filter((r) => r.via === 'insert:xray_share_links')).toEqual([])
    })
  })
})

// ── Medical records by their own id ──────────────────────────────────────────

describe('medical records: a record by its own id is hidden from a non-administrator when its patient is archived', () => {
  it.each(
    NON_ADMINS
  )('GET, PATCH and DELETE /api/medical-records/:id find the record through the condition for the %s', async (role) => {
    signInAs(role)
    // DELETE is the doctor's or the Administrator's: the role lookup answers "doctor" so the read is reached.
    seen.answers['query:user.findFirst'] = { role: { id: 'doctor' } }

    const calls: Array<[string, unknown?]> = [['GET'], ['PATCH', { notes: 'a note' }], ['DELETE']]
    for (const [method, body] of calls) {
      seen.reads.length = 0
      const res = await app.request(`/api/medical-records/${ID}`, {
        method,
        headers: csrf,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })

      const where = whereOf('query:medicalRecords.findFirst')
      expect(where, `${role} ${method}`).toMatch(hidesChildOf('medical_records'))
      expect(where, `${role} ${method}`).toContain('"medical_records"."id" = $')
      expect(res.status, `${role} ${method}`).toBe(404)
    }
  })

  it('GET, PATCH and DELETE /api/medical-records/:id for the Administrator read the record by id alone', async () => {
    signInAs('admin')
    seen.answers['query:user.findFirst'] = { role: { id: 'admin' } }

    for (const [method, body] of [['GET'], ['PATCH', { notes: 'a note' }], ['DELETE']] as Array<
      [string, unknown?]
    >) {
      seen.reads.length = 0
      await app.request(`/api/medical-records/${ID}`, {
        method,
        headers: csrf,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })

      expectWholeRead('query:medicalRecords.findFirst', method)
    }
  })
})

// ── Consent forms ────────────────────────────────────────────────────────────

describe('consent forms: the signed list, a signed form by its id and "Consent due" hide an archived patient from a non-administrator', () => {
  it.each(
    NON_ADMINS
  )('GET /api/consent-forms/signed leaves archived patients’ forms out for the %s', async (role) => {
    signInAs(role)

    const res = await app.request('/api/consent-forms/signed')

    expect(res.status).toBe(200)
    expect(whereOf('select:signed_consent_forms')).toMatch(hidesChildOf('signed_consent_forms'))
  })

  it('GET /api/consent-forms/signed for the Administrator keeps every form', async () => {
    signInAs('admin')

    await app.request('/api/consent-forms/signed')

    expectWholeRead('select:signed_consent_forms', 'admin')
  })

  it.each(
    NON_ADMINS
  )('GET /api/consent-forms/signed/:id reads the form through the condition for the %s: a hidden one is the route’s own 404', async (role) => {
    signInAs(role)

    const res = await app.request(`/api/consent-forms/signed/${ID}`)

    const where = whereOf('select:signed_consent_forms')
    expect(where).toMatch(hidesChildOf('signed_consent_forms'))
    expect(where).toContain('"signed_consent_forms"."id" = $')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  it('GET /api/consent-forms/signed/:id for the Administrator is the plain read by id', async () => {
    signInAs('admin')

    await app.request(`/api/consent-forms/signed/${ID}`)

    expectWholeRead('select:signed_consent_forms', 'admin')
  })

  /** One active, signature-bearing template, so the list goes on to ask which patients are in scope. */
  const oneRequiredTemplate = () => {
    seen.answers['select:consent_form_templates'] = [
      {
        templateId: 't-1',
        templateName: 'General consent',
        category: null,
        requiresWitness: false,
      },
    ]
  }

  it.each(
    NON_ADMINS
  )('GET /api/consent-forms/pending leaves archived patients out of "Consent due" for the %s (the default: patients with a visit to come)', async (role) => {
    signInAs(role)
    oneRequiredTemplate()

    const res = await app.request('/api/consent-forms/pending')

    expect(res.status).toBe(200)
    expect(whereOf('select:appointments')).toMatch(ACTIVE_PATIENT)
  })

  it.each(
    NON_ADMINS
  )('GET /api/consent-forms/pending?upcomingOnly=false leaves them out too for the %s (every patient)', async (role) => {
    signInAs(role)
    oneRequiredTemplate()

    const res = await app.request('/api/consent-forms/pending?upcomingOnly=false')

    expect(res.status).toBe(200)
    expect(whereOf('select:patients')).toMatch(ACTIVE_PATIENT)
  })

  it('GET /api/consent-forms/pending for the Administrator keeps every patient, in both scopes', async () => {
    signInAs('admin')
    oneRequiredTemplate()

    await app.request('/api/consent-forms/pending')
    expectWholeRead('select:appointments', 'default scope')

    seen.reads.length = 0
    await app.request('/api/consent-forms/pending?upcomingOnly=false')
    expectWholeRead('select:patients', 'every patient')
  })
})

// ── The orthodontic consent list ─────────────────────────────────────────────

describe('GET /api/ortho-consent: the orthodontic patients’ list hides an archived patient from a non-administrator', () => {
  it.each(
    NON_ADMINS
  )('leaves them out for the %s, keeping the search and the Ortho tag', async (role) => {
    signInAs(role)

    const res = await app.request('/api/ortho-consent?searchTerm=ama')

    expect(res.status).toBe(200)
    const where = whereOf('select:patients')
    expect(where).toMatch(ACTIVE_PATIENT)
    expect(where).toContain('ilike')
    expect(where).toContain('patient_tag_links')
  })

  it('keeps every patient for the Administrator', async () => {
    signInAs('admin')

    const res = await app.request('/api/ortho-consent')

    expect(res.status).toBe(200)
    expectWholeRead('select:patients', 'admin')
  })
})

// ── Document instances ───────────────────────────────────────────────────────

describe('document instances: the list and an instance by its id hide an archived patient’s documents from a non-administrator', () => {
  it.each(
    NON_ADMINS
  )('GET /api/documents/instances leaves the documents of an archived patient out for the %s', async (role) => {
    signInAs(role)

    const res = await app.request('/api/documents/instances')

    expect(res.status).toBe(200)
    expect(whereOf('select:document_instances')).toMatch(
      hidesChildOf('document_instances', 'subjectId')
    )
  })

  it('GET /api/documents/instances keeps the subject filter beside the condition', async () => {
    signInAs('receptionist')

    await app.request(`/api/documents/instances?subjectType=staff&subjectId=${ID}`)

    const where = whereOf('select:document_instances')
    expect(where).toMatch(hidesChildOf('document_instances', 'subjectId'))
    expect(where).toContain('"document_instances"."subjectType" = $')
  })

  it('GET /api/documents/instances for the Administrator keeps every document', async () => {
    signInAs('admin')

    await app.request('/api/documents/instances')

    expectWholeRead('select:document_instances', 'admin')
  })

  it.each(
    NON_ADMINS
  )('GET /api/documents/instances/:id reads the instance through the condition for the %s: a hidden one is the route’s own 404', async (role) => {
    signInAs(role)

    const res = await app.request(`/api/documents/instances/${ID}`)

    const where = whereOf('select:document_instances')
    expect(where).toMatch(hidesChildOf('document_instances', 'subjectId'))
    expect(where).toContain('"document_instances"."id" = $')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  it('GET /api/documents/instances/:id for the Administrator is the plain read by id', async () => {
    signInAs('admin')

    await app.request(`/api/documents/instances/${ID}`)

    expectWholeRead('select:document_instances', 'admin')
  })
})
