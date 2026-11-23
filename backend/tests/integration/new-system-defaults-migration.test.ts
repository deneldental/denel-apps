/**
 * Migrations 0236 (a new system starts ready), 0238 (one reminder stage per key, an index on
 * session."userId") and 0239 (the flexible-plan text), EXECUTED on a populated database (T1 / 6-8).
 *
 * The migration tests that already exist read the SQL (`seed-defaults-migration`,
 * `reminder-stage-unique-migration`, `plan-flexible-migration`): a statement that matches the text
 * a test looks for but does the wrong thing passes them. These migrations were written to run
 * on a fresh production database AND on databases that already hold the rows, twice, so what
 * matters is what they DO to a database that is not empty:
 *
 *   - a payment method whose slug is an equivalent of one 0236 seeds (`Mobile-Money`), one pinned
 *     to a method's account (`hubtel_pos` on 1030) and one that posts there by its canonical slug
 *     (`transfer`) make 0236 skip the seed, not add a second;
 *   - an appointment type that carries a seeded display name (`Check-up`) or a spelling of a seeded
 *     name (`Follow Up`) makes it skip the seed;
 *   - a lab text the clinic edited, and a patient text edited after the old spelling, are never
 *     touched; the shipped old text and the old spelling are respelled;
 *   - the default 24-hour stage is added once, and not at all when a default before-appointment
 *     stage exists, whatever its hours, template or state;
 *   - 0238 removes exact duplicate stages (the oldest stays) and leaves the unique index that
 *     refuses a copy; the session index exists;
 *   - a SECOND run of everything changes nothing.
 *
 * The statements are run exactly as `migrate.mjs` splits them, inside the transaction that
 * `withRollback` ALWAYS rolls back (Postgres DDL is transactional, so an index created here is gone
 * too), so the database is unchanged afterwards. The fixture is built inside that transaction by
 * clearing the rows under test first, so the file means the same on an empty system and on the
 * walk's.
 *
 * Gated like the other local-only files (`isLocalDb`: a database on this machine named `denel` or
 * `denel_*`), although nothing is committed.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/new-system-defaults-migration.test.ts
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { asc, eq, inArray, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import {
  appointmentTypeReminders,
  appointmentTypes,
  labCaseStatuses,
  paymentMethods,
  reminderTemplates,
} from '../../src/db/schema'
import { isUniqueViolation } from '../../src/lib/pg-errors'
import { isLocalDb } from './_session'
import { withRollback } from './_setup'

const MIGRATIONS = resolve(__dirname, '../../migrations')

/** The migrations under test, found through the journal so a rename is noticed. */
const JOURNAL = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as {
  entries: Array<{ idx: number; tag: string }>
}
const TAGS = ['0236', '0238', '0239'].map((prefix) => {
  const entry = JOURNAL.entries.find((e) => e.tag.startsWith(`${prefix}_`))
  if (!entry) throw new Error(`migration ${prefix} is not in the journal`)
  return entry.tag
})

/** The statements of the migrations, split where `migrate.mjs` splits them, without comment lines. */
const STATEMENTS = TAGS.flatMap((tag) =>
  readFileSync(join(MIGRATIONS, `${tag}.sql`), 'utf8')
    .split('--> statement-breakpoint')
    .map((chunk) =>
      chunk
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim()
    )
    .filter(Boolean)
)

/** Runs every statement of 0236, 0238 and 0239, in that order, in `tx`. */
async function applyMigrations(tx: DB): Promise<void> {
  for (const statement of STATEMENTS) await tx.execute(sql.raw(statement))
}

const rowsOf = <T>(result: unknown): T[] =>
  (result as { rows?: T[] }).rows ?? (result as unknown as T[])

/** The indexes the migrations make, with their definitions. */
async function indexes(tx: DB): Promise<Record<string, string>> {
  const found = rowsOf<{ indexname: string; indexdef: string }>(
    await tx.execute(
      sql`SELECT indexname, indexdef FROM pg_indexes
          WHERE indexname IN ('session_userId_idx', 'appointment_type_reminders_unique_stage')`
    )
  )
  return Object.fromEntries(found.map((r) => [r.indexname, r.indexdef]))
}

