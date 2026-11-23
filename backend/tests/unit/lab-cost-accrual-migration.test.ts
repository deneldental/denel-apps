/**
 * Migration 0243 — Task 8.7 of the production walk's fix round (P2-36): the lab's cost is booked when
 * the case is ordered. DB-free: these tests read the SQL, the journal, the Drizzle schema and the
 * TypeScript lists the migration has to agree with. The same statements are run on the owner's
 * database by the controller before the DB-backed half is written.
 *
 * 0243: `lab_cases."costBookedAt"` (when the cost was booked, NULL = not booked) and
 * `"costBookedAmount"` (the net pesewas booked, 0 = nothing); the account 2150 Lab Fees Payable that
 * the order-time entry credits; and the `journal_entries_source_check` list widened with
 * `lab_case_cost`, the source type of that entry and of the delta entries that follow an edit.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { labCases } from '../../src/db/schema'
import { FINANCE_ACCOUNTS } from '../../src/lib/finance-accounts'

const BACKEND = resolve(__dirname, '../..')
const MIGRATIONS = join(BACKEND, 'migrations')
const TAG_0242 = '0242_invoice_internal_note'
const TAG_0243 = '0243_lab_cost_accrual'
const CHECK = 'journal_entries_source_check'
const A_DAY = 86_400_000

const read = (file: string) => readFileSync(join(MIGRATIONS, file), 'utf8')

/** The statements of a migration, split where `migrate.mjs` splits them, without comment lines, spaces tidied. */
function statementsOf(tag: string): string[] {
  return read(`${tag}.sql`)
    .split('--> statement-breakpoint')
    .map((chunk) =>
      chunk
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join(' ')
        .replace(/\s+/g, ' ')
        .replace(/\( /g, '(')
        .replace(/ \)/g, ')')
        .replace(/\[ /g, '[')
        .replace(/ \]/g, ']')
        .trim()
    )
    .filter(Boolean)
}

/** The source types a CHECK list names, in the order written (`'invoice'::text, …`). */
const sourceTypesIn = (sql: string) => [...sql.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1])

/** A list sorted, so two lists compare by what they hold and not by the order they were written in. */
const sorted = (list: string[]) => [...list].sort()

/** The row an `INSERT … VALUES (…)` writes, as { column: value }: text unquoted, true/false as booleans, NULL as null. */
function insertedRow(statement: string): Record<string, string | boolean | null> {
  const match = statement.match(/^INSERT INTO "\w+" \((.+?)\) VALUES \((.+)\) ON CONFLICT /)
  if (!match) throw new Error(`not a single-row INSERT: ${statement}`)
  const columns = match[1].split(',').map((c) => c.trim().replace(/^"|"$/g, ''))
  const values = [...match[2].matchAll(/'((?:[^']|'')*)'|(\w+)/g)].map((m) => {
    if (m[1] !== undefined) return m[1].replace(/''/g, "'")
    if (m[2] === 'NULL') return null
    if (m[2] === 'true' || m[2] === 'false') return m[2] === 'true'
    return m[2]
  })
  expect(values).toHaveLength(columns.length)
  return Object.fromEntries(columns.map((column, i) => [column, values[i]]))
}

/** The members of the `sourceDocType` union in `PostEntryInput` (gl-service.ts). */
function glServiceSourceTypes(): string[] {
  const text = readFileSync(join(BACKEND, 'src', 'lib', 'gl-service.ts'), 'utf8')
  const start = text.indexOf('sourceDocType:')
  const end = text.indexOf('sourceDocId?:')
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return [...text.slice(start, end).matchAll(/^\s*\| '([a-z_]+)'/gm)].map((m) => m[1])
}

