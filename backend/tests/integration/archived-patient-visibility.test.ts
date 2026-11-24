/**
 * Task 8.20-B1 — an archived patient is visible only to an Administrator, enforced on the server.
 *
 * The owner decided it on 2026-11-23 ("We agreed that will only be visible to Admin"), and until then
 * nothing enforced it: a receptionist who knew (or was linked to) an archived patient's id read the whole
 * record, the patient's cases, payments and visits, and the Archived view listed them. The guard
 * (`lib/patient-visibility.ts`, registered once in `app.ts`) answers 404 "Patient not found" for a request
 * that names an archived patient in its path or query, to everyone but an Administrator; the Archived view
 * is a 403 for them; archive and restore are the Administrator's.
 *
 * Real stack: the real app, real signed-in roles, a real database, so the 404 is what a browser would get
 * and "the route would have served it" is proved by the Administrator reading the very same URL. Only SMS and
 * Google Calendar are stubbed. This file asks about the DOORS (a patient id in the path or the query); the
 * lists, counts and alerts that still show an archived patient are Task 8.20-B2 and are NOT pinned here.
 *
 * ── Safety ── commits fixtures; local Postgres only. Patients are named `IT …` so `sweepLeakedFixtures`
 * removes them (their visits, tag links and ledger rows with them) afterwards.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/archived-patient-visibility.test.ts
 */
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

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

import type { DB } from '../../src/db'
import {
  appointments,
  doctors,
  patients,
  patientTagLinks,
  patientTags,
  specialists,
} from '../../src/db/schema'
import { sweepLeakedFixtures } from './_fixtures'
import {
  callAs,
  createLoginUser,
  deleteLoginUsers,
  hasBackendSecrets,
  INTERFACES,
  type Interface,
  isLocalDb,
  localDb,
  signInAs,
  type TestApp,
} from './_session'

const skip = !(isLocalDb && hasBackendSecrets)
const db = localDb() as DB

const TAG = `archvis-${Date.now()}`

type Role = 'receptionist' | 'doctor' | 'admin' | 'lab'
const ROLE_ID: Record<Role, string> = {
  receptionist: 'receptionist',
  doctor: 'doctor',
  admin: 'admin',
  lab: 'lab_technician',
}
// A lab technician signs in to the Team app only.
const IFACE: Record<Role, Interface> = {
  receptionist: 'portal',
  doctor: 'portal',
  admin: 'portal',
  lab: 'pwa',
}

let app: TestApp
const userIds: string[] = []
const userOf = {} as Record<Role, string>
const cookies = {} as Record<Role, string>
let activeId: string
let archivedId: string
let doctorRowId: string
let specialistId: string
let tagId: string

const call = (role: Role, method: string, path: string, body?: unknown) =>
  callAs(app, IFACE[role], cookies[role], method, path, body)

type Json = { [key: string]: unknown }
const rows = (j: Record<string, unknown> | null) => (j?.data ?? []) as Json[]

/** The exact answer the patients route gives for a patient that does not exist. */
const NOT_FOUND = { error: 'Patient not found' }

/**
 * What can end the tail of a door. `.` does not match a line terminator, so a door regex ending in `(?:/.*)?$`
 * read no patient from a path ending in one while Hono still routed it (review I-1).
 */
const TERMINATORS: Record<string, string> = {
  'a line feed': '%0A',
  'a carriage return': '%0D',
  'a line separator (U+2028)': '%E2%80%A8',
  'a paragraph separator (U+2029)': '%E2%80%A9',
  'a line feed and more text': '%0Ax',
}

/** Every spelling Postgres reads as the same uuid: a guard that compares text would be walked round. */
function spellings(id: string): Record<string, string> {
  const bare = id.replaceAll('-', '')
  return {
    'in capitals': id.toUpperCase(),
    'without hyphens': bare,
    'in braces': `%7B${id}%7D`,
    'with a hyphen after every four digits': (bare.match(/.{4}/g) as string[]).join('-'),
  }
}

