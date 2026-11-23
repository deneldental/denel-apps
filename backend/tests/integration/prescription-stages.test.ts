/**
 * Task 8.16 (P2-18) — the prescription-stage lists carry the prescriber and the patient's date of birth.
 *
 *   GET /api/patient-cases/patient/:patientId/prescription-stages   (the patient's own tab)
 *   GET /api/patient-cases/prescription-stages/all                  (the clinic-wide list)
 *
 * A pharmacy reads "Prescribed by: Dr. X", that doctor's registration number and the patient's age on the
 * paper. The doctor is the one who WROTE the stage (`case_stages.createdById`), not whoever opens it and
 * prints it, and their number is typed on the Specialists page (`specialists.registration_number`, migration
 * 0246). The answer carries those and nothing else of the specialist: the TIN, the commission rates and the
 * payout details stay where they are, and a stage stays ONE row.
 *
 * Real stack: the real app, real signed-in roles, a real database (the stages are saved through the real
 * `POST /api/patient-cases/:id/stages`, as a doctor does). Only SMS and Google Calendar are stubbed. The
 * DB-free counterparts are tests/unit/prescriber.test.ts and tests/routes/patient-cases-prescription-stages.test.ts.
 *
 * ── Safety ── commits fixtures; local Postgres only. Patients are named `IT …`, so `sweepLeakedFixtures`
 * removes them (their cases and stages go with them); the doctors, the specialists and the logins are
 * deleted in `afterAll`.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/prescription-stages.test.ts
 */
import { eq, inArray, sql } from 'drizzle-orm'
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
import { caseStages, doctors, patients, specialists } from '../../src/db/schema'
import { insertCase } from '../../src/lib/patient-case-service'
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
const TAG = `rxs-${Date.now()}`

type Role = 'admin' | 'receptionist' | 'doctorA' | 'doctorB' | 'doctorC' | 'doctorE'
const ROLE_ID: Record<Role, string> = {
  admin: 'admin',
  receptionist: 'receptionist',
  doctorA: 'doctor',
  doctorB: 'doctor',
  doctorC: 'doctor',
  doctorE: 'doctor',
}

/** What the lists answer for one stage. */
interface Row {
  id: string
  data: { medications?: Array<Record<string, unknown>> }
  createdAt: string
  caseId: string
  caseNumber: string
  patient: { id: string; name: string; patientId: string | null; dateOfBirth: string }
  createdByName: string | null
  prescriber: { name: string | null; registrationNumber: string | null }
}
let app: TestApp
const userIds: string[] = []
const userOf = {} as Record<Role, string>
const cookies = {} as Record<Role, string>
const specialistIds: string[] = []
const doctorRowIds: string[] = []
let count = 0

/**
 * Doctor A is made as the portal's Add specialist makes one (a specialist linked to the login, a doctors
 * row that points at the specialist and has no login of its own); B as the seed does (a doctors row that
 * points at the login, no specialist); C is a specialist with no number; E has BOTH a specialist and a
 * user-sourced doctors row, the one case where the doctors row's licence number is ever consulted.
 */
const SPECIALIST_A = {
  name: `Efua Mensah ${TAG}`,
  registrationNumber: 'MDC/12345',
  tin: 'C0012345678',
  defaultCommissionRate: 40,
  withholdingTaxRate: 5,
  payoutMethod: 'bank',
  payoutAccountDetails: { accountNumber: '0244000111', bank: 'GCB' },
}
const NAME_C = `Kwame Boateng ${TAG}`
const NAME_E = `Esi Owusu ${TAG}`

const call = (role: Role, method: string, path: string, body?: unknown) =>
  callAs(app, 'portal', cookies[role], method, path, body)

async function newPatient(label: string, dob = '2016-11-10T00:00:00.000Z') {
  const [p] = await db
    .insert(patients)
    .values({
      name: `IT RxStages ${TAG} ${label} ${++count}`,
      dob: new Date(dob),
      gender: 'female',
      phone: '0240000092',
    })
    .returning({ id: patients.id, name: patients.name, publicId: patients.patientId })
  const opened = await insertCase(db, {
    patientId: p.id,
    status: 'open',
    createdById: userOf.admin,
  })
  return { patientId: p.id, name: p.name, publicId: p.publicId, caseId: opened.id }
}