/** Everything the migrations may touch, as plain data, in an order that does not depend on the run. */
async function snapshot(tx: DB) {
  return {
    paymentMethods: await tx
      .select({
        name: paymentMethods.name,
        displayName: paymentMethods.displayName,
        glAccountCode: paymentMethods.glAccountCode,
        isActive: paymentMethods.isActive,
      })
      .from(paymentMethods)
      .orderBy(asc(paymentMethods.name)),
    appointmentTypes: await tx
      .select({
        name: appointmentTypes.name,
        displayName: appointmentTypes.displayName,
        colour: appointmentTypes.colour,
        isActive: appointmentTypes.isActive,
      })
      .from(appointmentTypes)
      .orderBy(asc(appointmentTypes.name)),
    templates: await tx
      .select({
        key: reminderTemplates.key,
        name: reminderTemplates.name,
        messageTemplate: reminderTemplates.messageTemplate,
        isActive: reminderTemplates.isActive,
      })
      .from(reminderTemplates)
      .orderBy(asc(reminderTemplates.key), asc(reminderTemplates.name), asc(reminderTemplates.id)),
    stages: await tx
      .select({
        id: appointmentTypeReminders.id,
        appointmentTypeId: appointmentTypeReminders.appointmentTypeId,
        triggerType: appointmentTypeReminders.triggerType,
        offsetHours: appointmentTypeReminders.offsetHours,
        templateId: appointmentTypeReminders.templateId,
        isActive: appointmentTypeReminders.isActive,
      })
      .from(appointmentTypeReminders)
      .orderBy(asc(appointmentTypeReminders.id)),
    labStatuses: await tx
      .select({ name: labCaseStatuses.name, smsTemplate: labCaseStatuses.smsTemplate })
      .from(labCaseStatuses)
      .orderBy(asc(labCaseStatuses.name)),
    indexes: await indexes(tx),
  }
}

// ── The texts: what an older migration shipped, what 0236 makes of it, what a clinic edited ──────

const OLD_SENT =
  'Hi {firstName}, your {service} has been sent to our dental lab. We will keep you updated as it progresses. - Framada Dental'
const NEW_SENT =
  'Hi {firstName}, your {service} has been sent to our dental lab. We will keep you updated as it progresses. - {clinicName}'
/** A lab text the clinic wrote over the shipped one: not the old text, so it is theirs. */
const EDITED_LAB =
  'Hi {firstName}, your {service} is at the lab. Questions? Call 0302 000 000. - Denel Dental'
const OLD_WELCOME =
  'Welcome to {ClinicName}, {Patientname}! Your Patient ID is {PatientID}. We look forward to providing you with excellent dental care. Thank you!'
const NEW_WELCOME =
  'Welcome to {clinicName}, {patientName}! Your Patient ID is {patientId}. We look forward to providing you with excellent dental care. Thank you!'
/** The old spelling, but edited: only the EXACT shipped text is rewritten. */
const EDITED_PAYMENT =
  'Dear {Patientname}, thank you for your payment of GHS {amount} for {treatmenttypes}. See you soon!'
const FLEXIBLE_KEY = 'payment:plan_flexible'
/** The text 0239 seeds for a flexible plan. */
const FLEXIBLE_SEEDED_BY_0239 =
  'Dear {patientName}, a payment plan of GHS {total} has been set up for your treatment ({treatmentTypes}). You can pay in amounts that suit you until the full amount is cleared.'
const REMINDER_KEY = 'appointment:reminder'

/** Clears what the migrations decide about, so the fixture below means the same on any system. */
async function clearGround(tx: DB): Promise<void> {
  // The stages first: they reference templates (and cascade away their sent-ledger).
  await tx.delete(appointmentTypeReminders)
  await tx
    .delete(reminderTemplates)
    .where(
      inArray(reminderTemplates.key, [
        REMINDER_KEY,
        FLEXIBLE_KEY,
        'lab_status:sent',
        'lab_status:in_progress',
        'patient:welcome',
        'payment:confirmation',
      ])
    )
  await tx.delete(paymentMethods)
  // Appointment types are referenced (cascade, restrict): rename the ones that are there instead.
  await tx.execute(
    sql`UPDATE "appointment_types" SET "name" = 'fixture_old_' || "id"::text, "displayName" = 'Fixture ' || "id"::text`
  )
}