describe.skipIf(skip)('an archived patient is visible only to an Administrator', () => {
  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const { validateBackendEnv } = await import('../../src/config/env')
    validateBackendEnv()
    app = (await import('../../src/app')).app as unknown as TestApp
    await sweepLeakedFixtures()

    for (const role of Object.keys(ROLE_ID) as Role[]) {
      const email = `${role}-${TAG}@archvis.test`
      const id = await createLoginUser(db, {
        email,
        name: `ArchVis ${role} ${TAG}`,
        roleId: ROLE_ID[role],
        baRole: role === 'admin' ? 'admin' : undefined,
      })
      userIds.push(id)
      userOf[role] = id
      cookies[role] = await signInAs(app, email, IFACE[role])
    }

    const mk = async (label: string, extra: Partial<typeof patients.$inferInsert> = {}) => {
      const [p] = await db
        .insert(patients)
        .values({
          name: `IT ArchVis ${label} ${TAG}`,
          dob: new Date('1990-01-01'),
          gender: 'other',
          ...extra,
        })
        .returning({ id: patients.id })
      return p.id
    }
    activeId = await mk('active')
    archivedId = await mk('archived', {
      archived: true,
      archivedAt: new Date(),
      archivedBy: userOf.admin,
    })

    // A visit each, so "the Administrator reads it" is a row and not an empty list.
    const [spec] = await db
      .insert(specialists)
      .values({ name: `IT ArchVis doctor ${TAG}`, defaultCommissionRate: 0, withholdingTaxRate: 0 })
      .returning({ id: specialists.id })
    specialistId = spec.id
    const [doc] = await db
      .insert(doctors)
      .values({ specialistId, specialty: 'General Dentistry' })
      .returning({ id: doctors.id })
    doctorRowId = doc.id
    for (const patientId of [activeId, archivedId]) {
      await db.insert(appointments).values({
        patientId,
        doctorId: doctorRowId,
        date: new Date(Date.now() + 86_400_000),
        status: 'scheduled',
        type: 'consultation',
      })
    }

    // One tag carried by both, for the Archived view's chip counts.
    const [tag] = await db
      .insert(patientTags)
      .values({ name: `IT ArchVis tag ${TAG}`, color: 'slate' })
      .returning({ id: patientTags.id })
    tagId = tag.id
    await db.insert(patientTagLinks).values([
      { patientId: activeId, tagId },
      { patientId: archivedId, tagId },
    ])
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (skip) return
    // Deleting the tag takes its links with it; the sweeper takes the `IT …` patients and their visits.
    if (tagId) await db.delete(patientTags).where(eq(patientTags.id, tagId))
    await sweepLeakedFixtures()
    if (doctorRowId) await db.delete(doctors).where(eq(doctors.id, doctorRowId))
    if (specialistId) await db.delete(specialists).where(eq(specialists.id, specialistId))
    await deleteLoginUsers(db, userIds)
  })

  // ── The doors: a patient id in the path ────────────────────────────────────

  describe.each(['receptionist', 'doctor'] as const)('as the %s', (role) => {
    it('GET /api/patients/:id is the patient for an active one and "Patient not found" for an archived one', async () => {
      const active = await call(role, 'GET', `/api/patients/${activeId}`)
      expect(active.status, JSON.stringify(active.json)).toBe(200)
      expect((active.json?.data as Json).id).toBe(activeId)

      const archived = await call(role, 'GET', `/api/patients/${archivedId}`)
      expect(archived.status).toBe(404)
      // The very body the route gives a patient that does not exist: nothing says "archived".
      expect(archived.json).toEqual(NOT_FOUND)
      expect(JSON.stringify(archived.json)).not.toContain('archiv')
    })

    it('the patient-keyed reads and writes answer 404 for an archived patient and are served for an active one', async () => {
      const doors: Array<[string, string]> = [
        ['GET', `/api/patient-cases/patient/${archivedId}`],
        ['GET', `/api/medical-records/patient/${archivedId}`],
        ['GET', `/api/patients/${archivedId}/summary`],
        ['PATCH', `/api/patients/${archivedId}`],
        ['POST', `/api/patients/${archivedId}/reset-pwa-devices`],
      ]
      if (role === 'receptionist') {
        doors.push(['GET', `/api/payments/patient/${archivedId}`])
        doors.push(['GET', `/api/wallet/patient/${archivedId}`])
        doors.push(['GET', `/api/invoices/patient/${archivedId}`])
      }
      for (const [method, path] of doors) {
        const res = await call(role, method, path, method === 'GET' ? undefined : {})
        expect(res.status, `${method} ${path}`).toBe(404)
        expect(res.json, `${method} ${path}`).toEqual(NOT_FOUND)
      }

      // Control: for an ACTIVE patient the same doors reach the route. Where the role holds the permission
      // it is served (so the 404 above is the archived flag, not a door that never worked)...
      const served = [
        `/api/patient-cases/patient/${activeId}`,
        `/api/medical-records/patient/${activeId}`,
      ]
      if (role === 'receptionist') served.push(`/api/payments/patient/${activeId}`)
      for (const path of served) {
        const res = await call(role, 'GET', path)
        expect(res.status, `GET ${path} → ${JSON.stringify(res.json)}`).toBe(200)
      }
      // ...and every other read answers for itself, never with the guard's "Patient not found".
      for (const [, path] of doors.filter(([method]) => method === 'GET')) {
        const res = await call(role, 'GET', path.replace(archivedId, activeId))
        expect(res.json, `GET ${path}`).not.toEqual(NOT_FOUND)
      }
    })

    it('the same holds for a patient id in the query: GET /api/appointments?patientId=', async () => {
      const archived = await call(role, 'GET', `/api/appointments?patientId=${archivedId}`)
      expect(archived.status).toBe(404)
      expect(archived.json).toEqual(NOT_FOUND)

      const active = await call(role, 'GET', `/api/appointments?patientId=${activeId}`)
      expect(active.status, JSON.stringify(active.json)).toBe(200)
      expect(rows(active.json).map((a) => a.patientId)).toEqual([activeId])
    })

    it('answers 404 for every spelling Postgres reads as the archived patient’s id, and the route would have served each', async () => {
      for (const [how, spelled] of Object.entries(spellings(archivedId))) {
        const asked = await call(role, 'GET', `/api/patients/${spelled}`)
        expect(asked.status, `${how}: ${spelled}`).toBe(404)
        expect(asked.json, how).toEqual(NOT_FOUND)

        // The Administrator is not guarded: the route itself serves this URL, so it is the guard that held.
        const admin = await call('admin', 'GET', `/api/patients/${spelled}`)
        expect(admin.status, `${how} as an Administrator`).toBe(200)
        expect((admin.json?.data as Json).id).toBe(archivedId)
      }
      // …and in the query.
      for (const [how, spelled] of Object.entries(spellings(archivedId))) {
        const asked = await call(role, 'GET', `/api/appointments?patientId=${spelled}`)
        expect(asked.status, `${how} in the query`).toBe(404)
      }
    })

    it('a line terminator in the tail of a door is no way round: DELETE /api/patient-tags/patient/:id/:tag%0A is a 404 for an archived patient', async () => {
      // The tag is a parameter, so Hono routes the door whatever follows it; the guard has to read the
      // patient out of the same path (review I-1).
      for (const [how, end] of Object.entries(TERMINATORS)) {
        const res = await call(
          role,
          'DELETE',
          `/api/patient-tags/patient/${archivedId}/${tagId}${end}`
        )
        expect(res.status, how).toBe(404)
        expect(res.json, how).toEqual(NOT_FOUND)
      }
    })

    it('GET /api/patients?archived=true is refused with ADMINISTRATOR_ONLY, and the default list leaves the archived patient out', async () => {
      const view = await call(role, 'GET', `/api/patients?archived=true&q=${TAG}`)
      expect(view.status).toBe(403)
      expect(view.json).toEqual({
        error: 'Only an administrator can see archived patients.',
        code: 'ADMINISTRATOR_ONLY',
      })

      const active = await call(role, 'GET', `/api/patients?q=${TAG}`)
      expect(active.status, JSON.stringify(active.json)).toBe(200)
      expect(rows(active.json).map((p) => p.id)).toEqual([activeId])
    })

    it('cannot archive or restore a patient', async () => {
      // Neither role holds patients:delete; the Administrator-only rule behind it is pinned with a custom
      // role in tests/routes/patients.test.ts. 404 would be the guard, 403 the route: for an ACTIVE patient
      // it is the route's.
      const archive = await call(role, 'POST', `/api/patients/${activeId}/archive`, {})
      expect(archive.status).toBe(403)
      const [row] = await db.select().from(patients).where(eq(patients.id, activeId))
      expect(row.archived).toBe(false)
    })
  })

  // ── Where the guard sits in the middleware chain (review M-1) ──────────────

  describe('the guard sits behind the request-id and CSRF layers', () => {
    const headersOf = (role: Role) => ({
      Origin: INTERFACES[IFACE[role]].origin,
      'X-App-Id': INTERFACES[IFACE[role]].appId,
      Cookie: cookies[role],
    })

    it('a refused call carries a request id, like the answer for a patient that does not exist', async () => {
      const headers = headersOf('receptionist')

      const refused = await app.request(`/api/patients/${archivedId}`, { headers })
      expect(refused.status).toBe(404)
      expect(await refused.json()).toEqual(NOT_FOUND)
      expect(refused.headers.get('x-request-id')).toBeTruthy()

      const missing = await app.request(`/api/patients/${crypto.randomUUID()}`, { headers })
      expect(missing.status).toBe(404)
      expect(await missing.json()).toEqual(NOT_FOUND)
      expect(missing.headers.get('x-request-id')).toBeTruthy()
    })

    it('an unsafe request with no CSRF token is answered by the CSRF layer, so a forged one costs no lookup and learns nothing', async () => {
      const headers = headersOf('receptionist')

      const forged = await app.request(`/api/patients/${archivedId}/archive`, {
        method: 'POST',
        headers,
      })
      expect(forged.status).toBe(403)
      expect(JSON.stringify(await forged.json())).toContain('refreshing')

      // The same forged request for a patient that is not archived gets the very same answer.
      const other = await app.request(`/api/patients/${activeId}/archive`, {
        method: 'POST',
        headers,
      })
      expect(other.status).toBe(403)
      expect(JSON.stringify(await other.json())).toContain('refreshing')
    })
  })

  // ── The Team app: a lab technician is a non-administrator too ───────────────

  describe('as a lab technician in the Team app', () => {
    it('GET /api/labs/cases?patientId= answers 404 for an archived patient and is served for an active one', async () => {
      const archived = await call('lab', 'GET', `/api/labs/cases?patientId=${archivedId}`)
      expect(archived.status).toBe(404)
      expect(archived.json).toEqual(NOT_FOUND)

      const active = await call('lab', 'GET', `/api/labs/cases?patientId=${activeId}`)
      expect(active.status, JSON.stringify(active.json)).toBe(200)
    })
  })

  // ── The Administrator reaches all of it ────────────────────────────────────

  describe('as an Administrator', () => {
    it('reads an archived patient, their cases, payments and visits, exactly like an active one', async () => {
      for (const id of [activeId, archivedId]) {
        for (const path of [
          `/api/patients/${id}`,
          `/api/patients/${id}/summary`,
          `/api/patient-cases/patient/${id}`,
          `/api/payments/patient/${id}`,
          `/api/medical-records/patient/${id}`,
          `/api/appointments?patientId=${id}`,
          `/api/labs/cases?patientId=${id}`,
        ]) {
          const res = await call('admin', 'GET', path)
          expect(res.status, `GET ${path} → ${JSON.stringify(res.json)}`).toBe(200)
        }
      }
      const visits = await call('admin', 'GET', `/api/appointments?patientId=${archivedId}`)
      expect(rows(visits.json).map((a) => a.patientId)).toEqual([archivedId])
    })

    it('GET /api/patients?archived=true lists the archived patient, and the Archived view’s chip counts are the archived ones', async () => {
      const view = await call('admin', 'GET', `/api/patients?archived=true&q=${TAG}&limit=50`)
      expect(view.status, JSON.stringify(view.json)).toBe(200)
      expect(rows(view.json).map((p) => p.id)).toEqual([archivedId])

      // The tag is carried by one archived and one active patient. Each view counts only its own.
      const countOf = (json: Record<string, unknown> | null) =>
        ((json?.tagCounts ?? []) as Array<{ tagId: string; count: number }>).find(
          (t) => t.tagId === tagId
        )?.count
      expect(countOf(view.json)).toBe(1)

      const active = await call('admin', 'GET', `/api/patients?archived=false&q=${TAG}&limit=50`)
      expect(active.status, JSON.stringify(active.json)).toBe(200)
      expect(rows(active.json).map((p) => p.id)).toEqual([activeId])
      expect(countOf(active.json)).toBe(1)
    })
  })

  // ── Archive and restore take effect at once, for everyone ──────────────────

  describe('archive and restore', () => {
    it('an Administrator archives a patient and the receptionist loses sight of them at once; restoring brings them back', async () => {
      const [p] = await db
        .insert(patients)
        .values({
          name: `IT ArchVis lifecycle ${TAG}`,
          dob: new Date('1990-01-01'),
          gender: 'other',
        })
        .returning({ id: patients.id })

      expect((await call('receptionist', 'GET', `/api/patients/${p.id}`)).status).toBe(200)

      const archive = await call('admin', 'POST', `/api/patients/${p.id}/archive`, {})
      expect(archive.status, JSON.stringify(archive.json)).toBe(200)
      const hidden = await call('receptionist', 'GET', `/api/patients/${p.id}`)
      expect(hidden.status).toBe(404)
      expect(hidden.json).toEqual(NOT_FOUND)
      // The Administrator still has them.
      expect((await call('admin', 'GET', `/api/patients/${p.id}`)).status).toBe(200)

      const restore = await call('admin', 'POST', `/api/patients/${p.id}/unarchive`, {})
      expect(restore.status, JSON.stringify(restore.json)).toBe(200)
      expect((await call('receptionist', 'GET', `/api/patients/${p.id}`)).status).toBe(200)
    })
  })
})
