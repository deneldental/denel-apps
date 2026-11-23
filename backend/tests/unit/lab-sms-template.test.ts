/**
 * The per-status lab texts sign with the clinic's name (walk problem P1-12, Task 4.4).
 *
 * They used to end " - Framada Dental", the name of the template the system was built from.
 * Migration 0236 rewrites the stored texts nobody edited to end " - {clinicName}", so the renderer
 * must fill it — or a patient would read the braces.
 */
import { SMS_TEMPLATE_REGISTRY, type SmsTemplateKey } from '@denel/utils'
import { describe, expect, it } from 'vitest'
import { renderLabTemplate } from '../../src/lib/lab-sms'

const VARS = {
  firstName: 'Ama',
  service: 'zirconia crown',
  expectedDate: '12 Nov 2026',
  clinicName: 'Smile Dental',
}

const LAB_KEYS = (Object.keys(SMS_TEMPLATE_REGISTRY) as SmsTemplateKey[]).filter((key) =>
  key.startsWith('lab_status:')
)

describe('renderLabTemplate', () => {
  it('fills clinicName', () => {
    expect(renderLabTemplate('Hi {firstName}, your {service} is ready. - {clinicName}', VARS)).toBe(
      'Hi Ama, your zirconia crown is ready. - Smile Dental'
    )
  })

  it('no braces are left in any of the six defaults once rendered', () => {
    expect(LAB_KEYS).toHaveLength(6)
    for (const key of LAB_KEYS) {
      const text = renderLabTemplate(SMS_TEMPLATE_REGISTRY[key].defaultText, VARS)
      expect(text, key).not.toMatch(/[{}]/)
      expect(text, key).toMatch(/ - Smile Dental$/)
    }
    expect(
      renderLabTemplate(SMS_TEMPLATE_REGISTRY['lab_status:delayed'].defaultText, VARS)
    ).toContain('New expected date: 12 Nov 2026.')
  })

  it('fills a placeholder whatever its capitals', () => {
    expect(renderLabTemplate('{FirstName}: {SERVICE} by {expecteddate} - {ClinicName}', VARS)).toBe(
      'Ama: zirconia crown by 12 Nov 2026 - Smile Dental'
    )
  })

  // Task 8.9 (P2-25): who the text is addressed to and whom it is about. A caller that names no
  // audience gets the adult's reading (the first name, nothing after the service), so nothing is left
  // in braces; `composeLabUpdateMessage` always names it.
  describe('who the text is for (Task 8.9)', () => {
    const CHILD_VARS = { ...VARS, recipientFirstName: 'Abena', forPatient: ' for Kojo' }

    it('a child: the guardian by first name, and the child after the service', () => {
      expect(
        renderLabTemplate(
          SMS_TEMPLATE_REGISTRY['lab_status:ready_for_insertion'].defaultText,
          CHILD_VARS
        )
      ).toBe(
        'Hi Abena, your zirconia crown for Kojo is ready. Please contact us to book your fitting appointment. - Smile Dental'
      )
      expect(
        renderLabTemplate(SMS_TEMPLATE_REGISTRY['lab_status:delayed'].defaultText, CHILD_VARS)
      ).toContain(
        'Hi Abena, there is a short delay on your zirconia crown for Kojo. New expected date'
      )
    })

    it('no brace is left in any of the six defaults, for a child either', () => {
      for (const key of LAB_KEYS) {
        const text = renderLabTemplate(SMS_TEMPLATE_REGISTRY[key].defaultText, CHILD_VARS)
        expect(text, key).not.toMatch(/[{}]/)
        expect(text, key).toMatch(/^Hi Abena, .*zirconia crown for Kojo/)
      }
    })

    it('an adult is greeted as before: the same words as the text shipped before', () => {
      expect(
        renderLabTemplate(SMS_TEMPLATE_REGISTRY['lab_status:ready_for_insertion'].defaultText, VARS)
      ).toBe(
        'Hi Ama, your zirconia crown is ready. Please contact us to book your fitting appointment. - Smile Dental'
      )
    })
  })
})
