import { textAudience } from '@denel/utils'
import { describe, expect, it } from 'vitest'
import { contactPhoneOf } from '../../src/lib/patient-contact'

/**
 * Batch B1, 3-5. A child is reached through the guardian: the Edit sheet CLEARS a child's own phone
 * (routes/patients.ts). Some senders knew that (welcome, scheduled, confirmation link, payment,
 * plan, the /api/sms lists) and some did not (the 24-hour and 2-hour reminders, the birthday and
 * patient reminders, the CRM auto-queue, the lab texts), so a child's guardian never got them.
 * `contactPhoneOf` is the one rule, used by all of them.
 */
describe('contactPhoneOf', () => {
  it("is the patient's own phone for an adult", () => {
    expect(contactPhoneOf({ phone: '0240000001', isChild: false, guardianPhone: null })).toBe(
      '0240000001'
    )
  })

  it("is the guardian's phone for a child who has one — even when the child has a phone too", () => {
    expect(contactPhoneOf({ phone: null, isChild: true, guardianPhone: '0200000002' })).toBe(
      '0200000002'
    )
    expect(
      contactPhoneOf({ phone: '0240000001', isChild: true, guardianPhone: '0200000002' })
    ).toBe('0200000002')
  })

  it("falls back to the child's own phone when there is no guardian number", () => {
    expect(contactPhoneOf({ phone: '0240000001', isChild: true, guardianPhone: null })).toBe(
      '0240000001'
    )
    expect(contactPhoneOf({ phone: '0240000001', isChild: true, guardianPhone: '  ' })).toBe(
      '0240000001'
    )
  })

  it('does not use a guardian number for a patient who is not a child', () => {
    expect(contactPhoneOf({ phone: null, isChild: false, guardianPhone: '0200000002' })).toBeNull()
    expect(
      contactPhoneOf({ phone: '0240000001', isChild: false, guardianPhone: '0200000002' })
    ).toBe('0240000001')
  })

  it('is null when there is nobody to text', () => {
    expect(contactPhoneOf({ phone: null, isChild: false, guardianPhone: null })).toBeNull()
    expect(contactPhoneOf({ phone: '', isChild: true, guardianPhone: '' })).toBeNull()
    expect(contactPhoneOf({ phone: '   ' })).toBeNull()
    expect(contactPhoneOf({})).toBeNull()
  })

  it('hands back the number without the spaces around it', () => {
    expect(contactPhoneOf({ phone: ' 0240000001 ' })).toBe('0240000001')
    expect(contactPhoneOf({ phone: null, isChild: true, guardianPhone: ' 0200000002 ' })).toBe(
      '0200000002'
    )
  })
})

/**
 * Task 8.9 (P2-25): the number a text goes to and the person it is addressed to must be the same
 * person. `textAudience` (@denel/utils) and `contactPhoneOf` are two functions in two packages that
 * answer one question — who owns the number? — so this pins that they agree for every combination.
 */
describe('textAudience and contactPhoneOf', () => {
  it('textAudience and contactPhoneOf agree on who is the reader', () => {
    const GUARDIAN_PHONE = '0200000002'
    const phones = [null, undefined, '', '   ', '0240000001'] as const
    const isChild = [true, false, null, undefined] as const
    const guardianPhones = [
      null,
      undefined,
      '',
      '   ',
      GUARDIAN_PHONE,
      ` ${GUARDIAN_PHONE} `,
    ] as const
    let combinations = 0
    for (const phone of phones) {
      for (const child of isChild) {
        for (const guardianPhone of guardianPhones) {
          combinations++
          const patient = {
            name: 'Kojo Mensah',
            guardianName: 'Abena Mensimah',
            phone,
            isChild: child,
            guardianPhone,
          }
          const textedAtTheGuardian = contactPhoneOf(patient) === GUARDIAN_PHONE
          const addressedToTheGuardian = textAudience(patient).recipientName === 'Abena Mensimah'
          expect(addressedToTheGuardian, JSON.stringify(patient)).toBe(textedAtTheGuardian)
          // …and whom it is about is said exactly then.
          expect(textAudience(patient).forPatient, JSON.stringify(patient)).toBe(
            textedAtTheGuardian ? ' for Kojo' : ''
          )
          // A text that goes to the patient's own number is addressed to the patient.
          if (!textedAtTheGuardian) {
            expect(textAudience(patient).recipientName, JSON.stringify(patient)).toBe('Kojo Mensah')
          }
        }
      }
    }
    expect(combinations).toBe(5 * 4 * 6)
  })
})
