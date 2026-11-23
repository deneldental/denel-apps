/**
 * Migration 0244 EXECUTED on a populated database (Task 8.9: P2-25, P2-38).
 *
 * tests/unit/child-text-greeting-migration.test.ts reads the SQL; this one runs it. A statement that
 * names the right old text but does the wrong thing passes the first and fails here. What matters:
 *
 *   - a stored text that is EXACTLY what the last migration left becomes the new default;
 *   - a text an administrator edited, and a key the migration does not own (`crm:appointment_reminder`,
 *     which no migration ever wrote), are never touched;
 *   - a SECOND run changes nothing.
 *
 * The migration is already applied to the owner's walk database, so the live rows hold the NEW wording
 * and nothing here reads them: each test writes its own rows (the old wording, an edited one) inside
 * a transaction that is always rolled back (`withRollback`), runs the migration's statements exactly as
 * `migrate.mjs` splits them, and reads the result. The database is unchanged afterwards.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/child-text-greeting-migration.test.ts
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { SMS_TEMPLATE_REGISTRY, type SmsTemplateKey } from '@denel/utils'
import { asc, eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import { labCaseStatuses, reminderTemplates } from '../../src/db/schema'
import { isLocalDb } from './_session'
import { noDb, withRollback } from './_setup'

const FILE = '0244_child_text_greeting.sql'
const SQL_FILE = readFileSync(join(resolve(__dirname, '../../migrations'), FILE), 'utf8')

/** The statements, as `migrate.mjs` splits them, without their comment lines. */
const STATEMENTS = SQL_FILE.split('--> statement-breakpoint')
  .map((chunk) =>
    chunk
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n')
      .trim()
  )
  .filter(Boolean)

