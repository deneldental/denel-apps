/**
 * The commission rate a payment-plan line gives its doctor.
 *
 * The clinic pays every doctor a percentage of the services they perform, whether they work for the
 * clinic (internal) or visit (external), so the type is not an input here. The service's link for
 * that doctor decides first: "No commission" gives 0, a rate set on the link wins, and a blank link
 * rate (or no link) falls back to the doctor's default rate. The plan editor's two pickers (service
 * and doctor) both use this, so they cannot disagree.
 */
export function commissionRateFor(
  doctor: { defaultCommissionRate: number },
  link?: { commissionRate: number | null; noCommission: boolean }
): number {
  if (link?.noCommission) return 0
  return link?.commissionRate ?? doctor.defaultCommissionRate
}