/** A populated system: the rows an administrator may already have made or edited. */
async function populate(tx: DB): Promise<void> {
  // A lock this test cannot get fails it after 5 seconds, instead of queueing the owner's sign-ins
  // behind it (the DROP INDEX below takes a lock on a table the running backend reads).
  await tx.execute(sql`SET LOCAL lock_timeout = '5s'`)
  await clearGround(tx)
  await tx.insert(paymentMethods).values([
    { name: 'Mobile-Money', displayName: 'Mobile Money (made by hand)', glAccountCode: null },
    { name: 'hubtel_pos', displayName: 'Hubtel POS', glAccountCode: '1030' },
    { name: 'transfer', displayName: null, glAccountCode: null },
  ])
  await tx.insert(appointmentTypes).values([
    { name: 'chk', displayName: 'Check-up', colour: '#111111' },
    { name: 'Follow Up', displayName: null, colour: '#222222' },
  ])
  await tx.insert(reminderTemplates).values([
    { name: 'Lab — Sent', key: 'lab_status:sent', messageTemplate: OLD_SENT },
    { name: 'Lab — In progress', key: 'lab_status:in_progress', messageTemplate: EDITED_LAB },
    { name: 'Welcome', key: 'patient:welcome', messageTemplate: OLD_WELCOME },
    { name: 'Payment', key: 'payment:confirmation', messageTemplate: EDITED_PAYMENT },
  ])
  for (const [name, smsTemplate, sortOrder] of [
    ['sent', OLD_SENT, 2],
    ['in_progress', EDITED_LAB, 3],
  ] as const) {
    await tx
      .insert(labCaseStatuses)
      .values({ name, displayName: name, sortOrder, smsTemplate })
      .onConflictDoUpdate({ target: labCaseStatuses.name, set: { smsTemplate } })
  }
}

const templateOf = async (tx: DB, key: string) =>
  tx.select().from(reminderTemplates).where(eq(reminderTemplates.key, key))

