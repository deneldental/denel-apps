/**
 * The question a screen asks before it sends a text to patients (Fix batch F1, UX-7).
 *
 * Real texts are on and cost credit; Bulk SMS sent to every ticked patient the moment the button was
 * pressed, and the button said "1 Recipients". The question says how many patients, that each gets
 * the text once, that it uses credit and that a sent text cannot be recalled.
 */
import { describe, expect, it } from 'vitest'
import {
  optedOutSentence,
  patientCount,
  sendConfirmation,
} from '@/features/messaging/lib/send-confirmation'

describe('optedOutSentence', () => {
  it('says how many patients who asked not to be contacted were left out, and nothing when none', () => {
    expect(optedOutSentence(0)).toBe('')
    expect(optedOutSentence(1)).toBe('1 patient who has asked not to be contacted is left out.')
    expect(optedOutSentence(2)).toBe('2 patients who have asked not to be contacted are left out.')
  })
})

describe('patientCount', () => {
  it('is plural-aware', () => {
    expect(patientCount(0)).toBe('0 patients')
    expect(patientCount(1)).toBe('1 patient')
    expect(patientCount(143)).toBe('143 patients')
  })
})

describe('sendConfirmation', () => {
  it('asks about the count, and says what sending does', () => {
    expect(sendConfirmation(143)).toEqual({
      title: 'Send this text to 143 patients?',
      description:
        'Each patient gets it once and it uses SMS credit. A sent text cannot be recalled.',
      confirmLabel: 'Send to 143 patients',
      tone: 'default',
    })
  })

  it('speaks of one patient in the singular', () => {
    const one = sendConfirmation(1)
    expect(one.title).toBe('Send this text to 1 patient?')
    expect(one.confirmLabel).toBe('Send to 1 patient')
    expect(one.description).toBe(
      'The patient gets it once and it uses SMS credit. A sent text cannot be recalled.'
    )
  })
})