const unquote = (literal: string) => literal.replace(/''/g, "'")
const TEMPLATE_UPDATE =
  /^UPDATE "reminder_templates" SET "messageTemplate" = '((?:[^']|'')*)', "updatedAt" = now\(\)\s+WHERE "key" = '([\w:]+)' AND "messageTemplate" = '((?:[^']|'')*)';?$/
const STATUS_UPDATE =
  /^UPDATE "lab_case_statuses" SET "smsTemplate" = '((?:[^']|'')*)', "updatedAt" = now\(\)\s+WHERE "name" = '(\w+)' AND "smsTemplate" = '((?:[^']|'')*)';?$/

/** What each statement expects to find (`from`) and leaves (`to`), by the key or the status it names. */
const TEMPLATES = new Map<string, { from: string; to: string }>()
const STATUSES = new Map<string, { from: string; to: string }>()
for (const statement of STATEMENTS) {
  const template = statement.match(TEMPLATE_UPDATE)
  if (template) TEMPLATES.set(template[2], { from: unquote(template[3]), to: unquote(template[1]) })
  const status = statement.match(STATUS_UPDATE)
  if (status) STATUSES.set(status[2], { from: unquote(status[3]), to: unquote(status[1]) })
}

/** A long time ago: a row the migration rewrites gets `now()`, one it leaves alone keeps this. */
const LONG_AGO = '2020-01-01 00:00:00'
const EDITED_WELCOME = 'Hello {patientName}, welcome to {clinicName}! - the front desk'
const EDITED_LAB = 'Hi {firstName}, your {service} is at the lab. Call 0302 000 000. - Denel Dental'
/** The text the CRM automation wrote itself, before any migration: 0244 owns no copy of it. */
const CRM_KEY = 'crm:appointment_reminder'
const CRM_TEXT =
  'Hello {patientName}, this is a reminder of your dental appointment on {date} at {time}. Please call us if you need to reschedule.'
/** The one template and the one status the clinic edited. */
const EDITED_TEMPLATE_KEY = 'patient:welcome'
const EDITED_STATUS = 'sent'

/** Every statement of the migration, in order, in `tx`. */
async function applyMigration(tx: DB): Promise<void> {
  for (const statement of STATEMENTS) await tx.execute(sql.raw(statement))
}

/** Puts the key's rows to `text` with an old `updatedAt`; makes the row when there is none. */
async function seedTemplate(tx: DB, key: string, text: string): Promise<void> {
  const updated = await tx
    .update(reminderTemplates)
    .set({ messageTemplate: text, updatedAt: sql`${LONG_AGO}::timestamp` })
    .where(eq(reminderTemplates.key, key))
    .returning({ id: reminderTemplates.id })
  if (updated.length > 0) return
  await tx.insert(reminderTemplates).values({
    name: `IT ${key}`,
    key,
    messageTemplate: text,
    updatedAt: sql`${LONG_AGO}::timestamp` as never,
  })
}

async function seedStatus(tx: DB, name: string, text: string): Promise<void> {
  const updated = await tx
    .update(labCaseStatuses)
    .set({ smsTemplate: text, updatedAt: sql`${LONG_AGO}::timestamp` })
    .where(eq(labCaseStatuses.name, name))
    .returning({ id: labCaseStatuses.id })
  if (updated.length > 0) return
  await tx.insert(labCaseStatuses).values({
    name,
    displayName: name,
    sortOrder: 90,
    smsTemplate: text,
    updatedAt: sql`${LONG_AGO}::timestamp` as never,
  })
}

/** Every template and status row, as plain data, in an order that does not depend on the run. */
async function snapshot(tx: DB) {
  const templates = await tx
    .select({
      id: reminderTemplates.id,
      key: reminderTemplates.key,
      messageTemplate: reminderTemplates.messageTemplate,
      isActive: reminderTemplates.isActive,
      updatedAt: reminderTemplates.updatedAt,
    })
    .from(reminderTemplates)
    .orderBy(asc(reminderTemplates.id))
  const statuses = await tx
    .select({
      name: labCaseStatuses.name,
      smsTemplate: labCaseStatuses.smsTemplate,
      updatedAt: labCaseStatuses.updatedAt,
    })
    .from(labCaseStatuses)
    .orderBy(asc(labCaseStatuses.name))
  return { templates, statuses }
}

/** The rows of a key, by the key. */
const rowsOf = (shot: Awaited<ReturnType<typeof snapshot>>, key: string) =>
  shot.templates.filter((t) => t.key === key)

/** A populated system, the way a clinic that has not been through 0244 yet has it. */
async function populate(tx: DB): Promise<void> {
  // A lock this test cannot get fails it after 5 seconds instead of queueing the owner's work.
  await tx.execute(sql`SET LOCAL lock_timeout = '5s'`)
  for (const [key, { from }] of TEMPLATES) await seedTemplate(tx, key, from)
  for (const [name, { from }] of STATUSES) await seedStatus(tx, name, from)
  // …except what the clinic edited, which is theirs.
  await seedTemplate(tx, EDITED_TEMPLATE_KEY, EDITED_WELCOME)
  await seedStatus(tx, EDITED_STATUS, EDITED_LAB)
  // A key no migration wrote: the CRM automation's own reminder, in the old wording.
  await seedTemplate(tx, CRM_KEY, CRM_TEXT)
}

describe.skipIf(noDb || !isLocalDb)('0244 on a populated database, run twice', () => {
  it('finds its 14 template rewrites and 6 lab-status rewrites in the file', () => {
    expect([...TEMPLATES.keys()]).toHaveLength(14)
    expect([...STATUSES.keys()].sort()).toEqual(
      ['cancelled', 'delayed', 'in_progress', 'ready_for_insertion', 'received', 'sent'].sort()
    )
    expect(TEMPLATES.has(CRM_KEY)).toBe(false)
  })

  it('exact old → new, an edited text is untouched, a second run changes nothing', async () => {
    await withRollback(async (tx) => {
      await populate(tx)
      const before = await snapshot(tx)

      await applyMigration(tx)
      const first = await snapshot(tx)
      await applyMigration(tx)
      const second = await snapshot(tx)

      // 1. Every template whose text is exactly the old one now says the registry's new default…
      for (const [key, { to }] of TEMPLATES) {
        if (key === EDITED_TEMPLATE_KEY) continue
        const rows = rowsOf(first, key)
        expect(rows.length, key).toBeGreaterThan(0)
        for (const row of rows) {
          expect(row.messageTemplate, key).toBe(to)
          expect(row.messageTemplate, key).toBe(
            SMS_TEMPLATE_REGISTRY[key as SmsTemplateKey].defaultText
          )
          // …and was written by the migration: its updatedAt moved.
          expect(row.updatedAt.getTime(), key).toBeGreaterThan(new Date(LONG_AGO).getTime())
        }
      }
      // …and so does every lab status.
      for (const [name, { to }] of STATUSES) {
        if (name === EDITED_STATUS) continue
        const row = first.statuses.find((s) => s.name === name)
        expect(row?.smsTemplate, name).toBe(to)
        expect(row?.smsTemplate, name).toBe(
          SMS_TEMPLATE_REGISTRY[`lab_status:${name}` as SmsTemplateKey].defaultText
        )
        expect(row?.updatedAt.getTime(), name).toBeGreaterThan(new Date(LONG_AGO).getTime())
      }

      // 2. What the clinic edited is exactly as they left it, and so is the key no migration wrote.
      const welcome = rowsOf(first, EDITED_TEMPLATE_KEY)
      expect(welcome.length).toBeGreaterThan(0)
      for (const row of welcome) {
        expect(row.messageTemplate).toBe(EDITED_WELCOME)
        expect(row.updatedAt.toISOString()).toBe(new Date(LONG_AGO).toISOString())
      }
      const sent = first.statuses.find((s) => s.name === EDITED_STATUS)
      expect(sent?.smsTemplate).toBe(EDITED_LAB)
      expect(sent?.updatedAt.toISOString()).toBe(new Date(LONG_AGO).toISOString())
      const crm = rowsOf(first, CRM_KEY)
      expect(crm.length).toBeGreaterThan(0)
      for (const row of crm) {
        expect(row.messageTemplate).toBe(CRM_TEXT)
        expect(row.updatedAt.toISOString()).toBe(new Date(LONG_AGO).toISOString())
      }

      // 3. Nothing else changed: the rows whose text changed are exactly the ones the migration owns.
      const changed = [
        ...new Set(
          first.templates
            .filter((t, i) => t.messageTemplate !== before.templates[i].messageTemplate)
            .map((t) => t.key)
        ),
      ].sort()
      expect(changed).toEqual([...TEMPLATES.keys()].filter((k) => k !== EDITED_TEMPLATE_KEY).sort())
      const changedStatuses = first.statuses
        .filter((s, i) => s.smsTemplate !== before.statuses[i].smsTemplate)
        .map((s) => s.name)
        .sort()
      expect(changedStatuses).toEqual(
        [...STATUSES.keys()].filter((n) => n !== EDITED_STATUS).sort()
      )
      expect(first.templates.map((t) => t.id)).toEqual(before.templates.map((t) => t.id))
      expect(first.templates.map((t) => t.isActive)).toEqual(
        before.templates.map((t) => t.isActive)
      )

      // 4. The second run changes nothing at all: the new texts are nobody's old text.
      expect(second).toEqual(first)
    })
  })

  it('a text that is almost the old one (one word different) is not touched', async () => {
    await withRollback(async (tx) => {
      await populate(tx)
      const [key, { from }] = [...TEMPLATES.entries()][0]
      const nearly = `${from} `
      await seedTemplate(tx, key, nearly)

      await applyMigration(tx)

      for (const row of rowsOf(await snapshot(tx), key)) expect(row.messageTemplate).toBe(nearly)
    })
  })

  it('a key that has no row is not made: the migration only rewrites', async () => {
    await withRollback(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`)
      // Make room: the stages that point at a template would stop us removing it, so the row is
      // renamed out of the way instead, which is the same as "missing" to a statement that matches the key.
      const key = 'payment:plan_flexible'
      await tx
        .update(reminderTemplates)
        .set({ key: `moved:${key}` })
        .where(eq(reminderTemplates.key, key))
      const before = (await snapshot(tx)).templates.length

      await applyMigration(tx)

      const after = await snapshot(tx)
      expect(after.templates).toHaveLength(before)
      expect(rowsOf(after, key)).toEqual([])
    })
  })
})
