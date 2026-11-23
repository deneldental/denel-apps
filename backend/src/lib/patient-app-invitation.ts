/**
 * The text that tells a patient their patient-app access is on (`POST /api/patients/:id/enable-pwa`).
 *
 * Written in GSM-7 characters only — a hyphen, not a dash; one paragraph, not a blank line — because
 * one character outside the GSM alphabet turns the whole message into the 70-characters-a-message
 * kind: the old text (an em dash and `\n\n`) was three messages for one sentence (batch B2, 3-22). It
 * is at most two for an ordinary name. The link is the patient app's own sign-in, built by the
 * caller (`patientAppUrl()` in lib/public-urls.ts), never here.
 */
export function patientAppInvitationText(v: {
  patientName: string
  clinicName: string
  url: string
}): string {
  return `Hello ${v.patientName}, your ${v.clinicName} patient app access is now active. Open ${v.url} and sign in with this phone number - we'll text you a one-time code.`
}
