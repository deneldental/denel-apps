/**
 * What kind of money movement a payments row is (Task 8.22-D, P2-212 and its fix round).
 *
 * `GET /api/payments` lists every row of `payments`, and three kinds of row are OUTGOING: a refund paid back
 * to a patient (`postRefund`, party `patient`), a supplier bill that was paid (`payBill`, party `supplier`) and
 * a specialist's payout (`commission-service`, party `specialist`). Money left the till in all three, so each
 * reads with a minus sign (`isOutgoingPayment`); only the first is a REFUND (`isRefundPayment`), which is how
 * the backend reads it too (`refundedOn` in `received-payments.ts` asks `partyType = 'patient'`: "a supplier or
 * specialist payment is not a refund").
 */
type PaymentKindShape = {
  direction?: string | null
  amount: number
  /** `patient | supplier | specialist`; `notNull` in the table, with the default `patient`. */
  partyType?: string | null
}

/**
 * Did this row's money leave the till? An outgoing payment (its amount is positive: the sign of the amount
 * says nothing, the direction does), or a negative amount, which the patient's ledger reads as money out too
 * (`isRefund` in `GET /api/patients/:id/ledger`).
 */
export function isOutgoingPayment(payment: PaymentKindShape): boolean {
  return payment.direction === 'outgoing' || payment.amount < 0
}

/**
 * Is this row money paid BACK TO A PATIENT, a refund? An outgoing row whose party is a patient. A row with no
 * party is a patient's (the column's default), so an older answer still reads as it did; a supplier, a
 * specialist or any party this does not know is not a refund.
 */
export function isRefundPayment(payment: PaymentKindShape): boolean {
  return (
    isOutgoingPayment(payment) && (payment.partyType == null || payment.partyType === 'patient')
  )
}
