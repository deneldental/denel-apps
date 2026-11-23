/**
 * module-visibility.ts — is a module switched off for the clinic? (final review 2, R7-1)
 *
 * Settings → Module Visibility writes one `clinic_settings` row, `module_visibility`: a jsonb object of
 * module id → visible. A module is off ONLY when its flag is explicitly `false` — the rule the portal's
 * `useModuleVisibility` applies for the menus and `useInsuranceEnabled` for the Accept Payment card — so no
 * row, a value that is not an object, and a key that is missing all mean "not off". Migration 0245 seeds
 * `{"insurance": false}` where nobody has chosen, and an administrator brings the module back there with no
 * deploy.
 *
 * Until now only the SCREENS read it. A route that moves money for a module asks here to close its door
 * while the module is off (`routes/insurance.ts`): the permission the receptionist holds for the module
 * does not say whether the clinic uses it.
 *
 * A failed read throws and is not turned into "not off": a handler that asked must not go on as if the
 * module were on.
 */
import { eq } from 'drizzle-orm'
import type { DB } from '../db'
import { clinicSettings } from '../db/schema'

/** The `clinic_settings` key Settings → Module Visibility writes. */
export const MODULE_VISIBILITY_KEY = 'module_visibility'

/** True when the clinic has switched `moduleKey` off: its flag is explicitly `false` in the setting. */
export async function isModuleSwitchedOff(db: DB, moduleKey: string): Promise<boolean> {
  const [row] = await db
    .select({ value: clinicSettings.value })
    .from(clinicSettings)
    .where(eq(clinicSettings.key, MODULE_VISIBILITY_KEY))
    .limit(1)
  const value = row?.value
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  return (value as Record<string, unknown>)[moduleKey] === false
}
