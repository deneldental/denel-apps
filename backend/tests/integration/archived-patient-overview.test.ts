/**
 * Task 8.20-B2a — an ARCHIVED patient leaves the screens people work in every day (real Postgres).
 *
 * The owner decided it on 2026-11-23: an archived patient is visible only to an Administrator. B1 built the
 * rule and the guard for a patient id in a PATH or a QUERY (tests/integration/archived-patient-visibility.test.ts).
 * What the guard cannot see is a LIST, a COUNT or a read by a visit's own id, and until now those showed an
 * archived patient to everyone: the Overview said "8 patients" where the list held 7 and listed the archived
 * patient's birthday with a Call link, the calendar and the day's lists carried her visits, the bell rang for
 * them and "Notes to write" held her note. Two tiers (the controller's ruling):
 *
 *  - EVERYONE, the administrator too (an alert or a count is a to-do prompt; the administrator reaches an
 *    archived patient from Patient Records): the Overview's counts, the upcoming-visits card, the doctor's
 *    latest stages, the birthday and follow-up alerts, the bell.
 *  - NON-ADMINISTRATORS only (the administrator keeps seeing the rows): the calendar and the list view, a
 *    visit by its own id (GET, PATCH, DELETE), the day's lists (reception and doctor lens, standalone
 *    estimates included), the notes to write and the legacy record list, the patient reminders, the overdue
 *    plans of the Overview and Reminders cards, and the door that texts a patient the payment reminder.
 *
 * Every test builds a world of its own in a `withRollback` sandbox: an ACTIVE and an ARCHIVED patient, each
 * with the same visits, a birthday today, a note to write, a stage, a draft estimate, an overdue plan and a
 * reminder, all with one new doctor, so each answer can be read EXACTLY (the doctor's own lists hold nothing
 * else) and the clinic-wide counts are read as before-and-after differences. The sandbox is handed to the
 * routes (the `getDb` stand-in below), so nothing is committed and nothing is left behind. Only `Date` is
 * faked, and only while a route runs, at noon today, so a visit "in twenty minutes" is today whatever the
 * time of day. SMS and Google Calendar are stubbed (a test here never sends a text).
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/archived-patient-overview.test.ts
 */
import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'

// The routes call `getDb(...)` themselves. While a test is inside its sandbox, hand them the sandbox's
// transaction, so they see the rows the test inserted and everything is rolled back at the end.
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
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn(async () => null),
  syncAppointmentCreated: vi.fn(async () => null),
  syncAppointmentDeleted: vi.fn(async () => null),
  syncAppointmentUpdated: vi.fn(async () => null),
}))

import {
  appointments,
  caseStages,
  doctors,
  medicalRecords,
  orthoConsentForms,
  patientReminders,
  patients,
  paymentPlans,
  pendingMedicalRecords,
  user as userTable,
} from '../../src/db/schema'
import { cache } from '../../src/lib/cache'
import { insertCase } from '../../src/lib/patient-case-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import type { HonoEnv } from '../../src/lib/types'
import { appointmentsApp } from '../../src/routes/appointments'
import { dashboardApp } from '../../src/routes/dashboard'
import { medicalRecordsApp } from '../../src/routes/medical-records'
import { patientRemindersApp } from '../../src/routes/patient-reminders'
import { paymentPlansApp } from '../../src/routes/payment-plans'
import { remindersApp } from '../../src/routes/reminders'
import { worklistApp } from '../../src/routes/worklist'
import {
  accountIdByCode,
  anyUserId,
  makeAppointment,
  makeDraftInvoice,
  makePatient,
  makeSpecialist,
} from './_fixtures'
import { noDb, withRollback } from './_setup'

const app = new Hono<HonoEnv>()
  .route('/api/dashboard', dashboardApp)
  .route('/api/appointments', appointmentsApp)
  .route('/api/worklist', worklistApp)
  .route('/api/medical-records', medicalRecordsApp)
  .route('/api/patient-reminders', patientRemindersApp)
  .route('/api/payment-plans', paymentPlansApp)
  .route('/api/reminders', remindersApp)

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
type Role = 'admin' | 'receptionist' | 'doctor'

function signInAs(userId: string, roleId: Role) {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: userId,
    email: `${roleId}@deneldental.com`,
    name: roleId,
    role: roleId,
    roleId,
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true as never)
}

