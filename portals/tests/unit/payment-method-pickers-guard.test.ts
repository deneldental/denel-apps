/**
 * Task 8.11 (P2-42) — every screen that draws the shared payment-method dropdown says which way the
 * money goes.
 *
 * The lookup holds Wallet credit and Insurance beside the methods money moves by. Where money LEAVES the
 * clinic (an expense, a bill, a refund, a specialist's payout, a lab bill paid out of the till) only cash,
 * card, mobile money and bank transfer can pay out, and `purpose="cash_methods"` is what keeps the other
 * two out. An expense "paid" by Wallet credit posted as cash that never left the till. Where money ARRIVES
 * (Receive Payment, Confirm estimate, a deposit, the daily report's till balances) the picker must NOT say
 * so: Receive Payment and Confirm estimate pay an invoice from the patient's credit, and the till's rows
 * count money RECEIVED, which includes an `insurance`-method payment once the clinic switches Insurance on.
 *
 * Most of these screens have no test of their own that draws the dropdown, so this reads their source
 * (the real scanner, comments out) and fails when a pay-out screen loses the word or a new screen draws
 * the dropdown without being classified here: a new picker is a decision about which way money goes.
 */
import { describe, expect, it } from 'vitest'
import { portalSourceFiles, readPortalSource, withoutComments } from './_source-scan'

/** Screens where money leaves: every dropdown on them asks for `purpose="cash_methods"`. */
const PAY_OUT_SCREENS: Record<string, string> = {
  'features/expenses/components/add-expense-sheet.tsx': 'an expense is paid out',
  'features/expenses/components/edit-expense-sheet.tsx': 'an expense is paid out',
  'features/bills/pages/bill-detail.tsx': 'a supplier bill is paid out',
  'features/payments/components/refund-dialog.tsx': 'a refund goes back to the patient',
  'features/specialists/pages/detail.tsx': "a specialist's commission is paid out",
}

/** Screens where money arrives: no dropdown on them narrows itself to cash methods. */
const ARRIVES_SCREENS: Record<string, string> = {
  'features/payments/components/receive-payment-dialog.tsx': 'Wallet credit pays an invoice',
  'features/activity/components/confirm-estimate-sheet.tsx': 'Wallet credit pays the estimate',
  'features/payments/components/wallet-topup-dialog.tsx':
    'a deposit (it leaves out `wallet` itself)',
}

/**
 * Screens that draw both kinds. Each picker is found by a snippet of its own props:
 *  - Ledger Adjustments: the backdated expense leaves, the two missed payments arrive;
 *  - the daily report: the lab bill (Record) is paid OUT, but the till's balance rows count money RECEIVED
 *    (Task 8.5's definition counts an `insurance`-method payment and never a `wallet` one, and the counted
 *    balances must add up to it), so they follow the Insurance switch and leave `wallet` out.
 */
const DAILY_REPORT = 'features/reports/components/daily-report-form.tsx'
const TILL_ROWS = 'value={row.method}'
const MIXED_SCREENS: Record<string, { leaves: string[]; arrives: string[] }> = {
  'features/ledger-adjustments/pages/index.tsx': {
    leaves: ['id="exp-method"'],
    arrives: ['id="ot-method"', 'id="pi-method"'],
  },
  [DAILY_REPORT]: { leaves: ['value={method}'], arrives: [TILL_ROWS] },
}

/** Every `<PaymentMethodSelect … />` element in a source, as written (comments gone), props and all. */
function pickersIn(relativePath: string): string[] {
  const code = withoutComments(readPortalSource(relativePath))
  const found: string[] = []
  for (
    let at = code.indexOf('<PaymentMethodSelect');
    at !== -1;
    at = code.indexOf('<PaymentMethodSelect', at + 1)
  ) {
    // The element ends at the first `/>` outside a `{…}` (a prop may hold an arrow function).
    let depth = 0
    let end = at
    for (; end < code.length; end++) {
      const ch = code[end]
      if (ch === '{') depth++
      else if (ch === '}') depth--
      else if (depth === 0 && ch === '/' && code[end + 1] === '>') {
        end += 2
        break
      }
    }
    found.push(code.slice(at, end))
  }
  return found
}

const asksForCashMethods = (element: string) =>
  /\bpurpose=(\{)?["']cash_methods["'](\})?/.test(element)

describe('the payment-method dropdown says which way the money goes', () => {
  it('every dropdown on a screen where money leaves asks for cash_methods', () => {
    for (const [file, why] of Object.entries(PAY_OUT_SCREENS)) {
      const pickers = pickersIn(file)
      expect(
        pickers.length,
        `${file} (${why}) draws no dropdown any more: update this list`
      ).toBeGreaterThan(0)
      for (const picker of pickers) {
        expect(asksForCashMethods(picker), `${file}: ${why}\n${picker}`).toBe(true)
      }
    }
  })

  it('no dropdown on a screen where money arrives narrows itself to cash methods', () => {
    for (const [file, why] of Object.entries(ARRIVES_SCREENS)) {
      const pickers = pickersIn(file)
      expect(
        pickers.length,
        `${file} (${why}) draws no dropdown any more: update this list`
      ).toBeGreaterThan(0)
      for (const picker of pickers) {
        expect(asksForCashMethods(picker), `${file}: ${why}\n${picker}`).toBe(false)
      }
    }
  })

  it('a screen that draws both kinds narrows only the picker where money leaves', () => {
    for (const [file, { leaves, arrives }] of Object.entries(MIXED_SCREENS)) {
      const pickers = pickersIn(file)
      const found = (snippet: string) => pickers.filter((p) => p.includes(snippet))

      for (const snippet of leaves) {
        expect(found(snippet), `${file}: ${snippet}`).toHaveLength(1)
        expect(asksForCashMethods(found(snippet)[0]), `${file}: ${snippet} is a payment out`).toBe(
          true
        )
      }
      for (const snippet of arrives) {
        expect(found(snippet), `${file}: ${snippet}`).toHaveLength(1)
        expect(asksForCashMethods(found(snippet)[0]), `${file}: ${snippet} is a payment in`).toBe(
          false
        )
      }
      expect(pickers, `${file} draws a picker this list does not classify`).toHaveLength(
        leaves.length + arrives.length
      )
    }
  })

  it("the daily report's till rows count money received: they leave Wallet out and follow the Insurance switch", () => {
    const till = pickersIn(DAILY_REPORT).filter((p) => p.includes(TILL_ROWS))

    expect(till).toHaveLength(1)
    // `receivedOn` (the day's total the balances must add up to) never counts a wallet payment...
    expect(till[0]).toMatch(/\bexcludeMethods=\{\['wallet'\]\}/)
    // ...and does count an insurance one, so the row is not narrowed to cash methods.
    expect(asksForCashMethods(till[0])).toBe(false)
  })

  it('no other screen draws the dropdown: a new one is classified in this file first', () => {
    const drawing = portalSourceFiles()
      .filter((file) => pickersIn(file).length > 0)
      .sort()
    const classified = [
      ...Object.keys(PAY_OUT_SCREENS),
      ...Object.keys(ARRIVES_SCREENS),
      ...Object.keys(MIXED_SCREENS),
    ].sort()

    expect(drawing).toEqual(classified)
  })
})
