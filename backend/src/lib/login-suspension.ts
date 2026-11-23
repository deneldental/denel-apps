/**
 * Who holds a login's suspension, when a record being deactivated put it there (Task 4.8).
 *
 * Two kinds of record decide whether their person may sign in: a STAFF record (lib/staff-status.ts:
 * deactivated, suspended or deleted) and a SPECIALIST record (lib/specialist-status.ts:
 * deactivated). Neither flag is read on the password sign-in path — only `user.banned` is (Better
 * Auth refuses a banned account a new session, and lib/rbac.ts refuses it on every session read,
 * lib/account-sessions.ts) — so each side suspends the login itself, marked with its own reason.
 *
 * The rules, shared so the two sides cannot drift:
 *   - A side suspends a login that is not suspended. One that already is — by an administrator,
 *     by offboarding, by the other side — is left exactly as it is: one reason per login.
 *   - A side lifts only a suspension with its own reason, and only when nothing else still needs
 *     it. Another record of the same side that is still deactivated keeps it. A record of the
 *     OTHER side that is still deactivated takes it over: the reason becomes that side's, so its
 *     reactivation lifts it later. (A person can be both: `staff.userId` and `specialists.userId`
 *     may be the same login.)
 *   - Any other reason is never touched by either side. Offboarding writes its own
 *     (`OFFBOARDED_BAN_REASON`), so neither side can mistake an offboarded login for its own.
 *
 * Every function here takes the caller's transaction, and locks the login's row first, so two
 * records of one person changing at the same moment take turns rather than both deciding from the
 * state before the other.
 */

import { LOGIN_SUSPENSION_SENTENCES } from '@denel/rbac'
import { and, eq, isNotNull, ne, notExists, or, sql } from 'drizzle-orm'
import { specialists, staff, user } from '../db/schema'
import { type DbLike, isAccountDisabled } from './account-sessions'

/** Stored in `user.banReason` by a staff record's deactivation, suspension or deletion. */
export const STAFF_DEACTIVATED_BAN_REASON = 'Staff deactivated'
/** Stored in `user.banReason` by a specialist's deactivation. */
export const SPECIALIST_DEACTIVATED_BAN_REASON = 'Specialist deactivated'
/** Stored in `user.banReason` by offboarding (routes/access-management.ts): final, neither side's. */
export const OFFBOARDED_BAN_REASON = 'Offboarded'

/** The two kinds of record that suspend their person's login. */
export type SuspendingSide = 'staff' | 'specialist'

/**
 * Who a login's suspension belongs to: a staff record, a specialist record, or anything else (an
 * administrator's decision, offboarding, a reason nobody wrote down).
 */
export type SuspensionHolder = 'staff-record' | 'specialist' | 'other'

/** What a change to a record did to its person's login, as the routes report it to the screens. */
export interface LoginOutcome {
  /** `none`: the record has no login. `suspended`: it cannot sign in. `open`: it can. */
  state: 'none' | 'suspended' | 'open'
  /** This change suspended the login, or lifted its suspension. */
  changed: boolean
  /** Whose the suspension is, while there is one; null otherwise. */
  heldBy: SuspensionHolder | null
}

export const NO_LOGIN: LoginOutcome = { state: 'none', changed: false, heldBy: null }

const REASON: Record<SuspendingSide, string> = {
  staff: STAFF_DEACTIVATED_BAN_REASON,
  specialist: SPECIALIST_DEACTIVATED_BAN_REASON,
}
const HOLDER: Record<SuspendingSide, SuspensionHolder> = {
  staff: 'staff-record',
  specialist: 'specialist',
}
const OTHER_SIDE: Record<SuspendingSide, SuspendingSide> = {
  staff: 'specialist',
  specialist: 'staff',
}

function holderOf(banReason: string | null): SuspensionHolder {
  if (banReason === STAFF_DEACTIVATED_BAN_REASON) return 'staff-record'
  if (banReason === SPECIALIST_DEACTIVATED_BAN_REASON) return 'specialist'
  return 'other'
}

/**
 * What the Access screens say about this login: one of `LOGIN_SUSPENSION_SENTENCES`, by what
 * suspended it, or null when it is not suspended (a lapsed suspension is not in force). Only the
 * sentence leaves the server, never the stored reason — an administrator may have written their own.
 */
export function suspensionSentence(login: {
  banned?: boolean | null
  banReason?: string | null
  banExpires?: Date | null
}): string | null {
  if (!isAccountDisabled(login)) return null
  if (login.banReason === OFFBOARDED_BAN_REASON) return LOGIN_SUSPENSION_SENTENCES.offboarded
  if (login.banReason === STAFF_DEACTIVATED_BAN_REASON) {
    return LOGIN_SUSPENSION_SENTENCES.staffRecord
  }
  if (login.banReason === SPECIALIST_DEACTIVATED_BAN_REASON) {
    return LOGIN_SUSPENSION_SENTENCES.specialist
  }
  return LOGIN_SUSPENSION_SENTENCES.other
}

/** The login's suspension, its row locked until the transaction ends. Null when there is no login. */
export async function lockLogin(db: DbLike, userId: string) {
  const [login] = await db
    .select({ banned: user.banned, banReason: user.banReason, banExpires: user.banExpires })
    .from(user)
    .where(eq(user.id, userId))
    .for('update')
  return login ?? null
}

/** A record's login changed between reading it and locking it, again on the second try. */
export class LoginMovedError extends Error {
  constructor() {
    super("This record's login changed while it was being updated. Please try again.")
    this.name = 'LoginMovedError'
  }
}

