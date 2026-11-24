/**
 * Task 8.21-B, B-3 (register P2-163) — `POST /api/worklist/:id/route` with `requiresEstimate: true` must not
 * send a visit that already has an invoice back to the doctor for an estimate.
 *
 * After Create invoice (INV-2026-00010 part paid, the visit `invoiced`) reception's row still offered "Send to
 * doctor for an estimate"; the route answered 200, put the visit back to `awaiting_estimate`, took View
 * invoice and Collect Payment off the row and let the doctor bill the visit a second time. Now the route runs
 * in a transaction on the visit's locked row and answers 409 VISIT_ALREADY_INVOICED, naming the invoice, when
 * `invoicesOfVisit` (the visit's invoices that are not void) finds one that is not written off; the doctor's
 * Skip (`requiresEstimate: false`) is never refused. DB-free twin: tests/routes/worklist-route-visit.test.ts.
 *
 * Real stack: the real app, real signed-in roles, a real database. Only SMS and Google Calendar are stubbed.
 *
 * ── Safety ── commits fixtures; local Postgres only. Patients are named `IT …`, so `sweepLeakedFixtures`
 * removes them (their visits and invoices go with them); the doctor, the specialist, the service and the
 * logins are deleted in `afterAll`.
 *
 *   cd backend && node ../.superpowers/sdd/production-walkthrough-plan/db-serial.cjs -- node scripts/dev-local.mjs vitest run tests/integration/worklist-route-invoiced-visit.test.ts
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
const TAG = `routevisit-${Date.now()}`

let app: TestApp
const userIds: string[] = []
let adminUser = ''
let receptionCookie = ''
let doctorRowId = ''
let specialistId = ''
let service: CatalogService
let count = 0

async function newPatient(label: string): Promise<string> {
  const [p] = await db
    .insert(patients)
    .values({
      name: `IT RouteVisit ${TAG} ${label} ${++count}`,
      dob: new Date('1990-01-01'),
      gender: 'other',
      phone: '0240000093',
    })
    .returning({ id: patients.id })
  return p.id
}

/** A checked-in visit that came without an estimate (reception-direct): what the Send-to-doctor icon is on. */
async function checkedInVisit(label: string) {
  const patientId = await newPatient(label)
  const [visit] = await db
    .insert(appointments)
    .values({
      patientId,
      doctorId: doctorRowId,
      date: new Date(),
      status: 'checked_in',
      checkedInAt: new Date(),
      type: 'consultation',
      requiresEstimate: false,
      estimateStatus: null,
    })
    .returning()
  return { patientId, visitId: visit.id }
}

/** An invoice linked to the visit (as Create invoice links one), in the status asked for. */
async function invoiceOn(visitId: string, status: string) {
  const { invoice } = await createEstimateDraft(
    db,
    { appointmentId: visitId, lines: [{ serviceId: service.serviceId }] },
    adminUser
  )
  await db.update(invoices).set({ status }).where(eq(invoices.id, invoice.id))
  // The visit is as Create invoice leaves it.
  await db
    .update(appointments)
    .set({ estimateStatus: 'invoiced', requiresEstimate: false })
    .where(eq(appointments.id, visitId))
  return invoice
}

const route = (visitId: string, requiresEstimate: boolean) =>
  callAs(app, 'portal', receptionCookie, 'POST', `/api/worklist/${visitId}/route`, {
    requiresEstimate,
  })
const visitRow = async (id: string) =>
  (await db.select().from(appointments).where(eq(appointments.id, id)))[0]