describe.skipIf(!isLocalDb)('0236 + 0238 + 0239 on a populated database, run twice', () => {
  it('the three migrations are found through the journal and hold statements', () => {
    expect(TAGS).toHaveLength(3)
    expect(STATEMENTS.length).toBeGreaterThan(25)
  })

  it('adds what is missing, skips what an equivalent covers, respells only the shipped text, and a second run changes nothing', async () => {
    await withRollback(async (tx) => {
      await populate(tx)
      await tx.execute(sql`DROP INDEX IF EXISTS "session_userId_idx"`)

      await applyMigrations(tx)
      const first = await snapshot(tx)
      await applyMigrations(tx)
      const second = await snapshot(tx)

      // 1. Payment methods: only Cash was missing. Mobile-Money is an equivalent of mobile_money;
      //    hubtel_pos holds 1030; transfer posts to 1010 by its canonical slug.
      expect(first.paymentMethods.map((m) => m.name).sort()).toEqual([
        'Mobile-Money',
        'cash',
        'hubtel_pos',
        'transfer',
      ])
      expect(first.paymentMethods.find((m) => m.name === 'cash')).toMatchObject({
        displayName: 'Cash',
        glAccountCode: '1000',
        isActive: true,
      })
      // The hand-made rows are exactly as they were.
      expect(first.paymentMethods.find((m) => m.name === 'hubtel_pos')).toMatchObject({
        displayName: 'Hubtel POS',
        glAccountCode: '1030',
      })

      // 2. Appointment types: Check-up and Follow Up were covered; the other three are new.
      const types = first.appointmentTypes.filter((t) => !t.name.startsWith('fixture_old_'))
      expect(types.map((t) => t.name).sort()).toEqual([
        'Follow Up',
        'chk',
        'consultation',
        'emergency',
        'treatment',
      ])
      expect(types.find((t) => t.name === 'treatment')).toMatchObject({
        displayName: 'Treatment',
        colour: '#F59E0B',
      })

      // 4 + 5. The shipped lab text and the old spelling are respelled; the edits are not.
      const text = (key: string) =>
        first.templates.find((t) => t.key === key)?.messageTemplate ?? null
      expect(text('lab_status:sent')).toBe(NEW_SENT)
      expect(text('lab_status:in_progress')).toBe(EDITED_LAB)
      expect(text('patient:welcome')).toBe(NEW_WELCOME)
      expect(text('payment:confirmation')).toBe(EDITED_PAYMENT)
      const status = (name: string) =>
        first.labStatuses.find((s) => s.name === name)?.smsTemplate ?? null
      expect(status('sent')).toBe(NEW_SENT)
      expect(status('in_progress')).toBe(EDITED_LAB)

      // 3. The 24-hour reminder: one template, one default stage on it. 0239: the flexible text.
      const reminder = first.templates.filter((t) => t.key === REMINDER_KEY)
      expect(reminder).toHaveLength(1)
      const reminderRow = (await templateOf(tx, REMINDER_KEY))[0]
      expect(first.stages).toEqual([
        {
          id: expect.any(String),
          appointmentTypeId: null,
          triggerType: 'before_appointment',
          offsetHours: 24,
          templateId: reminderRow.id,
          isActive: true,
        },
      ])
      const flexible = first.templates.filter((t) => t.key === FLEXIBLE_KEY)
      expect(flexible).toHaveLength(1)
      // The text 0239 seeds. (Task 8.9: the registry's default has moved on — migration 0244 rewords this
      // text to name its reader, and is not one of the migrations run here.)
      expect(flexible[0].messageTemplate).toBe(FLEXIBLE_SEEDED_BY_0239)

      // 0238: both indexes, the second one unique.
      expect(first.indexes.session_userId_idx).toMatch(/\("userId"\)/)
      expect(first.indexes.appointment_type_reminders_unique_stage).toMatch(/^CREATE UNIQUE INDEX/)

      // The second run: the same rows, the same texts, the same indexes, nothing added twice.
      expect(second.paymentMethods).toHaveLength(first.paymentMethods.length)
      expect(second.appointmentTypes).toHaveLength(first.appointmentTypes.length)
      expect(second.templates).toHaveLength(first.templates.length)
      expect(second.stages).toHaveLength(first.stages.length)
      expect(second.labStatuses).toHaveLength(first.labStatuses.length)
      expect(second).toEqual(first)
    })
  })

  it('a default before-appointment stage that already exists (inactive, another hour, another template) is not doubled', async () => {
    await withRollback(async (tx) => {
      await populate(tx)
      const [other] = await tx
        .insert(reminderTemplates)
        .values({ name: 'Fixture — clinic reminder', key: null, messageTemplate: 'See you soon' })
        .returning()
      const [existing] = await tx
        .insert(appointmentTypeReminders)
        .values({
          appointmentTypeId: null,
          triggerType: 'before_appointment',
          offsetHours: 2,
          templateId: other.id,
          isActive: false,
        })
        .returning()

      await applyMigrations(tx)
      const first = await snapshot(tx)
      await applyMigrations(tx)
      const second = await snapshot(tx)

      // The template is still added (a sender can use it), but no second default stage.
      expect(first.templates.filter((t) => t.key === REMINDER_KEY)).toHaveLength(1)
      expect(first.stages).toEqual([
        {
          id: existing.id,
          appointmentTypeId: null,
          triggerType: 'before_appointment',
          offsetHours: 2,
          templateId: other.id,
          isActive: false,
        },
      ])
      expect(second).toEqual(first)
    })
  })

  it('an administrator’s own flexible-plan text and own reminder text survive, and nothing is added beside them', async () => {
    await withRollback(async (tx) => {
      await populate(tx)
      await tx.insert(reminderTemplates).values([
        {
          name: 'Our plan text',
          key: FLEXIBLE_KEY,
          messageTemplate: 'Your plan with us is flexible, {patientName}.',
          isActive: false,
        },
        {
          name: 'Our reminder',
          key: REMINDER_KEY,
          messageTemplate: 'Reminder from the front desk, {patientName}: {date} {time}.',
          isActive: false,
        },
      ])

      await applyMigrations(tx)
      await applyMigrations(tx)

      const flexible = await templateOf(tx, FLEXIBLE_KEY)
      expect(flexible).toHaveLength(1)
      expect(flexible[0]).toMatchObject({
        name: 'Our plan text',
        messageTemplate: 'Your plan with us is flexible, {patientName}.',
        isActive: false,
      })
      const reminder = await templateOf(tx, REMINDER_KEY)
      expect(reminder).toHaveLength(1)
      expect(reminder[0]).toMatchObject({
        name: 'Our reminder',
        messageTemplate: 'Reminder from the front desk, {patientName}: {date} {time}.',
        isActive: false,
      })
    })
  })

  it('0238 removes exact duplicate stages (the oldest stays) and leaves an index that refuses a copy', async () => {
    await withRollback(async (tx) => {
      await populate(tx)
      // The index may already be there (the walk's database has it): take it out so copies can be made.
      await tx.execute(sql`DROP INDEX IF EXISTS "appointment_type_reminders_unique_stage"`)
      const [template] = await tx
        .insert(reminderTemplates)
        .values({ name: 'Fixture — stage text', key: null, messageTemplate: 'Reminder' })
        .returning()
      const [type] = await tx
        .insert(appointmentTypes)
        .values({ name: 'fixture_typed', displayName: 'Fixture typed', colour: '#333333' })
        .returning()

      const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 12, minutes))
      const stage = (
        over: Partial<typeof appointmentTypeReminders.$inferInsert>,
        minutes: number
      ) => ({
        appointmentTypeId: null as string | null,
        triggerType: 'before_appointment',
        offsetHours: 4 as number | null,
        templateId: template.id,
        isActive: true,
        createdAt: at(minutes),
        updatedAt: at(minutes),
        ...over,
      })
      const made = await tx
        .insert(appointmentTypeReminders)
        .values([
          // Three copies of a default 4-hour stage, inserted newest first.
          stage({}, 30),
          stage({}, 10),
          stage({}, 20),
          // Not a copy: another hour.
          stage({ offsetHours: 6 }, 40),
          // Two copies of a typed on-booking stage: NULL hours are compared as a value.
          stage({ appointmentTypeId: type.id, triggerType: 'on_booking', offsetHours: null }, 60),
          stage({ appointmentTypeId: type.id, triggerType: 'on_booking', offsetHours: null }, 50),
        ])
        .returning()
      const oldestOf = (minutes: number[]) =>
        made.find((m) => minutes.includes(m.createdAt.getUTCMinutes()))
      const keptDefault = oldestOf([10])
      const keptOnBooking = oldestOf([50])
      const other = oldestOf([40])

      await applyMigrations(tx)
      const first = await snapshot(tx)
      await applyMigrations(tx)
      const second = await snapshot(tx)

      // 0236 added no default stage (some default before-appointment stage exists); 0238 kept the
      // oldest of each group of copies and the stage that was not a copy.
      expect(first.stages.map((s) => s.id).sort()).toEqual(
        [keptDefault?.id, keptOnBooking?.id, other?.id].sort()
      )
      expect(first.indexes.appointment_type_reminders_unique_stage).toMatch(/^CREATE UNIQUE INDEX/)
      expect(second).toEqual(first)

      // And the index now refuses a copy, the way the stage save relies on.
      let refusal: unknown
      await tx
        .transaction(async (savepoint) => {
          await savepoint.insert(appointmentTypeReminders).values(stage({}, 90))
        })
        .catch((err: unknown) => {
          refusal = err
        })
      expect(isUniqueViolation(refusal)).toBe(true)
    })
  })
})
