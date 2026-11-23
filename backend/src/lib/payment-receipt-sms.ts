/**
 * The "thank you for your payment" text sent to a patient after a payment is
 * recorded. Shared by `POST /api/payments` and the check-in payment, so both word
 * it and fail the same way.
 *
 * It NEVER throws. The payment is already committed by the time this runs; a
 * failed text must not be reported as a failed payment, because the cashier who
 * is told "failed" charges the patient again (F31). Callers get `{ error }`
 * back and surface it next to a success, as the portal's "Payment recorded, but
 * SMS failed" message expects.
 */
import { formatAmount, SMS_TEMPLATE_REGISTRY, textAudience } from '@denel/utils'
import type { DB } from '../db'
import { logError } from './logger'
import { contactPhoneOf } from './patient-contact'
import { sendSMS } from './sms'
import { renderSms, resolveSmsTemplate } from './sms-templates'

export interface PaymentReceiptSmsInput {
  patient: {
    id: string
    name: string
    phone: string | null
    isChild: boolean | null
    /** Who a child's text is addressed to (Task 8.9); a caller with the whole patient row has it. */
    guardianName?: string | null
    guardianPhone: string | null
  }
  /** Integer cents, as stored. */
  amount: number | string
  /**
   * Outstanding balance after this payment, in cents, when it is known. `null` is "could not be
   * read", which is not zero: the "with balance" text is only sent for a balance that is known.
   */
  balance: number | null
  /** The payment description; the text before " - " names the treatments. */
  description?: string | null
  /** A plan payment uses the "with balance" wording — when its balance is known. */
  paymentPlanId?: string | null
  userId: string
}

export interface PaymentReceiptSmsResult {
  sent: boolean
  /** Why it was not sent or failed; absent on success and when there was nobody to text. */
  error?: string
}

export async function sendPaymentReceiptSms(
  db: DB,
  input: PaymentReceiptSmsInput
): Promise<PaymentReceiptSmsResult> {
  const { patient } = input
  // A child is reached through the guardian.
  const contactPhone = contactPhoneOf(patient)
  if (!contactPhone) return { sent: false }

  try {
    // Both are integer CENTS; the SMS shows cedis, written the way every money text does
    // (`formatAmount`: 1,250.00 — the templates carry the "GHS ").
    const amountGHS = formatAmount(input.amount)
    const treatmentTypes = (input.description || '').split(' - ')[0] || 'Service Payment'
    // The placeholders SMS_TEMPLATE_REGISTRY lists for each of the two texts. The text goes to a
    // child's guardian, so it is addressed to the guardian and says whom the payment is for (Task 8.9).
    const paid = {
      patientName: patient.name,
      ...textAudience(patient),
      amount: amountGHS,
      treatmentTypes,
    }

    let message: string
    // A balance nobody could read is not "GHS 0.00": the plain confirmation says nothing about it.
    if (input.paymentPlanId && input.balance !== null) {
      const template = await resolveSmsTemplate(
        db,
        'payment:with_balance',
        process.env.PAYMENT_PLAN_SMS || SMS_TEMPLATE_REGISTRY['payment:with_balance'].defaultText
      )
      message = renderSms(template, { ...paid, balance: formatAmount(input.balance) })
    } else {
      const template = await resolveSmsTemplate(
        db,
        'payment:confirmation',
        process.env.PAYMENT_SMS || SMS_TEMPLATE_REGISTRY['payment:confirmation'].defaultText
      )
      message = renderSms(template, paid)
    }

    const result = await sendSMS(
      [{ phone: contactPhone, message, patientId: patient.id }],
      undefined,
      'bulk',
      input.userId
    )
    return result.success
      ? { sent: true }
      : { sent: false, error: result.error ?? 'SMS provider rejected the message' }
  } catch (err) {
    logError(err, { context: 'payment receipt SMS (non-fatal)', patientId: patient.id })
    return { sent: false, error: err instanceof Error ? err.message : 'SMS failed' }
  }
}
