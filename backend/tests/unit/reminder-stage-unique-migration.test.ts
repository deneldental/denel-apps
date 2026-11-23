/**
 * Migration 0238 — one reminder stage per (type, trigger, hours, template), and an index on
 * session.userId (audit 2, L2-7 and L2-9). DB-free: these tests read the SQL, the journal and the
 * Drizzle schema. The statements run against a real database in the fix report's scratch-database
 * proof (duplicates removed with the oldest kept, the index refusing a second one, a re-run
 * changing nothing).
 *
 * L2-7: the stage save replaced every stage of a type without a lock, so two overlapping saves
 * left the same stage twice and every patient got two texts. A unique key makes a second copy
 * impossible; the rows that already are copies go first, the oldest kept.
 * L2-9: `session` had no index on `userId`, so every query for one person's sessions (the staff
 * Sessions tab, My profile, sign-out-everywhere) scanned the whole table, which grows with every
 * sign-in.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { appointmentTypeReminders, session } from '../../src/db/schema'

const MIGRATIONS = resolve(__dirname, '../../migrations')
const FILE = '0238_reminder_stage_unique_session_index.sql'

/** The statements, split where `migrate.mjs` splits them, without comment lines, spaces tidied. */
const SQL = readFileSync(join(MIGRATIONS, FILE), 'utf8')
  .split('--> statement-breakpoint')
  .map((chunk) =>
    chunk
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join(' ')
      .replace(/\s+/g, ' ')
      .replace(/\( /g, '(')
      .replace(/ \)/g, ')')
      .trim()
  )
  .filter(Boolean)

const NIL_UUID = `'00000000-0000-0000-0000-000000000000'::uuid`

describe('migration 0238', () => {
  it('starts with a lock timeout, so it fails after 5 seconds instead of queueing every request behind it', () => {
    expect(SQL[0]).toBe(`SET LOCAL lock_timeout = '5s';`)
  })

  it('indexes session.userId, once', () => {
    expect(SQL).toContain(
      `CREATE INDEX IF NOT EXISTS "session_userId_idx" ON "session" ("userId");`
    )
  })

  it('removes exact duplicate stages first, keeping an ACTIVE copy before an inactive one and then the oldest, then makes the key unique', () => {
    const del = SQL.findIndex((s) => s.startsWith('DELETE FROM "appointment_type_reminders" r'))
    const unique = SQL.findIndex((s) => s.startsWith('CREATE UNIQUE INDEX'))
    expect(del).toBeGreaterThan(0)
    expect(unique).toBeGreaterThan(del)

    // A row goes when a copy that RANKS BEFORE it has the same type, trigger, hours and template: a
    // switched-on copy ranks before a switched-off one, then the older (creation time, then id) —
    // a NULL type and NULL hours compare as equal to each other, as the index does. (Final review
    // R1-5: the oldest alone kept a copy the clinic had switched OFF and deleted the one still
    // sending, so the reminder silently stopped after the deploy.)
    expect(SQL[del]).toBe(
      `DELETE FROM "appointment_type_reminders" r USING "appointment_type_reminders" keep ` +
        `WHERE keep."id" <> r."id" ` +
        `AND coalesce(keep."appointmentTypeId", ${NIL_UUID}) = coalesce(r."appointmentTypeId", ${NIL_UUID}) ` +
        `AND keep."triggerType" = r."triggerType" ` +
        `AND coalesce(keep."offsetHours", -1) = coalesce(r."offsetHours", -1) ` +
        `AND keep."templateId" = r."templateId" ` +
        `AND (NOT keep."isActive", keep."createdAt", keep."id") < (NOT r."isActive", r."createdAt", r."id");`
    )
  })

  it('the unique key is the type (NULL = the default), the trigger, the hours (NULL = on booking) and the template', () => {
    expect(SQL.find((s) => s.startsWith('CREATE UNIQUE INDEX'))).toBe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "appointment_type_reminders_unique_stage" ON "appointment_type_reminders" ` +
        `(coalesce("appointmentTypeId", ${NIL_UUID}), "triggerType", coalesce("offsetHours", -1), "templateId");`
    )
  })

  it('can run twice: every CREATE says IF NOT EXISTS, and the DELETE finds nothing the second time', () => {
    for (const s of SQL.filter((x) => x.startsWith('CREATE '))) {
      expect(s).toMatch(/^CREATE (UNIQUE )?INDEX IF NOT EXISTS /)
    }
  })

  it('is in the journal as idx 238, after 0237 and later in time', () => {
    const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as {
      entries: Array<{
        idx: number
        version: string
        when: number
        tag: string
        breakpoints: boolean
      }>
    }
    const at = journal.entries.findIndex(
      (e) => e.tag === '0238_reminder_stage_unique_session_index'
    )
    const previous = journal.entries.findIndex((e) => e.tag === '0237_session_app_scope')
    expect(at).toBeGreaterThan(-1)
    expect(at).toBe(previous + 1)
    expect(journal.entries[at]).toMatchObject({ idx: 238, version: '7', breakpoints: true })
    expect(journal.entries[at].when).toBeGreaterThan(journal.entries[previous].when)
    expect(journal.entries[at].when).toBeGreaterThan(1791262800000)
  })
})

describe('the Drizzle schema declares what the migration creates', () => {
  it('session has an index on userId', () => {
    const index = getTableConfig(session).indexes.find(
      (i) => i.config.name === 'session_userId_idx'
    )
    expect(index).toBeDefined()
    expect(index?.config.unique).toBe(false)
    expect(index?.config.columns.map((c) => (c as { name: string }).name)).toEqual(['userId'])
  })

  it('appointment_type_reminders has the unique stage key', () => {
    const index = getTableConfig(appointmentTypeReminders).indexes.find(
      (i) => i.config.name === 'appointment_type_reminders_unique_stage'
    )
    expect(index).toBeDefined()
    expect(index?.config.unique).toBe(true)
    expect(index?.config.columns).toHaveLength(4)
  })
})
