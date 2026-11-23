import { firstNameOf, textAudience } from '@denel/utils'

/**
 * Who "Send reminder" texts (Task 8.9, P2-69) — the server's rule, for the dialog.
 *
 * `POST /api/appointment-workflow/:id/send-confirmation` texts `contactPhoneOf(patient)`
 * (backend lib/patient-contact.ts): a child's GUARDIAN when the guardian has a number, else the patient's
 * own, each with the spaces round it taken off. The dialog read the patient's own phone alone, so for a
 * child — whose own phone the Edit sheet clears — it named the child, warned "No phone number on file" and
 * switched Send off, though the guardian's number was there and the server would have texted it.
 *
 * The names are `textAudience` (@denel/utils), the rule every patient text uses for who it is addressed
 * to, so the dialog and the text cannot disagree about who reads it. `aboutName` is the child's first name
 * when the reader is a guardian (the text says "appointment for Kojo"), else null.
 */
export interface ReminderRecipientInput {
  name?: string | null
  phone?: string | null
  isChild?: boolean | null
  guardianName?: string | null
  guardianPhone?: string | null
}

export interface ReminderRecipient {
  name: string
  phone: string | null
  aboutName: string | null
}

export function reminderRecipient(
  patient: ReminderRecipientInput | null | undefined
): ReminderRecipient {
  const guardianPhone = patient?.guardianPhone?.trim()
  if (patient?.isChild && guardianPhone) {
    const { recipientName, forPatient } = textAudience(patient)
    return {
      name: recipientName,
      phone: guardianPhone,
      aboutName: forPatient ? firstNameOf(patient.name) : null,
    }
  }
  return {
    name: patient?.name ?? 'Unknown patient',
    phone: patient?.phone?.trim() || null,
    aboutName: null,
  }
}
