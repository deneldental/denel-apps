/**
 * Task 8.18 (P2-97, P2-128) — a REAL move of a visit re-arms its reminder stages and clears the old Yes:
 * real stack.
 *
 * A visit's 24-hour and 2-hour stages and the patient's answer on the reminder link belong to ONE time.
 * When `PATCH /api/appointments/:id` really moves a visit (the date differs to the minute, and the visit
 * has still not been reached by the patient), in the SAME transaction as the date:
 *   1. the visit's rows of `appointment_type_reminder_sends` are deleted, so the stages run for the new time;
 *   2. `confirmationResponse` and `confirmationRespondedAt` are cleared (the old Yes was for the old time);
 *   3. nothing else about confirmation changes: the token stays (the same link shows the new date and can
 *      confirm it) and `confirmationSentAt` is history.
 * Every save that is not a move (the edit form re-sends `date` on every save with its seconds dropped, a
 * walk-in's stored date has seconds) leaves all of it alone, and a move whose conditional write finds no
 * row deletes nothing.
 *
 * A stage does NOT fire at the moment of the move: the stage query takes only a visit inside its 15-minute
 * window, so a visit moved to a time less than 24 hours away is never inside the 24-hour window again.
 * That is pinned here too, so nobody "fixes" it.
 *
 * Real app, real receptionist session, real Postgres; only the SMS gateway and Google Calendar are
 * replaced. The stage passes are run by the real scheduler function with a clock the test sets, inside a
 * sandbox that is ALWAYS rolled back, so nothing it sends or records outlives it.
 *
 * ── Safety ── commits rows; local Postgres only; every row is made with an `IT D2 …` name and removed in
 * afterAll (a leaked one is swept by the next run).
 *
 * ── Inert to the real scheduler ── The owner's backend may be running (real texts, node-cron) while this
 * file is, and a run that died before `afterAll` would leave these rows behind. So every visit is more than
 * a year away (beyond any reminder stage: a stage is at most 720 hours before a visit); the two stages made
 * here are SWITCHED OFF in the database (they exist only so a ledger row has a stage to point at) and are
 * switched on only inside the rolled-back sandbox; and the number is a fixed fake one.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/visit-move-rearm.test.ts
 */
import { and, eq, inArray, like, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const sent = vi.hoisted(
  () => [] as Array<{ phone: string; message: string; patientId?: string; appointmentId?: string }>
)

vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(
    async (recipients: Array<{ phone: string; message: string; patientId?: string }>) => {
      sent.push(...recipients)
      return { success: true }
    }
  ),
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
  appointmentTypeReminderSends,
  appointmentTypeReminders,
  auditLogs,
  doctors,
  patients,
  reminderTemplates,
  specialists,
} from '../../src/db/schema'
import { processAppointmentTypeReminders } from '../../src/lib/scheduler'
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
import { withRollback } from './_setup'

const skip = !(isLocalDb && hasBackendSecrets)
const db = localDb() as DB

const TAG = `d2move-${Date.now()}`
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const PHONE = '0240000091'
const CLOCK_ASIDE = 5 * MINUTE

let app: TestApp
let cookie = ''
let userId = ''
let adminCookie = ''
let adminId = ''
let doctorId = ''
let otherDoctorId = ''
const specialistIds: string[] = []
const doctorIds: string[] = []
const patientIds: string[] = []
const apptIds: string[] = []
const templateIds: string[] = []
let policy24 = ''
let policy2 = ''
let ipCounter = 0
let dayCounter = 400

/**
 * A whole-minute instant `days` days away at 10:00 UTC. Every visit takes a day of its own (and a moved
 * one another), so the doctor's calendar never holds two visits at one time.
 */
function farDate(days: number): Date {
  const d = new Date(Date.now() + days * DAY)
  d.setUTCHours(10, 0, 0, 0)
  return d
}
/** The next free day of the base visits (400 days away and onward). */
const baseDay = () => dayCounter++
/** Where a base visit is moved to: a month later, in a range no base visit uses. */
const movedTo = (base: Date) => new Date(base.getTime() + 60 * DAY)

