/**
 * P1-25 — the sessions a person holds, as the staff page's Sessions tab lists and ends them
 * (production walkthrough, Task 4.5).
 *
 * Every sign-in is a Better Auth `session` row: the portal, the HR app and reports sign in with an
 * e-mail and a password, the Team app with a phone number and a text code (lib/issue-session.ts),
 * and the kiosk hands an operator one after a PIN. Since migration 0237 a new row records its app
 * (`appScope`, stamped in auth.ts); a row made before it has none and is listed with `app: null`.
 * The legacy `staff_sessions` table is no longer written by any flow, so it is not listed.
 *
 * Two rules every function here keeps:
 *   - a session's TOKEN is the credential its cookie carries: it is never selected, so nothing
 *     built from these answers (a response, a log line, an audit entry) can carry it;
 *   - a session is looked up and ended only together with its owner's id, so an id that belongs to
 *     anyone else matches nothing.
 */
import { SESSION_LIST_LIMIT } from '@denel/utils'
import { and, count, desc, eq, gt, inArray, ne, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { getAuth } from '../auth'
import * as schema from '../db/schema'
import { invalidateSessionCache } from '../rbac/session-cache'
import type { DbLike } from './account-sessions'
import { getCurrentUser } from './rbac'
import { isSessionApp, type SessionApp } from './session-app'
import type { HonoEnv } from './types'

/** One signed-in device, as the Sessions tab shows it. Never the token. */
export interface UserSessionView {
  id: string
  /** The app it was signed in to; null for a session made before migration 0237. */
  app: SessionApp | null
  userAgent: string | null
  ipAddress: string | null
  createdAt: Date
  /** Better Auth's `updatedAt`: refreshed when the session is used, at most once a day. */
  lastActiveAt: Date
  expiresAt: Date
  /** The session the request asking is using. */
  isCurrent: boolean
}

/**
 * The most a list carries (review M12): the most recently active ones. Counts stay small in
 * practice, but a kiosk unlock that is never locked again leaves a seven-day row each time. One
 * number, in `@denel/utils`, so the screens' "Showing the 200 most recent sign-ins." says what this does.
 */
export { SESSION_LIST_LIMIT }

/**
 * The refusal when the session a request is using cannot be told (`getCurrentSessionId` is null):
 * nothing is signed out then, rather than risk ending it. The staff page's Sessions tab and My
 * profile answer it the same way: `409 { code: 'CURRENT_SESSION_UNKNOWN' }`.
 */
export const CURRENT_SESSION_UNKNOWN_ERROR =
  'Could not tell which session you are using now, so nothing was signed out. Reload the page and try again.'

/** The person's live sessions, most recently active first, at most `SESSION_LIST_LIMIT`. */
export async function listUserSessions(
  db: DbLike,
  userId: string,
  currentSessionId: string | null
): Promise<UserSessionView[]> {
  const rows = await db
    .select({
      id: schema.session.id,
      appScope: schema.session.appScope,
      userAgent: schema.session.userAgent,
      ipAddress: schema.session.ipAddress,
      createdAt: schema.session.createdAt,
      updatedAt: schema.session.updatedAt,
      expiresAt: schema.session.expiresAt,
    })
    .from(schema.session)
    .where(and(eq(schema.session.userId, userId), gt(schema.session.expiresAt, new Date())))
    .orderBy(desc(schema.session.updatedAt))
    .limit(SESSION_LIST_LIMIT)

  // Built field by field: whatever else a row carried stays here.
  return rows.map((row) => ({
    id: row.id,
    app: isSessionApp(row.appScope) ? row.appScope : null,
    // Better Auth stores "" where it had no headers to read them from.
    userAgent: row.userAgent || null,
    ipAddress: row.ipAddress || null,
    createdAt: row.createdAt,
    lastActiveAt: row.updatedAt,
    expiresAt: row.expiresAt,
    isCurrent: currentSessionId !== null && row.id === currentSessionId,
  }))
}

/** How many live sessions the person holds, all of them (the list stops at its limit). */
export async function countLiveSessions(db: DbLike, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(schema.session)
    .where(and(eq(schema.session.userId, userId), gt(schema.session.expiresAt, new Date())))
  return Number(row?.n ?? 0)
}

/**
 * One of the person's sessions, or null. Looked up by the session id AND the person's own id, and
 * the row read back is checked for both too, so an id that belongs to someone else is never
 * treated as theirs, whatever the database hands back. Never the token.
 */
export async function findUserSession(
  db: DbLike,
  userId: string,
  sessionId: string
): Promise<{ id: string; app: SessionApp | null } | null> {
  const [row] = await db
    .select({
      id: schema.session.id,
      userId: schema.session.userId,
      appScope: schema.session.appScope,
    })
    .from(schema.session)
    .where(and(eq(schema.session.id, sessionId), eq(schema.session.userId, userId)))
    .limit(1)
  if (!row || row.id !== sessionId || row.userId !== userId) return null
  return { id: row.id, app: isSessionApp(row.appScope) ? row.appScope : null }
}

/**
 * End one of the person's sessions. Null when they have no session with that id — which is also
 * the answer for an id that belongs to someone else. Its cookie stops working on the next request:
 * the cross-request session cache is cleared too.
 */
export async function revokeUserSession(
  db: DbLike,
  userId: string,
  sessionId: string
): Promise<{ id: string; app: SessionApp | null } | null> {
  const [ended] = await db
    .delete(schema.session)
    .where(and(eq(schema.session.id, sessionId), eq(schema.session.userId, userId)))
    .returning({ id: schema.session.id, appScope: schema.session.appScope })
  invalidateSessionCache()
  if (!ended) return null
  return { id: ended.id, app: isSessionApp(ended.appScope) ? ended.appScope : null }
}

/**
 * "Sign out everywhere" for yourself: end every session of the person except `keepSessionId` (the
 * one they are using), across every mechanism `revokeAllSessionsForUser` covers — Better Auth rows,
 * the legacy staff sessions, and the kiosk operator tokens (their epoch moves on). Answers how many
 * LIVE Better Auth sessions were ended (Task 4.7): nothing purges an expired row, so a person can
 * hold some; they are cleared too, but no device was signed in with them and no list showed them
 * (`listUserSessions` is live only), so "Signed out of N other devices" does not count them.
 */
export async function revokeOtherSessions(
  db: DbLike,
  userId: string,
  keepSessionId: string
): Promise<number> {
  const ended = await db
    .delete(schema.session)
    .where(and(eq(schema.session.userId, userId), ne(schema.session.id, keepSessionId)))
    .returning({ expiresAt: schema.session.expiresAt })
  await db.delete(schema.staffSessions).where(eq(schema.staffSessions.userId, userId))

  const operatorStaff = db
    .select({ id: schema.staff.id })
    .from(schema.staff)
    .where(eq(schema.staff.userId, userId))
  await db
    .update(schema.kioskOperators)
    .set({
      sessionEpoch: sql`${schema.kioskOperators.sessionEpoch} + 1`,
      updatedAt: new Date(),
    })
    .where(inArray(schema.kioskOperators.staffId, operatorStaff))

  invalidateSessionCache()
  const now = Date.now()
  return ended.filter((row) => new Date(row.expiresAt).getTime() > now).length
}

/**
 * The id of the Better Auth session this request is using, or null when it cannot be told. Only
 * when that session belongs to the person `getCurrentUser` signed the request in as: a request can
 * carry a second credential (a legacy `staff_session` cookie is read first), and then the Better
 * Auth cookie beside it is not the one in use.
 */
export async function getCurrentSessionId(c: Context<HonoEnv>): Promise<string | null> {
  try {
    const caller = await getCurrentUser(c)
    if (!caller) return null
    const found = await getAuth(c).api.getSession({ headers: c.req.raw.headers })
    const id = found?.session?.id
    if (typeof id !== 'string' || !id || found?.user?.id !== caller.id) return null
    return id
  } catch {
    return null
  }
}
