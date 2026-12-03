/**
 * Task 8.22-D fix round (I-3, P2-213) — an invoice's status is written by ONE helper wherever it is printed.
 *
 * The Outstanding Invoices tab wrote `partially_paid` as "Partially_paid" (the stored word under a `capitalize`
 * class), and the first fix gave that tab `invoiceStatusLabel`. The review found the same word printed six other
 * ways: the invoice page header showed the raw `partially_paid`, and the ledger, the invoice slip, the plan
 * details, the estimates list and the archived list each did their own `.replace('_', ' ')` under `capitalize`
 * ("Partially Paid" beside the helper's "Partially paid"). Each now calls `invoiceStatusLabel`.
 *
 * Most of these screens have no test that draws the status, so this reads their source (the real scanner,
 * comments out), in two parts, kept precise on purpose:
 *  - PINS: each screen that was swapped imports the helper, calls it as often as it prints a status, no longer
 *    turns a status into words by hand, and draws the word in no element with a `capitalize` class;
 *  - SCAN: no portal file prints an invoice's status raw in JSX (`{invoice.status}`), or turns it into words by
 *    hand (`invoice.status.replace(...)`, `String(inv.status).replace(...)`).
 * A visit's, a plan's, a bill's or a credit note's status is not an invoice's: the scan names invoices
 * (`invoice`, `inv`, `est`, `estimate`), so it does not read those.
 */
import { describe, expect, it } from 'vitest'
import { portalSourceFiles, readPortalSource, withoutComments } from './_source-scan'

