import { describe, expect, it } from 'vitest'
import { defaultPatientCharge } from './lab-pricing'

/**
 * Task 8.4 (P2-19): a lab case starts at the clinic's price for the service (the vendor offering's
 * "Price to patient"), not at what the lab charges the clinic. The case form and the server's
 * default both come from this one function, so they cannot disagree. All money is pesewas.
 */
describe('defaultPatientCharge', () => {
  it('clinic price × units', () => {
    expect(defaultPatientCharge({ clinicPricePerUnit: 90000, unitCount: 1, labCost: 40000 })).toBe(
      90000
    )
    expect(defaultPatientCharge({ clinicPricePerUnit: 90000, unitCount: 3, labCost: 120000 })).toBe(
      270000
    )
  })

  it('falls back to the lab cost', () => {
    expect(defaultPatientCharge({ clinicPricePerUnit: null, unitCount: 2, labCost: 80000 })).toBe(
      80000
    )
    // A price of nothing at all is "not set"; a price of 0 is a price (the lab case is free).
    expect(
      defaultPatientCharge({
        clinicPricePerUnit: undefined as unknown as null,
        unitCount: 1,
        labCost: 40000,
      })
    ).toBe(40000)
    expect(defaultPatientCharge({ clinicPricePerUnit: 0, unitCount: 2, labCost: 40000 })).toBe(0)
  })

  it('the express extra is added per unit', () => {
    // GH₵900.00 per unit, the express tier costs the clinic GH₵150.00 more per unit, two units.
    expect(
      defaultPatientCharge({
        clinicPricePerUnit: 90000,
        unitCount: 2,
        labCost: 110000,
        expressExtraPerUnit: 15000,
      })
    ).toBe(210000)
  })

  it('leaves the express extra out when there is no clinic price: the lab cost already holds it', () => {
    expect(
      defaultPatientCharge({
        clinicPricePerUnit: null,
        unitCount: 2,
        labCost: 110000,
        expressExtraPerUnit: 15000,
      })
    ).toBe(110000)
  })

  it('counts at least one unit, and never goes below nothing', () => {
    expect(defaultPatientCharge({ clinicPricePerUnit: 90000, unitCount: 0, labCost: 0 })).toBe(
      90000
    )
    expect(
      defaultPatientCharge({
        clinicPricePerUnit: 10000,
        unitCount: 2,
        labCost: 0,
        expressExtraPerUnit: -30000,
      })
    ).toBe(0)
  })

  it('is whole pesewas, and a value that is not a number counts as nothing', () => {
    expect(defaultPatientCharge({ clinicPricePerUnit: 333.4, unitCount: 3, labCost: 0 })).toBe(1000)
    expect(
      defaultPatientCharge({
        clinicPricePerUnit: 90000,
        unitCount: 1,
        labCost: 0,
        expressExtraPerUnit: Number.NaN,
      })
    ).toBe(90000)
    expect(
      defaultPatientCharge({ clinicPricePerUnit: null, unitCount: 1, labCost: Number.NaN })
    ).toBe(0)
  })
})
