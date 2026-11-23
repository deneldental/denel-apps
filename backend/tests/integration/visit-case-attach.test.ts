/**
 * Task 8.15 (P2-17) — one visit, one case.
 *
 * A doctor who opened a case for a visit and then had reception confirm the estimate used to end up
 * with TWO cases: the confirm (and the doctor's "build a plan from this estimate") always numbered a
 * fresh case for the plan (`ensureCaseForPlan`). There is no case-to-visit column, so "the visit's case"
 * is the patient's newest case that is open, not deleted, holds no plan yet and was created on the
 * visit's clinic day (or holds a live stage dated that day): `attachPlanToVisitCase` adopts it, and
 * opens a case only when there is none. The other order is covered too: when reception confirmed first
 * the plan made its own empty case, and the doctor's "New case" returns THAT case instead of a second.
 *
 * Real stack: the real app, real signed-in roles, a real database. Only SMS and Google Calendar are
 * stubbed.
 *
 * ── Safety ── commits fixtures; local Postgres only. Patients are named `IT …`, so
 * `sweepLeakedFixtures` removes them (their cases, plans and invoices go with them); the doctor, the
 * specialist, the service and the logins are deleted in `afterAll`.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/visit-case-attach.test.ts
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

import { zonedStartOfDay } from '@denel/utils'
import type { DB } from '../../src/db'
import {
  appointments,
  caseStages,
  doctors,
  invoices,
  patientCases,
  patients,
  specialists,
  treatmentPlans,
} from '../../src/db/schema'
import { createEstimateDraft } from '../../src/lib/estimate-service'
import {
  attachPlanToVisitCase,
  insertCase,
  linkPlanToCase,
} from '../../src/lib/patient-case-service'
import { getOrCreatePeriodFor } from '../../src/lib/period-service'
import {
  type CatalogService,
  deleteCatalogServices,
  makeCatalogService,
  sweepLeakedCatalogServices,
  sweepLeakedFixtures,
  waitForBlockedSessions,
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
const TAG = `vca-${Date.now()}`

type Role = 'doctor' | 'receptionist' | 'admin'
const ROLE_ID: Record<Role, string> = {
  doctor: 'doctor',
  receptionist: 'receptionist',
  admin: 'admin',
}

let app: TestApp
const userIds: string[] = []
const userOf = {} as Record<Role, string>
const cookies = {} as Record<Role, string>
let specialistId = ''
let doctorRowId = ''
let service: CatalogService
let count = 0

type Json = { [key: string]: unknown }
const call = (role: Role, method: string, path: string, body?: unknown) =>
  callAs(app, 'portal', cookies[role], method, path, body)
const data = (j: Record<string, unknown> | null) => (j?.data ?? null) as Json | null

/** The clinic's calendar day of `d` as `YYYY-MM-DD` (Africa/Accra), read independently of the code under test. */
const clinicDay = (d: Date) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Accra',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d)

/** Midnight of the clinic's today, as an instant: `at(1000)` is one second into today, `at(-3_600_000)` an hour before it. */
const DAY_START = zonedStartOfDay(new Date())
const at = (offsetMs: number) => new Date(DAY_START.getTime() + offsetMs)
const HOUR = 3_600_000

async function newPatient(label: string): Promise<string> {
  const [p] = await db
    .insert(patients)
    .values({
      name: `IT VCase ${TAG} ${label} ${++count}`,
      dob: new Date('1990-01-01'),
      gender: 'other',
      phone: '0240000081',
    })
    .returning({ id: patients.id })
  return p.id
}

/** A case written straight into the table: open, plan-less and created `createdAt` unless said otherwise. */
async function makeCase(patientId: string, over: Partial<typeof patientCases.$inferInsert> = {}) {
  return insertCase(db, { patientId, status: 'open', createdById: userOf.doctor, ...over })
}

/** A live stage of the case dated `visitDate` (`YYYY-MM-DD`). */
async function makeStage(
  caseId: string,
  visitDate: string,
  over: Partial<typeof caseStages.$inferInsert> = {}
) {
  const [s] = await db
    .insert(caseStages)
    .values({
      caseId,
      stageType: 'review',
      data: {},
      visitDate,
      createdById: userOf.doctor,
      ...over,
    })
    .returning()
  return s
}

