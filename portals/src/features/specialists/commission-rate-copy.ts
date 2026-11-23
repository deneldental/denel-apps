/**
 * The words Add specialist and Edit specialist both use for the Commission % box (OQ-6a): the rate
 * is required, 0 is allowed but has to be typed. One place, so the two sheets cannot drift apart.
 */

/** Said when the box is left empty: a blank used to be saved as 0%, and the doctor earned nothing. */
export const COMMISSION_RATE_REQUIRED =
  "Commission % is required: enter the clinic's usual rate, or 0."

/** The hint under the box. */
export const COMMISSION_RATE_HINT =
  "Enter the clinic's usual rate (0 to 100). A service can set a different rate for this specialist. With 0, they earn commission only on services that set a rate."