describe('migration 0243', () => {
  const SQL = statementsOf(TAG_0243)
  const insert = SQL.find((s) => s.startsWith('INSERT '))
  const drop = SQL.find((s) => s.startsWith('ALTER TABLE "journal_entries" DROP '))
  const add = SQL.find((s) => s.startsWith('ALTER TABLE "journal_entries" ADD '))

  it('adds lab_cases."costBookedAt" as a nullable timestamp and "costBookedAmount" as an integer that is NOT NULL and 0 by default, in one ALTER', () => {
    expect(SQL[0]).toBe(
      `ALTER TABLE "lab_cases" ` +
        `ADD COLUMN IF NOT EXISTS "costBookedAt" timestamp, ` +
        `ADD COLUMN IF NOT EXISTS "costBookedAmount" integer NOT NULL DEFAULT 0;`
    )
  })

  it('makes account 2150 Lab Fees Payable: an active liability (Current), not a control account, credit-normal', () => {
    expect(insert).toBeDefined()
    expect(insertedRow(insert ?? '')).toEqual({
      code: '2150',
      name: 'Lab Fees Payable',
      type: 'liability',
      subtype: 'Current',
      is_control: false,
      control_party_type: null,
      normal_balance: 'credit',
      is_active: true,
    })
    // One row, into the chart and nothing else; an account somebody already made under 2150 is left as it is.
    expect(insert).toMatch(/^INSERT INTO "accounts" /)
    expect(insert).toMatch(/ ON CONFLICT \(code\) DO NOTHING;$/)
    expect(insert).not.toMatch(/\bDO UPDATE\b/i)
  })

  it('names the same two accounts as the code: 2150 is the one it makes, and 5210 Lab Fees is a debit account that already exists', () => {
    expect(FINANCE_ACCOUNTS.LAB_FEES_PAYABLE).toBe('2150')
    expect(insertedRow(insert ?? '').code).toBe(FINANCE_ACCOUNTS.LAB_FEES_PAYABLE)
    expect(FINANCE_ACCOUNTS.LAB_FEES_EXPENSE).toBe('5210')

    const squash = (sql: string) => sql.replace(/\s+/g, ' ')
    // The seeded chart (0032) holds 5210, and 0201 maps the lab_work expense category to it.
    expect(squash(read('0032_seed_coa_and_permissions.sql'))).toContain(
      `('5210', 'Lab Fees', 'expense', 'Operating', false, NULL, 'debit')`
    )
    expect(squash(read('0201_expense_category_gl_mapping.sql'))).toContain(`('lab_work', '5210')`)
  })

  it('widens journal_entries_source_check: the old list plus lab_case_cost and nothing else', () => {
    // The old check is the one the last migration before this to add it left behind.
    const before = readdirSync(MIGRATIONS)
      .filter((file) => /^\d{4}_.*\.sql$/.test(file) && file < '0243')
      .filter((file) => read(file).includes(`ADD CONSTRAINT "${CHECK}"`))
      .sort()
    expect(before.at(-1)).toBe('0147_net_salaries_payable.sql')

    const old = sourceTypesIn(read('0147_net_salaries_payable.sql'))
    expect(old).toHaveLength(23)
    expect(old).toContain('payroll_disbursement')

    expect(add).toBeDefined()
    const next = sourceTypesIn(add ?? '')
    expect(new Set(next).size).toBe(next.length)
    expect(sorted(next)).toEqual(sorted([...old, 'lab_case_cost']))
    expect(next.filter((type) => !old.includes(type))).toEqual(['lab_case_cost'])
  })

  it('lists exactly the source types the code may post: the SQL list is the union in gl-service.ts', () => {
    const union = glServiceSourceTypes()
    expect(union).toContain('lab_case_cost')
    expect(sorted(sourceTypesIn(add ?? ''))).toEqual(sorted(union))
  })

  it('replaces the check the way 0139 and 0147 did: dropped IF EXISTS, then added with the same name, and no NOT VALID', () => {
    expect(drop).toBe(`ALTER TABLE "journal_entries" DROP CONSTRAINT IF EXISTS "${CHECK}";`)
    expect(add).toMatch(
      new RegExp(
        `^ALTER TABLE "journal_entries" ADD CONSTRAINT "${CHECK}" ` +
          `CHECK \\(source_doc_type = ANY \\(ARRAY\\[('[a-z_]+'::text, )*'[a-z_]+'::text\\]\\)\\);$`
      )
    )
    expect(SQL.indexOf(drop ?? '')).toBeGreaterThan(-1)
    expect(SQL.indexOf(add ?? '')).toBe(SQL.indexOf(drop ?? '') + 1)
  })

  it('can run twice: every statement is guarded', () => {
    expect(SQL[0]).toContain('ADD COLUMN IF NOT EXISTS "costBookedAt"')
    expect(SQL[0]).toContain('ADD COLUMN IF NOT EXISTS "costBookedAmount"')
    expect(insert).toMatch(/ ON CONFLICT \(code\) DO NOTHING;$/)
    expect(drop).toContain('DROP CONSTRAINT IF EXISTS')
  })

  it('does only that: the columns, the account, the check; no row is updated, deleted or rewritten, nothing is dropped but the check it replaces', () => {
    expect(SQL).toHaveLength(4)
    expect(SQL.map((s) => s.split(' ').slice(0, 3).join(' '))).toEqual([
      'ALTER TABLE "lab_cases"',
      'INSERT INTO "accounts"',
      'ALTER TABLE "journal_entries"',
      'ALTER TABLE "journal_entries"',
    ])
    for (const statement of SQL) {
      expect(statement).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE)\b/i)
    }
    expect(SQL.filter((s) => /\bDROP\b/i.test(s))).toEqual([drop])
  })

  it('is additive for the old image: the new columns are nullable or have a default, so its inserts leave them out', () => {
    expect(SQL[0]).not.toMatch(/"costBookedAt" timestamp (NOT NULL|DEFAULT)/i)
    expect(SQL[0]).toMatch(/"costBookedAmount" integer NOT NULL DEFAULT 0;$/)
    // Nothing is renamed or re-typed, and the two columns the old image reads are not touched.
    expect(SQL[0]).not.toMatch(/\b(RENAME|ALTER COLUMN|expenseReadyAt|externalExpenseId)\b/)
  })

  it('changes no table Better Auth reads, so it needs no lock timeout of its own (the runner sets 15 s)', () => {
    for (const statement of SQL) {
      expect(statement).not.toMatch(/"(session|user|account|verification)"/)
      expect(statement).not.toMatch(/^SET LOCAL /)
    }
  })
})