const casesOf = (patientId: string) =>
  db.select().from(patientCases).where(eq(patientCases.patientId, patientId))
const caseRow = async (id: string) =>
  (await db.select().from(patientCases).where(eq(patientCases.id, id)))[0]

/** A visit of the patient, dated `date`, with a draft estimate for it: what reception confirms. */
async function visitWithDraft(patientId: string, date = new Date()) {
  const [visit] = await db
    .insert(appointments)
    .values({
      patientId,
      doctorId: doctorRowId,
      date,
      status: 'checked_in',
      checkedInAt: date,
      type: 'consultation',
      requiresEstimate: true,
      estimateStatus: 'awaiting_estimate',
    })
    .returning()
  const { invoice } = await createEstimateDraft(
    db,
    { appointmentId: visit.id, lines: [{ serviceId: service.serviceId }] },
    userOf.admin
  )
  return { visitId: visit.id, invoiceId: invoice.id }
}

/** Reception confirms the visit's estimate; the plan the confirm made is returned with the answer. */
async function confirm(visitId: string, invoiceId: string) {
  const res = await call('receptionist', 'POST', `/api/worklist/${visitId}/confirm`, {})
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  const [plan] = await db
    .select()
    .from(treatmentPlans)
    .where(eq(treatmentPlans.sourceInvoiceId, invoiceId))
  expect(plan, 'the confirm made a plan').toBeTruthy()
  return plan
}

