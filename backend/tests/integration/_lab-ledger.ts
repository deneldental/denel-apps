/**
 * Fixtures and ledger readers for the lab-cost tests (Task 8.7). Not a test itself.
 *
 * Everything here runs on the handle a test gets from `withRollback`: the vendor, the cases, the
 * re-mapped expense category and the closed month all vanish with the sandbox, so the owner's
 * database is never changed. A case is found in the ledger by its number (every entry the accrual
 * posts names it), so the readers do not depend on how many entries the clinic's own cases made.
 */
import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import type { DB } from '../../src/db'
import { expenseCategories, labCases, labVendors } from '../../src/db/schema'
import { getOrCreatePeriodFor } from '../../src/lib/period-service'
import { accountIdByCode } from './_fixtures'
import { withRollback } from './_setup'

/** withRollback + an OPEN accounting period covering today (posting needs one). */
export async function withPostingRollback(fn: (tx: DB) => Promise<void>) {
  await withRollback(async (tx) => {
    await getOrCreatePeriodFor(tx, new Date())
    await fn(tx)
  })
}

export type LabCaseRow = typeof labCases.$inferSelect

/**
 * A lab case with a vendor of its own. `labCost` and the legacy `cost` start together; override either
 * (`externalExpenseId`, `costBookedAt`, `status`, …) to put the case in the state a test needs. The
 * number is unique per case and is what the ledger readers look for.
 */
export async function makeLabCase(
  tx: DB,
  over: Partial<typeof labCases.$inferInsert> = {}
): Promise<LabCaseRow> {
  const [vendor] = await tx
    .insert(labVendors)
    .values({ name: `IT Vendor ${randomUUID().slice(0, 8)}`, type: 'external' })
    .returning({ id: labVendors.id })
  const labCost = over.labCost === undefined ? 40000 : over.labCost
  const [row] = await tx
    .insert(labCases)
    .values({
      caseNumber: `IT-LAB-${randomUUID().slice(0, 8)}`,
      vendorId: vendor.id,
      serviceName: 'IT Crown',
      domain: 'internal',
      status: 'sent',
      labCost,
      cost: labCost,
      patientCharge: 90000,
      ...over,
    })
    .returning()
  return row
}

export async function caseRow(tx: DB, id: string): Promise<LabCaseRow> {
  const [row] = await tx.select().from(labCases).where(eq(labCases.id, id))
  if (!row) throw new Error(`lab case ${id} is gone`)
  return row
}

/** Point the lab_work expense category at account `code` (null = unmapped), inside the sandbox. */
export async function mapLabWork(tx: DB, code: string | null): Promise<void> {
  const accountId = code ? await accountIdByCode(tx, code) : null
  const [existing] = await tx
    .select({ id: expenseCategories.id })
    .from(expenseCategories)
    .where(sql`lower(trim(${expenseCategories.name})) = 'lab_work'`)
  if (existing) {
    await tx
      .update(expenseCategories)
      .set({ accountId })
      .where(eq(expenseCategories.id, existing.id))
  } else {
    await tx
      .insert(expenseCategories)
      .values({ name: 'lab_work', displayName: 'Lab Work', accountId })
  }
}

/** Close the accounting month that holds today, inside the sandbox. */
export async function closeTodaysMonth(tx: DB): Promise<void> {
  const today = new Date().toISOString().slice(0, 10)
  await tx.execute(
    sql`UPDATE accounting_periods SET status = 'closed' WHERE start_date <= ${today}::date AND end_date >= ${today}::date`
  )
}

/** Open the accounting month that holds today again, inside the sandbox (an administrator reopening it). */
export async function reopenTodaysMonth(tx: DB): Promise<void> {
  const today = new Date().toISOString().slice(0, 10)
  await tx.execute(
    sql`UPDATE accounting_periods SET status = 'open' WHERE start_date <= ${today}::date AND end_date >= ${today}::date`
  )
}

export type Line = {
  code: string
  debit: number
  credit: number
}

