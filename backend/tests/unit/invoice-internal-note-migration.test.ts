/**
 * Migration 0242 — Task 8.6 of the production walk's fix round (P2-22): the doctor's note on an
 * estimate stays internal. DB-free: these tests read the SQL, the journal and the Drizzle schema. The
 * same statement is run on the owner's database (by the controller, before the DB-backed half).
 *
 * 0242: `invoices.internal_note`, NULL = no note. The note used to be stored in `invoices.description`,
 * the invoice's own text, which a statement printed and the patient app was sent. Now `description`
 * stays NULL for an invoice made from an estimate and the note lives in its own column. Nothing is
 * back-filled: a note cannot be told from any other description.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { invoices } from '../../src/db/schema'

const MIGRATIONS = resolve(__dirname, '../../migrations')
const TAG_0241 = '0241_invoice_line_commission_base'
const TAG_0242 = '0242_invoice_internal_note'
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

describe('migration 0242', () => {
  const SQL = statementsOf(TAG_0242)

  it('adds invoices.internal_note as a nullable text with no default and back-fills nothing, so NULL (no note) is what every invoice there is holds', () => {
    expect(SQL).toEqual([`ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "internal_note" text;`])
  })

  it('can run twice: the column is added IF NOT EXISTS', () => {
    expect(SQL).toHaveLength(1)
    expect(SQL[0]).toContain('ADD COLUMN IF NOT EXISTS')
  })

  it('is additive and cannot rewrite or lose a row: no NOT NULL, no DEFAULT, nothing updated, deleted, dropped or inserted', () => {
    for (const statement of SQL) {
      expect(statement).not.toMatch(/\bNOT NULL\b/i)
      expect(statement).not.toMatch(/\bDEFAULT\b/i)
      expect(statement).not.toMatch(/\b(UPDATE|DELETE|DROP|TRUNCATE|INSERT)\b/i)
    }
  })

  it('changes only invoices, which Better Auth does not read, so it needs no lock timeout of its own (the runner sets 15 s)', () => {
    for (const statement of SQL) {
      expect(statement).toMatch(/^ALTER TABLE "invoices" /)
      expect(statement).not.toMatch(/"(session|user|account|verification)"/)
    }
  })
})

describe('the journal', () => {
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

  it('has 0242 straight after 0241, a day later', () => {
    expect(at(TAG_0241)).toBeGreaterThan(-1)
    expect(at(TAG_0242)).toBe(at(TAG_0241) + 1)

    const previous = journal.entries[at(TAG_0241)]
    expect(journal.entries[at(TAG_0242)]).toEqual({
      idx: 242,
      version: '7',
      when: previous.when + A_DAY,
      tag: TAG_0242,
      breakpoints: true,
    })
  })
})

describe('the Drizzle schema declares what the migration creates', () => {
  it('invoices.internalNote is the nullable text "internal_note" with no default', () => {
    const column = getTableConfig(invoices).columns.find((c) => c.name === 'internal_note')
    expect(column).toBeDefined()
    expect(invoices.internalNote).toBe(column)
    expect(column?.columnType).toBe('PgText')
    expect(column?.notNull).toBe(false)
    expect(column?.hasDefault).toBe(false)
  })

  it('the invoice keeps its own description column beside it: the note does not replace it', () => {
    const column = getTableConfig(invoices).columns.find((c) => c.name === 'description')
    expect(column).toBeDefined()
    expect(invoices.description).toBe(column)
    expect(column?.notNull).toBe(false)
  })
})
