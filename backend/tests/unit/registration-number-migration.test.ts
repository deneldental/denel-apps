/**
 * Migration 0246 — Task 8.16 of the production walk's fix round (P2-18, owner answer 5): the printed
 * prescription carries the prescriber's registration number. DB-free: these tests read the SQL, the
 * journal and the Drizzle schema. The same statement is run on the owner's database by the controller
 * (the column is already there); the DB-backed half is in specialist-sync.test.ts and the
 * prescription-stages test.
 *
 * 0246: `specialists.registration_number`, NULL = not entered yet. The number is a fact about the person
 * the clinic employs, so it lives on the specialist (the `doctors` row may not exist yet, and its
 * `licenseNumber` is a seed-shaped column no screen writes). An administrator types it on the
 * Specialists page; the prescription prints it, or a blank line to write by hand when there is none.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { specialists } from '../../src/db/schema'

const MIGRATIONS = resolve(__dirname, '../../migrations')
const TAG_0245 = '0245_insurance_hidden_by_default'
const TAG_0246 = '0246_specialist_registration_number'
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

interface JournalEntry {
  idx: number
  version: string
  when: number
  tag: string
  breakpoints: boolean
}
const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as {
  entries: JournalEntry[]
}
const at = (tag: string) => journal.entries.findIndex((e) => e.tag === tag)

describe('migration 0246', () => {
  const SQL = statementsOf(TAG_0246)

  it('the migration is additive, IF NOT EXISTS, and in the journal', () => {
    // One statement: a nullable column, added only when it is not there, so a second run is a no-op.
    expect(SQL).toEqual([
      `ALTER TABLE "specialists" ADD COLUMN IF NOT EXISTS "registration_number" text;`,
    ])
    // Additive: nothing is updated, deleted, dropped, inserted or made required.
    for (const statement of SQL) {
      expect(statement).not.toMatch(/\bNOT NULL\b/i)
      expect(statement).not.toMatch(/\bDEFAULT\b/i)
      expect(statement).not.toMatch(/\b(UPDATE|DELETE|DROP|TRUNCATE|INSERT)\b/i)
    }
    // In the journal, so `migrate.mjs` runs it.
    expect(at(TAG_0246)).toBeGreaterThan(-1)
  })

  it('changes only specialists, which Better Auth does not read, so it needs no lock timeout of its own (the runner sets 15 s)', () => {
    for (const statement of SQL) {
      expect(statement).toMatch(/^ALTER TABLE "specialists" /)
      expect(statement).not.toMatch(/"(session|user|account|verification)"/)
    }
  })
})

describe('the journal', () => {
  it('has 0246 straight after 0245, a day later', () => {
    expect(at(TAG_0245)).toBeGreaterThan(-1)
    expect(at(TAG_0246)).toBe(at(TAG_0245) + 1)

    const previous = journal.entries[at(TAG_0245)]
    expect(journal.entries[at(TAG_0246)]).toEqual({
      idx: 246,
      version: '7',
      when: previous.when + A_DAY,
      tag: TAG_0246,
      breakpoints: true,
    })
  })
})

describe('the Drizzle schema declares what the migration creates', () => {
  it('specialists.registrationNumber is the nullable text "registration_number" with no default', () => {
    const column = getTableConfig(specialists).columns.find((c) => c.name === 'registration_number')
    expect(column).toBeDefined()
    expect(specialists.registrationNumber).toBe(column)
    expect(column?.columnType).toBe('PgText')
    expect(column?.notNull).toBe(false)
    expect(column?.hasDefault).toBe(false)
  })

  it('the columns beside it are untouched: the tax number and the commission terms keep their names', () => {
    const names = getTableConfig(specialists).columns.map((c) => c.name)
    expect(names).toEqual(
      expect.arrayContaining(['tin', 'default_commission_rate', 'withholding_tax_rate', 'user_id'])
    )
  })
})
