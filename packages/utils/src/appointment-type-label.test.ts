/**
 * The words a patient text and a screen use for an appointment's type (batch B2, 3-7; moved here in
 * Task 8.8 so the portal reads types the way the server's texts do).
 *
 * `appointments.type` holds the type's NAME, its lowercase slug (`check_up`). The Follow-up text
 * printed it as it is — "your recent check_up appointment". The label is the type's display name
 * ("Check-up"); a type with no display name, or none at all, is the slug made readable ("Check up"),
 * never the slug.
 */
import { describe, expect, it } from 'vitest'
import { appointmentTypeLabel, humanizeTypeName } from './appointment-type-label'

describe('humanizeTypeName', () => {
  it.each([
    ['check_up', 'Check up'],
    ['follow-up', 'Follow up'],
    ['consultation', 'Consultation'],
    ['root__canal   review', 'Root canal review'],
    ['_scaling_', 'Scaling'],
    ['X-RAY', 'X ray'],
  ])('%s → %s', (slug, label) => {
    expect(humanizeTypeName(slug)).toBe(label)
  })

  it('has no underscore left in it, whatever it is given', () => {
    expect(humanizeTypeName('a_b_c_d')).not.toContain('_')
  })

  it('a blank name is the default type, consultation', () => {
    expect(humanizeTypeName('')).toBe('Consultation')
    expect(humanizeTypeName('  ')).toBe('Consultation')
  })
})

describe('appointmentTypeLabel', () => {
  const display = new Map<string, string | null>([
    ['check_up', 'Check-up'],
    ['scaling', null],
    ['emergency', '  '],
  ])

  it("is the type's display name", () => {
    expect(appointmentTypeLabel('check_up', display)).toBe('Check-up')
  })

  it('matches the stored name whatever its capitals', () => {
    expect(appointmentTypeLabel('Check_Up', display)).toBe('Check-up')
  })

  it('a type with no display name is its name made readable', () => {
    expect(appointmentTypeLabel('scaling', display)).toBe('Scaling')
    expect(appointmentTypeLabel('emergency', display)).toBe('Emergency')
  })

  it('a type that is not configured (a website booking stores a service name) is made readable too', () => {
    expect(appointmentTypeLabel('teeth_whitening', display)).toBe('Teeth whitening')
  })

  it('no type at all is a consultation, as the follow-up list has always said', () => {
    expect(appointmentTypeLabel(null, display)).toBe('Consultation')
    expect(appointmentTypeLabel(undefined, display)).toBe('Consultation')
    expect(appointmentTypeLabel('', display)).toBe('Consultation')
  })
})
