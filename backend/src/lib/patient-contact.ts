/**
 * Who a text to a patient is sent to.
 *
 * A child is reached through the guardian: the Edit sheet clears a child's own phone (see
 * routes/patients.ts), so a sender that read only `patients.phone` never reached the parent. Every
 * text to a patient picks the number here (batch B1, 3-5).
 */

export interface PatientContact {
  phone?: string | null
  isChild?: boolean | null
  guardianPhone?: string | null
}

/**
 * The number to text for this patient: the guardian's for a child who has one, else the patient's
 * own; `null` when there is nobody to text. Spaces around a number are dropped.
 */
export function contactPhoneOf(patient: PatientContact): string | null {
  const guardian = patient.guardianPhone?.trim()
  if (patient.isChild && guardian) return guardian
  return patient.phone?.trim() || null
}