/** Today at noon, local time: the instant `Date` is faked to while a route runs. */
const NOON = (() => {
  const noon = new Date()
  noon.setHours(12, 0, 0, 0)
  return noon
})()
const minutesAfterNoon = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000)
/** Today's local date, `YYYY-MM-DD`: the day the day's lists are asked for. */
const TODAY = `${NOON.getFullYear()}-${String(NOON.getMonth() + 1).padStart(2, '0')}-${String(NOON.getDate()).padStart(2, '0')}`

/** One request through the routes, the clock at noon while it runs. */
async function send(method: string, path: string, body?: unknown) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOON)
  try {
    const res = await app.request(path, {
      method,
      headers: { Origin: 'http://localhost:5173', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await res.text()
    return { status: res.status, json: (text ? JSON.parse(text) : null) as Json | null }
  } finally {
    vi.useRealTimers()
  }
}
const get = (path: string) => send('GET', path)

/** The rows of an answer shaped `{ success, data: [...] }` (or `{ data: { … } }`). */
const dataOf = <T = Json>(res: { json: Json | null }) => (res.json?.data ?? []) as T[]
const idsOf = (rows: Array<{ id?: unknown }>) => rows.map((r) => r.id)

// ── The world ────────────────────────────────────────────────────────────────

interface Side {
  patientId: string
  /** The visit still to come (20 minutes after noon). */
  visitId: string
  /** The visit already done (a minute before noon): the follow-up list's. */
  doneVisitId: string
  noteId: string
  reminderId: string
  planId: string
  estimateInvoiceId: string
  caseId: string
  stageId: string
  medicalRecordId: string
}

interface World {
  adminId: string
  doctorLoginId: string
  doctorId: string
  active: Side
  archived: Side
  /** A specialist (an external lab case's referring doctor) and the reminder aimed at him: no patient at all. */
  specialistId: string
  specialistReminderId: string
}

/**
 * A new doctor (a login and a `doctors` row that points at it) and two patients with everything the daily
 * screens read about a patient. They differ in one thing only: the second is archived.
 */
async function buildWorld(tx: DB): Promise<World> {
  const adminId = await anyUserId(tx)
  const doctorLoginId = randomUUID()
  await tx.insert(userTable).values({
    id: doctorLoginId,
    name: `IT Archived overview doctor ${doctorLoginId.slice(0, 6)}`,
    email: `overview-${doctorLoginId}@overview.test`,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  const [doctor] = await tx
    .insert(doctors)
    .values({ userId: doctorLoginId, specialty: 'General' })
    .returning()
  const revenueAccountId = await accountIdByCode(tx, '4100')

  const side = async (label: 'active' | 'archived'): Promise<Side> => {
    const patientId = await makePatient(
      tx,
      `IT Archived overview ${label} ${randomUUID().slice(0, 6)}`
    )
    await tx
      .update(patients)
      .set({
        // A phone, and a birthday today (a real year: 1990 is after the placeholder year).
        phone: '0240000099',
        dob: new Date(Date.UTC(1990, NOON.getMonth(), NOON.getDate())),
        ...(label === 'archived'
          ? { archived: true, archivedAt: new Date(), archivedBy: adminId }
          : {}),
      })
      .where(eq(patients.id, patientId))

    // The bell's visit is minutes away, and the archived patient's is five minutes after the active one's.
    const visitId = await makeAppointment(tx, {
      patientId,
      doctorId: doctor.id,
      status: 'scheduled',
      date: minutesAfterNoon(label === 'active' ? 20 : 25),
    })
    const doneVisitId = await makeAppointment(tx, {
      patientId,
      doctorId: doctor.id,
      status: 'completed',
      date: minutesAfterNoon(label === 'active' ? -1 : -2),
    })
    const [note] = await tx
      .insert(pendingMedicalRecords)
      .values({ patientId, doctorId: doctor.id, status: 'pending', appointmentId: doneVisitId })
      .returning({ id: pendingMedicalRecords.id })
    const [reminder] = await tx
      .insert(patientReminders)
      .values({
        patientId,
        title: `IT reminder ${label}`,
        reminderDate: minutesAfterNoon(-30),
        assignedToId: doctorLoginId,
        status: 'pending',
      })
      .returning({ id: patientReminders.id })
    const [plan] = await tx
      .insert(paymentPlans)
      .values({
        patientId,
        originalAmount: 100_000,
        totalAmount: 100_000,
        startDate: minutesAfterNoon(-60 * 24 * 40),
        status: 'overdue',
        type: 'flexible',
      })
      .returning({ id: paymentPlans.id })
    const { invoiceId } = await makeDraftInvoice(tx, {
      patientId,
      userId: doctorLoginId,
      amount: 5_000,
      revenueAccountId,
    })
    const kase = await insertCase(tx, { patientId, status: 'open', createdById: doctorLoginId })
    const [stage] = await tx
      .insert(caseStages)
      .values({
        caseId: kase.id,
        stageType: 'review',
        data: { notes: `IT ${label} stage` },
        createdById: doctorLoginId,
      })
      .returning({ id: caseStages.id })
    const [record] = await tx
      .insert(medicalRecords)
      .values({ patientId, doctorId: doctor.id, createdById: doctorLoginId, notes: `IT ${label}` })
      .returning({ id: medicalRecords.id })
    await tx.insert(orthoConsentForms).values({ patientId, status: 'signed' })

    return {
      patientId,
      visitId,
      doneVisitId,
      noteId: note.id,
      reminderId: reminder.id,
      planId: plan.id,
      estimateInvoiceId: invoiceId,
      caseId: kase.id,
      stageId: stage.id,
      medicalRecordId: record.id,
    }
  }

  const active = await side('active')
  const archived = await side('archived')

  // A reminder for a SPECIALIST has no patient: its `patientId` is NULL (the table's only nullable patient id
  // among the ones the daily screens filter). `not exists (... where id = NULL ...)` keeps it on every list; a
  // rewrite to a join, or to `archived = false` on a left join, would drop it with every other test green
  // (the review of Task 8.20-B2a, M-4). It is assigned to the same login as the patients' reminders, so the
  // `assignedToMe` lists below read it too.
  const specialistId = await makeSpecialist(tx)
  const [specialistReminder] = await tx
    .insert(patientReminders)
    .values({
      patientId: null,
      targetType: 'specialist',
      targetSpecialistId: specialistId,
      title: 'IT reminder specialist',
      reminderDate: minutesAfterNoon(-30),
      assignedToId: doctorLoginId,
      status: 'pending',
    })
    .returning({ id: patientReminders.id })

  return {
    adminId,
    doctorLoginId,
    doctorId: doctor.id,
    active,
    archived,
    specialistId,
    specialistReminderId: specialistReminder.id,
  }
}

/** Run `fn` against a fresh world, in a sandbox. */
const inWorld = <T>(fn: (world: World, tx: DB) => Promise<T>) =>
  inSandbox(async (tx) => fn(await buildWorld(tx), tx))

// The Overview memoises its figures for 30 s: a test reads them before and after it writes, so the memo is
// emptied before every read.
const STATS_KEYS = [
  'dashboard:stats:admin:day',
  'dashboard:stats:receptionist:day',
  'dashboard:stats:doctor:all',
]
const read = (path: string, extraKeys: string[] = []) => {
  for (const key of [...STATS_KEYS, ...extraKeys]) cache.delete(key)
  return get(path)
}

beforeEach(() => vi.clearAllMocks())
afterEach(() => {
  vi.useRealTimers()
  sandbox.db = null
})

describe.skipIf(noDb)('an archived patient leaves the daily screens [Task 8.20-B2a]', () => {
  // ── The Overview: counts, cards and alerts, for EVERYONE ────────────────────

  it("the receptionist's Total Patients and her visit counts count the active patient only", async () => {
    await inSandbox(async (tx) => {
      const adminId = await anyUserId(tx)
      signInAs(adminId, 'receptionist')
      const before = (await read('/api/dashboard/receptionist/stats')).json?.data as Json

      await buildWorld(tx)
      const after = (await read('/api/dashboard/receptionist/stats')).json?.data as Json

      // One active patient was added, and one archived: the count rose by ONE (it used to rise by two,
      // which is how the Overview said 8 where the patient list held 7).
      expect((after.totalPatients as number) - (before.totalPatients as number)).toBe(1)
      // Each patient has a visit to come and a visit done today: only the active patient's two are booked,
      // and only the done one has arrived.
      expect((after.todayBooked as number) - (before.todayBooked as number)).toBe(2)
      expect((after.todayCheckedIn as number) - (before.todayCheckedIn as number)).toBe(1)
    })
  })

  it("the administrator's own Overview counts the active patient only, new patients and visits alike", async () => {
    await inSandbox(async (tx) => {
      const adminId = await anyUserId(tx)
      signInAs(adminId, 'admin')
      const before = (await read('/api/dashboard/stats?period=day')).json?.data as Json

      await buildWorld(tx)
      const after = (await read('/api/dashboard/stats?period=day')).json?.data as Json

      expect((after.totalPatients as number) - (before.totalPatients as number)).toBe(1)
      expect((after.booked as number) - (before.booked as number)).toBe(2)
      expect((after.checkedIn as number) - (before.checkedIn as number)).toBe(1)
    })
  })

  it("the doctor's cards count the active patient only: the clinic's for the administrator, his own for the doctor", async () => {
    await inSandbox(async (tx) => {
      const adminId = await anyUserId(tx)
      signInAs(adminId, 'admin')
      const before = (await read('/api/dashboard/doctor/stats')).json?.data as Json

      const world = await buildWorld(tx)
      const after = (await read('/api/dashboard/doctor/stats')).json?.data as Json

      expect((after.newPatients as number) - (before.newPatients as number)).toBe(1)
      expect((after.signedConsentForms as number) - (before.signedConsentForms as number)).toBe(1)
      expect(
        (after.pendingMedicalRecords as number) - (before.pendingMedicalRecords as number)
      ).toBe(1)
      expect((after.todayBooked as number) - (before.todayBooked as number)).toBe(2)
      expect((after.todayCheckedIn as number) - (before.todayCheckedIn as number)).toBe(1)

      // The doctor reads his own: one note to write (the archived patient's is not his to write), two visits.
      signInAs(world.doctorLoginId, 'doctor')
      const own = (
        await read('/api/dashboard/doctor/stats', [`dashboard:stats:doctor:${world.doctorId}`])
      ).json?.data as Json
      expect(own).toMatchObject({ pendingMedicalRecords: 1, todayBooked: 2, todayCheckedIn: 1 })
    })
  })

  it('the upcoming-visits card lists the active patient’s visit and never the archived one’s, for every role', async () => {
    await inWorld(async (world, tx) => {
      for (const role of ['receptionist', 'admin', 'doctor'] as const) {
        signInAs(role === 'doctor' ? world.doctorLoginId : await anyUserId(tx), role)

        const res = await get('/api/dashboard/upcoming-appointments?limit=500')

        expect(res.status, role).toBe(200)
        const ids = idsOf(dataOf(res))
        expect(ids, `${role} sees the active patient's visit`).toContain(world.active.visitId)
        expect(ids, `${role} never sees the archived patient's`).not.toContain(
          world.archived.visitId
        )
      }
    })
  })

  it("the doctor's latest stages list the active patient’s stage only, for the administrator and the doctor", async () => {
    await inWorld(async (world, tx) => {
      for (const role of ['admin', 'doctor'] as const) {
        signInAs(role === 'doctor' ? world.doctorLoginId : await anyUserId(tx), role)

        const res = await get('/api/dashboard/recent-medical-records?limit=100')

        expect(res.status, role).toBe(200)
        const caseIds = dataOf<{ caseId: string }>(res).map((r) => r.caseId)
        expect(caseIds, `${role} sees the active patient's stage`).toContain(world.active.caseId)
        expect(caseIds, `${role} never sees the archived patient's`).not.toContain(
          world.archived.caseId
        )
      }
    })
  })

  it("the Overview's alerts list the active patient's birthday and follow-up and never the archived one's, for the administrator too", async () => {
    await inWorld(async (world, tx) => {
      for (const role of ['receptionist', 'admin'] as const) {
        signInAs(await anyUserId(tx), role)

        const res = await get('/api/dashboard/alerts')

        expect(res.status, role).toBe(200)
        const { birthdays, followups } = res.json?.data as {
          birthdays: Array<{ id: string }>
          followups: Array<{ id: string; appointmentId: string }>
        }
        // Both have a birthday today and a visit completed a minute ago: the active patient's are listed (so the
        // archived patient's absence is the condition, not an empty feed)...
        expect(
          birthdays.map((b) => b.id),
          `${role}: birthdays`
        ).toContain(world.active.patientId)
        expect(
          followups.map((f) => f.appointmentId),
          `${role}: follow-ups`
        ).toContain(world.active.doneVisitId)
        // ...and the archived patient's are not, whoever asks.
        expect(
          birthdays.map((b) => b.id),
          `${role}: birthdays`
        ).not.toContain(world.archived.patientId)
        expect(
          followups.map((f) => f.id),
          `${role}: follow-ups`
        ).not.toContain(world.archived.patientId)
      }
    })
  })

  it('the receptionist’s bell rings for the active patient’s visit and not the archived one’s, and so does the administrator’s', async () => {
    await inWorld(async (world, tx) => {
      for (const role of ['receptionist', 'admin'] as const) {
        signInAs(await anyUserId(tx), role)

        const res = await get('/api/appointments/upcoming-alerts?minutes=60')

        expect(res.status, role).toBe(200)
        const ids = idsOf(dataOf(res))
        expect(ids, `${role} is told about the active patient's visit`).toContain(
          world.active.visitId
        )
        expect(ids, `${role} is not told about the archived patient's`).not.toContain(
          world.archived.visitId
        )
      }
    })
  })

  // ── The calendar, the list view and a visit by its own id ───────────────────

  it('the calendar and the list view carry the active patient’s visits; the archived patient’s are the Administrator’s', async () => {
    await inWorld(async (world, tx) => {
      const path = `/api/appointments?doctorId=${world.doctorId}&limit=500&offset=0`

      for (const role of ['receptionist', 'doctor'] as const) {
        signInAs(role === 'doctor' ? world.doctorLoginId : await anyUserId(tx), role)
        const res = await get(path)

        expect(res.status, role).toBe(200)
        expect(idsOf(dataOf(res)).sort(), role).toEqual(
          [world.active.visitId, world.active.doneVisitId].sort()
        )
        // The page's total counts what the page lists.
        expect(res.json?.total, role).toBe(2)
      }

      signInAs(await anyUserId(tx), 'admin')
      const all = await get(path)
      expect(idsOf(dataOf(all)).sort()).toEqual(
        [
          world.active.visitId,
          world.active.doneVisitId,
          world.archived.visitId,
          world.archived.doneVisitId,
        ].sort()
      )
      expect(all.json?.total).toBe(4)

      // The calendar asks for a window instead of a page (here the two visits still to come): the same rule.
      const from = encodeURIComponent(minutesAfterNoon(10).toISOString())
      const to = encodeURIComponent(minutesAfterNoon(60).toISOString())
      signInAs(await anyUserId(tx), 'receptionist')
      const calendar = await get(
        `/api/appointments?doctorId=${world.doctorId}&from=${from}&to=${to}`
      )
      expect(idsOf(dataOf(calendar))).toEqual([world.active.visitId])
      signInAs(await anyUserId(tx), 'admin')
      const adminCalendar = await get(
        `/api/appointments?doctorId=${world.doctorId}&from=${from}&to=${to}`
      )
      expect(idsOf(dataOf(adminCalendar)).sort()).toEqual(
        [world.active.visitId, world.archived.visitId].sort()
      )
    })
  })

  it('a visit read by its own id is the route’s 404 for a non-administrator when its patient is archived, and 200 for the Administrator', async () => {
    await inWorld(async (world, tx) => {
      for (const role of ['receptionist', 'doctor'] as const) {
        signInAs(role === 'doctor' ? world.doctorLoginId : await anyUserId(tx), role)

        const active = await get(`/api/appointments/${world.active.visitId}`)
        expect(active.status, `${role}: the active patient's visit`).toBe(200)
        expect((active.json?.data as Json).id).toBe(world.active.visitId)

        const hidden = await get(`/api/appointments/${world.archived.visitId}`)
        expect(hidden.status, `${role}: the archived patient's visit`).toBe(404)
        // The route's own answer for a visit that does not exist: nothing says "archived".
        expect(hidden.json).toEqual({ error: 'Not found' })
      }

      signInAs(await anyUserId(tx), 'admin')
      const admin = await get(`/api/appointments/${world.archived.visitId}`)
      expect(admin.status).toBe(200)
      expect((admin.json?.data as Json).id).toBe(world.archived.visitId)
    })
  })

  it('a non-administrator cannot edit or delete an archived patient’s visit by its id: the route’s 404, nothing written', async () => {
    await inWorld(async (world, tx) => {
      const notesOf = async (id: string) =>
        (
          await tx
            .select({ notes: appointments.notes })
            .from(appointments)
            .where(eq(appointments.id, id))
        )[0]

      for (const role of ['receptionist', 'doctor'] as const) {
        signInAs(role === 'doctor' ? world.doctorLoginId : await anyUserId(tx), role)

        const patch = await send('PATCH', `/api/appointments/${world.archived.visitId}`, {
          data: { notes: `edited by the ${role}` },
        })
        expect(patch.status, `${role}: PATCH`).toBe(404)
        expect(patch.json).toEqual({ error: 'Appointment not found' })

        const remove = await send('DELETE', `/api/appointments/${world.archived.visitId}`)
        expect(remove.status, `${role}: DELETE`).toBe(404)
        expect(remove.json).toEqual({
          error: 'Appointment not found',
          code: 'APPOINTMENT_NOT_FOUND',
        })
      }
      // Still there, still unedited.
      expect(await notesOf(world.archived.visitId)).toEqual({ notes: null })

      // The same calls on an ACTIVE patient's visit are the route's (the 404 above is the condition).
      signInAs(await anyUserId(tx), 'receptionist')
      const ok = await send('PATCH', `/api/appointments/${world.active.visitId}`, {
        data: { notes: 'edited' },
      })
      expect(ok.status, JSON.stringify(ok.json)).toBe(200)
      expect(await notesOf(world.active.visitId)).toEqual({ notes: 'edited' })

      // The Administrator keeps the archived patient's visit editable and deletable.
      signInAs(await anyUserId(tx), 'admin')
      const edited = await send('PATCH', `/api/appointments/${world.archived.visitId}`, {
        data: { notes: 'edited by the administrator' },
      })
      expect(edited.status, JSON.stringify(edited.json)).toBe(200)
      expect(await notesOf(world.archived.visitId)).toEqual({
        notes: 'edited by the administrator',
      })
      const removed = await send('DELETE', `/api/appointments/${world.archived.visitId}`)
      expect(removed.status, JSON.stringify(removed.json)).toBe(200)
      expect(await notesOf(world.archived.visitId)).toBeUndefined()
    })
  })

  // ── The day's lists ─────────────────────────────────────────────────────────

  it('the reception lens lists the active patient’s visits and estimate, and the archived patient’s are the Administrator’s', async () => {
    await inWorld(async (world, tx) => {
      const lens = async (role: Role) => {
        signInAs(await anyUserId(tx), role)
        const res = await get(`/api/worklist/reception?date=${TODAY}`)
        expect(res.status, role).toBe(200)
        return ((res.json?.data as Json).visits as Array<{ appointmentId: string }>).map(
          (v) => v.appointmentId
        )
      }

      const receptionist = await lens('receptionist')
      expect(receptionist).toEqual(
        expect.arrayContaining([
          world.active.visitId,
          world.active.doneVisitId,
          // A standalone estimate is keyed by its invoice id.
          world.active.estimateInvoiceId,
        ])
      )
      for (const hidden of [
        world.archived.visitId,
        world.archived.doneVisitId,
        world.archived.estimateInvoiceId,
      ])
        expect(receptionist, 'the receptionist never sees the archived patient').not.toContain(
          hidden
        )

      const admin = await lens('admin')
      expect(admin).toEqual(
        expect.arrayContaining([
          world.active.visitId,
          world.active.doneVisitId,
          world.active.estimateInvoiceId,
          world.archived.visitId,
          world.archived.doneVisitId,
          world.archived.estimateInvoiceId,
        ])
      )
    })
  })

  it('a doctor’s own lens leaves the archived patient out too, and the Administrator reading his sheet keeps her', async () => {
    await inWorld(async (world, tx) => {
      const idsFrom = (res: { json: Json | null }) =>
        ((res.json?.data as Json).visits as Array<{ appointmentId: string }>).map(
          (v) => v.appointmentId
        )

      signInAs(world.doctorLoginId, 'doctor')
      const own = await get(`/api/worklist/doctor?date=${TODAY}`)
      expect(own.status).toBe(200)
      expect(idsFrom(own).sort()).toEqual(
        [world.active.visitId, world.active.doneVisitId, world.active.estimateInvoiceId].sort()
      )

      signInAs(await anyUserId(tx), 'admin')
      const admin = await get(`/api/worklist/doctor?date=${TODAY}&doctorId=${world.doctorId}`)
      expect(admin.status).toBe(200)
      expect(idsFrom(admin).sort()).toEqual(
        [
          world.active.visitId,
          world.active.doneVisitId,
          world.active.estimateInvoiceId,
          world.archived.visitId,
          world.archived.doneVisitId,
          world.archived.estimateInvoiceId,
        ].sort()
      )
    })
  })

  // ── Notes to write ──────────────────────────────────────────────────────────

  it('the notes to write hold the active patient’s note only for the doctor; the Administrator keeps both', async () => {
    await inWorld(async (world, tx) => {
      signInAs(world.doctorLoginId, 'doctor')
      const own = await get('/api/medical-records/pending')
      expect(own.status).toBe(200)
      expect(idsOf(dataOf(own))).toEqual([world.active.noteId])

      // The front desk reads the list too (it holds medical_records:read), for a doctor she names.
      signInAs(await anyUserId(tx), 'receptionist')
      const front = await get(`/api/medical-records/pending?doctorId=${world.doctorId}`)
      expect(idsOf(dataOf(front))).toEqual([world.active.noteId])

      signInAs(await anyUserId(tx), 'admin')
      const admin = await get(`/api/medical-records/pending?doctorId=${world.doctorId}`)
      expect(idsOf(dataOf(admin)).sort()).toEqual(
        [world.active.noteId, world.archived.noteId].sort()
      )
    })
  })

  it('the legacy medical-records list, and its total, leave the archived patient’s record out for a non-administrator', async () => {
    await inSandbox(async (tx) => {
      const adminId = await anyUserId(tx)
      const total = async (role: Role) => {
        signInAs(adminId, role)
        const res = await get('/api/medical-records?limit=200')
        expect(res.status, role).toBe(200)
        return { total: res.json?.total as number, ids: idsOf(dataOf(res)) }
      }
      const receptionistBefore = await total('receptionist')
      const adminBefore = await total('admin')

      const world = await buildWorld(tx)
      const receptionist = await total('receptionist')
      const admin = await total('admin')

      // Each patient has one record: the total rose by one for the receptionist and by two for the Administrator.
      expect(receptionist.total - receptionistBefore.total).toBe(1)
      expect(admin.total - adminBefore.total).toBe(2)
      expect(receptionist.ids).not.toContain(world.archived.medicalRecordId)
    })
  })

  // ── Activities: patient reminders and the overdue payments ──────────────────

  it('the patient reminders hold the active patient’s reminder and the specialist’s, never the archived patient’s, for a non-administrator, and its total agrees', async () => {
    await inWorld(async (world) => {
      const path = '/api/patient-reminders?status=pending&assignedToMe=true&limit=500'

      for (const role of ['receptionist', 'doctor'] as const) {
        signInAs(world.doctorLoginId, role)
        const res = await get(path)

        expect(res.status, role).toBe(200)
        // The reminder with no patient (a specialist's) is not an archived patient's: it stays, and counts.
        expect(idsOf(dataOf(res)).sort(), role).toEqual(
          [world.active.reminderId, world.specialistReminderId].sort()
        )
        expect(res.json?.total, role).toBe(2)
      }

      signInAs(world.doctorLoginId, 'admin')
      const admin = await get(path)
      expect(idsOf(dataOf(admin)).sort()).toEqual(
        [world.active.reminderId, world.archived.reminderId, world.specialistReminderId].sort()
      )
      expect(admin.json?.total).toBe(3)
    })
  })

  // The review of Task 8.20-B2a (M-4): "a NULL-id row stays listed" rested on SQL three-valued logic and a
  // comment. These are the rows, for the receptionist, the doctor and the Administrator alike.
  it('a reminder for a specialist (no patient: a NULL patient id) stays on every list, for the receptionist, the doctor and the Administrator', async () => {
    await inWorld(async (world) => {
      type Row = {
        id: string
        patientId: string | null
        patient: unknown
        targetType: string
        targetSpecialist: { id: string } | null
      }

      for (const role of ['receptionist', 'doctor', 'admin'] as const) {
        signInAs(world.doctorLoginId, role)
        const res = await get('/api/patient-reminders?status=pending&assignedToMe=true&limit=500')

        expect(res.status, role).toBe(200)
        const row = dataOf<Row>(res).find((r) => r.id === world.specialistReminderId)
        expect(row, `${role} still lists the specialist's reminder`).toBeDefined()
        // It is the row we think it is: aimed at the specialist, with no patient, and the specialist still loads.
        expect(row?.patientId, role).toBeNull()
        expect(row?.patient, role).toBeNull()
        expect(row?.targetType, role).toBe('specialist')
        expect(row?.targetSpecialist?.id, role).toBe(world.specialistId)
      }
    })
  })

  it('the unscoped reminder list counts the specialist’s reminder for everyone and the archived patient’s for the Administrator only', async () => {
    await inSandbox(async (tx) => {
      const adminId = await anyUserId(tx)
      // The whole list holds the clinic's other pending reminders too, so the total is read before and after
      // the world adds an active patient's reminder, an archived patient's and a specialist's, all pending.
      const total = async (role: Role) => {
        signInAs(adminId, role)
        const res = await get('/api/patient-reminders?status=pending&limit=1')
        expect(res.status, role).toBe(200)
        return res.json?.total as number
      }
      const receptionistBefore = await total('receptionist')
      const adminBefore = await total('admin')

      await buildWorld(tx)

      // Receptionist: the active patient's and the specialist's. Administrator: all three.
      expect((await total('receptionist')) - receptionistBefore).toBe(2)
      expect((await total('admin')) - adminBefore).toBe(3)
    })
  })

  // "Where it applies" (M-4): the condition keeps a row whose patient id is NULL, and the reminders are the only
  // table the daily screens filter whose patient id can be. Every other one is NOT NULL (and cascades from
  // `patients`), so no orphan row can exist there and `/pending`, the legacy medical-records list, the visit
  // lists and the plan lists have no NULL-patient row to keep. If a migration ever makes one of them nullable,
  // this fails: give that list a NULL-patient row test like the reminders' above.
  it('only the patient reminders can have no patient: the other filtered tables have a NOT NULL patient id', async () => {
    await inSandbox(async (tx) => {
      const columns = await tx.execute<{ table_name: string; is_nullable: string }>(
        sql`select table_name, is_nullable from information_schema.columns
            where table_schema = 'public' and column_name = 'patientId'
              and table_name in ('appointments', 'pending_medical_records', 'medical_records',
                                 'payment_plans', 'ortho_consent_forms', 'patient_reminders')`
      )

      const nullable = Object.fromEntries(
        columns.rows.map((r) => [r.table_name, r.is_nullable === 'YES'])
      )
      expect(nullable).toEqual({
        appointments: false,
        pending_medical_records: false,
        medical_records: false,
        payment_plans: false,
        ortho_consent_forms: false,
        patient_reminders: true,
      })
    })
  })

  it('the overdue payments of the Overview and Reminders cards leave the archived patient out; the Payments page keeps her money', async () => {
    await inWorld(async (world, tx) => {
      const planIds = async (role: Role, path: string) => {
        signInAs(await anyUserId(tx), role)
        const res = await get(path)
        expect(res.status, `${role} ${path}`).toBe(200)
        return idsOf(dataOf(res))
      }

      const card = await planIds('receptionist', '/api/payment-plans/overdue')
      expect(card).toContain(world.active.planId)
      expect(card).not.toContain(world.archived.planId)

      // The Administrator's card is the whole list.
      const adminCard = await planIds('admin', '/api/payment-plans/overdue')
      expect(adminCard).toEqual(
        expect.arrayContaining([world.active.planId, world.archived.planId])
      )

      // The Payments page's Overdue tab (`?status=overdue`) is money history, kept with the patient's name.
      const tab = await planIds('receptionist', '/api/payment-plans/overdue?status=overdue')
      expect(tab).toEqual(expect.arrayContaining([world.active.planId, world.archived.planId]))
    })
  })

  // ── The door that texts a patient ───────────────────────────────────────────

  it('the payment reminder will not find an archived patient for a non-administrator, and the Administrator reaches the route', async () => {
    await inSandbox(async (tx) => {
      const adminId = await anyUserId(tx)
      // Two patients with a phone and nothing outstanding: a patient who is found answers "nothing
      // outstanding" (409) before anything is sent, so this test texts nobody even if the stub were gone.
      const active = await makePatient(
        tx,
        `IT Archived overview reminder active ${randomUUID().slice(0, 6)}`
      )
      const archived = await makePatient(
        tx,
        `IT Archived overview reminder archived ${randomUUID().slice(0, 6)}`
      )
      await tx.update(patients).set({ phone: '0240000098' }).where(eq(patients.id, active))
      await tx
        .update(patients)
        .set({ phone: '0240000097', archived: true, archivedAt: new Date(), archivedBy: adminId })
        .where(eq(patients.id, archived))

      signInAs(adminId, 'receptionist')
      const found = await send('POST', '/api/reminders/payment', { patientId: active })
      expect(found.status, JSON.stringify(found.json)).toBe(409)
      expect(found.json?.code).toBe('NOTHING_OUTSTANDING')

      const hidden = await send('POST', '/api/reminders/payment', { patientId: archived })
      expect(hidden.status).toBe(404)
      expect(hidden.json).toEqual({ error: 'Patient not found' })

      signInAs(adminId, 'admin')
      const admin = await send('POST', '/api/reminders/payment', { patientId: archived })
      expect(admin.status, JSON.stringify(admin.json)).toBe(409)
      expect(admin.json?.code).toBe('NOTHING_OUTSTANDING')
    })
  })
})