/** The lines of the live (not reversing) entry a document made, or null if it made none. */
export async function entryLines(
  tx: DB,
  sourceDocType: string,
  sourceDocId: string
): Promise<Line[] | null> {
  const { rows } = await tx.execute<Line>(sql`
    SELECT a.code, jl.debit::float8 AS debit, jl.credit::float8 AS credit
    FROM journal_entries je
    JOIN journal_lines jl ON jl.entry_id = je.id
    JOIN accounts a ON a.id = jl.account_id
    WHERE je.source_doc_type = ${sourceDocType} AND je.source_doc_id = ${sourceDocId}
      AND je.is_reversal = false
    ORDER BY jl.line_number`)
  return rows.length > 0 ? rows : null
}

/** Every `lab_case_cost` entry that names the case, oldest first, each with its lines. */
export async function labCostEntries(
  tx: DB,
  caseNumber: string
): Promise<Array<{ description: string; lines: Line[] }>> {
  const like = `%${caseNumber}%`
  const { rows: entries } = await tx.execute<{ id: string; description: string }>(sql`
    SELECT je.id, je.description FROM journal_entries je
    WHERE je.source_doc_type = 'lab_case_cost' AND je.description LIKE ${like}
    ORDER BY je.entry_number`)
  const out: Array<{ description: string; lines: Line[] }> = []
  for (const entry of entries) {
    const { rows: lines } = await tx.execute<Line>(sql`
      SELECT a.code, jl.debit::float8 AS debit, jl.credit::float8 AS credit
      FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
      WHERE jl.entry_id = ${entry.id} ORDER BY jl.line_number`)
    out.push({ description: entry.description, lines })
  }
  return out
}

/**
 * What the case did to each account, as debit minus credit (pesewas): every entry that names its number
 * (in its own text or in a line's), the entries of the expenses paid for it, and the reversals of those.
 * A balanced set of entries nets to zero across the accounts it touches.
 */
export async function nets(
  tx: DB,
  caseNumber: string,
  expenseIds: string[] = []
): Promise<Record<string, number>> {
  const like = `%${caseNumber}%`
  const { rows: tagged } = await tx.execute<{ id: string }>(sql`
    SELECT DISTINCT je.id FROM journal_entries je JOIN journal_lines jl ON jl.entry_id = je.id
    WHERE je.description LIKE ${like} OR jl.description LIKE ${like}`)
  const ids = new Set(tagged.map((r) => r.id))
  for (const expenseId of expenseIds) {
    const { rows } = await tx.execute<{ id: string }>(
      sql`SELECT id FROM journal_entries WHERE source_doc_type = 'expense' AND source_doc_id = ${expenseId}`
    )
    for (const r of rows) ids.add(r.id)
  }
  for (const id of [...ids]) {
    const { rows } = await tx.execute<{ id: string }>(
      sql`SELECT id FROM journal_entries WHERE reverses_entry_id = ${id}`
    )
    for (const r of rows) ids.add(r.id)
  }
  const out: Record<string, number> = {}
  for (const id of ids) {
    const { rows } = await tx.execute<Line>(sql`
      SELECT a.code, jl.debit::float8 AS debit, jl.credit::float8 AS credit
      FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id WHERE jl.entry_id = ${id}`)
    for (const line of rows) out[line.code] = (out[line.code] ?? 0) + line.debit - line.credit
  }
  // An account the entries cancelled out on reads 0, never -0 (`toBe(0)` tells them apart).
  for (const code of Object.keys(out)) if (out[code] === 0) out[code] = 0
  return out
}

export const debitOn = (lines: Line[], code: string) =>
  lines.filter((l) => l.code === code).reduce((s, l) => s + l.debit, 0)
export const creditOn = (lines: Line[], code: string) =>
  lines.filter((l) => l.code === code).reduce((s, l) => s + l.credit, 0)
export const isBalanced = (lines: Line[]) =>
  lines.reduce((s, l) => s + l.debit, 0) === lines.reduce((s, l) => s + l.credit, 0)
