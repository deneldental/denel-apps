import { useModuleVisibility } from '@/shared/hooks/use-module-visibility'

/** The Insurance module's id: in the module registry, in Module Visibility, and in `PATH_MODULE_MAP`. */
export const INSURANCE_MODULE_ID = 'insurance'

/**
 * Is Insurance switched on at this clinic? Insurance is switched off until the clinic uses it:
 * Settings → Module Visibility holds `{ insurance: false }` (migration 0245 seeds it where nobody has
 * chosen), and an administrator brings it back there with no deploy. The Insurance card in Accept
 * Payment and the Insurance payment method follow this; so do the menu entry (through
 * `useModuleVisibility`) and the route guard.
 *
 * It FAILS CLOSED: only a setting that has been read, and that does not say `insurance: false`, is
 * "on". While the setting loads, or when it could not be read, the answer is off, so a card is never
 * shown for a moment and then taken away. A module is hidden only when its flag is explicitly false,
 * so a missing key (or a clinic that never saved the setting) is on once it has loaded.
 *
 * `enabled = false` makes no request and answers off: for a picker that never lists Insurance anyway.
 */
export function useInsuranceEnabled(enabled = true): boolean {
  const { hiddenIds, loaded } = useModuleVisibility(enabled)
  return loaded && !hiddenIds.has(INSURANCE_MODULE_ID)
}
