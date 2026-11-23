/**
 * Task 8.18 (P2-81a) — credit that came from an insurance claim the insurer has not paid yet is not
 * refundable cash.
 *
 * A reconciliation entry credits the patient's wallet by what the clinic CHARGED the insurer before the
 * insurer has paid anything. A receptionist who may raise claims could therefore mint credit that a refund
 * pays out in cash. The owner's rule (2026-11-14): refundable = wallet less the claim credit not yet backed
 * by the insurer's payment, never below zero. `lib/refundable-credit.ts` is the one place that does the
 * sum; these tests pin its pure parts and the sentence a refused refund answers. The reading of the claim
 * rows and the refund itself are in `integration/refund-claim-credit.test.ts`.
 *
 * Money is in PESEWAS: 5000 = GHS 50.00.
 */
import { describe, expect, it } from 'vitest'
import { claimCreditNotRefundable, heldBackOf, refundableOf } from '../../src/lib/refundable-credit'

describe('refundableOf', () => {
  it('is the wallet less the claim credit that is not backed yet', () => {
    expect(refundableOf(8000, 3000)).toBe(5000)
  })

  it('is the whole wallet when no claim credit is held back', () => {
    expect(refundableOf(8000, 0)).toBe(8000)
  })

  it('never goes below zero', () => {
    // A claim whose credit was spent on an invoice leaves the wallet smaller than the claim.
    expect(refundableOf(3000, 5000)).toBe(0)
    expect(refundableOf(3000, 3000)).toBe(0)
    expect(refundableOf(0, 3000)).toBe(0)
  })
})

describe('heldBackOf', () => {
  it('is the part of the wallet that cannot be refunded yet', () => {
    expect(heldBackOf(8000, 3000)).toBe(3000)
    expect(heldBackOf(8000, 0)).toBe(0)
  })

  it('is never more than the wallet holds', () => {
    expect(heldBackOf(3000, 5000)).toBe(3000)
    expect(heldBackOf(0, 5000)).toBe(0)
  })

  it('and the refundable part add up to the wallet', () => {
    for (const [wallet, claim] of [
      [8000, 3000],
      [3000, 5000],
      [5000, 0],
      [0, 0],
      [100, 100],
    ]) {
      expect(heldBackOf(wallet, claim) + refundableOf(wallet, claim)).toBe(wallet)
    }
  })
})

describe('claimCreditNotRefundable', () => {
  it('names what is held back and what can be refunded now, in cedis', () => {
    expect(claimCreditNotRefundable(8000, 3000)).toBe(
      "GHS 30.00 of this patient's credit is held back while an insurance claim of theirs is unpaid, so only GHS 50.00 can be refunded now. The rest can be refunded once the insurer's payment is recorded."
    )
  })

  it('groups thousands and keeps two decimals', () => {
    expect(claimCreditNotRefundable(1_250_050, 300_000)).toBe(
      "GHS 3,000.00 of this patient's credit is held back while an insurance claim of theirs is unpaid, so only GHS 9,500.50 can be refunded now. The rest can be refunded once the insurer's payment is recorded."
    )
  })

  it('does not say the held-back money came from the claim: it can be the patient’s own deposit', () => {
    // In the accepted "spent claim credit" case the claim's credit has gone on an invoice and the patient's
    // own deposit is what is held back, so the sentence says why it is held, not whose money it is.
    expect(claimCreditNotRefundable(5000, 3000)).not.toMatch(/comes from/)
    expect(claimCreditNotRefundable(5000, 3000)).toMatch(
      /held back while an insurance claim of theirs is unpaid/
    )
  })

  it('says GHS 0.00 when none of the credit can be refunded yet', () => {
    expect(claimCreditNotRefundable(3000, 3000)).toMatch(/so only GHS 0\.00 can be refunded now/)
  })
})
