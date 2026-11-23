/**
 * Migration 0239 — the text a flexible payment plan is told (batch B2, 3-11). DB-free: these tests
 * read the SQL, the journal and the registry. The migration was run against a scratch database in
 * the fix report's proof (the row appears, a second run changes nothing, an edited text is untouched).
 *
 * A flexible plan was texted "Payable in flexible installments of GHS {whole total}": each
 * instalment the whole plan. It now has a text of its own, `payment:plan_flexible`, seeded here so
 * CRM → SMS Templates lists it; a sender uses the registry's text when no row exists, so a system
 * that has not migrated yet still says the right thing.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { SMS_TEMPLATE_REGISTRY } from '@denel/utils'
import { describe, expect, it } from 'vitest'

const MIGRATIONS = resolve(__dirname, '../../migrations')
const FILE = '0239_plan_flexible_text.sql'

/** A quoted SQL literal, or a run of anything that is not one. */
const LITERAL_OR_SPACE = /'(?:[^']|'')*'|\s+/g

/** The statements, split where `migrate.mjs` splits them, without comment lines, spaces tidied. */
const SQL = readFileSync(join(MIGRATIONS, FILE), 'utf8')
  .split('--> statement-breakpoint')
  .map((chunk) =>
    chunk
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n')
      .replace(LITERAL_OR_SPACE, (m) => (m.startsWith("'") ? m : ' '))
      .trim()
  )
  .filter(Boolean)

const literals = (sql: string) =>
  [...sql.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'"))

/**
 * Task 8.9: migration 0244 rewords this text (a child's plan names its reader), so what 0239 seeds is
 * no longer the registry's default: it is the exact text 0244 expects to find for the key.
 */
const TEXT_0244_EXPECTS = readFileSync(
  join(MIGRATIONS, '0244_child_text_greeting.sql'),
  'utf8'
).match(/WHERE "key" = 'payment:plan_flexible' AND "messageTemplate" = '((?:[^']|'')*)';/)?.[1]

describe('migration 0239', () => {
  it('starts with a lock timeout, so a lock it cannot get fails the migration instead of queueing', () => {
    expect(SQL[0]).toBe(`SET LOCAL lock_timeout = '5s';`)
  })

  it('seeds the flexible text once, with the registry label, the text 0244 expects to find, and the key', () => {
    const inserts = SQL.filter((s) => s.startsWith('INSERT INTO '))
    expect(inserts).toHaveLength(1)
    const [insert] = inserts
    expect(insert).toMatch(
      /^INSERT INTO "reminder_templates" \("name", "messageTemplate", "key"\) SELECT .* WHERE NOT EXISTS/
    )
    expect(literals(insert.slice(0, insert.indexOf(' WHERE ')))).toEqual([
      SMS_TEMPLATE_REGISTRY['payment:plan_flexible'].label,
      TEXT_0244_EXPECTS,
      'payment:plan_flexible',
    ])
  })

  it('is guarded by the key, so a row an administrator edited or switched off is never touched', () => {
    const [insert] = SQL.filter((s) => s.startsWith('INSERT INTO '))
    expect(insert).toContain(
      `WHERE NOT EXISTS (SELECT 1 FROM "reminder_templates" WHERE "key" = 'payment:plan_flexible');`
    )
  })

  it('changes nothing else: no UPDATE, no DELETE, no DDL', () => {
    for (const statement of SQL.slice(1)) {
      expect(statement.startsWith('INSERT INTO "reminder_templates"'), statement).toBe(true)
    }
  })

  it('has the journal entry after 0238, with a later `when`', () => {
    const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as {
      entries: Array<{
        idx: number
        version: string
        when: number
        tag: string
        breakpoints: boolean
      }>
    }
    const at = journal.entries.findIndex((e) => e.tag === '0239_plan_flexible_text')
    const previous = journal.entries.findIndex(
      (e) => e.tag === '0238_reminder_stage_unique_session_index'
    )

    expect(at).toBeGreaterThan(-1)
    expect(journal.entries[at]).toMatchObject({ idx: 239, version: '7', breakpoints: true })
    expect(at).toBe(previous + 1)
    expect(journal.entries[at].when).toBeGreaterThan(journal.entries[previous].when)
  })
})
