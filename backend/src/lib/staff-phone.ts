/**
 * Which staff record a phone number belongs to, for the flows that text a code to it.
 *
 * Only an active, undeleted staff record with a login answers to a number: the Team app's phone
 * sign-in (routes/staff-auth.ts) and the text-code password reset behind the portal's and the HR
 * app's "Forgot password?" (routes/staff-portal.ts). An unknown number, an inactive, suspended or
 * deleted record, or a record with no login, is nobody — the caller answers the same generic
 * sentence and texts nothing. Moved here from staff-auth.ts (Task 4.8, fix round 1) so the reset,
 * which looked the number up in every record whatever its status and so still texted deactivated
 * people, follows the sign-in's rule from one copy.
 */

import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import type { getDb } from '../db'
import { staff, user } from '../db/schema'
import { DEFAULT_COUNTRY_CODE } from './constants'
import { logError } from './logger'
import { formatPhoneNumber } from './utils/phone'

type StaffRow = typeof staff.$inferSelect
type UserRow = typeof user.$inferSelect

/**
 * A staff record's phone as `formatPhoneNumber` writes it, worked out by the database: keep the
 * digits; if they start with the country code they are the number; a leading 0 becomes the code;
 * anything else gets the code in front. The same steps, so a number written any way a person
 * typed it (`024 123 4567`, `+233-24-123-4567`, `(024) 123-4567`, `241234567`) meets the one
 * form the caller looks for. `[^0-9]` and not `\D` because Postgres's `\D` also treats other
 * scripts' digits as digits, which JavaScript's does not.
 */
function normalisedPhoneSql() {
  const digits = sql`regexp_replace(${staff.phone}, '[^0-9]', '', 'g')`
  return sql`CASE WHEN ${digits} LIKE ${`${DEFAULT_COUNTRY_CODE}%`} THEN ${digits} WHEN ${digits} LIKE '0%' THEN ${DEFAULT_COUNTRY_CODE} || substr(${digits}, 2) ELSE ${DEFAULT_COUNTRY_CODE} || ${digits} END`
}

/**
 * The active, non-deleted staff member (with a linked login) whose phone normalizes to
 * `normalizedPhone` (`formatPhoneNumber`). Phone is intended to be 1:1 with staff. Exactly one match
 * resolves; zero or MORE THAN ONE resolves to null.
 *
 * Ambiguity is refused rather than tie-broken. Until the uniqueness constraint lands (Phase 4) a
 * duplicate number used to resolve silently to the oldest row — which in practice was an account
 * with no `pwa` interface scope, so the user got an unexplainable "no access" wall instead of a
 * diagnosable failure. The caller now sees the same generic answer as an unknown number (no
 * enumeration, no hint about who collided); the colliding staff IDs go to the server log.
 *
 * The database does the matching (audit 2, L2-10). This is called on every request to the two
 * unauthenticated forgot-password routes, and it used to read every active staff record joined to
 * its login — full rows, megabytes at a few thousand staff — to compare one phone number in
 * JavaScript. Now the WHERE keeps only the records whose number normalises to this one, a few
 * small columns of those are read, and the full rows are loaded for the ONE that matches.
 *
 * The status, the deletion and the number are checked on what comes back as well as in the query,
 * so a change to the query can never let an inactive record answer.
 */
export async function findActiveStaffByPhone(
  db: ReturnType<typeof getDb>,
  normalizedPhone: string
): Promise<{ staff: StaffRow; user: UserRow } | null> {
  if (!normalizedPhone) return null

  const candidates = (
    await db
      .select({
        id: staff.id,
        staffId: staff.staffId,
        phone: staff.phone,
        userId: staff.userId,
        status: staff.status,
        deletedAt: staff.deletedAt,
      })
      .from(staff)
      .where(
        and(
          eq(staff.status, 'active'),
          isNull(staff.deletedAt),
          isNotNull(staff.userId),
          sql`${normalisedPhoneSql()} = ${normalizedPhone}`
        )
      )
  ).filter(
    (r) =>
      r.status === 'active' &&
      !r.deletedAt &&
      !!r.userId &&
      formatPhoneNumber(r.phone) === normalizedPhone
  )

  if (candidates.length > 1) {
    logError(new Error('Ambiguous staff phone — sign-in refused'), {
      scope: 'staff-auth',
      phoneSuffix: normalizedPhone.slice(-4),
      staffIds: candidates.map((m) => m.staffId),
    })
    return null
  }
  const match = candidates[0]
  if (!match) return null

  const [row] = await db
    .select({ staff, user })
    .from(staff)
    .innerJoin(user, eq(user.id, staff.userId))
    .where(eq(staff.id, match.id))
    .limit(1)
  if (
    !row ||
    row.staff.status !== 'active' ||
    row.staff.deletedAt ||
    formatPhoneNumber(row.staff.phone) !== normalizedPhone
  ) {
    return null
  }
  return row
}
