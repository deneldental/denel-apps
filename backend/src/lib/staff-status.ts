/**
 * Deactivating, suspending, reactivating and deleting a staff record — with its login (Task 4.8,
 * "Deactivated means deactivated").
 *
 * `staff.status` and `staff.deletedAt` close the Team app (its phone sign-in looks only for an
 * active, undeleted record) and the kiosk, but nothing on the password sign-in path reads them. So
 * deactivating a Receptionist, an HR Administrator or a trainer ended their sessions and they
 * signed straight back in to the portal or the HR app: only `user.banned` stops that, and nothing
 * here set it. The HR screen's "Deactivate" promised more than it did.
 *
 * Like a deactivated specialist (lib/specialist-status.ts, the model), deactivating, suspending or
 * deleting a record now suspends its login with the staff side's reason, then ends the trust of the
 * phones of every staff record of that login (trust is stored per record, and `staff.userId` is not
 * unique) and every session it holds (lib/account-sessions.ts) — all in the record's own
 * transaction. Reactivating lifts only that suspension, and only when nothing else needs it; the
 * rules, and why, are in lib/login-suspension.ts. A record with no login changes nothing but the
 * record.
 *
 * Both functions take a database or a transaction (drizzle nests the latter as a SAVEPOINT). After
 * the outermost transaction commits, the caller clears the session cache once more
 * (`invalidateSessionCache`): a request read between the revocation and the commit could have put a
 * session back in it.
 */

import type { StaffStatus } from '@denel/types'
import { eq } from 'drizzle-orm'
import { staff } from '../db/schema'
import { type DbLike, revokeAllSessionsForUser } from './account-sessions'
import {
  type LoginOutcome,
  lockLoginThenRecord,
  NO_LOGIN,
  releaseLogin,
  suspendLogin,
} from './login-suspension'
import { revokeTrustedDevicesOfLogin } from './staff-trusted-device'

export { STAFF_DEACTIVATED_BAN_REASON } from './login-suspension'

export interface StaffStatusResult {
  staffId: string
  status: StaffStatus
  /** The record is (or already was) deleted. */
  deleted: boolean
  /** What happened to the person's login. */
  login: LoginOutcome
}

/**
 * The record acted on, in the lock order every writer of a login shares (the login's row first,
 * then this record's; see `lockLoginThenRecord`), and `work` run inside that transaction.
 */
function withRecordLocked<T>(
  db: DbLike,
  staffId: string,
  work: (
    tx: DbLike,
    record: { id: string; userId: string | null; deletedAt: Date | null }
  ) => Promise<T>
): Promise<T | null> {
  return lockLoginThenRecord(
    db,
    {
      // Without a lock: only to learn whose login to lock first.
      peekLogin: async (tx) => {
        const [row] = await tx
          .select({ userId: staff.userId })
          .from(staff)
          .where(eq(staff.id, staffId))
        return row ? row.userId : undefined
      },
      lock: async (tx) => {
        const [record] = await tx
          .select({ id: staff.id, userId: staff.userId, deletedAt: staff.deletedAt })
          .from(staff)
          .where(eq(staff.id, staffId))
          .for('update')
        return record ?? null
      },
    },
    work
  )
}

/**
 * Cut the login off: suspend it (unless something already has), then end the trust of every phone
 * of the login before its sessions (review M1 of Task 4.5: a trusted phone told its session has
 * ended must find no trust left to sign straight back in with). Also what the one-off
 * `suspend-deactivated-staff-logins` script does for each login it finds
 * (lib/deactivated-login-cleanup.ts), so the two cannot drift.
 */
export async function cutOffLogin(db: DbLike, userId: string): Promise<LoginOutcome> {
  const login = await suspendLogin(db, userId, 'staff')
  await revokeTrustedDevicesOfLogin(db, userId)
  await revokeAllSessionsForUser(db, userId)
  return login
}

/**
 * Set a staff record's status and keep its login in step: `inactive` or `suspended` cuts the login
 * off, `active` releases it. Returns null when there is no such record. Idempotent.
 */
export async function setStaffStatus(
  db: DbLike,
  staffId: string,
  status: StaffStatus
): Promise<StaffStatusResult | null> {
  return withRecordLocked(db, staffId, async (tx, record) => {
    await tx.update(staff).set({ status, updatedAt: new Date() }).where(eq(staff.id, staffId))

    let login: LoginOutcome = NO_LOGIN
    if (record.userId) {
      login =
        status === 'active'
          ? await releaseLogin(tx, record.userId, 'staff')
          : await cutOffLogin(tx, record.userId)
    }
    return { staffId, status, deleted: record.deletedAt !== null, login }
  })
}

/**
 * Delete a staff record — softly: it is archived (`deletedAt`), never removed, because documents,
 * requests, attendance, payslips and training hang off it — and cut its login off as a
 * deactivation does. Returns null when there is no such record.
 */
export async function softDeleteStaff(
  db: DbLike,
  staffId: string,
  deletedById: string
): Promise<StaffStatusResult | null> {
  return withRecordLocked(db, staffId, async (tx, record) => {
    const now = new Date()
    await tx
      .update(staff)
      .set({ deletedAt: now, deletedById, status: 'inactive', updatedAt: now })
      .where(eq(staff.id, staffId))

    const login = record.userId ? await cutOffLogin(tx, record.userId) : NO_LOGIN
    return { staffId, status: 'inactive', deleted: true, login }
  })
}
