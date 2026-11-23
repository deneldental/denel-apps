/**
 * Task 8.15 (P2-68) — a visit completed while its estimate was still awaited.
 *
 * A visit that was routed to the doctor for an estimate stays `awaiting_estimate` until the doctor makes
 * one. If the visit is completed first, the day's list kept saying "Needs estimate" on a Done row with
 * nothing to press: Skip and Send to doctor are hidden once the visit is done, and Create invoice
 * answered 409 ESTIMATE_PENDING. The doctor (or reception) who completes the visit has decided there is
 * no estimate to wait for, so the same write now returns it to reception-direct: `requiresEstimate`
 * false, `estimateStatus` empty, and Create invoice works. One helper, `estimateFieldsOnCompletion`
 * (`lib/appointment-status.ts`), decides it for the two routes that can complete a visit:
 * `PATCH /api/appointment-workflow/:id/transition` and `PATCH /api/appointments/:id`.
 *
 * A visit whose estimate is READY (a draft exists) is left alone: reception can still confirm it from the
 * Done row. A visit that never needed an estimate, or whose estimate is already invoiced, changes nothing.
 *
 * Real stack: the real app, real signed-in roles, a real database. Only SMS and Google Calendar are
 * stubbed.
 *
 * ── Safety ── commits fixtures; local Postgres only. Patients are named `IT …`, so
 * `sweepLeakedFixtures` removes them (their visits, invoices and ledger entries go with them); the
 * doctor, the specialist, the service and the logins are deleted in `afterAll`.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/visit-completion-estimate.test.ts
 */
import { eq, inArray } from 'drizzle-orm'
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
import { appointments, doctors, invoices, patients, specialists } from '../../src/db/schema'
import { createEstimateDraft } from '../../src/lib/estimate-service'
import { getOrCreatePeriodFor } from '../../src/lib/period-service'
import {
  type CatalogService,
  deleteCatalogServices,
  makeCatalogService,
  sweepLeakedCatalogServices,
  sweepLeakedFixtures,
} from './_fixtures'
import {
  callAs,
  createLoginUser,
  deleteLoginUsers,
  hasBackendSecrets,
  isLocalDb,
  localDb,
  signInAs,
  type TestApp,
} from './_session'

const skip = !(isLocalDb && hasBackendSecrets)
const db = localDb() as DB
const TAG = `vce-${Date.now()}`

type Role = 'receptionist' | 'admin'
const ROLE_ID: Record<Role, string> = { receptionist: 'receptionist', admin: 'admin' }

let app: TestApp
const userIds: string[] = []
const userOf = {} as Record<Role, string>
const cookies = {} as Record<Role, string>
let specialistId = ''
let doctorRowId = ''
let service: CatalogService
let patientId = ''
let count = 0

type Json = { [key: string]: unknown }
const call = (role: Role, method: string, path: string, body?: unknown) =>
  callAs(app, 'portal', cookies[role], method, path, body)
const data = (j: Record<string, unknown> | null) => (j?.data ?? null) as Json | null

/** A visit of the fixture patient that has arrived today, with the estimate state given. */
async function visit(over: Partial<typeof appointments.$inferInsert> = {}) {
  const [a] = await db
    .insert(appointments)
    .values({
      patientId,
      doctorId: doctorRowId,
      date: new Date(),
      status: 'checked_in',
      checkedInAt: new Date(),
      type: 'consultation',
      ...over,
    })
    .returning()
  return a
}
/** A visit routed to the doctor, whose estimate nobody has made. */
const awaiting = (over: Partial<typeof appointments.$inferInsert> = {}) =>
  visit({ requiresEstimate: true, estimateStatus: 'awaiting_estimate', ...over })

const row = async (id: string) =>
  (await db.select().from(appointments).where(eq(appointments.id, id)))[0]

/** Complete a visit through the workflow's transition, or through the raw edit. */
const completeByTransition = (id: string) =>
  call('receptionist', 'PATCH', `/api/appointment-workflow/${id}/transition`, {
    action: 'complete',
  })
const completeByEdit = (id: string) =>
  call('receptionist', 'PATCH', `/api/appointments/${id}`, { data: { status: 'completed' } })

