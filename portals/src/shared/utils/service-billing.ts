/**
 * Whether a catalogue service can be added to a bill by hand (an estimate, a walk-in, a one-time payment
 * or Create invoice) — Task 8.4 (P2-13).
 *
 * An X-ray saved for a patient is charged automatically from the X-ray service linked to its type. The
 * same service on an estimate or a payment would bill the patient twice, so a service of category X-ray
 * that is linked to an X-ray type is not offered in those pickers ("charged when the X-ray is saved"). An
 * X-ray service with no type is read by no auto-charge, so it stays a catalogue line. The server does not
 * forbid billing one by hand (API users); this only keeps the screens from offering it.
 *
 * Lives here, not beside `getServices` in `@/lib/actions/services`: screens and tests that stub that
 * module whole would lose it.
 */
export function isBillableByHand(service: {
  category: string
  xrayTypeId?: string | null
}): boolean {
  return !(service.category === 'xray' && service.xrayTypeId)
}
