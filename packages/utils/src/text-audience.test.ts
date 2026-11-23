import { describe, expect, it } from 'vitest'
import { FIRST_NAME_FALLBACK } from './first-name'
import { GUARDIAN_FALLBACK_NAME, textAudience } from './text-audience'

/**
 * Task 8.9 (P2-25, P2-37, P2-38): a child's text goes to the guardian's number, and it used to greet
 * the child by name ("Dear Kojo Mensah, your appointment ...") as if the child were reading it.
 * `textAudience` is the one rule for who a patient text is addressed to and who it is about, and it
 * follows the rule that picks the number (`contactPhoneOf`, backend lib/patient-contact.ts): the
 * reader is whoever owns the number to text, which for a child is the guardian — when the guardian
 * has a number.
 */
describe('textAudience', () => {
  it('an adult is unchanged', () => {
    expect(textAudience({ name: 'Ama Mensah', isChild: false, guardianPhone: null })).toEqual({
      recipientName: 'Ama Mensah',
      recipientFirstName: 'Ama',
      forPatient: '',
    })
    // The name is used as it is stored: no trimming, so a text reads exactly as before.
    expect(textAudience({ name: 'Kofi  Mensah' }).recipientName).toBe('Kofi  Mensah')
    expect(textAudience({ name: ' Ama Mensah ' }).recipientName).toBe(' Ama Mensah ')
    // The first name skips a title, like every greeting.
    expect(textAudience({ name: 'Dr. Ama Boateng' }).recipientFirstName).toBe('Ama')
    // A guardian on an adult's record is nobody's reader: only a child has one.
    expect(
      textAudience({
        name: 'Ama Mensah',
        isChild: false,
        guardianName: 'Abena Mensimah',
        guardianPhone: '0200000002',
      })
    ).toEqual({ recipientName: 'Ama Mensah', recipientFirstName: 'Ama', forPatient: '' })
  })

  it('a patient with no name is "Patient", greeted as the first-name rule greets a blank name', () => {
    expect(textAudience({})).toEqual({
      recipientName: 'Patient',
      recipientFirstName: FIRST_NAME_FALLBACK,
      forPatient: '',
    })
    expect(textAudience({ name: '' }).recipientName).toBe('Patient')
    expect(textAudience({ name: null, isChild: false }).recipientName).toBe('Patient')
  })

  it("a child with a guardian number and name → the guardian and ' for Kojo'", () => {
    expect(
      textAudience({
        name: 'Kojo Mensah',
        isChild: true,
        guardianName: 'Abena Mensimah',
        guardianPhone: '0200000002',
      })
    ).toEqual({
      recipientName: 'Abena Mensimah',
      recipientFirstName: 'Abena',
      forPatient: ' for Kojo',
    })
    // The guardian's name is trimmed and a title is skipped in the greeting; a number with spaces
    // round it is still a number.
    expect(
      textAudience({
        name: 'Kojo Mensah',
        isChild: true,
        guardianName: '  Mrs. Abena Mensimah ',
        guardianPhone: ' 0200000002 ',
      })
    ).toEqual({
      recipientName: 'Mrs. Abena Mensimah',
      recipientFirstName: 'Abena',
      forPatient: ' for Kojo',
    })
    // A child who also has a phone of their own is still reached through the guardian.
    expect(
      textAudience({
        name: 'Kojo Mensah',
        isChild: true,
        guardianName: 'Abena Mensimah',
        guardianPhone: '0200000002',
      }).recipientName
    ).toBe('Abena Mensimah')
  })

  it("a child with a guardian number and no guardian name → 'Parent/Guardian'", () => {
    expect(GUARDIAN_FALLBACK_NAME).toBe('Parent/Guardian')
    for (const guardianName of [undefined, null, '', '   ']) {
      expect(
        textAudience({
          name: 'Kojo Mensah',
          isChild: true,
          guardianName,
          guardianPhone: '0200000002',
        }),
        JSON.stringify(guardianName)
      ).toEqual({
        recipientName: 'Parent/Guardian',
        recipientFirstName: 'Parent/Guardian',
        forPatient: ' for Kojo',
      })
    }
  })

  it("a child with only their own phone → the reader is the child, forPatient ''", () => {
    // No guardian number (none, or only spaces): the text goes to the child's own phone, so it is
    // addressed to the child — even when a guardian's NAME is stored.
    for (const guardianPhone of [undefined, null, '', '   ']) {
      expect(
        textAudience({
          name: 'Kojo Mensah',
          isChild: true,
          guardianName: 'Abena Mensimah',
          guardianPhone,
        }),
        JSON.stringify(guardianPhone)
      ).toEqual({ recipientName: 'Kojo Mensah', recipientFirstName: 'Kojo', forPatient: '' })
    }
  })

  it("a child with a blank name → forPatient ''", () => {
    for (const name of [undefined, null, '', '   ']) {
      const audience = textAudience({
        name,
        isChild: true,
        guardianName: 'Abena Mensimah',
        guardianPhone: '0200000002',
      })
      expect(audience.forPatient, JSON.stringify(name)).toBe('')
      expect(audience.recipientName, JSON.stringify(name)).toBe('Abena Mensimah')
    }
  })

  it('never leaves a brace or a missing word in what it returns', () => {
    const people = [
      {},
      { name: 'Ama Mensah' },
      { name: 'Kojo', isChild: true },
      { name: 'Kojo', isChild: true, guardianPhone: '0200000002' },
      { name: '', isChild: true, guardianName: '', guardianPhone: '0200000002' },
      { name: 'Kojo', isChild: true, guardianName: 'Abena', guardianPhone: '0200000002' },
    ]
    for (const person of people) {
      const audience = textAudience(person)
      for (const value of Object.values(audience)) expect(value).not.toMatch(/[{}]/)
      expect(audience.recipientName.trim(), JSON.stringify(person)).not.toBe('')
      expect(audience.recipientFirstName.trim(), JSON.stringify(person)).not.toBe('')
    }
  })
})