/**
 * Run `work` in a transaction that takes the lock order every writer of a login shares: the
 * login's row first, then the record's own row (audit 2, L2-6).
 *
 * Offboarding (routes/access-management.ts) writes `user` first and the staff record second, and the
 * functions above lock the login first too. A function that locked the RECORD first and reached the
 * login second took the other half of a cycle: two administrators acting on one person within a
 * second — one offboarding, one deactivating — each held what the other wanted next, and Postgres
 * killed one with 40P01 (a 500 and a rolled-back change).
 *
 * The record's `userId` is read first WITHOUT a lock, only to know which login to lock. Once both
 * are locked it is read again: if it moved in between (the record was linked to another login), the
 * attempt is rolled back — releasing both locks, and a nested transaction's savepoint does the same
 * — and tried once more with the new login first; a second move gives up with `LoginMovedError`.
 */
export async function lockLoginThenRecord<R extends { userId: string | null }, T>(
  db: DbLike,
  record: {
    /** The record's login, read without a lock; `undefined` when there is no such record. */
    peekLogin: (tx: DbLike) => Promise<string | null | undefined>
    /** Locks the record and reads it; null when it is gone. */
    lock: (tx: DbLike) => Promise<R | null>
  },
  work: (tx: DbLike, locked: R) => Promise<T>
): Promise<T | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const peeked = await record.peekLogin(tx)
        if (peeked === undefined) return null
        if (peeked) await lockLogin(tx, peeked)
        const locked = await record.lock(tx)
        if (!locked) return null
        if ((locked.userId ?? null) !== peeked) throw new LoginMovedError()
        return work(tx, locked)
      })
    } catch (err) {
      if (err instanceof LoginMovedError && attempt === 0) continue
      throw err
    }
  }
}

/** Does a staff record of this login keep it suspended: one that is inactive, suspended or deleted? */
export async function staffRecordHolds(db: DbLike, userId: string): Promise<boolean> {
  const rows = await db
    .select({ id: staff.id })
    .from(staff)
    .where(
      and(eq(staff.userId, userId), or(ne(staff.status, 'active'), isNotNull(staff.deletedAt)))
    )
    .limit(1)
  return rows.length > 0
}

/**
 * Does a specialist record of this login keep it suspended: one that was deactivated?
 *
 * Except one the HR profile's "clinical practitioner" switch retired: turning that switch off
 * deactivates the person's specialist record without suspending their login — they stay on as
 * non-clinical staff — so it must not hold a suspension it never made. Such a record is linked to a
 * staff record (either way round) whose switch is off.
 */
export async function specialistRecordHolds(db: DbLike, userId: string): Promise<boolean> {
  const retiredByClinicalSwitch = db
    .select({ one: sql`1` })
    .from(staff)
    .where(
      and(
        or(eq(staff.id, specialists.staffId), eq(staff.specialistId, specialists.id)),
        eq(staff.isClinicalPractitioner, false)
      )
    )
  const rows = await db
    .select({ id: specialists.id })
    .from(specialists)
    .where(
      and(
        eq(specialists.userId, userId),
        eq(specialists.isActive, false),
        notExists(retiredByClinicalSwitch)
      )
    )
    .limit(1)
  return rows.length > 0
}

const HOLDS: Record<SuspendingSide, (db: DbLike, userId: string) => Promise<boolean>> = {
  staff: staffRecordHolds,
  specialist: specialistRecordHolds,
}

/**
 * A record of `side` was deactivated: suspend its login with that side's reason — unless it is
 * already suspended, which is left exactly as it is (and said in the outcome). Ending its sessions
 * is the caller's, in the same transaction: a suspension stops the next sign-in, not the sessions
 * already open.
 */
export async function suspendLogin(
  db: DbLike,
  userId: string,
  side: SuspendingSide
): Promise<LoginOutcome> {
  const login = await lockLogin(db, userId)
  if (!login) return NO_LOGIN
  // `isAccountDisabled`, not the bare flag: a suspension that has lapsed is not in force, and the
  // person could sign in under it.
  if (isAccountDisabled(login)) {
    return { state: 'suspended', changed: false, heldBy: holderOf(login.banReason) }
  }
  await db
    .update(user)
    .set({ banned: true, banReason: REASON[side], banExpires: null, updatedAt: new Date() })
    .where(eq(user.id, userId))
  return { state: 'suspended', changed: true, heldBy: HOLDER[side] }
}

/**
 * A record of `side` was reactivated: lift the login's suspension if it is that side's own and
 * nothing else needs it; hand it to the other side if only that side still does; keep it if
 * another record of the same side still does. A suspension that is not this side's is never
 * touched. Call it after the record's own change, in the same transaction, so the record itself
 * is no longer counted (unless it is deleted, which keeps its login suspended).
 */
export async function releaseLogin(
  db: DbLike,
  userId: string,
  side: SuspendingSide
): Promise<LoginOutcome> {
  const login = await lockLogin(db, userId)
  if (!login) return NO_LOGIN
  if (!isAccountDisabled(login)) return { state: 'open', changed: false, heldBy: null }
  if (login.banReason !== REASON[side]) {
    return { state: 'suspended', changed: false, heldBy: holderOf(login.banReason) }
  }
  if (await HOLDS[side](db, userId)) {
    return { state: 'suspended', changed: false, heldBy: HOLDER[side] }
  }
  const other = OTHER_SIDE[side]
  if (await HOLDS[other](db, userId)) {
    await db
      .update(user)
      .set({ banReason: REASON[other], updatedAt: new Date() })
      .where(eq(user.id, userId))
    return { state: 'suspended', changed: false, heldBy: HOLDER[other] }
  }
  await db
    .update(user)
    .set({ banned: false, banReason: null, banExpires: null, updatedAt: new Date() })
    .where(eq(user.id, userId))
  return { state: 'open', changed: true, heldBy: null }
}
