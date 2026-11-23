/**
 * The payment reminder a patient is texted about an overdue balance (batch B2, 3-10).
 *
 * The backend sends it (`POST /api/reminders/payment`) and the dashboard shows it in the "Send
 * payment reminder?" question, so one function writes both: what staff are shown is what goes out.
 * The amount is written like every money text, `GHS ` + the grouped figure (`formatAmount`); the
 * cedi sign (`formatCurrency`) is not in the GSM alphabet and turned this one-message text into
 * three. The clinic's name is the one every patient text says (Clinic Info's Short name).
 *
 * Who it is addressed to follows the number it goes to (Task 8.9, `textAudience`): a child's reminder
 * goes to the guardian, so it greets the guardian and ends "... of GHS 450.00 for Kojo." The function
 * works that out itself from the patient's fields, so the server's text and the dashboard's preview of
 * it cannot disagree about who the reader is.
 */
import { formatAmount } from './currency'
import { textAudience } from './text-audience'

export function paymentReminderText(v: {
  patientName: string
  /** The patient's fields that decide who reads the text (a child is texted at the guardian's number). */
  isChild?: boolean | null
  guardianName?: string | null
  guardianPhone?: string | null
  /** Integer cents. */
  amountInCents: number
  clinicName: string
}): string {
  const { recipientName, forPatient } = textAudience({
    name: v.patientName,
    isChild: v.isChild,
    guardianName: v.guardianName,
    guardianPhone: v.guardianPhone,
  })
  return `Dear ${recipientName}, this is a gentle reminder about your outstanding payment of GHS ${formatAmount(v.amountInCents)}${forPatient}. Please contact ${v.clinicName} to arrange payment. Thank you!`
}
