/**
 * Task 8.15 (P2-28) — "Note pending" clears when the visit's doctor writes the note.
 *
 * Checking a patient in queues a pending note for the visit's doctor (`pending_medical_records`), and the
 * day's list badges the visit "Note pending" until it is closed. Only two routes nothing mounts ever
 * closed one, so the badge and the Overview's count never cleared. A visit has its note once its own
 * doctor saved any live case stage for the patient (a visit note is a `review` stage, a prescription a
 * `prescription` stage), so saving a stage (`POST /api/patient-cases/:id/stages`) now closes the saver's
 * own pending rows for that patient (`completePendingMedicalRecords`). A receptionist's or another
 * doctor's stage leaves the note pending.
 *
 * Real stack: the real app, real signed-in roles, a real database. Only SMS and Google Calendar are
 * stubbed.
 *
 * ── Safety ── commits fixtures; local Postgres only. Patients are named `IT …`, so
 * `sweepLeakedFixtures` removes them (their visits, cases, stages and pending notes go with them); the
 * doctors, the specialist and the logins are deleted in `afterAll`.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/case-stage-pending-note.test.ts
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
import {
  appointments,
  doctors,
  patients,
  pendingMedicalRecords,
  specialists,
} from '../../src/db/schema'
import { insertCase } from '../../src/lib/patient-case-service'
import { ensurePendingMedicalRecord } from '../../src/lib/pending-medical-record-service'
import { sweepLeakedFixtures } from './_fixtures'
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
const TAG = `cspn-${Date.now()}`

type Role = 'doctorA' | 'doctorB' | 'receptionist' | 'admin'
const ROLE_ID: Record<Role, string> = {
  doctorA: 'doctor',
  doctorB: 'doctor',
  receptionist: 'receptionist',
  admin: 'admin',
}

let app: TestApp
const userIds: string[] = []
const userOf = {} as Record<Role, string>
const cookies = {} as Record<Role, string>
/** Doctor A is made as the portal's Add specialist makes one (through a specialist); B as the seed does (a login). */
const doctorRowOf = {} as Record<'doctorA' | 'doctorB', string>
let specialistId = ''
let count = 0

type Json = { [key: string]: unknown }
const call = (role: Role, method: string, path: string, body?: unknown) =>
  callAs(app, 'portal', cookies[role], method, path, body)
const data = (j: Record<string, unknown> | null) => (j?.data ?? null) as Json | null

/**
 * A checked-in visit of a fresh patient with `doctor`, its pending note, and a case to write into. A
 * second doctor can be given a visit and a note of the SAME patient (`alsoFor`).
 */
async function checkedInPatient(doctor: 'doctorA' | 'doctorB', alsoFor?: 'doctorA' | 'doctorB') {
  const [p] = await db
    .insert(patients)
    .values({
      name: `IT Pending ${TAG} ${++count}`,
      dob: new Date('1990-01-01'),
      gender: 'other',
      phone: '0240000091',
    })
    .returning({ id: patients.id })
  const patientId = p.id
  const visits: Record<string, { appointmentId: string; pendingId: string }> = {}
  for (const who of [doctor, ...(alsoFor ? [alsoFor] : [])]) {
    const [visit] = await db
      .insert(appointments)
      .values({
        patientId,
        doctorId: doctorRowOf[who],
        date: new Date(),
        status: 'checked_in',
        checkedInAt: new Date(),
        type: 'consultation',
      })
      .returning({ id: appointments.id })
    const note = await ensurePendingMedicalRecord(db, {
      patientId,
      doctorId: doctorRowOf[who],
      appointmentId: visit.id,
    })
    visits[who] = { appointmentId: visit.id, pendingId: note.id }
  }
  const opened = await insertCase(db, { patientId, status: 'open', createdById: userOf.admin })
  return { patientId, caseId: opened.id, visits }
}

const noteOf = async (id: string) =>
  (await db.select().from(pendingMedicalRecords).where(eq(pendingMedicalRecords.id, id)))[0]

/** Whether the day's list still badges the visit "Note pending", through the lens `role` reads. */
async function badged(role: Role, lens: 'doctor' | 'reception', appointmentId: string) {
  const res = await call(role, 'GET', `/api/worklist/${lens}`)
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  const visits = ((data(res.json)?.visits ?? []) as Json[]).filter(
    (v) => v.appointmentId === appointmentId
  )
  expect(visits, 'the visit is on the day’s list').toHaveLength(1)
  return visits[0].hasPendingNote as boolean
}

const saveStage = (role: Role, caseId: string, stageType: string, stageData: unknown = {}) =>
  call(role, 'POST', `/api/patient-cases/${caseId}/stages`, { stageType, data: stageData })

