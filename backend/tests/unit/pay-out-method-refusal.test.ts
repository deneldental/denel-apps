/**
 * Task 8.7 — an expense is never paid from a patient's credit or by an insurer.
 *
 * `POST /api/labs/cases/:id/clear-expense` inserts straight into `expenses` with any payment method the
 * caller names, and `normalizeMethod` (lib/expense-service.ts) sends every method it does not know to
 * Cash. So an expense "paid" by `wallet` (the patient's credit) or `insurance` was posted as cash that
 * left the till, and nothing was taken from the wallet or the insurer. `payOutMethodRefusal` is the
 * sentence that refuses them. Task 8.11 uses the same function for the expense routes and the CSV
 * import, and adds the one rule beside it: a lab bill is paid from the daily report, so an expense in
 * the `lab_work` category is refused (`labBillRefusal`). DB-free.
 */
import { describe, expect, it } from 'vitest'
import {
  isLabWorkCategory,
  LAB_BILL_USE_DAILY_REPORT,
  labBillRefusal,
  PAY_OUT_METHOD_SENTENCE,
  payOutMethodRefusal,
  payOutMethodSlug,
} from '../../src/lib/expense-service'

describe('payOutMethodRefusal', () => {
  it('says what an expense can be paid by, in a sentence a person can read', () => {
    expect(PAY_OUT_METHOD_SENTENCE).toBe(
      'An expense is paid by cash, bank transfer, card or mobile money.'
    )
  })

  it.each([
    'wallet',
    'Wallet',
    '  WALLET  ',
    'wallet_credit',
    'Wallet Credit',
    'wallet credit',
    'wallet-credit',
    'insurance',
    'Insurance',
    ' INSURANCE ',
  ])('refuses %j, however it is written', (method) => {
    expect(payOutMethodRefusal(method)).toBe(PAY_OUT_METHOD_SENTENCE)
  })

  it.each([
    'cash',
    'Cash',
    'card',
    'momo',
    'mobile_money',
    'Mobile Money',
    'bank_transfer',
    'Bank Transfer',
    'transfer',
    'cheque',
    // A method an administrator added in Settings is paid out through its own account.
    'hubtel_pos',
  ])('lets %j through', (method) => {
    expect(payOutMethodRefusal(method)).toBeNull()
  })

  it('leaves a missing method to the caller (an expense with none posts to Cash, as it always did)', () => {
    expect(payOutMethodRefusal('')).toBeNull()
    expect(payOutMethodRefusal('   ')).toBeNull()
    expect(payOutMethodRefusal(null)).toBeNull()
    expect(payOutMethodRefusal(undefined)).toBeNull()
  })

  it('does not refuse a name that only contains one of the words', () => {
    // "insurance" and "wallet" are refused as whole methods; a method that merely mentions one is a
    // different slug and is judged as itself.
    expect(payOutMethodRefusal('petty_wallet_cash')).toBeNull()
    expect(payOutMethodRefusal('insurance_refund_account')).toBeNull()
  })

  it('reads a method as one slug: capitals, spaces and hyphens do not tell two spellings apart', () => {
    expect(payOutMethodSlug('  Wallet Credit ')).toBe('wallet_credit')
    expect(payOutMethodSlug('wallet-credit')).toBe('wallet_credit')
    expect(payOutMethodSlug('INSURANCE')).toBe('insurance')
    expect(payOutMethodSlug(null)).toBe('')
    expect(payOutMethodSlug(undefined)).toBe('')
  })
})

describe('labBillRefusal', () => {
  it('points a person at the daily report', () => {
    expect(LAB_BILL_USE_DAILY_REPORT).toBe(
      'A lab bill is paid from "Lab bills to pay" on the daily report, so its cost is booked once and the case is cleared. Choose another category, or open the daily report.'
    )
  })

  it.each([
    'lab_work',
    'Lab_Work',
    'LAB_WORK',
    ' lab_work ',
    'Lab_Work ',
  ])('refuses the lab_work category written as %j', (category) => {
    expect(isLabWorkCategory(category)).toBe(true)
    expect(labBillRefusal(category)).toBe(LAB_BILL_USE_DAILY_REPORT)
  })

  it.each([
    'lab-inventory',
    'lab_inventory',
    'Lab Work',
    'lab_work_extra',
    'supplies',
    '',
    '   ',
  ])('lets %j through: only the one whole name is the lab bill', (category) => {
    expect(isLabWorkCategory(category)).toBe(false)
    expect(labBillRefusal(category)).toBeNull()
  })

  it('leaves a missing category to the caller', () => {
    expect(labBillRefusal(null)).toBeNull()
    expect(labBillRefusal(undefined)).toBeNull()
  })
})
