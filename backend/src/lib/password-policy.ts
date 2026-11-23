/**
 * One password policy, applied at every place a password can be set (L9).
 *
 * The rule itself lives in `@denel/utils` (packages/utils/src/password-policy.ts), so the
 * screens that ask for a password run the very function the routes do (production
 * walkthrough P1-16). It is re-exported here for the routes, and Better Auth's own
 * password endpoints get it from the `before` hook in src/auth.ts.
 *
 * What stays here is the part that needs the stored hash: refusing to set a password
 * back to the current one.
 */

import { verifyPassword } from './password'

export {
  checkPasswordPolicy,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  type PasswordPolicyResult,
} from '@denel/utils'

/**
 * True when the candidate is the account's current password.
 *
 * Without this, a reset can set the password back to what it already was — so
 * an admin resetting a suspected-compromised account, or a user working through
 * a forced change, can end up exactly where they started while everything
 * reports success.
 */
export async function isSameAsCurrent(
  candidate: string,
  currentHash: string | null
): Promise<boolean> {
  if (!currentHash) return false
  try {
    return await verifyPassword({ hash: currentHash, password: candidate })
  } catch {
    return false
  }
}
