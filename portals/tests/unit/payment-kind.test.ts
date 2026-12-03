/**
 * Task 8.22-D, D-1 (P2-212) and its fix round (I-1) — which payments rows are refunds, and which just left the till.
 *
 * `GET /api/payments` lists every `payments` row, and three kinds of row are OUTGOING: a refund paid back to a
 * patient (`postRefund`, party `patient`), a supplier bill that was paid (`payBill`, party `supplier`) and a
 * specialist's payout (`commission-service`, party `specialist`). Only the first is a refund: the backend says
 * so itself (`refundedOn` in `received-payments.ts` asks `partyType = 'patient'` and "a supplier or specialist
 * payment is not a refund"). All three have money going out, so all three are `isOutgoingPayment`.
 *
 * `partyType` is `notNull` with the default `patient`, so a row with no party (an older answer, a test) is read
 * as a patient's, as the column's default would.
 */
import { describe, expect, it } from 'vitest'
import { isOutgoingPayment, isRefundPayment } from '@/features/payments/payment-kind'

describe('isOutgoingPayment (money left the till)', () => {
  it('is true for an outgoing payment, whose amount is positive, whoever it was paid to', () => {
    expect(isOutgoingPayment({ direction: 'outgoing', amount: 1000, partyType: 'patient' })).toBe(
      true
    )
    expect(isOutgoingPayment({ direction: 'outgoing', amount: 1000, partyType: 'supplier' })).toBe(
      true
    )
    expect(
      isOutgoingPayment({ direction: 'outgoing', amount: 1000, partyType: 'specialist' })
    ).toBe(true)
    expect(isOutgoingPayment({ direction: 'outgoing', amount: 1000 })).toBe(true)
  })

  it('is true for a negative amount, whatever the direction (an older row)', () => {
    expect(isOutgoingPayment({ direction: 'incoming', amount: -1000 })).toBe(true)
    expect(isOutgoingPayment({ amount: -1 })).toBe(true)
  })

  it('is false for an incoming payment and for a row with no direction and a positive amount', () => {
    expect(isOutgoingPayment({ direction: 'incoming', amount: 1000 })).toBe(false)
    expect(isOutgoingPayment({ amount: 1000 })).toBe(false)
    expect(isOutgoingPayment({ direction: null, amount: 1000 })).toBe(false)
  })

  it('is false for a payment of nothing', () => {
    expect(isOutgoingPayment({ direction: 'incoming', amount: 0 })).toBe(false)
  })
})

describe('isRefundPayment (money paid back to a patient)', () => {
  it('is true for an outgoing payment to a patient', () => {
    expect(isRefundPayment({ direction: 'outgoing', amount: 1000, partyType: 'patient' })).toBe(
      true
    )
  })

  it('is true for an outgoing payment on an older row that carries no party, as the column defaults to a patient', () => {
    expect(isRefundPayment({ direction: 'outgoing', amount: 1000 })).toBe(true)
    expect(isRefundPayment({ direction: 'outgoing', amount: 1000, partyType: null })).toBe(true)
  })

  it('is false for an outgoing payment to a supplier: a paid bill is not a refund', () => {
    expect(isRefundPayment({ direction: 'outgoing', amount: 1000, partyType: 'supplier' })).toBe(
      false
    )
  })

  it('is false for an outgoing payment to a specialist: a payout is not a refund', () => {
    expect(isRefundPayment({ direction: 'outgoing', amount: 1000, partyType: 'specialist' })).toBe(
      false
    )
  })

  it('is false for an outgoing payment to a party it does not know', () => {
    expect(isRefundPayment({ direction: 'outgoing', amount: 1000, partyType: 'insurance' })).toBe(
      false
    )
  })

  it('is false for an incoming payment, whoever the party is', () => {
    expect(isRefundPayment({ direction: 'incoming', amount: 1000, partyType: 'patient' })).toBe(
      false
    )
    expect(isRefundPayment({ direction: 'incoming', amount: 1000 })).toBe(false)
  })

  it('is true for a negative amount of a patient, as the patient’s ledger reads it, and false for a supplier’s', () => {
    expect(isRefundPayment({ direction: 'incoming', amount: -1000 })).toBe(true)
    expect(isRefundPayment({ amount: -1 })).toBe(true)
    expect(isRefundPayment({ direction: 'incoming', amount: -1000, partyType: 'supplier' })).toBe(
      false
    )
  })

  it('is false for a row with no direction and a positive amount, and for a payment of nothing', () => {
    expect(isRefundPayment({ amount: 1000 })).toBe(false)
    expect(isRefundPayment({ direction: null, amount: 1000 })).toBe(false)
    expect(isRefundPayment({ direction: 'incoming', amount: 0 })).toBe(false)
  })
})
