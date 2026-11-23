import { inputToCents } from '@/shared/utils/currency'

/**
 * What the Ledger Adjustments expense form's "Amount (GHS)" box holds, as whole PESEWAS for the API
 * (`expenses.amount` is integer pesewas), or null when it is not a number of at least GHS 0.01.
 *
 * The form used to post what was typed: 500.00 was recorded as GHS 5.00, and 12.34 reached an integer
 * column as a fraction and came back as an error (final review R1 F4). It is converted once, here, with
 * the shared cents helper on the parsed number (`parseFloat` reads a number box's exponent form, which
 * the helper's string reader would not).
 */
export function expenseAmountInPesewas(typed: string): number | null {
  const parsed = Number.parseFloat(typed)
  if (Number.isNaN(parsed) || parsed < 0.01) return null
  return inputToCents(parsed)
}
