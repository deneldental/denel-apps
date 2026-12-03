/**
 * "Outstanding" invoices are decided in ONE list (Task 8.22-D fix round, I-2, P2-213).
 *
 * Four places each wrote their own `['issued', 'partially_paid', 'pending', 'partial', 'overdue']` (the patient
 * ledger and bio pane in `routes/patients.ts`, twice, the statement, and the payment-confirmation text), and the
 * clinic ledger's Outstanding Invoices list wrote a different rule altogether, a deny-list, which let a void
 * invoice and a draft estimate through. The list now lives in `lib/outstanding-invoice-statuses.ts` and every
 * reader imports it. This test keeps a second copy from growing back by failing, with the file, when any other
 * backend source writes an array that holds every word of the list.
 */
import { readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OUTSTANDING_INVOICE_STATUSES } from '../../src/lib/outstanding-invoice-statuses'
import { BACKEND_SRC, sourceFiles, withoutComments } from './_source-scan'

const SHARED = join(BACKEND_SRC, 'lib', 'outstanding-invoice-statuses.ts')

/** The files that read "outstanding", and the module path each imports the list from. */
const READERS: Record<string, string> = {
  'routes/patients.ts': '../lib/outstanding-invoice-statuses',
  'routes/patient-statements.ts': '../lib/outstanding-invoice-statuses',
  'routes/clinic-ledger.ts': '../lib/outstanding-invoice-statuses',
  'lib/payment-confirmation-sms.ts': './outstanding-invoice-statuses',
}

const WORDS = ['issued', 'partially_paid', 'pending', 'partial', 'overdue']

/** Every array literal in the code (comments gone) that holds all five words of the list, in any order. */
function ownListsIn(text: string): string[] {
  const code = withoutComments(text)
  const found: string[] = []
  for (const match of code.matchAll(/\[[^[\]]*\]/g)) {
    const literal = match[0]
    if (WORDS.every((word) => new RegExp(`['"\`]${word}['"\`]`).test(literal))) found.push(literal)
  }
  return found
}

const where = (file: string) => relative(BACKEND_SRC, file).split(sep).join('/')
const read = (relativePath: string) => readFileSync(join(BACKEND_SRC, relativePath), 'utf8')

describe('"outstanding" invoices are decided in one list', () => {
  it('the scan can see an own copy in any order and any quotes, and ignores what is not one', () => {
    const copies = [
      "const OUTSTANDING_STATUSES = ['issued', 'partially_paid', 'pending', 'partial', 'overdue']",
      'const list = ["overdue", "partial", "pending", "partially_paid", "issued"]',
      "inArray(invoices.status, ['issued',\n  'partially_paid', 'pending',\n  'partial', 'overdue'])",
    ]
    for (const text of copies) expect(ownListsIn(text), text).toHaveLength(1)

    const notCopies = [
      "const BILLED_STATUSES = ['issued', 'partially_paid', 'paid', 'overdue'] as const",
      "const OPEN_MASTER_STATUSES = ['issued', 'partially_paid']",
      "// const old = ['issued', 'partially_paid', 'pending', 'partial', 'overdue']\nconst x = 1",
      "/* ['issued', 'partially_paid', 'pending', 'partial', 'overdue'] */ const y = []",
      "OUTSTANDING_INVOICE_STATUSES.includes(status) && ['issued'].length",
    ]
    for (const text of notCopies) expect(ownListsIn(text), text).toHaveLength(0)
  })

  it('the shared list is the one the codebase always used: issued, part-paid and the older spellings', () => {
    expect([...OUTSTANDING_INVOICE_STATUSES].sort()).toEqual([...WORDS].sort())
    // A draft estimate has not posted to receivables; void, written-off, paid and waived are settled or gone.
    for (const status of ['draft', 'void', 'written_off', 'paid', 'waived'])
      expect(OUTSTANDING_INVOICE_STATUSES).not.toContain(status)
  })

  it('the shared list cannot be changed by a reader', () => {
    expect(Object.isFrozen(OUTSTANDING_INVOICE_STATUSES)).toBe(true)
  })

  it('no backend source but the shared module writes its own copy of the list', () => {
    const own: string[] = []
    for (const file of sourceFiles()) {
      if (file === SHARED) continue
      if (ownListsIn(readFileSync(file, 'utf8')).length > 0) own.push(where(file))
    }
    expect(own, `these write their own list: import OUTSTANDING_INVOICE_STATUSES instead`).toEqual(
      []
    )
  })

  it.each(Object.entries(READERS))('%s reads the shared list', (file, importPath) => {
    const code = withoutComments(read(file))
    expect(code).toContain('OUTSTANDING_INVOICE_STATUSES')
    expect(code).toMatch(new RegExp(`from ['"]${importPath.replace(/[./]/g, (c) => `\\${c}`)}['"]`))
  })
})
