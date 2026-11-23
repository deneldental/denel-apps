/**
 * The text that tells a patient their patient-app access is on (batch B2, 3-22).
 *
 * It used an em dash and a blank line, so a single character outside the GSM alphabet made it a
 * 70-characters-a-message text: three messages to say one thing, on a billing line the clinic pays
 * for. It is now written in GSM-7 characters only (a hyphen, one paragraph), keeps its meaning and
 * its link, and is at most two messages for any ordinary name.
 */
import { describe, expect, it } from 'vitest'
import { patientAppInvitationText } from '../../src/lib/patient-app-invitation'
import { firstNonGsm7, smsSegments } from './_gsm7'

const URL = 'https://app.deneldental.com'

describe('patientAppInvitationText', () => {
  it('says what it always said, in one paragraph', () => {
    expect(
      patientAppInvitationText({ patientName: 'Ama Mensah', clinicName: 'Denel Dental', url: URL })
    ).toBe(
      "Hello Ama Mensah, your Denel Dental patient app access is now active. Open https://app.deneldental.com and sign in with this phone number - we'll text you a one-time code."
    )
  })

  it('is GSM-7 only: no dash, no curly quote, no paragraph break', () => {
    const text = patientAppInvitationText({
      patientName: 'Ama Mensah',
      clinicName: 'Denel Dental',
      url: URL,
    })

    expect(firstNonGsm7(text)).toBeNull()
    expect(text).not.toContain('\n')
    expect(text).not.toContain('—')
  })

  it('is at most two messages, even for a long name and the long clinic name', () => {
    const text = patientAppInvitationText({
      patientName: 'Nana Akosua Frimpomaa Boateng-Mensah',
      clinicName: 'Denel Dental Clinic',
      url: URL,
    })

    expect(firstNonGsm7(text)).toBeNull()
    expect(smsSegments(text)).toBeLessThanOrEqual(2)
  })

  it('keeps the link exactly as it was given', () => {
    const text = patientAppInvitationText({
      patientName: 'Ama',
      clinicName: 'Denel',
      url: 'https://app.example.test/sign-in?x=1',
    })

    expect(text).toContain('Open https://app.example.test/sign-in?x=1 and sign in')
  })

  it('a name outside the GSM alphabet is the name, not a reason to change the wording', () => {
    const text = patientAppInvitationText({ patientName: 'KƐfi', clinicName: 'Denel', url: URL })

    // Nothing can be done about a patient's own name; only the wording around it is ours.
    expect(text).toContain('Hello KƐfi,')
    expect(firstNonGsm7(text.replace('KƐfi', 'Kofi'))).toBeNull()
  })
})
