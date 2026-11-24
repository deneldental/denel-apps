/**
 * Task 8.20-C (P2-151) — the one way the portal names the doctor of a blocked time.
 *
 * The server builds `doctor.user` for every sort of doctor (a doctor made by Add specialist has no login of
 * his own, and his name is the specialist's), with the title put on once. The three screens that name a block
 * (the Blocked list, the calendar chip and the details dialog) read it through `blockDoctorName`, each with its
 * own words for "nobody is named", so none of them keeps its own `?.user?.name ?? 'Doctor'`.
 */
import { describe, expect, it } from 'vitest'
import { blockChipTitle, blockDoctorName } from '@/features/appointments/block-doctor'

describe('blockDoctorName', () => {
  it('is the doctor’s name with "Dr." in front, once', () => {
    expect(blockDoctorName({ doctor: { user: { name: 'Mathias Elorm' } } })).toBe(
      'Dr. Mathias Elorm'
    )
    expect(blockDoctorName({ doctor: { user: { name: 'Dr. Mathias Elorm' } } })).toBe(
      'Dr. Mathias Elorm'
    )
    expect(blockDoctorName({ doctor: { user: { name: 'DR. mathias' } } })).toBe('DR. mathias')
  })

  it('"Drew" is a name, not a title: it gets one', () => {
    expect(blockDoctorName({ doctor: { user: { name: 'Drew Mensah' } } })).toBe('Dr. Drew Mensah')
  })

  it('is null when nobody is named: no doctor, no user, no name, a blank name', () => {
    expect(blockDoctorName({})).toBeNull()
    expect(blockDoctorName({ doctor: null })).toBeNull()
    expect(blockDoctorName({ doctor: {} })).toBeNull()
    expect(blockDoctorName({ doctor: { user: null } })).toBeNull()
    expect(blockDoctorName({ doctor: { user: { name: null } } })).toBeNull()
    expect(blockDoctorName({ doctor: { user: { name: '   ' } } })).toBeNull()
  })
})

describe('blockChipTitle', () => {
  it('names the doctor and says it is a block', () => {
    expect(blockChipTitle({ doctor: { user: { name: 'Mathias Elorm' } } })).toBe(
      'Dr. Mathias Elorm · Blocked'
    )
  })

  it('is the plain "Doctor Blocked" when the doctor is not named', () => {
    expect(blockChipTitle({})).toBe('Doctor Blocked')
    expect(blockChipTitle({ doctor: { user: { name: '' } } })).toBe('Doctor Blocked')
  })
})