async function makePatient(label: string): Promise<string> {
  const [p] = await db
    .insert(patients)
    .values({
      name: `IT D2 Move ${label} ${TAG}`,
      dob: new Date('1990-01-01'),
      gender: 'other',
      phone: PHONE,
    })
    .returning({ id: patients.id })
  patientIds.push(p.id)
  return p.id
}

/** A visit as the reminder link left it: the patient said Yes on a link sent yesterday. */
async function makeVisit(over: Partial<typeof appointments.$inferInsert> & { patientId?: string }) {
  const patientId = over.patientId ?? (await makePatient('visit'))
  const [a] = await db
    .insert(appointments)
    .values({
      doctorId,
      date: farDate(baseDay()),
      status: 'confirmed',
      type: 'consultation',
      confirmationToken: `tok-${TAG}-${Math.random().toString(36).slice(2, 10)}`,
      confirmationSentAt: new Date(Date.now() - DAY),
      confirmationResponse: 'yes',
      confirmationRespondedAt: new Date(Date.now() - 20 * HOUR),
      ...over,
      patientId,
    })
    .returning()
  apptIds.push(a.id)
  return a
}

const row = async (id: string) => {
  const [a] = await db.select().from(appointments).where(eq(appointments.id, id))
  return a
}
const addLedger = (visitId: string, policyId: string) =>
  db.insert(appointmentTypeReminderSends).values({ appointmentId: visitId, policyId })
const ledgerOf = (visitId: string) =>
  db
    .select()
    .from(appointmentTypeReminderSends)
    .where(eq(appointmentTypeReminderSends.appointmentId, visitId))

/** A save as the signed-in role whose cookie is given; `extra` sits beside `data` (an override reason). */
const patchApptAs = (
  who: string,
  id: string,
  data: Record<string, unknown>,
  extra: Record<string, unknown> = {}
) => callAs(app, 'portal', who, 'PATCH', `/api/appointments/${id}`, { data, ...extra })
const patchAppt = (id: string, data: Record<string, unknown>) => patchApptAs(cookie, id, data)

/** UPDATEs of appointments, from other sessions, that are queued behind a row lock. */
async function updatesQueuedOnALock(): Promise<number> {
  const r = await db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM pg_stat_activity
    WHERE datname = current_database()
      AND wait_event_type = 'Lock'
      AND query ILIKE 'update "appointments"%'`)
  return r.rows[0]?.n ?? 0
}

/** The patient's reminder link: no session, a distinct client address per call. */
function linkRequest(token: string, init: RequestInit = {}) {
  const n = ipCounter++
  return app.request(`/api/appointment-workflow/public/confirm/${token}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'cf-connecting-ip': `10.80.${Math.floor(n / 250)}.${(n % 250) + 1}`,
    },
  })
}

/**
 * The scheduler's stage pass, as the tick runs it, with a clock the test sets and in a sandbox that is
 * always rolled back: only the stages named are on, so only they send, and nothing outlives the call.
 * Each time in `clocks` is one pass (they share the sandbox, so a second pass sees what the first
 * recorded). Returns how many texts each pass sent to the patient.
 */
async function stagePasses(stageIds: string[], clocks: Date[], patientId: string) {
  const counts: number[] = []
  await withRollback(async (tx) => {
    await tx.update(appointmentTypeReminders).set({ isActive: false })
    await tx
      .update(appointmentTypeReminders)
      .set({ isActive: true })
      .where(inArray(appointmentTypeReminders.id, stageIds))
    for (const clock of clocks) {
      sent.length = 0
      await processAppointmentTypeReminders(tx, clock)
      counts.push(sent.filter((s) => s.patientId === patientId).length)
    }
  })
  return counts
}

async function makeStage(label: string, offsetHours: number): Promise<string> {
  const [template] = await db
    .insert(reminderTemplates)
    .values({
      name: `IT D2 stage ${label} ${TAG}`,
      messageTemplate: 'Hi {patientName}, see you {date} at {time}',
    })
    .returning({ id: reminderTemplates.id })
  templateIds.push(template.id)
  const [policy] = await db
    .insert(appointmentTypeReminders)
    .values({
      appointmentTypeId: null,
      triggerType: 'before_appointment',
      offsetHours,
      templateId: template.id,
      isActive: false, // never on outside the rolled-back sandbox
    })
    .returning({ id: appointmentTypeReminders.id })
  return policy.id
}