describe.skipIf(skip)('Task 8.15 — one visit, one case (local Postgres)', () => {
  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const { validateBackendEnv } = await import('../../src/config/env')
    validateBackendEnv()
    app = (await import('../../src/app')).app as unknown as TestApp
    await sweepLeakedFixtures()
    await sweepLeakedCatalogServices(db)
    await getOrCreatePeriodFor(db, new Date())

    for (const role of Object.keys(ROLE_ID) as Role[]) {
      const email = `${role}-${TAG}@vcase.test`
      const id = await createLoginUser(db, {
        email,
        name: `VCase ${role} ${TAG}`,
        roleId: ROLE_ID[role],
        baRole: role === 'admin' ? 'admin' : undefined,
      })
      userIds.push(id)
      userOf[role] = id
      cookies[role] = await signInAs(app, email, 'portal')
    }

    // The doctor as the portal's Add specialist makes one: a doctors row that reaches the login through
    // its specialist (`doctors.userId` stays empty).
    const [spec] = await db
      .insert(specialists)
      .values({
        name: `IT VCase doctor ${TAG}`,
        defaultCommissionRate: 0,
        withholdingTaxRate: 0,
        userId: userOf.doctor,
      })
      .returning({ id: specialists.id })
    specialistId = spec.id
    const [doc] = await db
      .insert(doctors)
      .values({ specialistId, specialty: 'General Dentistry' })
      .returning({ id: doctors.id })
    doctorRowId = doc.id

    service = await makeCatalogService(db, { userId: userOf.admin, amount: 25000 })
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (skip || !db) return
    // The patients go first: their cases, stages, plans, visits and invoices go with them.
    await sweepLeakedFixtures()
    if (doctorRowId) await db.delete(doctors).where(eq(doctors.id, doctorRowId))
    if (specialistId) await db.delete(specialists).where(inArray(specialists.id, [specialistId]))
    if (service) await deleteCatalogServices(db, [service])
    await deleteLoginUsers(db, userIds)
  })

  // ── The plan joins the visit's case ────────────────────────────────────────

  describe('reception confirms the estimate', () => {
    it("confirm joins the patient's open case of the visit day: one case, it holds the plan", async () => {
      const patientId = await newPatient('join')
      // The doctor opened today's case first (New case), then reception confirms the estimate.
      const opened = await call('doctor', 'POST', '/api/patient-cases', { patientId })
      expect(opened.status, JSON.stringify(opened.json)).toBe(201)
      const caseId = data(opened.json)?.id as string
      const { visitId, invoiceId } = await visitWithDraft(patientId)

      const plan = await confirm(visitId, invoiceId)

      const cases = await casesOf(patientId)
      expect(cases).toHaveLength(1)
      expect(cases[0].id).toBe(caseId)
      expect(cases[0].planId).toBe(plan.id)
    })

    it('two eligible cases → the newest is adopted', async () => {
      const patientId = await newPatient('newest')
      // Two cases of today, plan-less and open: a doctor's deliberate second case. Times are fixed
      // inside today so the order does not depend on when the test runs.
      const older = await makeCase(patientId, { createdAt: at(1000) })
      const newer = await makeCase(patientId, { createdAt: at(2000) })
      const { visitId, invoiceId } = await visitWithDraft(patientId)

      const plan = await confirm(visitId, invoiceId)

      // No third case: the plan went onto the newest plan-less one.
      expect(await casesOf(patientId)).toHaveLength(2)
      expect((await caseRow(newer.id)).planId).toBe(plan.id)
      expect((await caseRow(older.id)).planId).toBeNull()
    })

    it('no open case: confirm opens one as today', async () => {
      const patientId = await newPatient('none')
      const { visitId, invoiceId } = await visitWithDraft(patientId)

      const plan = await confirm(visitId, invoiceId)

      const cases = await casesOf(patientId)
      expect(cases).toHaveLength(1)
      expect(cases[0]).toMatchObject({ planId: plan.id, status: 'open' })
    })

    it('a case that already holds a plan is not reused', async () => {
      const patientId = await newPatient('hasplan')
      const [other] = await db
        .insert(treatmentPlans)
        .values({ patientId, title: `IT earlier plan ${TAG}` })
        .returning({ id: treatmentPlans.id })
      const held = await makeCase(patientId, { planId: other.id, createdAt: at(1000) })
      const { visitId, invoiceId } = await visitWithDraft(patientId)

      const plan = await confirm(visitId, invoiceId)

      const cases = await casesOf(patientId)
      expect(cases).toHaveLength(2)
      expect((await caseRow(held.id)).planId).toBe(other.id)
      expect(cases.find((c) => c.id !== held.id)?.planId).toBe(plan.id)
    })

    it('a closed, deleted, or older case with no stage today is not adopted', async () => {
      const patientId = await newPatient('ineligible')
      const closed = await makeCase(patientId, { status: 'closed', createdAt: at(1000) })
      const deleted = await makeCase(patientId, { deletedAt: at(1500), createdAt: at(2000) })
      const older = await makeCase(patientId, { createdAt: at(-5 * HOUR) })
      // A stage of an earlier day does not make the case today's, and neither does a removed one of today.
      await makeStage(older.id, clinicDay(at(-5 * HOUR)))
      const removedStage = await makeCase(patientId, { createdAt: at(-4 * HOUR) })
      await makeStage(removedStage.id, clinicDay(new Date()), { deletedAt: new Date() })
      const { visitId, invoiceId } = await visitWithDraft(patientId)

      const plan = await confirm(visitId, invoiceId)

      const cases = await casesOf(patientId)
      expect(cases).toHaveLength(5)
      for (const untouched of [closed, deleted, older, removedStage]) {
        expect((await caseRow(untouched.id)).planId, untouched.caseNumber).toBeNull()
      }
      expect(cases.filter((c) => c.planId === plan.id)).toHaveLength(1)
    })

    it("confirm joins the case of the VISIT's day, not of today", async () => {
      const patientId = await newPatient('visitday')
      // The visit was yesterday and reception confirms its estimate a day late: the plan belongs with
      // the case of yesterday's visit, not with the newer one of today.
      const visitDay = at(-14 * HOUR)
      const yesterdays = await makeCase(patientId, { createdAt: at(-5 * HOUR) })
      await makeStage(yesterdays.id, clinicDay(visitDay))
      const todays = await makeCase(patientId, { createdAt: at(1000) })
      const { visitId, invoiceId } = await visitWithDraft(patientId, visitDay)

      const plan = await confirm(visitId, invoiceId)

      expect((await caseRow(yesterdays.id)).planId).toBe(plan.id)
      expect((await caseRow(todays.id)).planId).toBeNull()
    })

    it('an older case that holds a live stage dated the visit day is adopted', async () => {
      const patientId = await newPatient('stage')
      // Opened yesterday evening, the doctor wrote into it this morning.
      const carried = await makeCase(patientId, { createdAt: at(-5 * HOUR) })
      await makeStage(carried.id, clinicDay(new Date()))
      const { visitId, invoiceId } = await visitWithDraft(patientId)

      const plan = await confirm(visitId, invoiceId)

      expect(await casesOf(patientId)).toHaveLength(1)
      expect((await caseRow(carried.id)).planId).toBe(plan.id)
    })
  })

  // The link's own guard is what makes a race safe: whoever loses it finds the case already taken.
  describe('linkPlanToCase', () => {
    it('never puts a second plan on a case that already holds one', async () => {
      const patientId = await newPatient('guard')
      const plans = await db
        .insert(treatmentPlans)
        .values([
          { patientId, title: `IT first plan ${TAG}` },
          { patientId, title: `IT second plan ${TAG}` },
        ])
        .returning({ id: treatmentPlans.id })
      const held = await makeCase(patientId, { planId: plans[0].id })

      const linked = await linkPlanToCase(db, { caseId: held.id, planId: plans[1].id })

      expect(linked).toBeNull()
      expect((await caseRow(held.id)).planId).toBe(plans[0].id)
    })
  })

  // ── The doctor's "New case" ────────────────────────────────────────────────

  describe('New case', () => {
    it('New case after reception confirmed first returns the empty case the plan made', async () => {
      const patientId = await newPatient('reverse')
      const { visitId, invoiceId } = await visitWithDraft(patientId)
      const plan = await confirm(visitId, invoiceId)
      const [shell] = await casesOf(patientId)
      expect(shell.planId).toBe(plan.id)

      const res = await call('doctor', 'POST', '/api/patient-cases', { patientId })

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      expect(res.json?.reused).toBe(true)
      expect(data(res.json)?.id).toBe(shell.id)
      expect(data(res.json)?.caseNumber).toBe(shell.caseNumber)
      expect(await casesOf(patientId)).toHaveLength(1)
    })

    it('New case after the first case has stages creates a new case', async () => {
      const patientId = await newPatient('second')
      const first = await call('doctor', 'POST', '/api/patient-cases', { patientId })
      expect(first.status).toBe(201)
      const firstId = data(first.json)?.id as string
      // The doctor starts writing into it: the case is no longer an empty shell.
      const stage = await call('doctor', 'POST', `/api/patient-cases/${firstId}/stages`, {
        stageType: 'presenting_complaint',
        data: { items: [{ id: 'x', name: 'toothache', displayName: 'Toothache' }] },
      })
      expect(stage.status, JSON.stringify(stage.json)).toBe(201)

      const second = await call('doctor', 'POST', '/api/patient-cases', { patientId })

      expect(second.status, JSON.stringify(second.json)).toBe(201)
      expect(second.json?.reused).toBeFalsy()
      expect(data(second.json)?.id).not.toBe(firstId)
      expect(await casesOf(patientId)).toHaveLength(2)
    })

    it('a removed stage does not make the case a case in use', async () => {
      const patientId = await newPatient('removed')
      const shell = await makeCase(patientId, { createdAt: at(1000) })
      await makeStage(shell.id, clinicDay(new Date()), { deletedAt: new Date() })

      const res = await call('doctor', 'POST', '/api/patient-cases', { patientId })

      expect(res.json?.reused).toBe(true)
      expect(data(res.json)?.id).toBe(shell.id)
    })

    it('New case pressed twice returns one case', async () => {
      const patientId = await newPatient('twice')

      const first = await call('doctor', 'POST', '/api/patient-cases', { patientId })
      const second = await call('doctor', 'POST', '/api/patient-cases', { patientId })

      expect(first.status).toBe(201)
      expect(first.json?.reused).toBeFalsy()
      expect(second.status).toBe(200)
      expect(second.json?.reused).toBe(true)
      expect(data(second.json)?.id).toBe(data(first.json)?.id)
      expect(await casesOf(patientId)).toHaveLength(1)
    })

    it('New case pressed at the same moment by several people still makes one case', async () => {
      const patientId = await newPatient('together')

      const answers = await Promise.all([
        call('doctor', 'POST', '/api/patient-cases', { patientId }),
        call('receptionist', 'POST', '/api/patient-cases', { patientId }),
        call('admin', 'POST', '/api/patient-cases', { patientId }),
        call('doctor', 'POST', '/api/patient-cases', { patientId }),
      ])

      expect(answers.map((a) => a.status).sort()).toEqual([200, 200, 200, 201])
      expect(new Set(answers.map((a) => data(a.json)?.id)).size).toBe(1)
      expect(await casesOf(patientId)).toHaveLength(1)
    })

    it("an empty case from an earlier day, or another patient's, is not handed back", async () => {
      const patientId = await newPatient('stale')
      const otherPatient = await newPatient('someone-else')
      const yesterdays = await makeCase(patientId, { createdAt: at(-5 * HOUR) })
      await makeCase(otherPatient, { createdAt: at(1000) })

      const res = await call('doctor', 'POST', '/api/patient-cases', { patientId })

      expect(res.status).toBe(201)
      expect(res.json?.reused).toBeFalsy()
      expect(data(res.json)?.id).not.toBe(yesterdays.id)
      expect(await casesOf(patientId)).toHaveLength(2)
    })
  })

  // ── The patient's turn, held from another connection (fix round 1, I-2) ─────
  //
  // "New case" and a plan joining the visit's case take a transaction-scoped advisory lock on the patient
  // first (`takeTurnOnPatientCases`), so two of them cannot each decide "there is none" and open a case.
  // Pressing four times at once does not PROVE the lock (the requests may not overlap), so these two hold
  // the very lock from a SECOND connection, inside an open transaction that has made the patient's case,
  // and show that the caller waits for it and then finds that case instead of opening another. The pattern
  // is `raceBehindInvoiceNumberLock`'s: wait until the caller is provably stuck on a lock, never a guessed
  // delay, and release in a `finally` so a failing test cannot leave the file waiting.

  /**
   * A second connection takes the patient's turn and, with `makeCase`, makes an empty case for the patient
   * inside the same open transaction. `release()` commits it and lets the turn go.
   */
  async function holdPatientTurn(patientId: string, options: { makeCase: boolean }) {
    let letGo!: () => void
    const gate = new Promise<void>((resolve) => {
      letGo = resolve
    })
    let holding!: (caseId: string | null) => void
    const isHolding = new Promise<string | null>((resolve) => {
      holding = resolve
    })
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`patient-case:${patientId}`}))`)
      const made = options.makeCase
        ? await insertCase(tx as unknown as DB, {
            patientId,
            status: 'open',
            createdById: userOf.doctor,
          })
        : null
      holding(made?.id ?? null)
      await gate
    })
    // If the turn could not be taken, do not hang the test: it then runs without the gate and says so.
    holder.catch(() => holding(null))
    const caseId = await isHolding
    return {
      caseId,
      release: async () => {
        letGo()
        await holder
      },
    }
  }

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  describe('the per-patient turn', () => {
    it("New case waits for the patient's turn, then hands back the case made while it waited", async () => {
      const patientId = await newPatient('turn-new')
      const turn = await holdPatientTurn(patientId, { makeCase: true })
      let answered = false
      const press = call('doctor', 'POST', '/api/patient-cases', { patientId }).then((r) => {
        answered = true
        return r
      })

      try {
        // The press is stuck on the held lock (not answered), however long we look at it.
        await waitForBlockedSessions(1)
        await pause(300)
        expect(answered).toBe(false)
      } finally {
        await turn.release()
      }

      const res = await press
      expect(res.status, JSON.stringify(res.json)).toBe(200)
      expect(res.json?.reused).toBe(true)
      expect(data(res.json)?.id).toBe(turn.caseId)
      expect(await casesOf(patientId)).toHaveLength(1)
    })

    it("a plan joining the visit's case waits for the patient's turn, then adopts the case made while it waited", async () => {
      const patientId = await newPatient('turn-plan')
      const [plan] = await db
        .insert(treatmentPlans)
        .values({ patientId, title: `IT plan waiting for the turn ${TAG}` })
        .returning({ id: treatmentPlans.id })
      const turn = await holdPatientTurn(patientId, { makeCase: true })
      let joined = false
      // A confirm joins the plan to the visit's case inside its own transaction.
      const joining = db
        .transaction((tx) =>
          attachPlanToVisitCase(tx as unknown as DB, {
            planId: plan.id,
            patientId,
            createdById: userOf.receptionist,
            visitDay: clinicDay(new Date()),
          })
        )
        .then((r) => {
          joined = true
          return r
        })

      try {
        await waitForBlockedSessions(1)
        await pause(300)
        expect(joined).toBe(false)
      } finally {
        await turn.release()
      }

      const adopted = await joining
      expect(adopted.id).toBe(turn.caseId)
      const cases = await casesOf(patientId)
      expect(cases).toHaveLength(1)
      expect(cases[0].planId).toBe(plan.id)
    })
  })

  // ── What the patient's Cases tab is told ───────────────────────────────────

  describe('GET /api/patient-cases/patient/:patientId', () => {
    it('GET /api/patient-cases/patient/:id returns planId and the plan title', async () => {
      const patientId = await newPatient('list')
      const [plan] = await db
        .insert(treatmentPlans)
        .values({ patientId, title: `IT Plan for the list ${TAG}` })
        .returning({ id: treatmentPlans.id })
      const withPlan = await makeCase(patientId, { planId: plan.id, createdAt: at(2000) })
      const without = await makeCase(patientId, { createdAt: at(1000) })

      const res = await call('doctor', 'GET', `/api/patient-cases/patient/${patientId}`)

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      const rows = (res.json?.data ?? []) as Json[]
      const byId = new Map(rows.map((r) => [r.id as string, r]))
      expect(byId.get(withPlan.id)).toMatchObject({
        planId: plan.id,
        plan: { id: plan.id, title: `IT Plan for the list ${TAG}` },
      })
      expect(byId.get(without.id)).toMatchObject({ planId: null, plan: null })
    })
  })

  // ── The doctor builds a plan from an issued estimate ───────────────────────

  describe('POST /api/treatment-plans/from-invoice', () => {
    /** An issued estimate for a visit on `visitDate`, ready to be turned into a plan. */
    async function issuedEstimate(patientId: string, visitDate: Date, issuedAt: Date) {
      const { visitId, invoiceId } = await visitWithDraft(patientId, visitDate)
      await db
        .update(invoices)
        .set({ status: 'issued', issuedAt })
        .where(eq(invoices.id, invoiceId))
      return { visitId, invoiceId }
    }

    it("/from-invoice attaches to the case of the invoice's visit day", async () => {
      const patientId = await newPatient('from-invoice')
      // The visit was yesterday: that day's case is the one that gets the plan, though today's case is newer.
      const visitDay = at(-14 * HOUR)
      const yesterdays = await makeCase(patientId, { createdAt: at(-5 * HOUR) })
      await makeStage(yesterdays.id, clinicDay(visitDay))
      const todays = await makeCase(patientId, { createdAt: at(1000) })
      const { invoiceId } = await issuedEstimate(patientId, visitDay, new Date())

      const res = await call('doctor', 'POST', '/api/treatment-plans/from-invoice', { invoiceId })

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      expect(data(res.json)?.caseId).toBe(yesterdays.id)
      expect(await casesOf(patientId)).toHaveLength(2)
      expect((await caseRow(yesterdays.id)).planId).toBe(data(res.json)?.id)
      expect((await caseRow(todays.id)).planId).toBeNull()
    })

    it('with no visit behind the estimate, it is the day the estimate was issued', async () => {
      const patientId = await newPatient('from-invoice-novisit')
      const issuedDay = at(-14 * HOUR)
      const yesterdays = await makeCase(patientId, { createdAt: at(-13 * HOUR) })
      const todays = await makeCase(patientId, { createdAt: at(1000) })
      const { invoiceId } = await visitWithDraft(patientId, new Date())
      // The estimate no longer belongs to a visit; it was issued yesterday.
      await db
        .update(invoices)
        .set({ status: 'issued', issuedAt: issuedDay, appointmentId: null })
        .where(eq(invoices.id, invoiceId))

      const res = await call('doctor', 'POST', '/api/treatment-plans/from-invoice', { invoiceId })

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      expect(data(res.json)?.caseId).toBe(yesterdays.id)
      expect((await caseRow(todays.id)).planId).toBeNull()
    })
  })
})
