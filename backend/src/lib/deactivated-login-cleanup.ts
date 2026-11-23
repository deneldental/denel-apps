/**
 * The logins of staff who were deactivated, suspended or deleted before "deactivated means
 * deactivated" (Task 4.8) — found, and with `apply` suspended (audit 2, L2-2).
 *
 * From Task 4.8 on, deactivating, suspending or deleting a staff record suspends its login in the
 * same transaction (lib/staff-status.ts). That does nothing for a record that was ALREADY
 * deactivated: the production database was filled from the legacy snapshot, and password sign-in to
 * the portal and the HR app reads only `user.banned`, so such a person can still sign in. The script
 * `src/scripts/suspend-deactivated-staff-logins.ts` runs this once.
 *
 *   - A login is a candidate when it has at least one staff record that is inactive, suspended or
 *     deleted and it is not suspended now (`isAccountDisabled`: a suspension that has lapsed is not in
 *     force).
 *   - When EVERY staff record of the login is inactive, suspended or deleted it is suspended — by
 *     `cutOffLogin`, the very function a deactivation uses: the suspension, the trust of every phone,
 *     every session — in its own transaction.
 *   - When the login ALSO has an active, undeleted record (a duplicate, a re-hire) nothing is
 *     touched: suspending it would lock out someone who is employed. It is listed, by staff ID, for an
 *     Administrator to decide.
 *   - A login that is an Administrator (`roleId` or Better Auth's `role` is `admin`) is never touched
 *     either: a named Administrator whose staff record was set inactive would be locked out, and the
 *     report holds staff IDs only, so whoever runs it could not tell. It is listed, by staff ID, for
 *     an Administrator to decide (final review R1-7).
 *   - It changes nothing it is not asked to (`apply` false is a dry run), and a second run finds
 *     nothing: the logins it suspended are suspended.
 *
 * The report holds staff IDs and counts only. It reads no name, number or e-mail, and the internal
 * login id never leaves this module, so nothing a person could be recognised by reaches the screen
 * of whoever runs it. A failure is reported by the staff IDs of the login it happened to; the
 * database's own message (which can carry the values it was handling) is not kept.
 */

import { eq, isNotNull } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type * as schema from '../db/schema'
import { staff, user } from '../db/schema'
import { isAccountDisabled } from './account-sessions'
import { cutOffLogin } from './staff-status'

type Db = NodePgDatabase<typeof schema>

/** One login and its staff records, as the clean-up reads them. */
interface Login {
  userId: string
  staffIds: string[]
  /** At least one staff record is inactive, suspended or deleted. */
  anyDead: boolean
  /** At least one staff record is active and not deleted. */
  anyLive: boolean
  /** The login is suspended now. */
  suspended: boolean
  /** The login is an Administrator (`roleId` or Better Auth's `role`). */
  administrator: boolean
}

export interface CleanupReport {
  /** Logins whose staff records are ALL inactive, suspended or deleted, and that are not suspended. */
  toSuspend: Array<{ staffIds: string[] }>
  /** Logins with a dead record AND a live one, or that are an Administrator: left for a decision. */
  leftAlone: Array<{ staffIds: string[] }>
  /** Logins suspended by this run (always 0 for a dry run). */
  suspended: number
  /** Logins that were no longer candidates when their turn came (a record was reactivated). */
  skipped: number
  /**
   * Logins whose suspension failed, by staff ID, with the kind of failure (a Postgres code such as
   * 40P01, else the error's name); the rest were still done.
   */
  failed: Array<{ staffIds: string[]; reason: string }>
}

/** Every login with a staff record, with what the records say about it; one login → one entry. */
async function readLogins(db: Pick<Db, 'select'>, onlyLogin?: string): Promise<Login[]> {
  const rows = await db
    .select({
      userId: staff.userId,
      staffId: staff.staffId,
      status: staff.status,
      deletedAt: staff.deletedAt,
      banned: user.banned,
      banExpires: user.banExpires,
      role: user.role,
      roleId: user.roleId,
    })
    .from(staff)
    .innerJoin(user, eq(user.id, staff.userId))
    .where(onlyLogin ? eq(staff.userId, onlyLogin) : isNotNull(staff.userId))

  const logins = new Map<string, Login>()
  for (const r of rows) {
    if (!r.userId) continue
    const dead = r.status !== 'active' || r.deletedAt !== null
    const login = logins.get(r.userId) ?? {
      userId: r.userId,
      staffIds: [],
      anyDead: false,
      anyLive: false,
      suspended: isAccountDisabled(r),
      administrator: r.role === 'admin' || r.roleId === 'admin',
    }
    login.staffIds.push(r.staffId)
    if (dead) login.anyDead = true
    else login.anyLive = true
    logins.set(r.userId, login)
  }
  return [...logins.values()]
}

/** Why a login failed, without anything the database said about the values it was handling. */
function reasonOf(err: unknown): string {
  const e = err as { code?: unknown; cause?: { code?: unknown }; name?: unknown } | null
  const code = e?.cause?.code ?? e?.code
  return typeof code === 'string' ? code : typeof e?.name === 'string' ? e.name : 'Error'
}

/** A candidate: a dead record, and not suspended now. */
const isCandidate = (l: Login) => l.anyDead && !l.suspended

/**
 * Find the logins that still sign in although a staff record of theirs is dead and, with `apply`,
 * suspend the ones whose every record is dead. See the header for the rules.
 */
export async function suspendDeactivatedLogins(
  db: Db,
  { apply }: { apply: boolean }
): Promise<CleanupReport> {
  const candidates = (await readLogins(db)).filter(isCandidate)
  const doomed = candidates.filter((l) => !l.anyLive && !l.administrator)
  const report: CleanupReport = {
    toSuspend: doomed.map((l) => ({ staffIds: l.staffIds })),
    leftAlone: candidates
      .filter((l) => l.anyLive || l.administrator)
      .map((l) => ({ staffIds: l.staffIds })),
    suspended: 0,
    skipped: 0,
    failed: [],
  }
  if (!apply) return report

  for (const login of doomed) {
    try {
      const done = await db.transaction(async (tx) => {
        // The login's records, read again inside its own transaction: an Administrator may have
        // reactivated one since the first look, and nobody who is employed is to be locked out.
        const [now] = await readLogins(tx, login.userId)
        if (!now || !isCandidate(now) || now.anyLive || now.administrator) return false
        await cutOffLogin(tx, login.userId)
        return true
      })
      if (done) report.suspended++
      else report.skipped++
    } catch (err) {
      report.failed.push({ staffIds: login.staffIds, reason: reasonOf(err) })
    }
  }
  return report
}
