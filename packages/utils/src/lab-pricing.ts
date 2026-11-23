/**
 * What a new lab case charges the patient before anyone types a price — Task 8.4 (P2-19).
 *
 * The one price a lab case starts from is the vendor offering's "Price to patient"
 * (`lab_services.clinicPrice`, per unit). With none set the case starts at what the lab charges the
 * clinic. The case form and the server's default both ask this function, so a case created without a
 * typed charge starts at the figure the form showed. It never touches a saved case: it is asked for a
 * new one only. All money here is integer pesewas.
 */

function finiteOrZero(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export interface DefaultPatientChargeInput {
  /** The offering's clinic price for ONE unit, or null when none is set (0 is a price). */
  clinicPricePerUnit: number | null
  /** How many units the case has (at least one is counted). */
  unitCount: number
  /** What the lab charges the clinic for the case: the sum of the units' costs. */
  labCost: number
  /**
   * For an express tier, what the tier costs per unit above the regular cost. Added to the clinic
   * price so the margin does not shrink when a dearer tier is chosen. Ignored without a clinic price,
   * because the lab cost already holds it.
   */
  expressExtraPerUnit?: number
}

/**
 * The clinic price times the units, plus the express extra per unit; the lab cost when the offering
 * has no clinic price. Whole pesewas, never below nothing.
 */
export function defaultPatientCharge(a: DefaultPatientChargeInput): number {
  if (a.clinicPricePerUnit == null) return Math.max(0, Math.round(finiteOrZero(a.labCost)))
  const units = Number.isFinite(a.unitCount) && a.unitCount >= 1 ? Math.trunc(a.unitCount) : 1
  const perUnit = finiteOrZero(a.clinicPricePerUnit) + finiteOrZero(a.expressExtraPerUnit)
  return Math.max(0, Math.round(perUnit * units))
}
