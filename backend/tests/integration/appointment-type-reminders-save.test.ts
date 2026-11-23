/**
 * Saving reminder stages against a real database (audit 2, L2-7): two overlapping saves leave ONE
 * stage, and a save that changes nothing leaves the "already reminded" ledger alone.
 *
 * Until this change the stage save deleted every stage of the type and inserted the list again,
 * with no lock and no unique key. Two overlapping saves of one stage left it twice (every patient
 * texted twice); and because `appointment_type_reminder_sends` goes with a stage when the stage is
 * deleted, and the screen re-sends every stage on every save, ANY save emptied the ledger — an
 * appointment already reminded could be reminded again by the next scheduler run.
 *
 * These run the real route and the real database; only who is signed in is mocked. The fixtures are
 * the test's own (an appointment type, two templates, a patient, a doctor, an appointment), committed
 * so that genuinely concurrent transactions can see them, and removed in a `finally`. The default
 * stages (type NULL) are never touched.
 */
import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { validateBackendEnv } from '../../src/config/env'
import {
  appointments,
  appointmentTypeReminderSends,
  appointmentTypeReminders,
  appointmentTypes,
  doctors,
  patients,
  reminderTemplates,
  specialists,
} from '../../src/db/schema'
import { isUniqueViolation } from '../../src/lib/pg-errors'
import type { HonoEnv } from '../../src/lib/types'
import { makeAppointment, makeDoctor, makePatient } from './_fixtures'
import { getTestDb, noDb } from './_setup'

vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
// Who is signed in is the only thing mocked: the template routes read the session through this.
vi.mock('../../src/rbac/middleware/verifySession', () => ({
  verifySession:
    () => async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
      c.set('user', { id: 'it-user', email: 'it@example.invalid', name: 'IT', roleId: 'admin' })
      await next()
    },
}))

import type { Pool } from 'pg'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { appointmentTypeRemindersApp } from '../../src/routes/appointment-type-reminders'
import { reminderTemplatesApp } from '../../src/routes/reminder-templates'

const app = new Hono<HonoEnv>()
app.route('/api/appointment-type-reminders', appointmentTypeRemindersApp)

interface Fixtures {
  typeId: string
  templateA: string
  templateB: string
  patientId: string
  doctorId: string
  specialistId: string | null
  appointmentId: string
}
let fx: Fixtures

