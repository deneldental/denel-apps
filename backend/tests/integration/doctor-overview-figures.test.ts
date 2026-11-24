/**
 * Task 8.15 (P2-28, X1) — the doctor's Overview.
 *
 *  - The doctor's four stat cards counted the CLINIC's day, not the doctor's: every doctor's open pending
 *    notes, every doctor's visits, and a patient who was checked in or in the chair was in neither number
 *    (`completed` was "checked in"; `scheduled + completed` was "booked"). Now booked and arrived come from
 *    `appointmentDayFigures` (Task 8.10's one rule), over the visits of THIS doctor, and the open notes are
 *    this doctor's. The answer is cached for 30 s, so the cache key names the doctor.
 *  - "Upcoming appointments" lists the visits that are still to be (or being) seen: every pre-arrival
 *    status plus checked in and in the chair, from today, never completed, cancelled or no-show. A doctor
 *    gets his own; anyone else (the receptionist, an administrator) gets every doctor's.
 *  - "Recent Medical Records" read the dead `medical_records` table. It is now the doctor's own latest live
 *    case stages.
 *
 * Every test runs in a `withRollback` sandbox against the local database and the routes are handed the
 * sandbox (the `getDb` stand-in below), so nothing is committed and nothing is left behind. Each doctor is
 * made new inside the sandbox, so his figures are exact whatever else is in the database.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/doctor-overview-figures.test.ts
 */
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'

// While a test is inside its sandbox, hand the routes the sandbox's transaction, so they see the rows the
// test inserted and everything is rolled back at the end.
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

import {
  caseStages,
  doctors,
  patients,
  pendingMedicalRecords,
  specialists,
  user as userTable,
} from '../../src/db/schema'
import { cache } from '../../src/lib/cache'
import { insertCase } from '../../src/lib/patient-case-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import type { HonoEnv } from '../../src/lib/types'
import { dashboardApp } from '../../src/routes/dashboard'
import { anyUserId, makeAppointment, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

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

async function get(path: string): Promise<{ status: number; data: Json | Json[] }> {
  const app = new Hono<HonoEnv>()
  app.route('/api/dashboard', dashboardApp)
  const res = await app.request(path, { headers: { Origin: 'http://localhost:5173' } })
  const body = (await res.json()) as { data: Json | Json[] }
  return { status: res.status, data: body.data }
}

function signInAs(userId: string, roleId: 'doctor' | 'receptionist' | 'admin') {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: userId,
    email: `${roleId}@deneldental.com`,
    name: roleId,
    role: roleId,
    roleId,
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true as never)
}

/**
 * A doctor with a login of his own. `specialist` is how the portal's Add specialist makes one (the doctor
 * row reaches the login through a specialist), `user` how the seed does (the row points at the login).
 */
