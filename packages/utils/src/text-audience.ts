/**
 * Who a patient text is for — Task 8.9 (P2-25, P2-37, P2-38).
 *
 * A child has no phone of their own that the clinic texts: the number is the guardian's (the Edit
 * sheet clears a child's own phone, and `contactPhoneOf` in the backend picks the guardian's). So the
 * person who READS a child's text is the guardian, yet every text greeted the child by name — "Dear
 * Kojo Mensah, your appointment has been scheduled" — as if the child were holding the phone. This is
 * the one rule for who a patient text is addressed to and whom it is about:
 *
 *  - `recipientName`      the person who owns the number the text goes to: the patient, or, for a
 *                         child whose guardian has a number, the guardian ("Parent/Guardian" when no
 *                         name is stored);
 *  - `recipientFirstName` that person's first name, for the greetings that use one (`firstNameOf`);
 *  - `forPatient`         " for Kojo" when the reader is a guardian, so a sentence can say whom it is
 *                         about; empty for everyone else, and for a child with no name.
 *
 * The reader is whoever owns the number, the same rule as `contactPhoneOf` (backend lib/patient-contact.ts):
 * a child WITH A GUARDIAN NUMBER. A child with only a phone of their own is texted there, so they are
 * the reader and the text reads as it does for an adult. An adult's values are exactly what the
 * texts said before (`patientName` as stored, `firstNameOf` for the first name, nothing for `forPatient`),
 * so an adult's text does not change by a character.
 *
 * Every sender of a text that names the patient spreads `...textAudience(patient)` into its details.
 * A sender that forgets leaves `{recipientName}` in the text, which `sendSMS` holds as a failed row
 * rather than send the braces: the senders' tests use a child so that the omission cannot go unseen.
 */
import { firstNameOf } from './first-name'

/** The fields of a patient that decide who a text is for; every one may be missing. */
export interface TextAudienceInput {
  name?: string | null
  isChild?: boolean | null
  guardianName?: string | null
  guardianPhone?: string | null
}

/** The three details a text can use to say who it is for. */
export interface TextAudience {
  recipientName: string
  recipientFirstName: string
  forPatient: string
}

/** What a text calls a child's guardian when no name is stored for them. */
export const GUARDIAN_FALLBACK_NAME = 'Parent/Guardian'

/** What a text calls a patient who has no name. */
const PATIENT_FALLBACK_NAME = 'Patient'

export function textAudience(p: TextAudienceInput): TextAudience {
  const reachedThroughGuardian = !!p.isChild && !!p.guardianPhone?.trim()
  if (!reachedThroughGuardian) {
    return {
      recipientName: p.name || PATIENT_FALLBACK_NAME,
      recipientFirstName: firstNameOf(p.name),
      forPatient: '',
    }
  }
  const recipientName = p.guardianName?.trim() || GUARDIAN_FALLBACK_NAME
  return {
    recipientName,
    recipientFirstName: firstNameOf(recipientName),
    forPatient: p.name?.trim() ? ` for ${firstNameOf(p.name)}` : '',
  }
}