const put = (reminders: unknown[]) =>
  app.request(`/api/appointment-type-reminders/${fx.typeId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reminders }),
  })
const stage = (hours: number, templateId: string, isActive = true) => ({
  triggerType: 'before_appointment',
  offsetHours: hours,
  templateId,
  isActive,
})
const stagesOfType = () =>
  getTestDb()
    .select()
    .from(appointmentTypeReminders)
    .where(eq(appointmentTypeReminders.appointmentTypeId, fx.typeId))
const ledger = () =>
  getTestDb()
    .select()
    .from(appointmentTypeReminderSends)
    .where(eq(appointmentTypeReminderSends.appointmentId, fx.appointmentId))

describe.skipIf(noDb)('PUT /api/appointment-type-reminders/:typeId — real database', () => {
  beforeAll(async () => {
    // The routes read their settings through the validated `env` (the app validates it at startup),
    // whose schema refuses vitest's NODE_ENV=test (as the other route integration tests do).
    vi.stubEnv('NODE_ENV', 'development')
    validateBackendEnv()
    const db = getTestDb()
    const tag = randomUUID().slice(0, 8)
    const [type] = await db
      .insert(appointmentTypes)
      .values({ name: `it_stage_save_${tag}`, displayName: `IT stage save ${tag}` })
      .returning()
    const [a, b] = await db
      .insert(reminderTemplates)
      .values([
        { name: `IT stage A ${tag}`, messageTemplate: 'Hi {firstName}, see you on {date}.' },
        { name: `IT stage B ${tag}`, messageTemplate: 'Hello {patientName}, {date} at {time}.' },
      ])
      .returning()
    const patientId = await makePatient(db, `IT stage save ${tag}`)
    const doctorId = await makeDoctor(db)
    const [doctor] = await db.select().from(doctors).where(eq(doctors.id, doctorId))
    const appointmentId = await makeAppointment(db, { patientId, doctorId })
    fx = {
      typeId: type.id,
      templateA: a.id,
      templateB: b.id,
      patientId,
      doctorId,
      specialistId: doctor.specialistId,
      appointmentId,
    }
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (!fx) return
    const db = getTestDb()
    // The ledger goes with the appointment and the stages; the stages go with the type.
    await db.delete(appointments).where(eq(appointments.id, fx.appointmentId))
    await db.delete(appointmentTypes).where(eq(appointmentTypes.id, fx.typeId))
    await db
      .delete(reminderTemplates)
      .where(inArray(reminderTemplates.id, [fx.templateA, fx.templateB]))
    await db.delete(doctors).where(eq(doctors.id, fx.doctorId))
    if (fx.specialistId) await db.delete(specialists).where(eq(specialists.id, fx.specialistId))
    await db.delete(patients).where(eq(patients.id, fx.patientId))
  })

  beforeEach(async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({
      id: 'it-user',
      email: 'it@example.invalid',
      name: 'IT',
      role: 'user',
      roleId: 'admin',
    })
    vi.mocked(checkPermission).mockResolvedValue(true)
    // Each test starts with no stages of its own.
    await getTestDb()
      .delete(appointmentTypeReminders)
      .where(eq(appointmentTypeReminders.appointmentTypeId, fx.typeId))
  })

  it('five overlapping saves of the same new stage leave ONE stage, and none of them fails', async () => {
    const saves = await Promise.all(Array.from({ length: 5 }, () => put([stage(24, fx.templateA)])))

    expect(saves.map((r) => r.status)).toEqual([200, 200, 200, 200, 200])
    const stages = await stagesOfType()
    expect(stages).toHaveLength(1)
    expect(stages[0]).toMatchObject({ offsetHours: 24, templateId: fx.templateA, isActive: true })
  })

  it('overlapping saves of different lists leave exactly the list of the one that ran last', async () => {
    const saves = await Promise.all([
      put([stage(24, fx.templateA)]),
      put([stage(48, fx.templateB)]),
      put([stage(24, fx.templateA), stage(2, fx.templateB)]),
    ])
    expect(saves.map((r) => r.status)).toEqual([200, 200, 200])

    // Whichever ran last is the whole answer: never a mixture, never a copy.
    const hours = (await stagesOfType()).map((s) => `${s.offsetHours}/${s.templateId}`).sort()
    const possible = [
      [`24/${fx.templateA}`],
      [`48/${fx.templateB}`],
      [`2/${fx.templateB}`, `24/${fx.templateA}`],
    ].map((l) => l.sort())
    expect(possible).toContainEqual(hours)
  })

  it('a save that changes nothing keeps every stage id, so the ledger of "already reminded" survives', async () => {
    expect((await put([stage(24, fx.templateA), stage(2, fx.templateB)])).status).toBe(200)
    const idsBefore = (await stagesOfType()).map((s) => s.id).sort()
    const first = (await stagesOfType()).find((s) => s.offsetHours === 24)
    if (!first) throw new Error('the 24-hour stage was not saved')
    await getTestDb()
      .insert(appointmentTypeReminderSends)
      .values({ appointmentId: fx.appointmentId, policyId: first.id })

    // The screen re-sends every stage on every save.
    expect((await put([stage(24, fx.templateA), stage(2, fx.templateB)])).status).toBe(200)

    const after = await stagesOfType()
    expect(after.map((s) => s.id).sort()).toEqual(idsBefore)
    expect(after.find((s) => s.offsetHours === 24)?.id).toBe(first.id)
    expect(await ledger()).toHaveLength(1)
  })

  it('adding a stage leaves the others, and their ledger, alone; removing one takes only its own ledger', async () => {
    expect((await put([stage(24, fx.templateA)])).status).toBe(200)
    const [first] = await stagesOfType()
    await getTestDb()
      .insert(appointmentTypeReminderSends)
      .values({ appointmentId: fx.appointmentId, policyId: first.id })

    expect((await put([stage(24, fx.templateA), stage(2, fx.templateB)])).status).toBe(200)
    expect((await stagesOfType()).find((s) => s.offsetHours === 24)?.id).toBe(first.id)
    expect(await ledger()).toHaveLength(1)

    // Remove the 24-hour stage: it and its ledger row go; the 2-hour stage stays.
    expect((await put([stage(2, fx.templateB)])).status).toBe(200)
    expect((await stagesOfType()).map((s) => s.offsetHours)).toEqual([2])
    expect(await ledger()).toHaveLength(0)
  })

  it('switching a stage off and on again changes its switch in place: same id, same ledger', async () => {
    expect((await put([stage(24, fx.templateA)])).status).toBe(200)
    const [first] = await stagesOfType()
    await getTestDb()
      .insert(appointmentTypeReminderSends)
      .values({ appointmentId: fx.appointmentId, policyId: first.id })

    expect((await put([stage(24, fx.templateA, false)])).status).toBe(200)
    expect(await stagesOfType()).toEqual([
      expect.objectContaining({ id: first.id, isActive: false }),
    ])
    expect((await put([stage(24, fx.templateA, true)])).status).toBe(200)
    expect(await stagesOfType()).toEqual([
      expect.objectContaining({ id: first.id, isActive: true }),
    ])
    expect(await ledger()).toHaveLength(1)
  })

  it('a refused save (25 stages, 721 hours, the same stage twice) changes nothing', async () => {
    expect((await put([stage(24, fx.templateA)])).status).toBe(200)
    const before = await stagesOfType()

    const tooMany = await put(Array.from({ length: 25 }, (_, i) => stage(i + 1, fx.templateA)))
    const tooFar = await put([stage(721, fx.templateA)])
    const twice = await put([stage(24, fx.templateA), stage(24, fx.templateA)])
    expect([tooMany.status, tooFar.status, twice.status]).toEqual([400, 400, 400])

    expect(await stagesOfType()).toEqual(before)
  })

  it('the database itself refuses a second copy of a stage, even one sent around the route', async () => {
    expect(
      (
        await put([
          stage(24, fx.templateA),
          { triggerType: 'on_booking', offsetHours: null, templateId: fx.templateA },
        ])
      ).status
    ).toBe(200)
    const insert = (row: Record<string, unknown>) =>
      getTestDb()
        .insert(appointmentTypeReminders)
        .values({ appointmentTypeId: fx.typeId, templateId: fx.templateA, ...row } as never)

    // The same hours; and the same on-booking stage, whose hours are NULL.
    let error: unknown
    await insert({ triggerType: 'before_appointment', offsetHours: 24 }).catch((e) => {
      error = e
    })
    expect(isUniqueViolation(error)).toBe(true)
    error = undefined
    await insert({ triggerType: 'on_booking', offsetHours: null }).catch((e) => {
      error = e
    })
    expect(isUniqueViolation(error)).toBe(true)
    expect(await stagesOfType()).toHaveLength(2)
  })

  // Audit 2, L2-12(b): "does a stage use this template?" (PATCH /api/reminder-templates/:id) and the
  // check of a stage's text (the save above) were separate statements, so a stage bound between the
  // one's check and the other's write ended up on a text it cannot fill. Both now lock the template's
  // row first. A second connection plays the request that is "under way": it holds the lock and its
  // uncommitted change, and the other request must wait for it and then decide on what it left.
  describe('saves of one type, and a text change, take turns', () => {
    const CANNOT_BE_FILLED = 'Hi {firstName}, confirm here: {url}'
    const templates = new Hono<HonoEnv>().route('/api/reminder-templates', reminderTemplatesApp)
    const changeText = (id: string, messageTemplate: string) =>
      templates.request(`/api/reminder-templates/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messageTemplate }),
      })
    // `app.request` hands back a Response or a promise of one, so the work is wrapped before it is raced.
    const settledWithin = (work: Response | PromiseLike<unknown>, ms: number) =>
      Promise.race([
        Promise.resolve(work).then(() => true),
        new Promise<boolean>((r) => setTimeout(() => r(false), ms)),
      ])

    /** A template of its own, so the other tests' templates keep their text. */
    async function withOwnTemplate(run: (templateId: string) => Promise<void>) {
      const db = getTestDb()
      const [own] = await db
        .insert(reminderTemplates)
        .values({
          name: `IT stage lock ${randomUUID().slice(0, 8)}`,
          messageTemplate: 'Hi {firstName}.',
        })
        .returning()
      try {
        await run(own.id)
      } finally {
        await db
          .delete(appointmentTypeReminders)
          .where(eq(appointmentTypeReminders.templateId, own.id))
        await db.delete(reminderTemplates).where(eq(reminderTemplates.id, own.id))
      }
    }
    const connection = () => (getTestDb() as unknown as { $client: Pool }).$client.connect()

    it('a stage save waits for a text change that is under way, then refuses the text it left', async () => {
      await withOwnTemplate(async (id) => {
        const holder = await connection()
        try {
          await holder.query('BEGIN')
          await holder.query('SELECT id FROM reminder_templates WHERE id = $1 FOR UPDATE', [id])
          await holder.query(`UPDATE reminder_templates SET "messageTemplate" = $2 WHERE id = $1`, [
            id,
            CANNOT_BE_FILLED,
          ])

          const saving = put([stage(24, id)])
          // It cannot take the template while the change is under way…
          expect(await settledWithin(saving, 800)).toBe(false)

          await holder.query('COMMIT')
          // …and when it can, it reads the new text: a reminder cannot fill {url}.
          const res = await saving
          expect(res.status).toBe(400)
          expect(((await res.json()) as { error: string }).error).toContain('{url}')
          expect(await stagesOfType()).toHaveLength(0)
        } finally {
          await holder.query('ROLLBACK').catch(() => undefined)
          holder.release()
        }
      })
    })

    it('a text change waits for a stage save that is under way, then sees the stage and refuses', async () => {
      await withOwnTemplate(async (id) => {
        const holder = await connection()
        try {
          await holder.query('BEGIN')
          await holder.query('SELECT id FROM reminder_templates WHERE id = $1 FOR UPDATE', [id])
          await holder.query(
            `INSERT INTO appointment_type_reminders ("appointmentTypeId", "triggerType", "offsetHours", "templateId")
             VALUES ($1, 'before_appointment', 24, $2)`,
            [fx.typeId, id]
          )

          const changing = changeText(id, CANNOT_BE_FILLED)
          // It cannot take the template while the stage is being saved…
          expect(await settledWithin(changing, 800)).toBe(false)

          await holder.query('COMMIT')
          // …and when it can, a stage uses the template: the text a reminder cannot fill is refused.
          const res = await changing
          expect(res.status).toBe(400)
          expect(((await res.json()) as { error: string }).error).toContain('A reminder stage')
          const [after] = await getTestDb()
            .select()
            .from(reminderTemplates)
            .where(eq(reminderTemplates.id, id))
          expect(after.messageTemplate).toBe('Hi {firstName}.')
        } finally {
          await holder.query('ROLLBACK').catch(() => undefined)
          holder.release()
        }
      })
    })

    it('with no stage in the way a text change goes through at once', async () => {
      await withOwnTemplate(async (id) => {
        const res = await changeText(id, CANNOT_BE_FILLED)
        expect(res.status).toBe(200)
      })
    })

    // The template lock above only orders saves that share a template. What makes two saves of one
    // TYPE take turns, whatever templates they use (and an empty list, which locks no template at
    // all), is the advisory lock on the type: another connection holds it, as a save under way would.
    it('a save waits for another save of the same type that is under way', async () => {
      const holder = await connection()
      try {
        await holder.query('BEGIN')
        await holder.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`atr:${fx.typeId}`])

        const saving = put([stage(24, fx.templateB)])
        expect(await settledWithin(saving, 800)).toBe(false)
        const clearing = put([])
        expect(await settledWithin(clearing, 300)).toBe(false)

        await holder.query('COMMIT')
        expect((await saving).status).toBe(200)
        expect((await clearing).status).toBe(200)
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined)
        holder.release()
      }
    })

    it('…but a save of another type is not held up by it', async () => {
      const db = getTestDb()
      const [other] = await db
        .insert(appointmentTypes)
        .values({
          name: `it_stage_other_${randomUUID().slice(0, 8)}`,
          displayName: 'IT stage other',
        })
        .returning()
      const holder = await connection()
      try {
        await holder.query('BEGIN')
        await holder.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`atr:${fx.typeId}`])

        const res = app.request(`/api/appointment-type-reminders/${other.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reminders: [stage(24, fx.templateA)] }),
        })
        expect(await settledWithin(res, 800)).toBe(true)
        expect((await res).status).toBe(200)
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined)
        holder.release()
        await db.delete(appointmentTypes).where(eq(appointmentTypes.id, other.id))
      }
    })
  })
})