async function makeDoctor(label: string) {
  const [s] = await db
    .insert(specialists)
    .values({
      name: `IT D2 Spec ${label} ${TAG}`,
      defaultCommissionRate: 0,
      withholdingTaxRate: 0,
    })
    .returning({ id: specialists.id })
  specialistIds.push(s.id)
  const [d] = await db
    .insert(doctors)
    .values({ specialistId: s.id, specialty: 'General Dentistry' })
    .returning({ id: doctors.id })
  doctorIds.push(d.id)
  return d.id
}

/** A killed earlier run's stages, templates and specialists (the patient sweep handles the rest). */
async function sweepLeakedStages() {
  const templates = await db
    .select({ id: reminderTemplates.id })
    .from(reminderTemplates)
    .where(like(reminderTemplates.name, 'IT D2 stage %'))
  if (templates.length > 0) {
    const ids = templates.map((t) => t.id)
    await db
      .delete(appointmentTypeReminders)
      .where(inArray(appointmentTypeReminders.templateId, ids))
    await db.delete(reminderTemplates).where(inArray(reminderTemplates.id, ids))
  }
  const specs = await db
    .select({ id: specialists.id })
    .from(specialists)
    .where(like(specialists.name, 'IT D2 Spec %'))
  if (specs.length > 0) {
    const ids = specs.map((s) => s.id)
    await db.delete(doctors).where(inArray(doctors.specialistId, ids))
    await db.delete(specialists).where(inArray(specialists.id, ids))
  }
}

