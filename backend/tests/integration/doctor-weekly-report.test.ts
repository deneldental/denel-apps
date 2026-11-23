/**
 * Task 8.15 (P2-40) — the doctor's weekly report (`GET /api/worklist/doctor/weekly`) read 0, 0, 0.
 *
 * The notes, prescriptions and plans of a doctor's week were looked up by `doctors.userId`, which is
 * empty for every doctor the portal's Add specialist makes (the row reaches the login through the
 * specialist), so the prescription and plan counts were skipped outright, and the notes counted a table
 * (`medical_records`) nothing writes any more. Now the login is found by either shape
 * (`resolveLoginUserIdForDoctor`) and the figures are what the doctor really wrote that week:
 *
 *   notes         live case stages he saved, `visitDate` in the week, other than prescriptions and plans;
 *   prescriptions live `prescription` stages he saved, `visitDate` in the week (one per document);
 *   plans         the treatment plans he created in the week, accepted when `acceptedAt` is set or the
 *                 status says so (a plan made from an estimate is `created` with `acceptedAt` set);
 *   estimates invoiced   only visits that went through an estimate (`requiresEstimate`), not a walk-in's or
 *                 a Create invoice's, which are stamped `invoiced` too.
 *
 * Every test runs in a `withRollback` sandbox against the local database and the route is handed the
 * sandbox (the `getDb` stand-in below), so nothing is committed. Each doctor is new, so his figures are
 * exact whatever else is in the database.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/doctor-weekly-report.test.ts
 */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'

const sandbox = vi.hoisted(() => ({ db: null as unknown }))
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
vi.mock('../../src/lib/audit', () => ({
  createAuditLog: vi.fn(),
  recordDiffAudit: vi.fn(),
  computeChangedFields: vi.fn(() => ({})),
  redactForAudit: vi.fn((row: unknown) => row),
  auditMiddleware: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
  getHubtelCredentials: vi.fn(async () => null),
}))

import {
  appointments,
  caseStages,
  doctors,
  medicalRecords,
  specialists,
  treatmentPlans,
  user as userTable,
} from '../../src/db/schema'
import { insertCase } from '../../src/lib/patient-case-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import type { HonoEnv } from '../../src/lib/types'
import { worklistApp } from '../../src/routes/worklist'
import { anyUserId, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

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

type Totals = {
  appointments: number
  estimatesRequested: number
  estimatesInvoiced: number
  clinicalNotes: number
  prescriptions: number
  treatmentPlans: number
  treatmentPlansAccepted: number
}
type Week = { doctorId: string | null; doctorName: string | null; totals: Totals }

async function weekOf(query = ''): Promise<Week> {
  const app = new Hono<HonoEnv>()
  app.route('/api/worklist', worklistApp)
  // Any day of the week names it; today is always in it.
  const res = await app.request(
    `/api/worklist/doctor/weekly?weekStart=${localIso(new Date())}${query}`
  )
  expect(res.status).toBe(200)
  return ((await res.json()) as { data: Week }).data
}

/** `YYYY-MM-DD` in the server's own calendar: the route reads weeks and `visitDate`s the same way. */
function localIso(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000)
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
/** The Monday of the week that contains `d`, as the route anchors it (Sunday belongs to the week before the next Monday). */
function mondayOf(d: Date): Date {
  const offset = d.getDay() === 0 ? -6 : 1 - d.getDay()
  return addDays(d, offset)
}

function signInAs(userId: string, roleId: 'doctor' | 'admin') {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: userId,
    email: `${roleId}@deneldental.com`,
    name: roleId,
    role: roleId,
    roleId,
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true as never)
}