describe.skipIf(skip)(
  'a visit that has an invoice cannot be sent back to the doctor (local Postgres)',
  () => {
    beforeAll(async () => {
      vi.stubEnv('NODE_ENV', 'development')
      const { validateBackendEnv } = await import('../../src/config/env')
      validateBackendEnv()
      app = (await import('../../src/app')).app as unknown as TestApp
      await sweepLeakedFixtures()
      await sweepLeakedCatalogServices(db)

      for (const [key, roleId, baRole] of [
        ['reception', 'receptionist', undefined],
        ['admin', 'admin', 'admin'],
      ] as const) {
        const email = `${key}-${TAG}@routevisit.test`
        const id = await createLoginUser(db, { email, name: `RouteVisit ${key}`, roleId, baRole })
        userIds.push(id)
        if (key === 'reception') receptionCookie = await signInAs(app, email, 'portal')
        else adminUser = id
      }

      const [spec] = await db
        .insert(specialists)
        .values({
          name: `IT RouteVisit doctor ${TAG}`,
          defaultCommissionRate: 0,
          withholdingTaxRate: 0,
        })
        .returning({ id: specialists.id })
      specialistId = spec.id
      const [doc] = await db
        .insert(doctors)
        .values({ specialistId, specialty: 'General Dentistry' })
        .returning({ id: doctors.id })
      doctorRowId = doc.id
      service = await makeCatalogService(db, { userId: adminUser, amount: 15000 })
    }, 180_000)

    afterAll(async () => {
      vi.unstubAllEnvs()
      if (skip || !db) return
      // The patients go first: their visits and invoices go with them.
      await sweepLeakedFixtures()
      if (doctorRowId) await db.delete(doctors).where(eq(doctors.id, doctorRowId))
      if (specialistId) await db.delete(specialists).where(inArray(specialists.id, [specialistId]))
      if (service) await deleteCatalogServices(db, [service])
      await deleteLoginUsers(db, userIds)
    })

    it.each([
      'issued',
      'partially_paid',
      'paid',
    ])('a visit with a %s invoice is refused with 409 VISIT_ALREADY_INVOICED, naming it, and is left as it was', async (status) => {
      const { visitId } = await checkedInVisit(`refused-${status}`)
      const invoice = await invoiceOn(visitId, status)

      const res = await route(visitId, true)

      expect(res.status, JSON.stringify(res.json)).toBe(409)
      expect(res.json?.code).toBe('VISIT_ALREADY_INVOICED')
      expect(res.json?.invoiceNumber).toBe(invoice.invoiceNumber)
      expect(String(res.json?.error)).toBe(
        `This visit already has invoice ${invoice.invoiceNumber}, so it cannot go back to the doctor for an estimate.`
      )
      const after = await visitRow(visitId)
      expect(after.requiresEstimate).toBe(false)
      expect(after.estimateStatus).toBe('invoiced')
    })

    it('a draft estimate on the visit refuses it too', async () => {
      const { visitId } = await checkedInVisit('refused-draft')
      await invoiceOn(visitId, 'draft')

      const res = await route(visitId, true)

      expect(res.status, JSON.stringify(res.json)).toBe(409)
      expect(res.json?.code).toBe('VISIT_ALREADY_INVOICED')
      expect((await visitRow(visitId)).requiresEstimate).toBe(false)
    })

    it('a visit whose only invoice was voided is not refused: the void invoice is no invoice', async () => {
      const { visitId } = await checkedInVisit('allowed-void')
      await invoiceOn(visitId, 'void')

      const res = await route(visitId, true)

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      const after = await visitRow(visitId)
      expect(after.requiresEstimate).toBe(true)
      expect(after.estimateStatus).toBe('awaiting_estimate')
    })

    it('a visit whose only invoice was written off is not refused either', async () => {
      const { visitId } = await checkedInVisit('allowed-written-off')
      await invoiceOn(visitId, 'written_off')

      const res = await route(visitId, true)

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      expect((await visitRow(visitId)).requiresEstimate).toBe(true)
    })

    it('a written-off invoice does not hide a live one on the same visit', async () => {
      const { visitId } = await checkedInVisit('written-off-and-live')
      await invoiceOn(visitId, 'written_off')
      const live = await invoiceOn(visitId, 'issued')

      const res = await route(visitId, true)

      expect(res.status, JSON.stringify(res.json)).toBe(409)
      expect(res.json?.invoiceNumber).toBe(live.invoiceNumber)
    })

    it('a visit with no invoice goes to the doctor, awaiting an estimate, as before', async () => {
      const { visitId } = await checkedInVisit('allowed-none')

      const res = await route(visitId, true)

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      expect(res.json).toEqual({ success: true, data: { requiresEstimate: true } })
      const after = await visitRow(visitId)
      expect(after.requiresEstimate).toBe(true)
      expect(after.estimateStatus).toBe('awaiting_estimate')
    })

    it('a visit that does not exist is a 404', async () => {
      const res = await route('00000000-0000-4000-8000-00000000dead', true)

      expect(res.status).toBe(404)
    })

    it('the doctor’s Skip is never refused: it discards a draft estimate and returns the visit to reception', async () => {
      const { visitId } = await checkedInVisit('skip')
      const draft = await invoiceOn(visitId, 'draft')
      await db
        .update(appointments)
        .set({ requiresEstimate: true, estimateStatus: 'estimate_ready' })
        .where(eq(appointments.id, visitId))

      const res = await route(visitId, false)

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      const after = await visitRow(visitId)
      expect(after.requiresEstimate).toBe(false)
      expect(after.estimateStatus).toBeNull()
      expect(await db.select().from(invoices).where(eq(invoices.id, draft.id))).toEqual([])
    })

    it('the Skip is not refused for a visit that has an issued invoice either', async () => {
      const { visitId } = await checkedInVisit('skip-invoiced')
      const issued = await invoiceOn(visitId, 'issued')

      const res = await route(visitId, false)

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      // Only drafts are discarded; the issued invoice is untouched.
      expect(await db.select().from(invoices).where(eq(invoices.id, issued.id))).toHaveLength(1)
    })
  }
)
