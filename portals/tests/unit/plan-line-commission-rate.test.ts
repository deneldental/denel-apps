/**
 * The rate a payment-plan line gives its doctor (walk problem P1-29).
 *
 * The clinic pays every doctor a percentage of the services they perform; whether the doctor works
 * for the clinic (internal) or visits (external) does not change that. The plan editor used to save
 * 0% for any internal doctor picked on a line, and a stored 0 makes the commission engine skip the
 * line. `commissionRateFor` is now the only place the editor decides a rate: the service's link rate
 * for that doctor, else the doctor's default, and 0 only when the link says "No commission".
 */
import { describe, expect, it } from 'vitest'
import { commissionRateFor } from '@/features/payment-plans/utils/commission-rate'
import type { SpecialistDirectoryEntry } from '@/lib/actions/specialists'

const internalDoctor: SpecialistDirectoryEntry = {
  id: 'sp-int',
  name: 'Mathias Elorm',
  specialty: null,
  profileImage: null,
  specialistType: 'internal',
  defaultCommissionRate: 40,
  isActive: true,
}
const externalDoctor: SpecialistDirectoryEntry = { ...internalDoctor, specialistType: 'external' }

describe('commissionRateFor', () => {
  it('an internal doctor with no link gets the default rate', () => {
    expect(commissionRateFor(internalDoctor)).toBe(40)
    expect(commissionRateFor(internalDoctor, undefined)).toBe(40)
    // A link that leaves the rate blank means the same thing.
    expect(commissionRateFor(internalDoctor, { commissionRate: null, noCommission: false })).toBe(
      40
    )
  })

  it('the link rate wins over the default', () => {
    expect(commissionRateFor(internalDoctor, { commissionRate: 25, noCommission: false })).toBe(25)
    // 0 typed on the link is a rate, not a blank.
    expect(commissionRateFor(internalDoctor, { commissionRate: 0, noCommission: false })).toBe(0)
    expect(commissionRateFor(externalDoctor, { commissionRate: 25, noCommission: false })).toBe(25)
  })

  it('noCommission gives 0', () => {
    expect(commissionRateFor(internalDoctor, { commissionRate: 25, noCommission: true })).toBe(0)
    expect(commissionRateFor(internalDoctor, { commissionRate: null, noCommission: true })).toBe(0)
  })
})
