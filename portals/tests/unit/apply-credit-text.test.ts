/**
 * Task 8.2, fix round 1 — what the invoice composer's "Apply credit" button says.
 * See project-docs/production-walkthrough/register.md (P2-41).
 *
 * Task 8.2 made `GET /api/payments/patient/:id/credit` answer the wallet, so the composer's button
 * (it shows while that figure is above 0) became visible for the first time. Two things on it were wrong:
 *
 *  - the success toast printed the server's `totalApplied`, which is PESEWAS, as it came: GH₵50.00 read
 *    "Applied 5000 across 1 payment(s)";
 *  - the label showed the whole wallet even when the invoice owed less, so it promised more than a click
 *    could apply.
 *
 * Both sentences are made by two pure functions so they can be pinned without mounting the page.
 */
import { describe, expect, it } from 'vitest'
import { applicableCredit, appliedCreditMessage } from '@/features/invoices/lib/apply-credit-text'
import { formatCurrency } from '@/shared/utils/currency'

describe('appliedCreditMessage', () => {
  it('prints the amount through formatCurrency: 5000 pesewas is GH₵50.00, never 5000', () => {
    const text = appliedCreditMessage(5000, 1)

    expect(text).toBe(`Applied ${formatCurrency(5000)} from 1 payment`)
    expect(text).toContain('GH₵50.00')
    expect(text).not.toMatch(/\b5000\b/)
  })

  it('says "payment" for one and "payments" for more, with no "payment(s)"', () => {
    expect(appliedCreditMessage(12550, 2)).toBe('Applied GH₵125.50 from 2 payments')
    expect(appliedCreditMessage(100, 1)).toBe('Applied GH₵1.00 from 1 payment')
    expect(appliedCreditMessage(12550, 2)).not.toContain('(s)')
    expect(appliedCreditMessage(100, 1)).not.toContain('(s)')
  })
})

describe('applicableCredit', () => {
  it('is what the invoice owes when the wallet holds more', () => {
    expect(applicableCredit(3000, 10000)).toBe(3000)
  })

  it('is the wallet when the invoice owes more', () => {
    expect(applicableCredit(10000, 3000)).toBe(3000)
  })

  it('is never negative', () => {
    expect(applicableCredit(-500, 3000)).toBe(0)
    expect(applicableCredit(3000, -500)).toBe(0)
    expect(applicableCredit(0, 3000)).toBe(0)
  })

  it('falls back to the wallet when the invoice balance cannot be read, never to zero', () => {
    expect(applicableCredit(Number.NaN, 3000)).toBe(3000)
  })
})
