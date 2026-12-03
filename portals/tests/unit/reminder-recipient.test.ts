/**
 * Who a reminder is sent to (Task 8.9: P2-69).
 *
 * "Send reminder" texts the confirmation link to `contactPhoneOf(patient)` on the server
 * (backend lib/patient-contact.ts): a child's GUARDIAN when the guardian has a number, else the
 * patient's own. The dialog read the patient's own phone alone, so for a child it named the child,
 * warned "No phone number on file" and switched Send off, though the guardian's number was there and
 * the server would have texted it. `reminderRecipient` is the server's rule, for the dialog.
 */
import { describe, expect, it } from 'vitest'
import { reminderRecipient, reminderRecipientLabel } from '@/shared/utils/reminder-recipient'

describe('reminderRecipient', () => {
  it('an adult is the patient, at their own number', () => {
    expect(reminderRecipient({ name: 'Ama Mensah', phone: '0240000001', isChild: false })).toEqual({
      name: 'Ama Mensah',
      phone: '0240000001',
      aboutName: null,
    })
  })

  it('a child with a guardian number is the guardian, at her number, and says whose visit it is', () => {
    expect(
      reminderRecipient({
        name: 'Kojo Mensah',
        phone: null,
        isChild: true,
        guardianName: 'Abena Mensimah',
        guardianPhone: '0200000002',
      })
    ).toEqual({ name: 'Abena Mensimah', phone: '0200000002', aboutName: 'Kojo' })
  })

  it("a guardian number wins even when the child has a phone of their own, as the server's does", () => {
    expect(
      reminderRecipient({
        name: 'Kojo Mensah',
        phone: '0240000009',
        isChild: true,
        guardianName: 'Abena Mensimah',
        guardianPhone: '0200000002',
      })
    ).toMatchObject({ phone: '0200000002' })
  })

  it("a child with a guardian number and no guardian name is 'Parent/Guardian'", () => {
    for (const guardianName of [null, undefined, '', '  ']) {
      expect(
        reminderRecipient({
          name: 'Kojo Mensah',
          isChild: true,
          guardianName,
          guardianPhone: '0200000002',
        })
      ).toEqual({ name: 'Parent/Guardian', phone: '0200000002', aboutName: 'Kojo' })
    }
  })

  it('a child with only their own phone is the child, at that number', () => {
    for (const guardianPhone of [null, undefined, '', '   ']) {
      expect(
        reminderRecipient({
          name: 'Kojo Mensah',
          phone: '0240000009',
          isChild: true,
          guardianName: 'Abena Mensimah',
          guardianPhone,
        })
      ).toEqual({ name: 'Kojo Mensah', phone: '0240000009', aboutName: null })
    }
  })

  it('a guardian number on a record that is not a child is nobody’s', () => {
    expect(
      reminderRecipient({
        name: 'Ama Mensah',
        phone: null,
        isChild: false,
        guardianPhone: '0200000002',
      })
    ).toEqual({ name: 'Ama Mensah', phone: null, aboutName: null })
  })

  it('trims a number the way the server does: spaces round it are not a number, and are not shown', () => {
    expect(reminderRecipient({ name: 'Ama', phone: ' 0240000001 ' }).phone).toBe('0240000001')
    expect(reminderRecipient({ name: 'Ama', phone: '   ' }).phone).toBeNull()
    expect(
      reminderRecipient({ name: 'Kojo', isChild: true, guardianPhone: ' 0200000002 ' }).phone
    ).toBe('0200000002')
  })

  it('nobody to text: no number, for a child and for an adult', () => {
    expect(reminderRecipient({ name: 'Ama Mensah' }).phone).toBeNull()
    expect(
      reminderRecipient({ name: 'Kojo', isChild: true, phone: '', guardianPhone: '' }).phone
    ).toBeNull()
  })

  it('an appointment with no patient is "Unknown patient" with no number', () => {
    expect(reminderRecipient(null)).toEqual({
      name: 'Unknown patient',
      phone: null,
      aboutName: null,
    })
    expect(reminderRecipient(undefined).name).toBe('Unknown patient')
  })

  // The same table as the server's contactPhoneOf (backend tests/unit/patient-contact.test.ts): the
  // number each combination is texted at.
  it('is texted at the number contactPhoneOf picks, for every combination', () => {
    const own = '0240000001'
    const guardian = '0200000002'
    const phones = [null, undefined, '', '   ', own]
    const flags = [true, false, null, undefined]
    const guardians = [null, undefined, '', '   ', guardian, ` ${guardian} `]
    for (const phone of phones)
      for (const isChild of flags)
        for (const guardianPhone of guardians) {
          // The server's rule, written out.
          const g = guardianPhone?.trim()
          const expected = isChild && g ? g : phone?.trim() || null
          expect(
            reminderRecipient({ name: 'Kojo Mensah', phone, isChild, guardianPhone }).phone,
            JSON.stringify({ phone, isChild, guardianPhone })
          ).toBe(expected)
        }
  })
})

// Task 8.22-E-3 (P2-221): the words both reminder questions use for the recipient.
describe('reminderRecipientLabel', () => {
  it('is the name alone for an adult, and for a child reached on their own number', () => {
    expect(
      reminderRecipientLabel(reminderRecipient({ name: 'Ama Mensah', phone: '0240000001' }))
    ).toBe('Ama Mensah')
    expect(
      reminderRecipientLabel(
        reminderRecipient({ name: 'Kojo Mensah', isChild: true, phone: '0240000009' })
      )
    ).toBe('Kojo Mensah')
  })

  it('names the guardian and whose text it is for a child reached through a guardian', () => {
    expect(
      reminderRecipientLabel(
        reminderRecipient({
          name: 'Kojo Mensimah',
          isChild: true,
          guardianName: 'Abena Mensimah',
          guardianPhone: '0200000002',
        })
      )
    ).toBe('Abena Mensimah (guardian of Kojo)')
  })

  it('says "Parent/Guardian" for a guardian with no stored name', () => {
    expect(
      reminderRecipientLabel(
        reminderRecipient({ name: 'Kojo Mensimah', isChild: true, guardianPhone: '0200000002' })
      )
    ).toBe('Parent/Guardian (guardian of Kojo)')
  })
})
