/**
 * My profile — "Where you're signed in" and "Sign out my other devices" (production walkthrough,
 * Task 4.7, the owner's request). The self-service counterpart of the staff page's Sessions tab
 * (routes/staff-core.ts, P1-25): any signed-in person of the portal or the HR app lists the sessions
 * of THEIR OWN login, and ends every one of them except the one they are using.
 *
 *   GET    /api/profile/sessions          your live sessions (`listUserSessions`), never the token
 *   DELETE /api/profile/sessions/others   every one of them but the session this request is using
 *
 * Self-only by construction: no path here has an id in it, and nothing is read from the body or
 * the query string. The login is the caller's (`getCurrentUser`); the session kept is the one this
 * request is using (`getCurrentSessionId`), and when that cannot be told nothing is ended. So a
 * request can name nobody else, and the queries select and delete only `user_id = caller`.
 *
 * Portal and HR app only (`denyUnless` with apps and no module permission: every role has My
 * profile); the Team app has no My profile and signs in with a text code. A person whose password
 * an administrator set is refused before this by `enforcePasswordChange`.
 */
import { Hono } from 'hono'
import { getDb } from '../db'
import { createAuditLog } from '../lib/audit'
import { logError } from '../lib/logger'
import { clientIp } from '../lib/rate-limiter'
import { getCurrentUser, invalidateSessionCache } from '../lib/rbac'
import { denyUnless } from '../lib/route-access'
import { revokeTrustedDevicesOfLogin } from '../lib/staff-trusted-device'
import type { HonoEnv } from '../lib/types'
import {
  CURRENT_SESSION_UNKNOWN_ERROR,
  getCurrentSessionId,
  listUserSessions,
  revokeOtherSessions,
} from '../lib/user-sessions'

const profileSessionsApp = new Hono<HonoEnv>()

/** The portal and the HR app, where My profile is. Signed in is enough: it is your own login. */
const OWN_SESSIONS = { apps: ['portal', 'hr'] } as const

const NOT_IN_THIS_APP = 'This is only available in the portal and the HR app.'

/**
 * GET /sessions — `{ sessions, currentKnown }`: the caller's live sessions, the 200 most recently
 * active (`UserSessionView`: never the token), `isCurrent` on the one this request is using;
 * `currentKnown` is false when that could not be told (then none is marked, and the screen offers
 * no sign-out).
 */
profileSessionsApp.get('/sessions', async (c) => {
  const caller = await getCurrentUser(c)
  if (!caller) return c.json({ error: 'Not authenticated' }, 401)
  if (await denyUnless(c, caller.id, OWN_SESSIONS)) {
    return c.json({ error: NOT_IN_THIS_APP, code: 'NOT_ALLOWED' }, 403)
  }

  try {
    const current = await getCurrentSessionId(c)
    const db = getDb(process.env.DATABASE_URL as string)
    const sessions = await listUserSessions(db, caller.id, current)
    return c.json({ success: true, data: { sessions, currentKnown: current !== null } })
  } catch (error: unknown) {
    logError(error, { context: '[profile] list own sessions' })
    return c.json({ error: 'Could not load where you are signed in.' }, 500)
  }
})

/**
 * DELETE /sessions/others — sign out every other device: in one transaction, the trust of the
 * phones of every staff record of the login FIRST (a trusted phone told its session has ended must
 * find no trust left to sign straight back in with), then every session but this one (Better Auth
 * rows, the legacy staff sessions, the kiosk operator tokens); the session cache is cleared again
 * once committed. `{ sessionsEnded }` counts the live sessions ended. One audit entry, the person
 * as actor and entity, never a token.
 */
profileSessionsApp.delete('/sessions/others', async (c) => {
  const caller = await getCurrentUser(c)
  if (!caller) return c.json({ error: 'Not authenticated' }, 401)
  if (await denyUnless(c, caller.id, OWN_SESSIONS)) {
    return c.json({ error: NOT_IN_THIS_APP, code: 'NOT_ALLOWED' }, 403)
  }

  // The session kept is the one this request is using; if it cannot be told, nothing is ended.
  const current = await getCurrentSessionId(c)
  if (!current) {
    return c.json({ error: CURRENT_SESSION_UNKNOWN_ERROR, code: 'CURRENT_SESSION_UNKNOWN' }, 409)
  }

  try {
    const db = getDb(process.env.DATABASE_URL as string)
    const sessionsEnded = await db.transaction(async (tx) => {
      await revokeTrustedDevicesOfLogin(tx, caller.id)
      return revokeOtherSessions(tx, caller.id, current)
    })
    // Again once committed: a request read between the delete and the commit could have put an
    // ended session back in the cross-request cache.
    invalidateSessionCache()

    c.set('skipAudit', true)
    await createAuditLog(db, {
      userId: caller.id,
      module: 'auth',
      action: 'signed_out_other_devices',
      entityId: caller.id,
      entityName: caller.name,
      changes: { sessionsEnded, trustedDevicesCleared: true },
      ipAddress: clientIp(c),
      userAgent: c.req.header('User-Agent')?.slice(0, 500) ?? null,
    })
    return c.json({ success: true, data: { sessionsEnded } })
  } catch (error: unknown) {
    logError(error, { context: '[profile] sign out other devices' })
    return c.json({ error: 'Could not sign your other devices out. Try again.' }, 500)
  }
})

export { profileSessionsApp }