describe('the journal', () => {
  const journal = JSON.parse(read('meta/_journal.json')) as {
    entries: Array<{
      idx: number
      version: string
      when: number
      tag: string
      breakpoints: boolean
    }>
  }
  const at = (tag: string) => journal.entries.findIndex((e) => e.tag === tag)

  it('has 0243 straight after 0242, a day later', () => {
    expect(at(TAG_0242)).toBeGreaterThan(-1)
    expect(at(TAG_0243)).toBe(at(TAG_0242) + 1)

    const previous = journal.entries[at(TAG_0242)]
    expect(journal.entries[at(TAG_0243)]).toEqual({
      idx: 243,
      version: '7',
      when: previous.when + A_DAY,
      tag: TAG_0243,
      breakpoints: true,
    })
  })
})

describe('the Drizzle schema declares what the migration creates', () => {
  const columns = getTableConfig(labCases).columns

  it('labCases.costBookedAt is the nullable timestamp "costBookedAt" with no default', () => {
    const column = columns.find((c) => c.name === 'costBookedAt')
    expect(column).toBeDefined()
    expect(labCases.costBookedAt).toBe(column)
    expect(column?.columnType).toBe('PgTimestamp')
    expect(column?.notNull).toBe(false)
    expect(column?.hasDefault).toBe(false)
  })

  it('labCases.costBookedAmount is the NOT NULL integer "costBookedAmount", 0 by default', () => {
    const column = columns.find((c) => c.name === 'costBookedAmount')
    expect(column).toBeDefined()
    expect(labCases.costBookedAmount).toBe(column)
    expect(column?.columnType).toBe('PgInteger')
    expect(column?.notNull).toBe(true)
    expect(column?.hasDefault).toBe(true)
    expect(column?.default).toBe(0)
  })

  it('keeps the two columns the old image reads: expenseReadyAt and externalExpenseId', () => {
    expect(columns.map((c) => c.name)).toEqual(
      expect.arrayContaining(['expenseReadyAt', 'externalExpenseId'])
    )
  })
})