describe.skipIf(skip)(
  'Task 8.15 — completing a visit that still awaits an estimate (local Postgres)',
  () => {
    beforeAll(async () => {
      vi.stubEnv('NODE_ENV', 'development')
      const { validateBackendEnv } = await import('../../src/config/env')
      validateBackendEnv()
      app = (await import('../../src/app')).app as unknown as TestApp
      await sweepLeakedFixtures()
      await sweepLeakedCatalogServices(db)
      await getOrCreatePeriodFor(db, new Date())

      for (const role of Object.keys(ROLE_ID) as Role[]) {
        const email = `${role}-${TAG}@vce.test`
        const id = await createLoginUser(db, {
          email,
          name: `VCE ${role} ${TAG}`,
          roleId: ROLE_ID[role],
          baRole: role === 'admin' ? 'admin' : undefined,
        })
        userIds.push(id)
        userOf[role] = id
        cookies[role] = await signInAs(app, email, 'portal')
      }
      const [spec] = await db
        .insert(specialists)
        .values({ name: `IT VCE doctor ${TAG}`, defaultCommissionRate: 0, withholdingTaxRate: 0 })
        .returning({ id: specialists.id })
      specialistId = spec.id
      const [doc] = await db
        .insert(doctors)
        .values({ specialistId, specialty: 'General Dentistry' })
        .returning({ id: doctors.id })
      doctorRowId = doc.id
      service = await makeCatalogService(db, { userId: userOf.admin, amount: 15000 })
      const [p] = await db
        .insert(patients)
        .values({
          name: `IT VCE ${TAG} ${++count}`,
          dob: new Date('1990-01-01'),
          gender: 'other',
          phone: '0240000095',
        })
        .returning({ id: patients.id })
      patientId = p.id
    }, 180_000)

    afterAll(async () => {
      vi.unstubAllEnvs()
      if (skip || !db) return
      await sweepLeakedFixtures()
      if (doctorRowId) await db.delete(doctors).where(eq(doctors.id, doctorRowId))
      if (specialistId) await db.delete(specialists).where(inArray(specialists.id, [specialistId]))
      if (service) await deleteCatalogServices(db, [service])
      await deleteLoginUsers(db, userIds)
    })

    it('completing a visit that still awaits an estimate routes it back to reception-direct (transition)', async () => {
      const v = await awaiting()

      const res = await completeByTransition(v.id)

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      expect(data(res.json)).toMatchObject({
        status: 'completed',
        requiresEstimate: false,
        estimateStatus: null,
      })
      expect(await row(v.id)).toMatchObject({
        status: 'completed',
        requiresEstimate: false,
        estimateStatus: null,
      })
    })

    it('completing a visit that still awaits an estimate routes it back to reception-direct (PATCH)', async () => {
      const v = await awaiting({ status: 'in_chair' })

      const res = await completeByEdit(v.id)

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      expect(await row(v.id)).toMatchObject({
        status: 'completed',
        requiresEstimate: false,
        estimateStatus: null,
      })
    })

    it('a visit whose estimate draft is ready is left alone when completed', async () => {
      for (const complete of [completeByTransition, completeByEdit]) {
        const v = await awaiting()
        await createEstimateDraft(
          db,
          { appointmentId: v.id, lines: [{ serviceId: service.serviceId }] },
          userOf.admin
        )
        expect((await row(v.id)).estimateStatus).toBe('estimate_ready')

        const res = await complete(v.id)

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        // Reception can still confirm it from the Done row.
        expect(await row(v.id)).toMatchObject({
          status: 'completed',
          requiresEstimate: true,
          estimateStatus: 'estimate_ready',
        })
        const drafts = await db.select().from(invoices).where(eq(invoices.appointmentId, v.id))
        expect(drafts.map((i) => i.status)).toEqual(['draft'])
      }
    })

    it('a visit completed from awaiting_estimate can then be invoiced with Create invoice', async () => {
      const v = await awaiting()
      // The stuck state: while the estimate is awaited, there is nothing to invoice.
      const before = await call('receptionist', 'POST', `/api/worklist/${v.id}/invoice`, {
        lines: [{ serviceId: service.serviceId }],
      })
      expect(before.status).toBe(409)
      expect(before.json?.code).toBe('ESTIMATE_PENDING')

      expect((await completeByTransition(v.id)).status).toBe(200)
      const res = await call('receptionist', 'POST', `/api/worklist/${v.id}/invoice`, {
        lines: [{ serviceId: service.serviceId }],
      })

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      expect(data(res.json)).toMatchObject({ status: 'issued', total: 15000 })
      const after = await row(v.id)
      expect(after.estimateStatus).toBe('invoiced')
      // Not an estimate visit: the weekly report's "estimates invoiced" never counts it.
      expect(after.requiresEstimate).toBe(false)
    })

    it('completing an ordinary visit changes no estimate field', async () => {
      const plain = await visit({ requiresEstimate: false, estimateStatus: null })
      const confirmed = await visit({ requiresEstimate: true, estimateStatus: 'invoiced' })
      const walkIn = await visit({ requiresEstimate: false, estimateStatus: 'invoiced' })

      for (const v of [plain, confirmed, walkIn]) {
        const res = await completeByTransition(v.id)
        expect(res.status, JSON.stringify(res.json)).toBe(200)
        const after = await row(v.id)
        expect(after.status).toBe('completed')
        expect(after.requiresEstimate).toBe(v.requiresEstimate)
        expect(after.estimateStatus).toBe(v.estimateStatus)
      }
    })

    it('no other move touches the estimate: checking in and seating leave an awaited estimate awaited', async () => {
      const v = await awaiting({ status: 'checked_in' })

      const seated = await call(
        'receptionist',
        'PATCH',
        `/api/appointment-workflow/${v.id}/transition`,
        {
          action: 'seat',
        }
      )

      expect(seated.status, JSON.stringify(seated.json)).toBe(200)
      expect(await row(v.id)).toMatchObject({
        status: 'in_chair',
        requiresEstimate: true,
        estimateStatus: 'awaiting_estimate',
      })
    })
  }
)