/** A doctor with a login of his own, in either shape (see doctor-overview-figures.test.ts). */
async function makeDoctorLogin(tx: DB, shape: 'specialist' | 'user') {
  const userId = randomUUID()
  const loginName = `IT Weekly login ${userId.slice(0, 6)}`
  await tx.insert(userTable).values({
    id: userId,
    name: loginName,
    email: `weekly-${userId}@weekly.test`,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  if (shape === 'user') {
    const [d] = await tx.insert(doctors).values({ userId, specialty: 'General' }).returning()
    return { userId, doctorId: d.id, loginName }
  }
  const [s] = await tx
    .insert(specialists)
    .values({
      name: `IT Weekly specialist ${userId.slice(0, 6)}`,
      userId,
      defaultCommissionRate: 0,
    })
    .returning()
  const [d] = await tx
    .insert(doctors)
    .values({ specialistId: s.id, specialty: 'General' })
    .returning()
  return { userId, doctorId: d.id, loginName }
}

type DoctorFixture = Awaited<ReturnType<typeof makeDoctorLogin>>

/** A case of a fresh patient, written into by `doctor`'s login. */
async function caseFor(tx: DB, doctor: DoctorFixture) {
  const patientId = await makePatient(tx, `IT Weekly ${randomUUID().slice(0, 6)}`)
  const kase = await insertCase(tx, { patientId, status: 'open', createdById: doctor.userId })
  return { patientId, caseId: kase.id }
}

/** A stage the doctor's login saved, dated `visitDate` (today unless said otherwise). */
function stage(
  tx: DB,
  caseId: string,
  doctor: DoctorFixture,
  stageType: string,
  over: Partial<typeof caseStages.$inferInsert> = {}
) {
  return tx
    .insert(caseStages)
    .values({
      caseId,
      stageType,
      data: {},
      visitDate: localIso(new Date()),
      createdById: doctor.userId,
      ...over,
    })
    .returning()
}

describe.skipIf(noDb)('Task 8.15 — the doctor’s weekly report counts what the doctor wrote', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => {
    sandbox.db = null
  })

  it("a specialist-sourced doctor's week counts his prescription stage and the plan from his estimate", async () => {
    await inSandbox(async (tx) => {
      const doctor = await makeDoctorLogin(tx, 'specialist')
      const { patientId, caseId } = await caseFor(tx, doctor)
      await stage(tx, caseId, doctor, 'prescription', {
        data: { medications: [{ medication: 'Amoxicillin', dosage: '1', frequency: 'TDS' }] },
      })
      // The plan reception's confirm makes from his estimate: `created`, accepted the moment it is made.
      await tx.insert(treatmentPlans).values({
        patientId,
        title: 'Plan from Estimate IT-1',
        status: 'created',
        acceptedAt: new Date(),
        createdById: doctor.userId,
      })
      signInAs(doctor.userId, 'doctor')

      const week = await weekOf()

      expect(week.doctorId).toBe(doctor.doctorId)
      // His name is found though the doctor row has no login of its own: through the specialist's.
      expect(week.doctorName).toBe(`Dr. ${doctor.loginName}`)
      expect(week.totals).toMatchObject({
        prescriptions: 1,
        treatmentPlans: 1,
        treatmentPlansAccepted: 1,
      })
    })
  })

  it("a user-sourced doctor's too", async () => {
    await inSandbox(async (tx) => {
      const doctor = await makeDoctorLogin(tx, 'user')
      const { patientId, caseId } = await caseFor(tx, doctor)
      await stage(tx, caseId, doctor, 'prescription')
      await stage(tx, caseId, doctor, 'prescription')
      await tx.insert(treatmentPlans).values([
        { patientId, title: 'IT plan accepted', status: 'accepted', createdById: doctor.userId },
        { patientId, title: 'IT plan draft', status: 'draft', createdById: doctor.userId },
      ])
      signInAs(doctor.userId, 'doctor')

      const week = await weekOf()

      expect(week.totals).toMatchObject({
        prescriptions: 2,
        treatmentPlans: 2,
        treatmentPlansAccepted: 1,
      })
    })
  })

  it('notes count stages, not the old table', async () => {
    await inSandbox(async (tx) => {
      const doctor = await makeDoctorLogin(tx, 'specialist')
      const { patientId, caseId } = await caseFor(tx, doctor)
      // Three notes: two reviews and a complaint.
      await stage(tx, caseId, doctor, 'review')
      await stage(tx, caseId, doctor, 'review')
      await stage(tx, caseId, doctor, 'presenting_complaint')
      // Not notes: a prescription and a plan have their own counts, a removed stage is gone, and a stage
      // of an earlier week is that week's.
      await stage(tx, caseId, doctor, 'prescription')
      await stage(tx, caseId, doctor, 'treatment_plan')
      await stage(tx, caseId, doctor, 'review', { deletedAt: new Date() })
      await stage(tx, caseId, doctor, 'review', { visitDate: localIso(daysAgo(10)) })
      // The old table: a record written there this week is not a note any more.
      await tx.insert(medicalRecords).values({
        patientId,
        doctorId: doctor.doctorId,
        date: new Date(),
        createdById: doctor.userId,
      })
      signInAs(doctor.userId, 'doctor')

      const week = await weekOf()

      expect(week.totals.clinicalNotes).toBe(3)
      expect(week.totals.prescriptions).toBe(1)
    })
  })

  it("another doctor's stages are not counted", async () => {
    await inSandbox(async (tx) => {
      const mine = await makeDoctorLogin(tx, 'specialist')
      const other = await makeDoctorLogin(tx, 'user')
      const { caseId } = await caseFor(tx, mine)
      await stage(tx, caseId, mine, 'review')
      // The other doctor writes into the SAME case, and has a week of his own.
      await stage(tx, caseId, other, 'review')
      await stage(tx, caseId, other, 'prescription')
      await stage(tx, caseId, other, 'prescription')
      const theirs = await caseFor(tx, other)
      await stage(tx, theirs.caseId, other, 'review')
      await tx.insert(treatmentPlans).values({
        patientId: theirs.patientId,
        title: 'IT plan of the other doctor',
        status: 'accepted',
        createdById: other.userId,
      })

      signInAs(mine.userId, 'doctor')
      const myWeek = await weekOf()
      signInAs(other.userId, 'doctor')
      const theirWeek = await weekOf()

      expect(myWeek.totals).toMatchObject({
        clinicalNotes: 1,
        prescriptions: 0,
        treatmentPlans: 0,
      })
      expect(theirWeek.totals).toMatchObject({
        clinicalNotes: 2,
        prescriptions: 2,
        treatmentPlans: 1,
      })
    })
  })

  it("a walk-in invoice does not raise 'Estimates invoiced'", async () => {
    await inSandbox(async (tx) => {
      const doctor = await makeDoctorLogin(tx, 'user')
      const patientId = await makePatient(tx, `IT Weekly ${randomUUID().slice(0, 6)}`)
      const visit = (over: Partial<typeof appointments.$inferInsert>) =>
        tx.insert(appointments).values({
          patientId,
          doctorId: doctor.doctorId,
          date: new Date(),
          status: 'completed',
          type: 'consultation',
          ...over,
        })
      // One visit that went through the doctor's estimate and was invoiced…
      await visit({ requiresEstimate: true, estimateStatus: 'invoiced' })
      // …and two that were invoiced without one (a walk-in; Create invoice): stamped `invoiced` too.
      await visit({ requiresEstimate: false, estimateStatus: 'invoiced' })
      await visit({ requiresEstimate: false, estimateStatus: 'invoiced' })
      signInAs(doctor.userId, 'doctor')

      const week = await weekOf()

      expect(week.totals).toMatchObject({
        appointments: 3,
        estimatesRequested: 1,
        estimatesInvoiced: 1,
      })
    })
  })

  it('the week runs Monday to Sunday: the Sunday counts, the Monday after and the Sunday before do not', async () => {
    await inSandbox(async (tx) => {
      const doctor = await makeDoctorLogin(tx, 'user')
      const { caseId } = await caseFor(tx, doctor)
      // The week the route reads for today: Monday-anchored, seven days.
      const monday = mondayOf(new Date())
      const stageOn = (day: Date) =>
        stage(tx, caseId, doctor, 'review', { visitDate: localIso(day) })
      await stageOn(monday) // the first day: counted
      await stageOn(addDays(monday, 6)) // the Sunday, the last day: counted
      await stageOn(addDays(monday, 7)) // the Monday after: next week's
      await stageOn(addDays(monday, -1)) // the Sunday before: last week's
      signInAs(doctor.userId, 'doctor')

      const week = await weekOf()

      expect(week.totals.clinicalNotes).toBe(2)
    })
  })

  it('a doctor with no login has his name from the specialist and an empty week', async () => {
    await inSandbox(async (tx) => {
      const [s] = await tx
        .insert(specialists)
        .values({ name: 'IT Weekly nobody', defaultCommissionRate: 0 })
        .returning()
      const [d] = await tx
        .insert(doctors)
        .values({ specialistId: s.id, specialty: 'General' })
        .returning()
      signInAs(await anyUserId(tx), 'admin')

      const week = await weekOf(`&doctorId=${d.id}`)

      expect(week.doctorName).toBe('Dr. IT Weekly nobody')
      expect(week.totals).toMatchObject({ clinicalNotes: 0, prescriptions: 0, treatmentPlans: 0 })
    })
  })

  it('an administrator can read a named doctor’s week', async () => {
    await inSandbox(async (tx) => {
      const doctor = await makeDoctorLogin(tx, 'specialist')
      const { caseId } = await caseFor(tx, doctor)
      await stage(tx, caseId, doctor, 'review')
      signInAs(await anyUserId(tx), 'admin')

      const week = await weekOf(`&doctorId=${doctor.doctorId}`)

      expect(week.doctorId).toBe(doctor.doctorId)
      expect(week.totals.clinicalNotes).toBe(1)
    })
  })
})
