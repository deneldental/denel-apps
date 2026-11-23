/**
 * Migration 0245 — Task 8.11 of the production walk's fix round (flow 2.19, owner answer 7: the clinic
 * does not use insurance at go-live). DB-free: these tests read the SQL and the journal. What the
 * statement DOES to a row is proved in `tests/integration/insurance-hidden-migration.test.ts`, which
 * runs the very same SQL inside a rollback sandbox on `clinic_settings` rows of its own.
 *
 * The switch is the existing Module Visibility setting (`clinic_settings.module_visibility`, a jsonb
 * object of module id -> visible; Settings -> Module Visibility writes it, the sidebar and now the
 * Insurance card and method read it). A module is hidden only when its flag is explicitly `false`, so
 * the migration seeds `{"insurance": false}` where the administrator has not chosen, and never writes
 * over a choice: no row -> inserted; a row without the key -> the key is merged in and every other key
 * is kept; `insurance: true` or `false` -> untouched; a value that is not an object -> untouched.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const MIGRATIONS = resolve(__dirname, '../../migrations')
const TAG_0244 = '0244_child_text_greeting'
const TAG_0245 = '0245_insurance_hidden_by_default'
const A_DAY = 86_400_000

/** The statements of a migration, split where `migrate.mjs` splits them, without comment lines, spaces tidied. */
function statementsOf(tag: string): string[] {
  return readFileSync(join(MIGRATIONS, `${tag}.sql`), 'utf8')
    .split('--> statement-breakpoint')
    .map((chunk) =>
      chunk
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean)
}

describe('migration 0245', () => {
  const SQL = statementsOf(TAG_0245)

  it('the migration merges the flag only when absent and is in the journal', () => {
    // One statement, so it is one atomic query behind the runner's own transaction and lock.
    expect(SQL).toHaveLength(1)
    const [statement] = SQL

    // It seeds the Module Visibility row with insurance switched off where there is no row at all...
    expect(statement).toMatch(
      /^INSERT INTO "?clinic_settings"? \("?key"?, "?value"?\) VALUES \('module_visibility', '\{"insurance": false\}'(::jsonb)?\)/
    )
    // ...and where a row exists, merges the flag in (every other key is kept: `||` adds, never replaces
    // the object), but only for a row that is an object and does not carry the key yet.
    expect(statement).toMatch(/ON CONFLICT \("?key"?\) DO UPDATE SET "?value"? = /)
    expect(statement).toContain(`clinic_settings.value || '{"insurance": false}'`)
    expect(statement).toContain(`WHERE jsonb_typeof(clinic_settings.value) = 'object'`)
    expect(statement).toMatch(/AND NOT \(clinic_settings\.value \? 'insurance'\);?$/)

    // The journal lists it straight after 0244, a day later, in the shape of its neighbours.
    const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as {
      entries: Array<{
        idx: number
        version: string
        when: number
        tag: string
        breakpoints: boolean
      }>
    }
    const at = (tag: string) => journal.entries.findIndex((e) => e.tag === tag)
    expect(at(TAG_0244)).toBeGreaterThan(-1)
    expect(at(TAG_0245)).toBe(at(TAG_0244) + 1)
    expect(journal.entries[at(TAG_0245)]).toEqual({
      idx: 245,
      version: '7',
      when: journal.entries[at(TAG_0244)].when + A_DAY,
      tag: TAG_0245,
      breakpoints: true,
    })
    expect(journal.entries[at(TAG_0245)].when).toBe(1791954000000)
  })

  it('never overwrites a choice: the merge is guarded by the missing key, not by the value, and nothing else is written', () => {
    const [statement] = SQL
    // Only the `value` of that one row is assigned; the administrator's name and time stay as they were.
    expect(statement.match(/DO UPDATE SET (.*?) WHERE/)?.[1]).toBe(
      `value = clinic_settings.value || '{"insurance": false}'::jsonb`
    )
    // Nothing is taken away: no key removed with `-`, no delete, drop, truncate or alter, and no other table.
    expect(statement).not.toMatch(/\b(DELETE|DROP|TRUNCATE|ALTER)\b/i)
    expect(statement).not.toMatch(/clinic_settings\.value\s*-\s/)
    expect(statement.match(/\bINTO\s+"?(\w+)"?/g)).toEqual(['INTO clinic_settings'])
    expect(statement).not.toMatch(/\b(FROM|JOIN|SELECT)\b/i)
    // The one key it names is the Module Visibility key, and the one flag it sets is insurance's.
    expect(statement.match(/'([^']+)'/g)).toEqual([
      "'module_visibility'",
      `'{"insurance": false}'`,
      `'{"insurance": false}'`,
      "'object'",
      "'insurance'",
    ])
  })

  it('can run twice: a second run finds the key and changes nothing (the conflict branch is guarded by it)', () => {
    const [statement] = SQL
    // The insert hits the conflict on `key` for the row the first run made, and the branch's own WHERE
    // is false for it: the row now carries the key.
    expect(statement).toContain('ON CONFLICT')
    expect(statement).toContain(`NOT (clinic_settings.value ? 'insurance')`)
  })
})