describe.skipIf(skip)(
  'a real move of a visit re-arms its reminders and clears the old Yes (Task 8.18)',
  () => {
    beforeAll(async () => {
      vi.stubEnv('NODE_ENV', 'development')
      const { validateBackendEnv } = await import('../../src/config/env')
      validateBackendEnv()
      app = (await import('../../src/app')).app as unknown as TestApp
      await sweepLeakedFixtures()
      await sweepLeakedStages()

      const email = `receptionist-${TAG}@d2move.test`
      userId = await createLoginUser(db, {
        email,
        name: `D2 receptionist ${TAG}`,
        roleId: 'receptionist',
      })
      cookie = await signInAs(app, email, 'portal')
      // The only people who may edit a past visit are administrators, who must give a reason.
      const adminEmail = `admin-${TAG}@d2move.test`
      adminId = await createLoginUser(db, {
        email: adminEmail,
        name: `D2 admin ${TAG}`,
        roleId: 'admin',
        baRole: 'admin',
      })
      adminCookie = await signInAs(app, adminEmail, 'portal')

      doctorId = await makeDoctor('one')
      otherDoctorId = await makeDoctor('two')
      policy24 = await makeStage('24h', 24)
      policy2 = await makeStage('2h', 2)
    }, 180_000)

    beforeEach(() => {
      sent.length = 0
    })

    afterAll(async () => {
      vi.unstubAllEnvs()
      if (skip) return
      if (apptIds.length > 0) await db.delete(appointments).where(inArray(appointments.id, apptIds))
      await db
        .delete(appointmentTypeReminders)
        .where(inArray(appointmentTypeReminders.id, [policy24, policy2].filter(Boolean)))
      if (templateIds.length > 0) {
        await db.delete(reminderTemplates).where(inArray(reminderTemplates.id, templateIds))
      }
      if (doctorIds.length > 0) await db.delete(doctors).where(inArray(doctors.id, doctorIds))
      if (specialistIds.length > 0) {
        await db.delete(specialists).where(inArray(specialists.id, specialistIds))
      }
      if (patientIds.length > 0) await db.delete(patients).where(inArray(patients.id, patientIds))
      await deleteLoginUsers(db, [userId, adminId].filter(Boolean))
    })

    it('moving a confirmed visit with status rescheduled clears the answer, empties its ledger and leaves the link alone', async () => {
      const a = await makeVisit({ status: 'confirmed' })
      const other = await makeVisit({ status: 'confirmed' })
      await addLedger(a.id, policy24)
      await addLedger(a.id, policy2)
      await addLedger(other.id, policy24)
      const later = movedTo(a.date)

      const { status, json } = await patchAppt(a.id, {
        date: later.toISOString(),
        status: 'rescheduled',
      })

      expect(status, JSON.stringify(json)).toBe(200)
      const after = await row(a.id)
      expect(after.status).toBe('rescheduled')
      expect(after.date.getTime()).toBe(later.getTime())
      // The old Yes, and when it was said, are gone…
      expect(after.confirmationResponse).toBeNull()
      expect(after.confirmationRespondedAt).toBeNull()
      // …and nothing else about the confirmation moved: the same link, and its history.
      expect(after.confirmationToken).toBe(a.confirmationToken)
      expect(after.confirmationSentAt?.getTime()).toBe(a.confirmationSentAt?.getTime())
      // Both stages will run for the new time; another visit's ledger is not touched.
      expect(await ledgerOf(a.id)).toHaveLength(0)
      expect(await ledgerOf(other.id)).toHaveLength(1)
      expect((await row(other.id)).confirmationResponse).toBe('yes')
    })

    it('the audit row of the move shows the cleared answer', async () => {
      const a = await makeVisit({ status: 'scheduled' })

      const { status } = await patchAppt(a.id, {
        date: movedTo(a.date).toISOString(),
        status: 'rescheduled',
      })

      expect(status).toBe(200)
      const logs = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.entityId, a.id),
            eq(auditLogs.module, 'appointments'),
            eq(auditLogs.action, 'update')
          )
        )
      expect(logs).toHaveLength(1)
      expect(logs[0].changes).toMatchObject({
        status: 'rescheduled',
        confirmationResponse: null,
        confirmationRespondedAt: null,
      })
    })

    // Fix round 1 (review Important 2): a moved visit is not `confirmed`. The Edit form flips only a `scheduled`
    // visit to `rescheduled`; a `confirmed` one moved from it (or by an old tab, or any other caller) kept its
    // status while its Yes was cleared, and the Overview's "unconfirmed tomorrow" list skipped it. The SERVER
    // returns it to `rescheduled`, as a status change like any other: the write is conditional on the stored
    // status and the audit row shows it.
    describe('a real move of a CONFIRMED visit returns it to rescheduled', () => {
      it.each([
        ['no status', (later: Date) => ({ date: later.toISOString() })],
        [
          'the status "confirmed" (the edit form re-sends it)',
          (later: Date) => ({ date: later.toISOString(), status: 'confirmed' }),
        ],
        [
          'the status "rescheduled" (the Reschedule dialog)',
          (later: Date) => ({ date: later.toISOString(), status: 'rescheduled' }),
        ],
      ])('a date moved with %s: the visit is rescheduled, its Yes cleared, its ledger emptied, its link kept', async (_label, change) => {
        const a = await makeVisit({ status: 'confirmed' })
        await addLedger(a.id, policy24)
        await addLedger(a.id, policy2)
        const later = movedTo(a.date)

        const { status, json } = await patchAppt(a.id, change(later))

        expect(status, JSON.stringify(json)).toBe(200)
        const after = await row(a.id)
        expect(after.status).toBe('rescheduled')
        expect(after.date.getTime()).toBe(later.getTime())
        expect(after.confirmationResponse).toBeNull()
        expect(after.confirmationRespondedAt).toBeNull()
        expect(after.confirmationToken).toBe(a.confirmationToken)
        expect(after.confirmationSentAt?.getTime()).toBe(a.confirmationSentAt?.getTime())
        expect(await ledgerOf(a.id)).toHaveLength(0)
      })

      it('the audit row shows the status as well as the cleared answer', async () => {
        const a = await makeVisit({ status: 'confirmed' })

        const { status } = await patchAppt(a.id, { date: movedTo(a.date).toISOString() })

        expect(status).toBe(200)
        const logs = await db
          .select()
          .from(auditLogs)
          .where(
            and(
              eq(auditLogs.entityId, a.id),
              eq(auditLogs.module, 'appointments'),
              eq(auditLogs.action, 'update')
            )
          )
        expect(logs).toHaveLength(1)
        expect(logs[0].changes).toMatchObject({
          status: 'rescheduled',
          confirmationResponse: null,
          confirmationRespondedAt: null,
        })
      })

      it('a confirmed visit saved with the same time stays confirmed: its Yes and its ledger are kept', async () => {
        const base = farDate(baseDay())
        const a = await makeVisit({ status: 'confirmed', date: new Date(base.getTime() + 37_123) })
        await addLedger(a.id, policy24)

        const { status, json } = await patchAppt(a.id, {
          date: base.toISOString(),
          status: 'confirmed',
          notes: 'Prefers the afternoon',
        })

        expect(status, JSON.stringify(json)).toBe(200)
        const after = await row(a.id)
        expect(after.status).toBe('confirmed')
        expect(after.notes).toBe('Prefers the afternoon')
        expect(after.confirmationResponse).toBe('yes')
        expect(after.confirmationRespondedAt?.getTime()).toBe(a.confirmationRespondedAt?.getTime())
        expect(await ledgerOf(a.id)).toHaveLength(1)
      })

      /**
       * The reason the server decides, and not only the form: a date-only move used to be an UNCONDITIONAL
       * write, so a visit cancelled while the move was on its way would have been given the new date and lost
       * its answer. The move is a status change now: the write is conditional on the status it read. The
       * test holds the visit's row lock while the move reads the visit and queues its write behind it,
       * cancels the visit meanwhile, and lets go: the write finds no row (409), nothing is deleted.
       */
      it('a move of a confirmed visit that is cancelled while it waits is a 409 and changes nothing', async () => {
        const a = await makeVisit({ status: 'confirmed' })
        await addLedger(a.id, policy24)
        let racing!: ReturnType<typeof patchAppt>
        await db.transaction(async (tx) => {
          await tx.select().from(appointments).where(eq(appointments.id, a.id)).for('update')
          racing = patchAppt(a.id, { date: movedTo(a.date).toISOString() })
          const deadline = Date.now() + 15_000
          while ((await updatesQueuedOnALock()) < 1) {
            if (Date.now() > deadline)
              throw new Error('the move never queued behind the held row lock')
            await new Promise((resolve) => setTimeout(resolve, 25))
          }
          await tx
            .update(appointments)
            .set({ status: 'cancelled' })
            .where(eq(appointments.id, a.id))
        })

        const { status, json } = await racing

        expect(status, JSON.stringify(json)).toBe(409)
        expect(json?.code).toBe('APPOINTMENT_CHANGED')
        const after = await row(a.id)
        expect(after.status).toBe('cancelled')
        expect(after.date.getTime()).toBe(a.date.getTime())
        expect(after.confirmationResponse).toBe('yes')
        expect(await ledgerOf(a.id)).toHaveLength(1)
      })

      // The Task 8.8 past-day rule reads the status the request ends in; a confirmed visit that is moved
      // now ends `rescheduled`, and the rule is unchanged for it.
      describe('a visit from a previous day', () => {
        const twoDaysAgo = () => {
          const d = new Date(Date.now() - 2 * DAY)
          d.setUTCHours(10, 0, 0, 0)
          return d
        }

        it('an administrator who gives a reason moves it, and it comes back rescheduled', async () => {
          const a = await makeVisit({ status: 'confirmed', date: twoDaysAgo() })
          await addLedger(a.id, policy24)
          const target = farDate(baseDay())

          const { status, json } = await patchApptAs(
            adminCookie,
            a.id,
            { date: target.toISOString() },
            { overrideReason: 'Moved at the family’s request' }
          )

          expect(status, JSON.stringify(json)).toBe(200)
          const after = await row(a.id)
          expect(after.status).toBe('rescheduled')
          expect(after.date.getTime()).toBe(target.getTime())
          expect(after.confirmationResponse).toBeNull()
          expect(await ledgerOf(a.id)).toHaveLength(0)
        })

        it('a receptionist is still refused, and nothing changes', async () => {
          const a = await makeVisit({ status: 'confirmed', date: twoDaysAgo() })
          await addLedger(a.id, policy24)

          const { status, json } = await patchApptAs(cookie, a.id, {
            date: farDate(baseDay()).toISOString(),
          })

          expect(status).toBe(403)
          expect(json?.code).toBe('APPOINTMENT_PAST_LOCKED')
          const after = await row(a.id)
          expect(after.status).toBe('confirmed')
          expect(after.date.getTime()).toBe(a.date.getTime())
          expect(after.confirmationResponse).toBe('yes')
          expect(await ledgerOf(a.id)).toHaveLength(1)
        })
      })
    })

    it('re-sending the stored date to the minute (the stored one has seconds) is no move: the answer and the ledger stay', async () => {
      const base = farDate(baseDay())
      const stored = new Date(base.getTime() + 37_123) // a walk-in's date has seconds
      const a = await makeVisit({ status: 'scheduled', date: stored })
      await addLedger(a.id, policy24)

      const { status, json } = await patchAppt(a.id, {
        date: base.toISOString(),
        notes: 'Prefers the afternoon',
      })

      expect(status, JSON.stringify(json)).toBe(200)
      const after = await row(a.id)
      expect(after.notes).toBe('Prefers the afternoon')
      expect(after.confirmationResponse).toBe('yes')
      expect(after.confirmationRespondedAt?.getTime()).toBe(a.confirmationRespondedAt?.getTime())
      expect(await ledgerOf(a.id)).toHaveLength(1)
    })

    it.each([
      ['the same date sent again', (a: { date: Date }) => ({ date: a.date.toISOString() })],
      ['a note edit', () => ({ notes: 'Bring your X-rays' })],
      ['a different doctor at the same time', () => ({ doctorId: otherDoctorId })],
      ['a status that is only repeated', () => ({ status: 'scheduled' })],
      ['a confirmation', () => ({ status: 'confirmed' })],
    ])('%s is no move: the answer and the ledger stay', async (_label, change) => {
      const a = await makeVisit({ status: 'scheduled' })
      await addLedger(a.id, policy24)
      await addLedger(a.id, policy2)

      const { status, json } = await patchAppt(a.id, change(a))

      expect(status, JSON.stringify(json)).toBe(200)
      const after = await row(a.id)
      expect(after.confirmationResponse).toBe('yes')
      expect(after.confirmationRespondedAt?.getTime()).toBe(a.confirmationRespondedAt?.getTime())
      expect(after.confirmationToken).toBe(a.confirmationToken)
      expect(await ledgerOf(a.id)).toHaveLength(2)
    })

    it('a visit the patient has reached is not a move even when its date changes', async () => {
      const a = await makeVisit({ status: 'checked_in', checkedInAt: new Date() })
      await addLedger(a.id, policy24)

      const { status, json } = await patchAppt(a.id, { date: movedTo(a.date).toISOString() })

      expect(status, JSON.stringify(json)).toBe(200)
      const after = await row(a.id)
      expect(after.confirmationResponse).toBe('yes')
      expect(await ledgerOf(a.id)).toHaveLength(1)
    })

    /**
     * Deterministic, not a hope that a second writer happens to land in the gap: the test holds the visit's
     * row lock while the move reads the visit (a read does not wait for the lock) and queues its
     * conditional write behind it, cancels the visit while the move is queued, and lets go. The write's
     * condition (the status it read) no longer holds, so it finds no row: the 409 path. The ledger rows
     * are deleted in the same transaction AFTER a write that matched a row, so none go.
     */
    it('a move whose conditional write finds no row deletes nothing and leaves the answer', async () => {
      const a = await makeVisit({ status: 'scheduled' })
      await addLedger(a.id, policy24)
      let racing!: ReturnType<typeof patchAppt>
      await db.transaction(async (tx) => {
        await tx.select().from(appointments).where(eq(appointments.id, a.id)).for('update')
        racing = patchAppt(a.id, { date: movedTo(a.date).toISOString(), status: 'rescheduled' })
        const deadline = Date.now() + 15_000
        while ((await updatesQueuedOnALock()) < 1) {
          if (Date.now() > deadline)
            throw new Error('the move never queued behind the held row lock')
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
        // Someone else cancels the visit while the move waits for its turn.
        await tx.update(appointments).set({ status: 'cancelled' }).where(eq(appointments.id, a.id))
      })

      const { status, json } = await racing

      expect(status, JSON.stringify(json)).toBe(409)
      expect(json?.code).toBe('APPOINTMENT_CHANGED')
      const after = await row(a.id)
      expect(after.status).toBe('cancelled')
      expect(after.date.getTime()).toBe(a.date.getTime())
      expect(after.confirmationResponse).toBe('yes')
      expect(after.confirmationRespondedAt?.getTime()).toBe(a.confirmationRespondedAt?.getTime())
      expect(await ledgerOf(a.id)).toHaveLength(1)
    })

    it('the same link shows the new date and can confirm it', async () => {
      const a = await makeVisit({ status: 'confirmed' })
      const later = movedTo(a.date)
      expect(
        (await patchAppt(a.id, { date: later.toISOString(), status: 'rescheduled' })).status
      ).toBe(200)

      const page = await linkRequest(a.confirmationToken as string)
      const body = (await page.json()) as {
        data: { date: string; currentResponse: string | null; alreadyActed: boolean }
      }
      expect(page.status).toBe(200)
      expect(new Date(body.data.date).getTime()).toBe(later.getTime())
      expect(body.data.currentResponse).toBeNull()
      expect(body.data.alreadyActed).toBe(false)

      const answer = await linkRequest(a.confirmationToken as string, {
        method: 'POST',
        body: JSON.stringify({ response: 'yes' }),
      })
      expect(answer.status).toBe(200)
      const after = await row(a.id)
      expect(after.confirmationResponse).toBe('yes')
      expect(after.status).toBe('confirmed')
    })

    describe('the stages run for the new time', () => {
      it('a visit that had its 24-hour text and is moved gets ONE text when the clock reaches the new window, and no second', async () => {
        const patientId = await makePatient('stage')
        const a = await makeVisit({ patientId, status: 'confirmed' })
        await addLedger(a.id, policy24) // the 24-hour text for the OLD time went out
        const later = movedTo(a.date)
        expect(
          (await patchAppt(a.id, { date: later.toISOString(), status: 'rescheduled' })).status
        ).toBe(200)

        // The clock reaches the new 24-hour window (the visit is 24 h less 5 min away).
        const window = new Date(later.getTime() - 24 * HOUR + CLOCK_ASIDE)
        expect(await stagePasses([policy24], [window, window], patientId)).toEqual([1, 0])
      })

      it('control: the same visit WITHOUT a move is not texted again', async () => {
        const patientId = await makePatient('control')
        const a = await makeVisit({ patientId, status: 'confirmed' })
        await addLedger(a.id, policy24)

        const window = new Date(a.date.getTime() - 24 * HOUR + CLOCK_ASIDE)
        expect(await stagePasses([policy24], [window], patientId)).toEqual([0])
      })

      it('the 2-hour stage runs again for the new time too', async () => {
        const patientId = await makePatient('twohour')
        const a = await makeVisit({ patientId, status: 'confirmed' })
        await addLedger(a.id, policy2)
        const later = movedTo(a.date)
        expect(
          (await patchAppt(a.id, { date: later.toISOString(), status: 'rescheduled' })).status
        ).toBe(200)

        const window = new Date(later.getTime() - 2 * HOUR + CLOCK_ASIDE)
        expect(await stagePasses([policy2], [window, window], patientId)).toEqual([1, 0])
      })

      it('a visit moved to a time less than 24 hours away gets no 24-hour text at the moment of the move, or after', async () => {
        const patientId = await makePatient('soon')
        const a = await makeVisit({ patientId, status: 'confirmed' })
        await addLedger(a.id, policy24)
        const later = movedTo(a.date)
        expect(
          (await patchAppt(a.id, { date: later.toISOString(), status: 'rescheduled' })).status
        ).toBe(200)
        expect(await ledgerOf(a.id)).toHaveLength(0)

        // The moment of the move is three hours before the new time: the 24-hour moment has passed, and
        // the visit is never inside the 24-hour window again (it only gets closer).
        const moveMoment = new Date(later.getTime() - 3 * HOUR)
        const later1 = new Date(moveMoment.getTime() + 15 * MINUTE)
        const later2 = new Date(moveMoment.getTime() + 90 * MINUTE)
        expect(await stagePasses([policy24], [moveMoment, later1, later2], patientId)).toEqual([
          0, 0, 0,
        ])
      })
    })
  }
)