async function makeDoctorLogin(tx: DB, shape: 'specialist' | 'user') {
  const userId = randomUUID()
  await tx.insert(userTable).values({
    id: userId,
    name: `IT Overview ${shape} ${userId.slice(0, 6)}`,
    email: `overview-${userId}@overview.test`,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  if (shape === 'user') {
    const [d] = await tx.insert(doctors).values({ userId, specialty: 'General' }).returning()
    return { userId, doctorId: d.id }
  }
  const [s] = await tx
    .insert(specialists)
    .values({
      name: `IT Overview specialist ${userId.slice(0, 6)}`,
      userId,
      defaultCommissionRate: 0,
    })
    .returning()
  const [d] = await tx
    .insert(doctors)
    .values({ specialistId: s.id, specialty: 'General' })
    .returning()
  return { userId, doctorId: d.id }
}

const today = () => new Date()

describe.skipIf(noDb)('Task 8.15 — what the doctor’s Overview counts and lists', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => {
    sandbox.db = null
  })

  it('doctor stats count only my appointments; an in-chair visit is counted', async () => {
    await inSandbox(async (tx) => {
      const mine = await makeDoctorLogin(tx, 'specialist')
      const other = await makeDoctorLogin(tx, 'user')
      const patientId = await makePatient(tx, `IT Overview ${randomUUID().slice(0, 6)}`)
      // Mine: five that are going to happen or have (three of them arrived), two that never did.
      for (const status of [
        'scheduled',
        'confirmed',
        'checked_in',
        'in_chair',
        'completed',
        'cancelled',
        'no_show',
      ]) {
        await makeAppointment(tx, { patientId, doctorId: mine.doctorId, status, date: today() })
      }
      // Another doctor's day: none of it is mine.
      for (const status of ['scheduled', 'in_chair', 'in_chair', 'completed']) {
        await makeAppointment(tx, { patientId, doctorId: other.doctorId, status, date: today() })
      }
      // An ARCHIVED patient's visits with me are in no number either (Task 8.20-B2a: a count is a to-do prompt).
      const archivedId = await makePatient(tx, `IT Overview archived ${randomUUID().slice(0, 6)}`)
      await tx.update(patients).set({ archived: true }).where(eq(patients.id, archivedId))
      for (const status of ['scheduled', 'checked_in', 'completed']) {
        await makeAppointment(tx, {
          patientId: archivedId,
          doctorId: mine.doctorId,
          status,
          date: today(),
        })
      }
      signInAs(mine.userId, 'doctor')

      const res = await get('/api/dashboard/doctor/stats')

      expect(res.status).toBe(200)
      expect(res.data).toMatchObject({ todayBooked: 5, todayCheckedIn: 3 })
    })
  })

  it("the doctor's stats count only his own open rows", async () => {
    await inSandbox(async (tx) => {
      const first = await makeDoctorLogin(tx, 'specialist')
      const second = await makeDoctorLogin(tx, 'user')
      const patientId = await makePatient(tx, `IT Overview ${randomUUID().slice(0, 6)}`)
      const note = (doctorId: string, status: string) =>
        tx.insert(pendingMedicalRecords).values({ patientId, doctorId, status })
      // The first doctor has two notes to write and one he has written; the second has three.
      await note(first.doctorId, 'pending')
      await note(first.doctorId, 'pending')
      await note(first.doctorId, 'completed')
      await note(second.doctorId, 'pending')
      await note(second.doctorId, 'pending')
      await note(second.doctorId, 'pending')
      // A note for an ARCHIVED patient is nobody's to write any more (Task 8.20-B2a): the first doctor's
      // count stays at two.
      const archivedId = await makePatient(tx, `IT Overview archived ${randomUUID().slice(0, 6)}`)
      await tx.update(patients).set({ archived: true }).where(eq(patients.id, archivedId))
      await tx
        .insert(pendingMedicalRecords)
        .values({ patientId: archivedId, doctorId: first.doctorId, status: 'pending' })

      // Read one after the other with no cache cleared in between: a cache keyed on the route alone
      // would hand the second doctor the first one's figure.
      signInAs(first.userId, 'doctor')
      const firstStats = await get('/api/dashboard/doctor/stats')
      signInAs(second.userId, 'doctor')
      const secondStats = await get('/api/dashboard/doctor/stats')

      expect(firstStats.data).toMatchObject({ pendingMedicalRecords: 2 })
      expect(secondStats.data).toMatchObject({ pendingMedicalRecords: 3 })
    })
  })

  it('an administrator’s doctor stats stay the clinic’s, not one doctor’s', async () => {
    await inSandbox(async (tx) => {
      const adminId = await anyUserId(tx)
      signInAs(adminId, 'admin')
      cache.delete('dashboard:stats:doctor:all')
      const before = (await get('/api/dashboard/doctor/stats')).data as Json

      const one = await makeDoctorLogin(tx, 'specialist')
      const two = await makeDoctorLogin(tx, 'user')
      const patientId = await makePatient(tx, `IT Overview ${randomUUID().slice(0, 6)}`)
      await makeAppointment(tx, {
        patientId,
        doctorId: one.doctorId,
        status: 'checked_in',
        date: today(),
      })
      await makeAppointment(tx, {
        patientId,
        doctorId: two.doctorId,
        status: 'scheduled',
        date: today(),
      })
      cache.delete('dashboard:stats:doctor:all')
      const after = (await get('/api/dashboard/doctor/stats')).data as Json

      expect((after.todayBooked as number) - (before.todayBooked as number)).toBe(2)
      expect((after.todayCheckedIn as number) - (before.todayCheckedIn as number)).toBe(1)
    })
  })

  // ── Upcoming appointments ────────────────────────────────────────────────

  /** The visits `/upcoming-appointments` lists, as `status` by patient, for the patients the test made. */
  async function upcomingFor(patientIds: string[]) {
    const res = await get('/api/dashboard/upcoming-appointments?limit=500')
    expect(res.status).toBe(200)
    const rows = res.data as Array<{ status: string; patientId: string }>
    return rows.filter((r) => patientIds.includes(r.patientId)).map((r) => r.status)
  }

  // The doctor's Overview links each row to `/patients/<patient.id>` and draws the patient's photo, and
  // `AppointmentRow` (portal `features/dashboard/types.ts`) types both as present. The route read only the
  // patient's name and phone, so every row opened `/patients/undefined` (fix round 2, R5 finding 1): the
  // rows' own tests were built by hand and never saw it. This reads what the route REALLY sends.
  it('each upcoming visit carries its patient’s id, name, phone and photo, for a doctor, the receptionist and the administrator', async () => {
    await inSandbox(async (tx) => {
      const mine = await makeDoctorLogin(tx, 'specialist')
      const name = `IT Overview ${randomUUID().slice(0, 6)}`
      const patientId = await makePatient(tx, name)
      await tx
        .update(patients)
        .set({ phone: '0240000099', profileImage: 'https://images.test/ama.png' })
        .where(eq(patients.id, patientId))
      await makeAppointment(tx, {
        patientId,
        doctorId: mine.doctorId,
        status: 'scheduled',
        date: today(),
      })

      for (const who of ['doctor', 'receptionist', 'admin'] as const) {
        signInAs(who === 'doctor' ? mine.userId : await anyUserId(tx), who)
        const res = await get('/api/dashboard/upcoming-appointments?limit=500')
        expect(res.status, who).toBe(200)
        const rows = (res.data as Array<{ patientId: string; patient: Json }>).filter(
          (r) => r.patientId === patientId
        )

        expect(rows, `${who} reads the visit`).toHaveLength(1)
        // `id` is what the card links to, `profileImage` what it draws; nothing else is added by hand.
        expect(rows[0].patient, who).toEqual({
          id: patientId,
          name,
          phone: '0240000099',
          profileImage: 'https://images.test/ama.png',
        })
      }
    })
  })

  // Fix round 1 (review Important 1): the receptionist's Overview card says whose visit each row is, but the
  // route loaded only `doctor.user`, and a doctor made by Add specialist has no login of his own (both
  // doctors of the owner's database are such), so the row had a visit type and no name. The route now loads
  // the specialist the way the public confirm route does, with NAMED columns only: the `doctors` row and
  // the `specialists` row (TIN, payout and bank details, commission and withholding rates, calendar id,
  // contact details) used to go out whole to everyone who may read the list.
  it('an upcoming visit names its doctor however the doctor was made, and sends no more of him than a name', async () => {
    await inSandbox(async (tx) => {
      const SECRET = {
        tin: `TIN-${randomUUID().slice(0, 8)}`,
        account: `ACC-${randomUUID().slice(0, 8)}`,
        calendar: `cal-${randomUUID().slice(0, 8)}@group.calendar.test`,
        email: `${randomUUID().slice(0, 8)}@doctor.test`,
        loginEmail: `login-${randomUUID().slice(0, 8)}@doctor.test`,
        // Unique, so a patient's own number in the answer can never be taken for the doctor's.
        phone: `0301${Math.floor(1_000_000 + Math.random() * 9_000_000)}`,
        licence: `LIC-${randomUUID().slice(0, 8)}`,
        bio: `bio ${randomUUID().slice(0, 8)}`,
      }
      /** A specialist with every sensitive column filled in, and the doctor row made from it. */
      const fullSpecialist = async (label: string, userId: string | null) => {
        const [s] = await tx
          .insert(specialists)
          .values({
            name: `IT Overview ${label} ${randomUUID().slice(0, 6)}`,
            userId,
            tin: SECRET.tin,
            payoutMethod: 'bank',
            payoutAccountDetails: { accountNumber: SECRET.account },
            gcalCalendarId: SECRET.calendar,
            contactEmail: SECRET.email,
            contactPhone: SECRET.phone,
            defaultCommissionRate: 12,
            withholdingTaxRate: 5,
          })
          .returning()
        const [d] = await tx
          .insert(doctors)
          .values({
            specialistId: s.id,
            specialty: 'Orthodontics',
            licenseNumber: SECRET.licence,
            bio: SECRET.bio,
            contactNumber: SECRET.phone,
          })
          .returning()
        return { specialist: s, doctorId: d.id }
      }

      // 1. Made by Add specialist, no login (what both of the owner's doctors are).
      const noLogin = await fullSpecialist('no login', null)
      // 2. Made by Add specialist, and the specialist has a login of his own.
      const loginId = randomUUID()
      await tx.insert(userTable).values({
        id: loginId,
        name: `IT Overview login ${loginId.slice(0, 6)}`,
        email: SECRET.loginEmail,
        phone: SECRET.phone,
        image: `https://images.test/${SECRET.account}.png`,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      const withLogin = await fullSpecialist('with login', loginId)
      // 3. A doctor row that points at a login directly (the seed's way).
      const directId = randomUUID()
      await tx.insert(userTable).values({
        id: directId,
        name: `IT Overview direct ${directId.slice(0, 6)}`,
        email: `direct-${directId}@overview.test`,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      const [direct] = await tx
        .insert(doctors)
        .values({ userId: directId, specialty: 'General', licenseNumber: SECRET.licence })
        .returning()

      const visits = new Map<string, string>()
      for (const [label, doctorId] of [
        ['noLogin', noLogin.doctorId],
        ['withLogin', withLogin.doctorId],
        ['direct', direct.id],
      ] as const) {
        const patientId = await makePatient(tx, `IT Overview ${label} ${randomUUID().slice(0, 6)}`)
        await makeAppointment(tx, { patientId, doctorId, status: 'scheduled', date: today() })
        visits.set(label, patientId)
      }
      signInAs(await anyUserId(tx), 'receptionist')

      const app = new Hono<HonoEnv>()
      app.route('/api/dashboard', dashboardApp)
      const res = await app.request('/api/dashboard/upcoming-appointments?limit=500', {
        headers: { Origin: 'http://localhost:5173' },
      })
      expect(res.status).toBe(200)
      const text = await res.text()
      const rows = (JSON.parse(text) as { data: Array<{ patientId: string; doctor: Json }> }).data
      const doctorOf = (label: string) => {
        const row = rows.find((r) => r.patientId === visits.get(label))
        expect(row, label).toBeDefined()
        return row?.doctor as Json
      }
      const keys = (value: unknown) => Object.keys(value as object).sort()

      // 1. The specialist's own name is the doctor's; nothing else of him, or of the doctors row.
      const first = doctorOf('noLogin')
      expect(keys(first)).toEqual(['id', 'specialist', 'user'])
      expect(first.id).toBe(noLogin.doctorId)
      expect(first.user).toBeNull()
      expect(keys(first.specialist)).toEqual(['name', 'user'])
      expect((first.specialist as Json).name).toBe(noLogin.specialist.name)
      expect((first.specialist as Json).user).toBeNull()

      // 2. The login's name comes with the specialist's.
      const second = doctorOf('withLogin')
      expect(keys(second)).toEqual(['id', 'specialist', 'user'])
      expect(second.user).toBeNull()
      expect(keys(second.specialist)).toEqual(['name', 'user'])
      expect(keys((second.specialist as Json).user)).toEqual(['name'])
      expect(((second.specialist as Json).user as Json).name).toBe(
        `IT Overview login ${loginId.slice(0, 6)}`
      )

      // 3. A doctor row that points at a login keeps what it always sent: the login's name.
      const third = doctorOf('direct')
      expect(keys(third)).toEqual(['id', 'specialist', 'user'])
      expect(third.specialist).toBeNull()
      expect(keys(third.user)).toEqual(['name'])

      // Nothing the specialist, the login or the doctors row keeps is anywhere in the answer.
      for (const secret of Object.values(SECRET)) expect(text, secret).not.toContain(secret)
      for (const key of [
        'tin',
        'payoutMethod',
        'payoutAccountDetails',
        'gcalCalendarId',
        'defaultCommissionRate',
        'withholdingTaxRate',
        'contactEmail',
        'contactPhone',
        'licenseNumber',
        'bio',
        'specialistType',
        'registrationNumber',
        'emailVerified',
        'roleId',
      ]) {
        expect(text, key).not.toContain(`"${key}"`)
      }
    })
  })

  it("/upcoming-appointments lists every doctor's visits for an administrator", async () => {
    await inSandbox(async (tx) => {
      const one = await makeDoctorLogin(tx, 'specialist')
      const two = await makeDoctorLogin(tx, 'user')
      const p1 = await makePatient(tx, `IT Overview ${randomUUID().slice(0, 6)}`)
      const p2 = await makePatient(tx, `IT Overview ${randomUUID().slice(0, 6)}`)
      await makeAppointment(tx, {
        patientId: p1,
        doctorId: one.doctorId,
        status: 'scheduled',
        date: today(),
      })
      await makeAppointment(tx, {
        patientId: p2,
        doctorId: two.doctorId,
        status: 'scheduled',
        date: today(),
      })
      signInAs(await anyUserId(tx), 'admin')

      const listed = await upcomingFor([p1, p2])

      expect(listed).toEqual(['scheduled', 'scheduled'])
    })
  })

  it("the receptionist's upcoming appointments list every doctor's visits, including a confirmed, a rescheduled and an in-chair one, and no completed one", async () => {
    await inSandbox(async (tx) => {
      const one = await makeDoctorLogin(tx, 'specialist')
      const two = await makeDoctorLogin(tx, 'user')
      const patientId = await makePatient(tx, `IT Overview ${randomUUID().slice(0, 6)}`)
      const visits: Array<[string, string]> = [
        [one.doctorId, 'scheduled'],
        [one.doctorId, 'confirmed'],
        [one.doctorId, 'rescheduled'],
        [two.doctorId, 'checked_in'],
        [two.doctorId, 'in_chair'],
        // Over, or never going to happen: not "upcoming".
        [one.doctorId, 'completed'],
        [two.doctorId, 'cancelled'],
        [two.doctorId, 'no_show'],
      ]
      for (const [doctorId, status] of visits) {
        await makeAppointment(tx, { patientId, doctorId, status, date: today() })
      }
      signInAs(await anyUserId(tx), 'receptionist')

      const listed = await upcomingFor([patientId])

      expect(listed.sort()).toEqual(
        ['checked_in', 'confirmed', 'in_chair', 'rescheduled', 'scheduled'].sort()
      )
    })
  })

  it('a doctor’s upcoming appointments are his own', async () => {
    await inSandbox(async (tx) => {
      const mine = await makeDoctorLogin(tx, 'specialist')
      const other = await makeDoctorLogin(tx, 'user')
      const patientId = await makePatient(tx, `IT Overview ${randomUUID().slice(0, 6)}`)
      for (const status of ['scheduled', 'in_chair', 'completed']) {
        await makeAppointment(tx, { patientId, doctorId: mine.doctorId, status, date: today() })
      }
      await makeAppointment(tx, {
        patientId,
        doctorId: other.doctorId,
        status: 'confirmed',
        date: today(),
      })
      signInAs(mine.userId, 'doctor')

      const listed = await upcomingFor([patientId])

      expect(listed.sort()).toEqual(['in_chair', 'scheduled'])
    })
  })

  // ── Recent Medical Records ───────────────────────────────────────────────

  it('Recent Medical Records lists the doctor’s own latest live stages, newest first, at most ten', async () => {
    await inSandbox(async (tx) => {
      const mine = await makeDoctorLogin(tx, 'specialist')
      const other = await makeDoctorLogin(tx, 'user')
      const patientId = await makePatient(tx, `IT Overview ${randomUUID().slice(0, 6)}`)
      const kase = await insertCase(tx, { patientId, status: 'open', createdById: mine.userId })
      const stage = (over: Partial<typeof caseStages.$inferInsert>) =>
        tx
          .insert(caseStages)
          .values({
            caseId: kase.id,
            stageType: 'review',
            data: {},
            createdById: mine.userId,
            ...over,
          })
          .returning()
      // Twelve of mine, oldest first, one of them removed; and one of the other doctor's.
      const minutes = (n: number) => new Date(Date.now() - n * 60_000)
      for (let i = 12; i >= 1; i--) {
        await stage({
          createdAt: minutes(i),
          stageType: i === 3 ? 'diagnosis' : 'presenting_complaint',
          data:
            i === 3
              ? { icd10Codes: [{ code: 'K02.1', title: 'Caries of dentine' }] }
              : { items: [{ id: 'x', name: 'toothache', displayName: `Toothache ${i}` }] },
          ...(i === 5 ? { deletedAt: new Date() } : {}),
        })
      }
      await stage({ createdById: other.userId, createdAt: minutes(0.5) })
      signInAs(mine.userId, 'doctor')

      const res = await get('/api/dashboard/recent-medical-records?limit=10')

      expect(res.status).toBe(200)
      const rows = res.data as Array<{
        caseId: string
        caseNumber: string
        stageType: string
        summary: string | null
        patient: { id: string; name: string }
      }>
      // Ten, the removed one and the other doctor's left out, the newest first.
      expect(rows).toHaveLength(10)
      expect(rows.map((r) => r.summary)).toEqual([
        'Toothache 1',
        'Toothache 2',
        'K02.1 — Caries of dentine',
        'Toothache 4',
        'Toothache 6',
        'Toothache 7',
        'Toothache 8',
        'Toothache 9',
        'Toothache 10',
        'Toothache 11',
      ])
      // What the card links to: the case of the stage, and the patient.
      expect(rows[0]).toMatchObject({
        caseId: kase.id,
        caseNumber: kase.caseNumber,
        stageType: 'presenting_complaint',
        patient: { id: patientId },
      })
      expect(rows[2].stageType).toBe('diagnosis')
    })
  })

  /** One row of `/recent-medical-records`: what the tests below read. */
  type RecentRow = { caseId: string; summary: string | null }

  /** A case of a fresh patient with one stage by each of `authors`, each saying `<name>'s stage`. */
  async function stagesBy(tx: DB, authors: Array<{ userId: string; name: string }>) {
    const patientId = await makePatient(tx, `IT Overview ${randomUUID().slice(0, 6)}`)
    const kase = await insertCase(tx, {
      patientId,
      status: 'open',
      createdById: authors[0].userId,
    })
    for (const author of authors) {
      await tx.insert(caseStages).values({
        caseId: kase.id,
        stageType: 'review',
        data: { notes: `${author.name}'s stage` },
        createdById: author.userId,
      })
    }
    return kase
  }

  it('Recent Medical Records: the administrator reads the clinic’s stages, the doctor his own, anyone else none', async () => {
    await inSandbox(async (tx) => {
      const one = await makeDoctorLogin(tx, 'specialist')
      const two = await makeDoctorLogin(tx, 'user')
      const kase = await stagesBy(tx, [
        { userId: one.userId, name: 'one' },
        { userId: two.userId, name: 'two' },
      ])
      const read = async () => get('/api/dashboard/recent-medical-records?limit=100')
      const ofTheCase = (res: { data: Json | Json[] }) =>
        (res.data as RecentRow[]).filter((r) => r.caseId === kase.id).map((r) => r.summary)

      // The administrator reads the clinic's: both doctors' stages.
      signInAs(await anyUserId(tx), 'admin')
      expect(ofTheCase(await read()).sort()).toEqual(["one's stage", "two's stage"])

      // A doctor reads his own.
      signInAs(one.userId, 'doctor')
      expect(ofTheCase(await read())).toEqual(["one's stage"])

      // The front desk holds `medical_records:read` (through the clinical bundle) but a summary of every
      // clinical stage is not hers: the answer is a list with nothing in it, not a refusal.
      signInAs(await anyUserId(tx), 'receptionist')
      const front = await read()
      expect(front.status).toBe(200)
      expect(front.data).toEqual([])
    })
  })

  // ── A doctor-role login with no `doctors` row (fix round 1, I-1) ───────────
  //
  // A login can hold the doctor ROLE while nothing links it to a `doctors` row (no `doctors.userId`, and no
  // specialist of his with a row): his day-sheet already says "unlinked". His Overview must read zero and
  // list nothing. If the guard slipped he would be handed the CLINIC'S figures and every doctor's visits,
  // with the patients' names and phones.

  /** A login with the doctor role and no doctors row of any shape. */
  async function makeUnlinkedDoctorLogin(tx: DB) {
    const userId = randomUUID()
    await tx.insert(userTable).values({
      id: userId,
      name: `IT Overview unlinked ${userId.slice(0, 6)}`,
      email: `overview-${userId}@overview.test`,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    return userId
  }

  /** Another doctor with a live day: visits today, a note to write, and a stage on a case. */
  async function aBusyDoctor(tx: DB) {
    const busy = await makeDoctorLogin(tx, 'user')
    const patientId = await makePatient(tx, `IT Overview ${randomUUID().slice(0, 6)}`)
    await makeAppointment(tx, {
      patientId,
      doctorId: busy.doctorId,
      status: 'checked_in',
      date: today(),
    })
    await makeAppointment(tx, {
      patientId,
      doctorId: busy.doctorId,
      status: 'scheduled',
      date: today(),
    })
    await tx
      .insert(pendingMedicalRecords)
      .values({ patientId, doctorId: busy.doctorId, status: 'pending' })
    const kase = await stagesBy(tx, [{ userId: busy.userId, name: 'busy' }])
    return { patientId, caseId: kase.id }
  }

  it('a doctor-role login with no doctor row reads zero on the stats, not the clinic’s figures', async () => {
    await inSandbox(async (tx) => {
      const unlinked = await makeUnlinkedDoctorLogin(tx)
      await aBusyDoctor(tx)
      // The answer is memoised per whose figures it holds: read this one fresh.
      cache.delete('dashboard:stats:doctor:none')
      signInAs(unlinked, 'doctor')

      const res = await get('/api/dashboard/doctor/stats')

      expect(res.status).toBe(200)
      expect(res.data).toMatchObject({
        pendingMedicalRecords: 0,
        todayBooked: 0,
        todayCheckedIn: 0,
      })
    })
  })

  it('a doctor-role login with no doctor row gets no upcoming appointments while another doctor has one', async () => {
    await inSandbox(async (tx) => {
      const unlinked = await makeUnlinkedDoctorLogin(tx)
      const { patientId } = await aBusyDoctor(tx)
      signInAs(unlinked, 'doctor')

      const res = await get('/api/dashboard/upcoming-appointments?limit=500')

      expect(res.status).toBe(200)
      expect(res.data).toEqual([])
      // …while the same visit is on the list for someone who may see every doctor's.
      signInAs(await anyUserId(tx), 'receptionist')
      const front = (await get('/api/dashboard/upcoming-appointments?limit=500')).data as Array<{
        patientId: string
      }>
      expect(front.some((r) => r.patientId === patientId)).toBe(true)
    })
  })

  it('a doctor-role login with no doctor row sees none of another doctor’s stages in Recent Medical Records', async () => {
    await inSandbox(async (tx) => {
      const unlinked = await makeUnlinkedDoctorLogin(tx)
      const { caseId } = await aBusyDoctor(tx)
      signInAs(unlinked, 'doctor')

      const res = await get('/api/dashboard/recent-medical-records?limit=100')

      expect(res.status).toBe(200)
      expect((res.data as RecentRow[]).filter((r) => r.caseId === caseId)).toEqual([])
      expect(res.data).toEqual([])
    })
  })
})
