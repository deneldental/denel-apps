/**
 * Migrations 0240 and 0241 — Task 8.3 of the production walk's fix round (P2-16, P2-46): which
 * services pay the doctor commission, and the amount a lab line's commission rate applies to.
 * DB-free: these tests read the SQL, the journal and the Drizzle schema. The same statements are run
 * on real rows once the owner's database has the columns (the DB-backed half).
 *
 * 0240: `services."earnsCommission"`, ON for every service there is. Then the X-ray and lab services
 * and the service named "Consultation" are switched OFF, so the doctor's default rate is not accrued
 * on a consultation or on a charge that is mostly the machine's or the lab's.
 * 0241: `invoice_lines.commission_base`, NULL = the whole line. A lab line holds its charge minus the
 * lab's cost, so the doctor is paid on the margin (a rate cannot say that exactly in an integer
 * column: 40 x 500 / 900 is 22.22...%).
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { invoiceLines, services } from '../../src/db/schema'

const MIGRATIONS = resolve(__dirname, '../../migrations')
const TAG_0239 = '0239_plan_flexible_text'
const TAG_0240 = '0240_services_earns_commission'
const TAG_0241 = '0241_invoice_line_commission_base'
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
        .replace(/\( /g, '(')
        .replace(/ \)/g, ')')
        .trim()
    )
    .filter(Boolean)
}

/** The quoted strings of a statement, unquoted. */
const literals = (sql: string) =>
  [...sql.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'"))

describe('migration 0240', () => {
  const SQL = statementsOf(TAG_0240)

  it('adds earnsCommission as a boolean that is NOT NULL and ON by default, so a service already there keeps earning and an insert that omits it (the old image) earns', () => {
    expect(SQL[0]).toBe(
      `ALTER TABLE "services" ADD COLUMN IF NOT EXISTS "earnsCommission" boolean NOT NULL DEFAULT true;`
    )
  })

  it("migration 0240 switches off xray, lab and a service named exactly 'Consultation' (any case, trimmed) and leaves every other service on", () => {
    const updates = SQL.filter((s) => s.startsWith('UPDATE '))
    expect(updates).toHaveLength(1)
    const [update] = updates

    expect(update).toBe(
      `UPDATE "services" SET "earnsCommission" = false ` +
        `WHERE ("category" IN ('xray', 'lab') OR lower(btrim("name")) = 'consultation') ` +
        `AND "earnsCommission";`
    )
    // The two categories and the one name are the only strings in it. The name is lower-cased and
    // trimmed before it is compared, so the string it is compared with is lower case.
    expect(literals(update)).toEqual(['xray', 'lab', 'consultation'])
    // The name is compared whole: a pattern would also switch off "Initial consultation", which an
    // administrator switches off by hand when it is wanted.
    expect(update).not.toMatch(
      /\b(LIKE|ILIKE|SIMILAR TO)\b|~|%|\bposition\(|\bstrpos\(|\bsubstring\(/i
    )
  })

  it('can run twice: the column is added IF NOT EXISTS, and the UPDATE comes after it and touches only services that still earn', () => {
    expect(SQL[0]).toContain('ADD COLUMN IF NOT EXISTS')
    expect(SQL.findIndex((s) => s.startsWith('UPDATE '))).toBeGreaterThan(0)
    expect(SQL.find((s) => s.startsWith('UPDATE '))).toMatch(/ AND "earnsCommission";$/)
  })

  it('does only that: the column, then the one UPDATE; nothing deleted, dropped, truncated or inserted', () => {
    expect(SQL).toHaveLength(2)
    expect(SQL[0]).toMatch(/^ALTER TABLE "services" /)
    expect(SQL[1]).toMatch(/^UPDATE "services" /)
    for (const statement of SQL) {
      expect(statement).not.toMatch(/\b(DELETE|DROP|TRUNCATE|INSERT)\b/i)
    }
  })
})

describe('migration 0241', () => {
  const SQL = statementsOf(TAG_0241)

  it('adds invoice_lines.commission_base as a nullable integer with no default and back-fills nothing, so NULL (the whole line) is what every line there is holds', () => {
    expect(SQL).toEqual([
      `ALTER TABLE "invoice_lines" ADD COLUMN IF NOT EXISTS "commission_base" integer;`,
    ])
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

  it('has 0240 and 0241 straight after 0239, in order, each a day later', () => {
    expect(at(TAG_0239)).toBeGreaterThan(-1)
    expect(at(TAG_0240)).toBe(at(TAG_0239) + 1)
    expect(at(TAG_0241)).toBe(at(TAG_0240) + 1)

    const [previous, first, second] = [TAG_0239, TAG_0240, TAG_0241].map(
      (tag) => journal.entries[at(tag)]
    )
    expect(first).toEqual({
      idx: 240,
      version: '7',
      when: previous.when + A_DAY,
      tag: TAG_0240,
      breakpoints: true,
    })
    expect(second).toEqual({
      idx: 241,
      version: '7',
      when: first.when + A_DAY,
      tag: TAG_0241,
      breakpoints: true,
    })
  })
})

describe('the Drizzle schema declares what the migrations create', () => {
  it('services.earnsCommission is the NOT NULL boolean "earnsCommission", ON by default', () => {
    const column = getTableConfig(services).columns.find((c) => c.name === 'earnsCommission')
    expect(column).toBeDefined()
    expect(services.earnsCommission).toBe(column)
    expect(column?.columnType).toBe('PgBoolean')
    expect(column?.notNull).toBe(true)
    expect(column?.hasDefault).toBe(true)
    expect(column?.default).toBe(true)
  })

  it('invoiceLines.commissionBase is the nullable integer "commission_base" with no default', () => {
    const column = getTableConfig(invoiceLines).columns.find((c) => c.name === 'commission_base')
    expect(column).toBeDefined()
    expect(invoiceLines.commissionBase).toBe(column)
    expect(column?.columnType).toBe('PgInteger')
    expect(column?.notNull).toBe(false)
    expect(column?.hasDefault).toBe(false)
  })
})