const HELPER_IMPORT =
  /import\s*\{[^}]*\binvoiceStatusLabel\b[^}]*\}\s*from\s*['"]@\/shared\/utils\/invoice-status-label['"]/

/** The screens that print an invoice's status through the helper, and how many statuses each prints. */
const SWAPPED: Record<string, number> = {
  'features/clinic-ledger/pages/index.tsx': 1,
  'features/invoices/pages/invoice-composer.tsx': 1,
  'features/patients/components/patient-ledger-tab.tsx': 2,
  'features/payments/components/invoice-view-sheet.tsx': 1,
  'features/payment-plans/components/payment-plan-details-content.tsx': 1,
  'features/patient-cases/components/patient-estimates-tab.tsx': 1,
  'features/patients/components/archived-tab.tsx': 1,
  // The Credit notes & voids tab of the Refunds page: the last screen to be swapped (Task 8.22-G, P2-242).
  'features/payments/pages/refunds.tsx': 1,
}

/** An invoice's status written raw in JSX: `{invoice.status}`, `{inv.status}`, `{plan.invoice.status}`. */
const RAW_IN_JSX =
  /(?<!\$)\{\s*(?:[A-Za-z_$][\w$]*\??\.)*(?:invoice|inv|est|estimate)\??\.status\s*\}/

/** An invoice's status turned into words by hand: `inv.status.replace(...)`, `String(invoice.status).replace(...)`. */
const BY_HAND =
  /(?<![\w$])(?:String\(\s*)?(?:[A-Za-z_$][\w$]*\??\.)*(?:invoice|inv|est|estimate)\??\.status\s*\)?\s*\.replace\(/

/** Any status turned into words by hand: the pinned screens print no status that way at all. */
const ANY_STATUS_BY_HAND = /\bstatus\s*\)?\s*\.replace\(/

const codeOf = (file: string) => withoutComments(readPortalSource(file))

/** Where the helper is called, with the text of the opening tag it is drawn inside (up to the call). */
function helperPrints(code: string): string[] {
  const prints: string[] = []
  for (
    let at = code.indexOf('invoiceStatusLabel(');
    at !== -1;
    at = code.indexOf('invoiceStatusLabel(', at + 1)
  ) {
    const before = code.slice(0, at)
    let open = before.lastIndexOf('<')
    while (open !== -1 && !/[A-Za-z]/.test(before[open + 1] ?? ''))
      open = open === 0 ? -1 : before.lastIndexOf('<', open - 1)
    if (open === -1) continue
    const tag = before.slice(open)
    // A closing tag in between means that tag is already closed: the call is not drawn inside it.
    if (!tag.includes('</')) prints.push(tag)
  }
  return prints
}

describe('an invoice status is written by one helper', () => {
  it('the scan can see each way a status is printed (so it cannot go blind)', () => {
    const raw = [
      '{invoice.status}',
      '{ inv.status }',
      '{est.status}',
      '{plan.invoice.status}',
      '{row.original.invoice.status}',
      '{estimate?.status}',
    ]
    for (const text of raw) expect(RAW_IN_JSX.test(text), text).toBe(true)

    const notRaw = [
      '{plan.status}',
      '{bill.status}',
      '{cn.status}',
      '{invoiceStatusLabel(invoice.status)}',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a sample of source text that holds a placeholder
      'toast.error(`Failed (${invoice.status})`)',
      '{invoices.status}',
      '{myinv.status}',
    ]
    for (const text of notRaw) expect(RAW_IN_JSX.test(text), text).toBe(false)

    const byHand = [
      "{inv.status.replace('_', ' ')}",
      "{String(inv.status).replace('_', ' ')}",
      '({plan.invoice.status.replace(/_/g, " ")})',
      "{est.status.replace('_', ' ')}",
      "invoice?.status.replace('_', ' ')",
    ]
    for (const text of byHand) expect(BY_HAND.test(text), text).toBe(true)

    const notByHand = [
      "{plan.status.replace('_', ' ')}",
      "{appointment.status.replace('_', ' ')}",
      "{latest.status.replace('_', ' ')}",
      "{myinv.status.replace('_', ' ')}",
      '{invoiceStatusLabel(inv.status)}',
      "inv.number.replace('-', '')",
    ]
    for (const text of notByHand) expect(BY_HAND.test(text), text).toBe(false)
  })

  it('the scan sees a helper call drawn inside an element with a capitalize class', () => {
    const capitalised = helperPrints(
      '<Badge className="text-xs capitalize">{invoiceStatusLabel(inv.status)}</Badge>'
    )
    expect(capitalised).toHaveLength(1)
    expect(capitalised[0]).toMatch(/\bcapitalize\b/)

    // A sibling's class is not this element's: the call comes after `</Badge>`, so nothing is reported for it.
    expect(
      helperPrints('<div><Badge className="capitalize">x</Badge>{invoiceStatusLabel(s)}</div>')
    ).toEqual([])
  })

  it.each(
    Object.entries(SWAPPED)
  )('%s prints its invoice statuses through the helper', (file, prints) => {
    const code = codeOf(file)

    expect(code, `${file} does not import invoiceStatusLabel`).toMatch(HELPER_IMPORT)
    expect(
      code.split('invoiceStatusLabel(').length - 1,
      `${file} should print ${prints} status(es) through the helper`
    ).toBeGreaterThanOrEqual(prints)
  })

  it.each(Object.keys(SWAPPED))('%s turns no status into words by hand any more', (file) => {
    expect(codeOf(file)).not.toMatch(ANY_STATUS_BY_HAND)
  })

  it.each(
    Object.keys(SWAPPED)
  )('%s draws the status word in no element with a capitalize class', (file) => {
    const code = codeOf(file)
    const tags = helperPrints(code)

    // Every call is drawn directly inside an element the scan can read, or this check would pass for nothing.
    expect(tags, `${file}: a helper call is not directly inside an element`).toHaveLength(
      code.split('invoiceStatusLabel(').length - 1
    )
    // The helper writes "Partially paid"; a `capitalize` class on the element would draw "Partially Paid".
    for (const tag of tags)
      expect(tag, `${file}: the status word is drawn inside\n${tag}`).not.toMatch(/\bcapitalize\b/)
  })

  it('no portal file prints an invoice status raw in JSX', () => {
    const offenders = portalSourceFiles().filter((file) => RAW_IN_JSX.test(codeOf(file)))
    expect(offenders, 'print it through invoiceStatusLabel instead').toEqual([])
  })

  it('no portal file turns an invoice status into words by hand', () => {
    const offenders = portalSourceFiles().filter((file) => BY_HAND.test(codeOf(file)))
    expect(offenders, 'print it through invoiceStatusLabel instead').toEqual([])
  })
})
