/**
 * Task 8.7 (P2-36) — no report waits for a lab bill any more, and nothing stamps a lab case "ready".
 *
 * The cost of a lab case is booked when the case is ordered, so the things that existed to make the
 * receptionist pay the lab before she could close the day are gone:
 *
 *   - the server gate on `POST /api/reports` (`countUnclearedLabExpenses`) and the form's block,
 *   - the payment-time check that stamped `expenseReadyAt` once the patient had paid the lab's cost
 *     (`checkExpenseThresholdForInvoices`, called from `postPayment`),
 *   - the 14-day fallback that stamped it on a read (`applyTwoWeekFallback`, called from GET /cases and
 *     GET /cases/expense-ready) and nightly (the `lab-fallback-daily` cron job).
 *
 * `lab_cases."expenseReadyAt"` stays as a COLUMN: the image that is serving while a deploy migrates
 * still reads it, and the rows made the old way hold it. Nothing in the new code writes or reads it, so
 * the column is named only by the schema. These checks read the source (DB-free) and fail, with the
 * file and line, when any of it grows back.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BACKEND_SRC, codeLines, sourceFiles } from './_source-scan'

const SCHEMA = join(BACKEND_SRC, 'db', 'schema', 'operations.ts')

/** `path:line  code` for every line of code in the backend source that matches, outside `except`. */
function found(pattern: RegExp, except: string[] = []): string[] {
  return sourceFiles()
    .filter((file) => !except.includes(file))
    .flatMap((file) =>
      codeLines(readFileSync(file, 'utf8'))
        .filter((l) => pattern.test(l.text))
        .map(
          (l) => `${relative(BACKEND_SRC, file).split(sep).join('/')}:${l.line}  ${l.text.trim()}`
        )
    )
}

describe('the lab-expense gate and the "ready" stamps are gone', () => {
  it('the scan can see what it looks for (so it cannot go blind)', () => {
    const named = /\bexpenseReadyAt\b/
    expect(named.test('await db.update(labCases).set({ expenseReadyAt: new Date() })')).toBe(true)
    expect(named.test('where: isNull(labCases.expenseReadyAt),')).toBe(true)
    expect(named.test('columns: { id: true, createdAt: true }')).toBe(false)
  })

  it('no code reads or writes lab_cases.expenseReadyAt: only the schema names the column', () => {
    expect(found(/\bexpenseReadyAt\b/, [SCHEMA])).toEqual([])
  })

  it('the column is still declared, for the image that is serving during a deploy', () => {
    const lines = codeLines(readFileSync(SCHEMA, 'utf8'))
    expect(lines.some((l) => /expenseReadyAt:\s*timestamp\('expenseReadyAt'\)/.test(l.text))).toBe(
      true
    )
  })

  it.each([
    'countUnclearedLabExpenses',
    'checkExpenseThresholdForInvoices',
    'applyTwoWeekFallback',
    'runLabTwoWeekFallback',
    'lab-fallback',
  ])('nothing names %s', (name) => {
    expect(found(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toEqual([])
  })

  it('the nightly job file is gone', () => {
    expect(existsSync(join(BACKEND_SRC, 'lib', 'cron', 'jobs', 'lab-fallback.ts'))).toBe(false)
  })

  it('POST /api/reports has no lab check left in it', () => {
    const reports = codeLines(readFileSync(join(BACKEND_SRC, 'routes', 'reports.ts'), 'utf8'))
    expect(reports.filter((l) => /\blabCases\b|\bpendingLab\b/.test(l.text))).toEqual([])
  })
})
