/**
 * Deactivating and reactivating a specialist.
 *
 * `specialists.isActive` only controls scheduling and the kiosk: it hides a
 * doctor from the appointment dropdown. Nothing on the sign-in path reads it,
 * so flipping the flag alone leaves a "deactivated" doctor able to sign in with
 * full access to patient records. lib/account-sessions.ts documents that exact
 * failure (H5: "a deactivated doctor kept their portal session"), so
 * deactivation here also suspends the linked login and ends its sessions —
 * through that module's primitives, not a reimplementation.
 *
 * Reactivation undoes only what deactivation did. A login that was suspended
 * for some other reason (an admin banned it in Access Management) stays
 * suspended: we recognise our own suspension by its reason string and never
 * overwrite someone else's. And a person who is also a staff member whose staff
 * record is still deactivated stays suspended too — the suspension is handed to
 * the staff side, whose reactivation lifts it (Task 4.8). The rules both sides
 * share are in lib/login-suspension.ts; the staff side is lib/staff-status.ts.
 */

import { eq } from 'drizzle-orm'
import type { DB } from '../db'
import { specialists } from '../db/schema'
import { revokeAllSessionsForUser } from './account-sessions'
import {
  type LoginOutcome,
  lockLoginThenRecord,
  NO_LOGIN,
  releaseLogin,
  suspendLogin,
} from './login-suspension'

/** Stored in `user.banReason`; how reactivation knows the suspension is ours. */
export { SPECIALIST_DEACTIVATED_BAN_REASON } from './login-suspension'

export interface SpecialistStatusResult {
  specialistId: string
  isActive: boolean
  /** The login was suspended / restored by this call (false when there is none). */
  loginChanged: boolean
  /**
   * What this change left of the person's login, for the screen to say (UX-21): `none` when the
   * specialist has no login; `suspended` when they cannot sign in, and `heldBy` says whose the
   * closing is (this specialist record, a staff record of the same person, or something else such as
   * offboarding); `open` when they can. `changed` is this call's own part, and `loginChanged` is the
   * same flag under its older name. The staff routes answer the same shape.
   */
  login: LoginOutcome
}

/**
 * Set a specialist active or inactive, and keep their login in step.
 * Returns null when the specialist doesn't exist. Idempotent.
 *
 * `db` may already be a transaction (drizzle nests as a SAVEPOINT).
 *
 * Lock order (audit 2, L2-6): the login's row first, then the specialist's — the order offboarding
 * and the staff side write in (lockLoginThenRecord), so no two of them can wait for each other.
 */
export async function setSpecialistActive(
  db: DB,
  specialistId: string,
  active: boolean
): Promise<SpecialistStatusResult | null> {
  return lockLoginThenRecord(
    db,
    {
      // Without a lock: only to learn whose login to lock first.
      peekLogin: async (tx) => {
        const [row] = await tx
          .select({ userId: specialists.userId })
          .from(specialists)
          .where(eq(specialists.id, specialistId))
        return row ? row.userId : undefined
      },
      lock: async (tx) => {
        const [spec] = await tx
          .select({ id: specialists.id, userId: specialists.userId })
          .from(specialists)
          .where(eq(specialists.id, specialistId))
          .for('update')
        return spec ?? null
      },
    },
    async (tx, spec) => {
      await tx
        .update(specialists)
        .set({ isActive: active, updatedAt: new Date() })
        .where(eq(specialists.id, specialistId))

      let login: LoginOutcome = NO_LOGIN
      if (spec.userId) {
        if (active) {
          login = await releaseLogin(tx, spec.userId, 'specialist')
        } else {
          login = await suspendLogin(tx, spec.userId, 'specialist')
          // Sessions end on every deactivation, even if an admin had already banned
          // the login — a ban alone doesn't close sessions that were open before it.
          await revokeAllSessionsForUser(tx, spec.userId)
        }
      }

      return { specialistId, isActive: active, loginChanged: login.changed, login }
    }
  )
}
