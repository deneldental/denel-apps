import { describe, expect, it } from 'vitest'
import { paymentReminderText } from './payment-reminder'

/**
 * The payment reminder (batch B2, 3-10). The server sends it and the dashboard shows it in the
 * "Send payment reminder?" question; one function writes both, so the question shows the text.
 */
describe('paymentReminderText', () => {
  it('names the patient, the amount in GHS and the clinic', () => {
    expect(
      paymentReminderText({
        patientName: 'Ama Mensah',
        amountInCents: 45_000,
        clinicName: 'Denel Dental',
      })
    ).toBe(
      'Dear Ama Mensah, this is a gentle reminder about your outstanding payment of GHS 450.00. Please contact Denel Dental to arrange payment. Thank you!'
    )
  })

  it('writes the amount the way every money text does: grouped, with GHS and no cedi sign', () => {
    const text = paymentReminderText({
      patientName: 'Kofi',
      amountInCents: 123_456_789,
      clinicName: 'Denel',
    })

    expect(text).toContain('GHS 1,234,567.89')
    expect(text).not.toContain('GH₵')
  })

  it('is plain GSM-7 characters: no cedi sign, no dash, no curly quote', () => {
    const text = paymentReminderText({
      patientName: 'Ama Mensah',
      amountInCents: 45_000,
      clinicName: 'Denel Dental',
    })

    expect(text).toMatch(/^[\x20-\x7E]+$/)
  })

  it('a name that looks like a detail is written as it is', () => {
    expect(
      paymentReminderText({ patientName: '$& {x}', amountInCents: 100, clinicName: 'Denel' })
    ).toContain('Dear $& {x},')
  })

  // Task 8.9 (P2-25): a child's reminder goes to the guardian's number, so it is addressed to the
  // guardian and says whom the debt is for. It used to say "Dear Kojo Mensah, ... your outstanding
  // payment" to a parent.
  describe('for a child (Task 8.9)', () => {
    const CHILD = {
      patientName: 'Kojo Mensah',
      isChild: true,
      guardianName: 'Abena Mensimah',
      guardianPhone: '0200000002',
      amountInCents: 45_000,
      clinicName: 'Denel Dental',
    }

    it('the child sentence: addressed to the guardian, and says it is for the child', () => {
      expect(paymentReminderText(CHILD)).toBe(
        'Dear Abena Mensimah, this is a gentle reminder about your outstanding payment of GHS 450.00 for Kojo. Please contact Denel Dental to arrange payment. Thank you!'
      )
    })

    it('a child with a guardian number and no guardian name is "Parent/Guardian"', () => {
      expect(paymentReminderText({ ...CHILD, guardianName: null })).toBe(
        'Dear Parent/Guardian, this is a gentle reminder about your outstanding payment of GHS 450.00 for Kojo. Please contact Denel Dental to arrange payment. Thank you!'
      )
    })

    it('a child reached on their own phone is addressed as themselves, and nothing says "for"', () => {
      expect(paymentReminderText({ ...CHILD, guardianPhone: null })).toBe(
        'Dear Kojo Mensah, this is a gentle reminder about your outstanding payment of GHS 450.00. Please contact Denel Dental to arrange payment. Thank you!'
      )
    })

    it('an adult is exactly as before, whatever else is on the record', () => {
      expect(
        paymentReminderText({
          patientName: 'Ama Mensah',
          isChild: false,
          guardianName: 'Abena Mensimah',
          guardianPhone: '0200000002',
          amountInCents: 45_000,
          clinicName: 'Denel Dental',
        })
      ).toBe(
        'Dear Ama Mensah, this is a gentle reminder about your outstanding payment of GHS 450.00. Please contact Denel Dental to arrange payment. Thank you!'
      )
    })

    it('stays plain GSM-7 characters and holds no brace', () => {
      for (const guardianName of ['Abena Mensimah', null]) {
        const text = paymentReminderText({ ...CHILD, guardianName })
        expect(text).toMatch(/^[\x20-\x7E]+$/)
        expect(text).not.toMatch(/[{}]/)
      }
    })
  })
})