describe.skipIf(skip)(
  'Task 8.15 — saving a stage closes the doctor’s pending note (local Postgres)',
  () => {
    beforeAll(async () => {
      vi.stubEnv('NODE_ENV', 'development')
      const { validateBackendEnv } = await import('../../src/config/env')
      validateBackendEnv()
      app = (await import('../../src/app')).app as unknown as TestApp
      await sweepLeakedFixtures()

      for (const role of Object.keys(ROLE_ID) as Role[]) {
        const email = `${role.toLowerCase()}-${TAG}@pending.test`
        const id = await createLoginUser(db, {
          email,
          name: `Pending ${role} ${TAG}`,
          roleId: ROLE_ID[role],
          baRole: role === 'admin' ? 'admin' : undefined,
        })
        userIds.push(id)
        userOf[role] = id
        cookies[role] = await signInAs(app, email, 'portal')
      }

      const [spec] = await db
        .insert(specialists)
        .values({
          name: `IT Pending doctorA ${TAG}`,
          defaultCommissionRate: 0,
          withholdingTaxRate: 0,
          userId: userOf.doctorA,
        })
        .returning({ id: specialists.id })
      specialistId = spec.id
      const [docA] = await db
        .insert(doctors)
        .values({ specialistId, specialty: 'General Dentistry' })
        .returning({ id: doctors.id })
      doctorRowOf.doctorA = docA.id
      const [docB] = await db
        .insert(doctors)
        .values({ userId: userOf.doctorB, specialty: 'General Dentistry' })
        .returning({ id: doctors.id })
      doctorRowOf.doctorB = docB.id
    }, 180_000)

    afterAll(async () => {
      vi.unstubAllEnvs()
      if (skip || !db) return
      await sweepLeakedFixtures()
      const rows = [doctorRowOf.doctorA, doctorRowOf.doctorB].filter(Boolean)
      if (rows.length) await db.delete(doctors).where(inArray(doctors.id, rows))
      if (specialistId) await db.delete(specialists).where(eq(specialists.id, specialistId))
      await deleteLoginUsers(db, userIds)
    })

    it("the visit's doctor saving a stage completes the pending note and the day-sheet stops badging it", async () => {
      const { caseId, visits } = await checkedInPatient('doctorA')
      const { appointmentId, pendingId } = visits.doctorA
      expect(await badged('doctorA', 'doctor', appointmentId)).toBe(true)

      // A visit note is a `review` stage.
      const saved = await saveStage('doctorA', caseId, 'review', {
        subType: 'general',
        notes: 'seen',
      })
      expect(saved.status, JSON.stringify(saved.json)).toBe(201)

      const note = await noteOf(pendingId)
      expect(note.status).toBe('completed')
      expect(note.completedAt).not.toBeNull()
      expect(await badged('doctorA', 'doctor', appointmentId)).toBe(false)
      expect(await badged('receptionist', 'reception', appointmentId)).toBe(false)
    })

    it('a user-sourced doctor’s stage, and a prescription stage, close the note too', async () => {
      const { caseId, visits } = await checkedInPatient('doctorB')

      const saved = await saveStage('doctorB', caseId, 'prescription', {
        medications: [
          { medication: 'Amoxicillin 500 mg', dosage: '1', frequency: 'TDS', duration: '5 days' },
        ],
      })

      expect(saved.status, JSON.stringify(saved.json)).toBe(201)
      expect((await noteOf(visits.doctorB.pendingId)).status).toBe('completed')
    })

    it("a receptionist's stage leaves it", async () => {
      const { caseId, visits } = await checkedInPatient('doctorA')

      const saved = await saveStage('receptionist', caseId, 'presenting_complaint', {
        items: [{ id: 'x', name: 'toothache', displayName: 'Toothache' }],
      })

      expect(saved.status, JSON.stringify(saved.json)).toBe(201)
      expect((await noteOf(visits.doctorA.pendingId)).status).toBe('pending')
      expect(await badged('doctorA', 'doctor', visits.doctorA.appointmentId)).toBe(true)
    })

    it('an administrator who is no doctor completes nothing either', async () => {
      const { caseId, visits } = await checkedInPatient('doctorA')

      const saved = await saveStage('admin', caseId, 'review', { subType: 'general' })

      expect(saved.status, JSON.stringify(saved.json)).toBe(201)
      expect((await noteOf(visits.doctorA.pendingId)).status).toBe('pending')
    })

    it("another doctor's stage leaves it", async () => {
      // One patient, seen by both doctors: each has a note to write.
      const { caseId, visits } = await checkedInPatient('doctorA', 'doctorB')

      const saved = await saveStage('doctorB', caseId, 'review', { subType: 'general' })

      expect(saved.status, JSON.stringify(saved.json)).toBe(201)
      expect((await noteOf(visits.doctorB.pendingId)).status).toBe('completed')
      expect((await noteOf(visits.doctorA.pendingId)).status).toBe('pending')
      expect(await badged('doctorA', 'doctor', visits.doctorA.appointmentId)).toBe(true)
    })
  }
)