/** `role` saves a prescription stage on the case, as the portal's Add stage sheet does. */
async function prescribe(
  role: Role,
  caseId: string,
  drugs: Array<Record<string, unknown>> = [
    { medication: 'Amoxicillin 500mg', inventoryItemId: null, quantity: 21 },
  ]
) {
  const res = await call(role, 'POST', `/api/patient-cases/${caseId}/stages`, {
    stageType: 'prescription',
    data: { medications: drugs },
  })
  expect(res.status, JSON.stringify(res.json)).toBe(201)
  return (res.json?.data as { id: string }).id
}

/** The patient's own list, read as `role`. */
async function stagesOf(role: Role, patientId: string): Promise<Row[]> {
  const res = await call(role, 'GET', `/api/patient-cases/patient/${patientId}/prescription-stages`)
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  return res.json?.data as Row[]
}

/** The clinic-wide list, searched by the patient's name, read as `role`. */
async function allStagesFor(role: Role, patientName: string): Promise<Row[]> {
  const res = await call(
    role,
    'GET',
    `/api/patient-cases/prescription-stages/all?search=${encodeURIComponent(patientName)}&limit=100`
  )
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  return res.json?.data as Row[]
}

describe.skipIf(skip)('Task 8.16 — the prescription-stage lists (local Postgres)', () => {
  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const { validateBackendEnv } = await import('../../src/config/env')
    validateBackendEnv()
    app = (await import('../../src/app')).app as unknown as TestApp
    await sweepLeakedFixtures()

    for (const role of Object.keys(ROLE_ID) as Role[]) {
      const email = `${role.toLowerCase()}-${TAG}@rxstages.test`
      const id = await createLoginUser(db, {
        email,
        name: `RxStages ${role} ${TAG}`,
        roleId: ROLE_ID[role],
        baRole: role === 'admin' ? 'admin' : undefined,
      })
      userIds.push(id)
      userOf[role] = id
      cookies[role] = await signInAs(app, email, 'portal')
    }

    // A: specialist-sourced, with a number and the fields that must never reach a list.
    const [specA] = await db
      .insert(specialists)
      .values({ ...SPECIALIST_A, userId: userOf.doctorA })
      .returning({ id: specialists.id })
    specialistIds.push(specA.id)
    // C: a specialist with no number.
    const [specC] = await db
      .insert(specialists)
      .values({
        name: NAME_C,
        defaultCommissionRate: 0,
        withholdingTaxRate: 0,
        userId: userOf.doctorC,
      })
      .returning({ id: specialists.id })
    specialistIds.push(specC.id)
    // E: a specialist with a number AND a user-sourced doctors row carrying a licence number.
    const [specE] = await db
      .insert(specialists)
      .values({
        name: NAME_E,
        registrationNumber: 'MDC/E-SPECIALIST',
        defaultCommissionRate: 0,
        withholdingTaxRate: 0,
        userId: userOf.doctorE,
      })
      .returning({ id: specialists.id })
    specialistIds.push(specE.id)

    const made = await db
      .insert(doctors)
      .values([
        { specialistId: specA.id, specialty: 'General Dentistry' },
        { specialistId: specC.id, specialty: 'General Dentistry' },
        { userId: userOf.doctorB, specialty: 'General Dentistry', licenseNumber: 'LIC-777' },
        { userId: userOf.doctorE, specialty: 'General Dentistry', licenseNumber: 'LIC-E-OLD' },
      ])
      .returning({ id: doctors.id })
    doctorRowIds.push(...made.map((d) => d.id))
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (skip || !db) return
    await sweepLeakedFixtures()
    if (doctorRowIds.length) await db.delete(doctors).where(inArray(doctors.id, doctorRowIds))
    if (specialistIds.length)
      await db.delete(specialists).where(inArray(specialists.id, specialistIds))
    await deleteLoginUsers(db, userIds)
  })

  it('prescription-stages returns prescriber and dateOfBirth for a specialist-sourced doctor', async () => {
    const { patientId, caseId, name, publicId } = await newPatient('own')
    const stageId = await prescribe('doctorA', caseId)

    // Read as the receptionist: she is not the doctor who wrote it.
    const rows = await stagesOf('receptionist', patientId)

    expect(rows).toHaveLength(1)
    const [row] = rows
    expect(row.id).toBe(stageId)
    expect(row.patient).toEqual({
      id: patientId,
      name,
      patientId: publicId,
      dateOfBirth: '2016-11-10T00:00:00.000Z',
    })
    // The specialist's own name and number, with the title; the login's name is only the fallback.
    expect(row.prescriber).toEqual({
      name: `Dr. ${SPECIALIST_A.name}`,
      registrationNumber: 'MDC/12345',
    })
    expect(row.data.medications?.[0]).toMatchObject({
      medication: 'Amoxicillin 500mg',
      quantity: 21,
    })
  })

  it('the prescriber is the doctor who wrote the stage, not whoever reads it', async () => {
    const { patientId, caseId } = await newPatient('author')
    await prescribe('doctorA', caseId)
    await prescribe('doctorC', caseId)

    for (const reader of ['receptionist', 'admin', 'doctorA', 'doctorC', 'doctorB'] as Role[]) {
      const rows = await stagesOf(reader, patientId)

      // Newest first: C wrote the second stage.
      expect(
        rows.map((r) => r.prescriber.name),
        reader
      ).toEqual([`Dr. ${NAME_C}`, `Dr. ${SPECIALIST_A.name}`])
      expect(
        rows.map((r) => r.prescriber.registrationNumber),
        reader
      ).toEqual([null, 'MDC/12345'])
    }
  })

  it('the clinic-wide list answers the same patient and prescriber for the same stage', async () => {
    const { patientId, caseId, name, publicId } = await newPatient('all')
    const stageId = await prescribe('doctorA', caseId)

    const rows = await allStagesFor('receptionist', name)

    const row = rows.find((r) => r.id === stageId)
    expect(row, JSON.stringify(rows)).toBeTruthy()
    expect(row?.patient).toEqual({
      id: patientId,
      name,
      patientId: publicId,
      dateOfBirth: '2016-11-10T00:00:00.000Z',
    })
    expect(row?.prescriber).toEqual({
      name: `Dr. ${SPECIALIST_A.name}`,
      registrationNumber: 'MDC/12345',
    })
    expect(row).toEqual((await stagesOf('receptionist', patientId))[0])
  })

  it('a doctor with no number returns null: not an empty text, not spaces', async () => {
    const { patientId, caseId } = await newPatient('blank')
    await prescribe('doctorC', caseId)
    const numberOnPaper = async () =>
      (await stagesOf('admin', patientId))[0].prescriber.registrationNumber
    const setNumber = (registrationNumber: string | null) =>
      db
        .update(specialists)
        .set({ registrationNumber })
        .where(eq(specialists.userId, userOf.doctorC))

    try {
      expect(await numberOnPaper()).toBeNull()
      for (const blank of ['', '   ']) {
        await setNumber(blank)
        expect(await numberOnPaper(), JSON.stringify(blank)).toBeNull()
      }
      // A real number comes through trimmed.
      await setNumber('  MDC/9  ')
      expect(await numberOnPaper()).toBe('MDC/9')
    } finally {
      await setNumber(null)
    }
  })

  it('a seed-shaped doctor (a login with the doctor role and no specialist) is named by the login and gives the licence number', async () => {
    const { patientId, caseId } = await newPatient('seed')
    await prescribe('doctorB', caseId)

    const [row] = await stagesOf('receptionist', patientId)

    expect(row.prescriber).toEqual({
      name: `Dr. RxStages doctorB ${TAG}`,
      registrationNumber: 'LIC-777',
    })
  })

  it("the specialist's number comes first; the doctor row's licence number only fills in when there is none", async () => {
    const { patientId, caseId } = await newPatient('order')
    await prescribe('doctorE', caseId)
    const numberOnPaper = async () =>
      (await stagesOf('admin', patientId))[0].prescriber.registrationNumber
    const setNumber = (registrationNumber: string | null) =>
      db
        .update(specialists)
        .set({ registrationNumber })
        .where(eq(specialists.userId, userOf.doctorE))

    try {
      expect(await numberOnPaper()).toBe('MDC/E-SPECIALIST')
      await setNumber(null)
      expect(await numberOnPaper()).toBe('LIC-E-OLD')
      // A blank number is no number: the licence number fills in then too.
      await setNumber('   ')
      expect(await numberOnPaper()).toBe('LIC-E-OLD')
    } finally {
      await setNumber('MDC/E-SPECIALIST')
    }
  })

  it('a login owns at most one specialist row (the database says so), so a stage is one row however many there are', async () => {
    // The index the Drizzle model does not declare: partial unique on specialists.user_id (0048, 0198).
    const index = await db.execute<{ indexdef: string }>(
      sql`SELECT indexdef FROM pg_indexes WHERE indexname = 'specialists_user_id_unique'`
    )
    expect(index.rows).toHaveLength(1)
    expect(index.rows[0].indexdef).toMatch(/UNIQUE/i)

    let second: string | undefined
    try {
      const made = await db
        .insert(specialists)
        .values({
          name: `Second ${TAG}`,
          userId: userOf.doctorA,
          defaultCommissionRate: 0,
          withholdingTaxRate: 0,
        })
        .returning({ id: specialists.id })
      second = made[0].id
    } catch {
      // refused, as it should be
    }
    if (second) await db.delete(specialists).where(eq(specialists.id, second))
    expect(second, 'a second specialist for one login must be refused').toBeUndefined()

    // Three stages by the same doctor: three rows, each once, in both lists.
    const { patientId, caseId, name } = await newPatient('rows')
    const written = [
      await prescribe('doctorA', caseId),
      await prescribe('doctorA', caseId),
      await prescribe('doctorA', caseId),
    ]
    for (const rows of [await stagesOf('admin', patientId), await allStagesFor('admin', name)]) {
      expect(rows.map((r) => r.id).sort()).toEqual([...written].sort())
    }
  })

  it('the TIN, the commission and the payout details are in neither answer, and the keys are exactly these', async () => {
    const { patientId, caseId, name } = await newPatient('keys')
    await prescribe('doctorA', caseId)

    const answers = [
      await call('admin', 'GET', `/api/patient-cases/patient/${patientId}/prescription-stages`),
      await call(
        'admin',
        'GET',
        `/api/patient-cases/prescription-stages/all?search=${encodeURIComponent(name)}`
      ),
    ]

    for (const res of answers) {
      expect(res.status).toBe(200)
      const text = JSON.stringify(res.json)
      for (const secret of [
        'C0012345678',
        '0244000111',
        'GCB',
        'payoutAccountDetails',
        'payoutMethod',
        'defaultCommissionRate',
        'withholdingTaxRate',
        '"tin"',
        'roleId',
      ]) {
        expect(text, secret).not.toContain(secret)
      }
      const rows = res.json?.data as Row[]
      expect(rows).toHaveLength(1)
      expect(Object.keys(rows[0]).sort()).toEqual([
        'caseId',
        'caseNumber',
        'createdAt',
        'createdByName',
        'data',
        'id',
        'patient',
        'prescriber',
      ])
      expect(Object.keys(rows[0].patient).sort()).toEqual([
        'dateOfBirth',
        'id',
        'name',
        'patientId',
      ])
      expect(Object.keys(rows[0].prescriber).sort()).toEqual(['name', 'registrationNumber'])
    }
  })

  it('a stage whose author’s login is gone answers a prescriber with no name and no number', async () => {
    const { patientId, caseId } = await newPatient('gone')
    const [stage] = await db
      .insert(caseStages)
      .values({
        caseId,
        stageType: 'prescription',
        data: { medications: [{ medication: 'Ibuprofen 400mg', quantity: 6 }] },
        createdById: null,
      })
      .returning({ id: caseStages.id })

    const [row] = await stagesOf('admin', patientId)

    expect(row.id).toBe(stage.id)
    expect(row.prescriber).toEqual({ name: null, registrationNumber: null })
    expect(row.createdByName).toBeNull()
  })

  it('someone who is no doctor keeps their own name, with no title and no number', async () => {
    const { patientId, caseId } = await newPatient('recep')
    await prescribe('receptionist', caseId)

    const [row] = await stagesOf('admin', patientId)

    expect(row.prescriber).toEqual({
      name: `RxStages receptionist ${TAG}`,
      registrationNumber: null,
    })
    expect(row.createdByName).toBe(`RxStages receptionist ${TAG}`)
  })

  it("lists only this patient's stages, and not one that was removed", async () => {
    const one = await newPatient('first')
    const two = await newPatient('second')
    expect(await stagesOf('admin', one.patientId)).toEqual([])
    const kept = await prescribe('doctorA', one.caseId)
    const removed = await prescribe('doctorA', one.caseId)
    await prescribe('doctorA', two.caseId)
    await db.update(caseStages).set({ deletedAt: new Date() }).where(eq(caseStages.id, removed))

    const rows = await stagesOf('admin', one.patientId)

    expect(rows.map((r) => r.id)).toEqual([kept])
    expect((await allStagesFor('admin', one.name)).map((r) => r.id)).toEqual([kept])
  })
})
