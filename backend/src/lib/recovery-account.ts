/**
 * The recovery administrator: the account `seed-admin.ts` creates and keeps reachable (audit 2,
 * L2-13).
 *
 * The seed re-syncs that account's password from `SEED_ADMIN_PASSWORD` on every production deploy,
 * so a password someone sets for it in My profile is silently undone by the next deploy ("Invalid
 * email or password" the morning after). Forcing a change of its first password (P1-03) was left out
 * precisely because this account is the way back in, so the screens say so instead: the permissions
 * payload (`GET /api/auth/permissions`) carries `recoveryAccount` for the signed-in person, and My
 * profile shows a note beside the password form. Only the yes or no is sent, never the address.
 *
 * Which account it is comes from the same setting the seed reads, `SEED_ADMIN_EMAIL`. Logins are
 * stored trimmed and lower-cased (lib/normalize-email.ts), so the comparison is too.
 */

import { env } from '../config/env'

/**
 * What `seed-admin.ts` falls back to when `SEED_ADMIN_EMAIL` is not set. The seed script is its own
 * entry point (it does not import this module); tests/unit/recovery-account.test.ts keeps the two
 * the same.
 */
export const DEFAULT_SEED_ADMIN_EMAIL = 'admin@deneldental.com'

/** Is this the seeded administrator's address? Capitals and surrounding spaces do not matter. */
export function isRecoveryAccount(email: string | null | undefined): boolean {
  if (!email) return false
  const seeded = (env.SEED_ADMIN_EMAIL || DEFAULT_SEED_ADMIN_EMAIL).trim().toLowerCase()
  return email.trim().toLowerCase() === seeded
}
