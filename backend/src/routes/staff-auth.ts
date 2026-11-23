/**
 * Staff Auth — passwordless phone + SMS-OTP for the staff PWA.
 *
 * New flow (mirrors patient-auth.ts, one phone = one staff, no profile picker):
 *   POST /login       { phone }        → lookup active staff; trusted device →
 *                                        { requiresOtp:false }, else send OTP.
 *   POST /verify-otp  { phone, code }  → verify, trust device, issue session.
 *   POST /session     { phone }        → trusted-device path: issue session.
 *   GET  /me                           → current staff (custom session cookie).
 *   POST /logout                       → clear the staff session (keep trust).
 *   POST /forget-this-device           → revoke this device's trust.
 *
 * Sessions are BETTER AUTH sessions (stage 2 of the auth consolidation). This
 * route still owns the rules Better Auth does not know — active-staff lookup by
 * phone, no SMS to unknown numbers, trusted devices, and the `pwa` interface
 * scope — and then calls `issueUserSession`, which creates the session inside
 * the Better Auth kernel. `staff_sessions` is no longer written by any flow;
 * `getCurrentUser` stays dual-source only to honour rows issued before the
 * switch. See project-docs/auth-consolidation-plan.md.
 */

import { SUSPENDED_SIGN_IN_MESSAGE } from '@denel/rbac'
import { and, eq, isNull } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { getAuth } from '../auth'
import { env, isDevEnvironment } from '../config/env'
import { getDb } from '../db'
import { staff, user } from '../db/schema'
import { recordAuthEvent } from '../lib/auth-events'
import { issueUserSession } from '../lib/issue-session'
import { clientIp, requireClientIp } from '../lib/rate-limiter'
import { getCurrentUser } from '../lib/rbac'
import { OTP_GENERIC_ERROR, requestStaffOtp, verifyStaffOtp } from '../lib/staff-otp'
import { findActiveStaffByPhone } from '../lib/staff-phone'
import { clearStaffSession } from '../lib/staff-session'
import {
  clearCurrentStaffDeviceTrust,
  isTrustedStaffDevice,
  trustStaffDevice,
} from '../lib/staff-trusted-device'
import type { HonoEnv } from '../lib/types'
import { formatPhoneNumber, isValidPhoneNumber } from '../lib/utils/phone'
import { PermissionEngine } from '../rbac/engine/PermissionEngine'

const staffAuthApp = new Hono<HonoEnv>()

// ─── IP rate limiter ─────────────────────────────────────────────────────────
// 30 requests / 5 min / IP across /api/staff-auth/* — brute-force + SMS-bomb
// defense on top of the per-phone OTP cap. Skipped in dev.
const _ipStore = new Map<string, { count: number; resetAt: number }>()
const IP_LIMIT = 30
const IP_WINDOW_MS = 5 * 60 * 1000
const IP_STORE_MAX = 5000

staffAuthApp.use('*', async (c, next) => {
  if (isDevEnvironment()) return next()
  // The caller as the trusted proxy reports it (`clientIp`), never X-Forwarded-For: a caller can
  // rotate that header to get a fresh allowance on every request (audit sec-14). With no trusted
  // address the request did not come through the proxy — TRUSTED_IP_MODE decides: `enforce` refuses
  // it, `dryrun` logs it and lets it through, `off` lets it through.
  const ip = clientIp(c)
  if (!ip) {
    if (!requireClientIp(c).ok) {
      return c.json({ error: 'Too many requests. Please try again later.' }, 429, {
        'Retry-After': '60',
      })
    }
    return next()
  }
  const now = Date.now()
  const entry = _ipStore.get(ip)
  if (!entry || now > entry.resetAt) {
    if (!entry && _ipStore.size >= IP_STORE_MAX) {
      for (const [k, v] of _ipStore) {
        if (now > v.resetAt) {
          _ipStore.delete(k)
          break
        }
      }
    }
    _ipStore.set(ip, { count: 1, resetAt: now + IP_WINDOW_MS })
  } else {
    entry.count++
    if (entry.count > IP_LIMIT) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000)
      return c.json({ error: 'Too many requests. Please try again later.' }, 429, {
        'Retry-After': String(retryAfter),
      })
    }
  }
  return next()
})

type StaffRow = typeof staff.$inferSelect
type UserRow = typeof user.$inferSelect

// The active staff record a phone number signs in with: lib/staff-phone.ts, shared with the
// text-code password reset so both follow one rule (an unknown or inactive number is nobody).

// Shape returned to the staff PWA on login + /me. Auth identity from `user`
// (drives RBAC routing via roleId/role); display bits from the staff record.
function staffSelfPayload(u: UserRow, s: StaffRow) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    image: u.image ?? s.profileImage ?? null,
    role: u.role ?? null,
    roleId: u.roleId ?? null,
    phone: u.phone ?? s.phone ?? null,
    staffId: s.staffId,
    fullName: s.fullName,
    position: s.position,
    isBreakfastLead: s.isBreakfastLead,
  }
}

/**
 * May this user actually use the Team app? Authentication proves who they are;
 * this is the authorization half.
 *
 * Without it, proving the OTP minted a session for anyone with an active staff
 * row — including roles with no `pwa` scope (an `admin` holds only
 * portal + hr). The session was issued, and then the global
 * `enforceInterfaceScope` guard answered 403 to every subsequent call: a
 * credential that exists but opens nothing. Refusing here means no session is
 * created at all, which is both the correct authorization boundary and the
 * honest answer to the client.
 *
 * Checked at session issuance rather than at /login so a failure cannot be used
 * to probe which phone numbers hold which scopes before an OTP is proven.
 */
async function hasTeamAppAccess(userId: string): Promise<boolean> {
  const engine = new PermissionEngine(getDb(env.DATABASE_URL))
  return engine.checkScope(userId, 'pwa')
}

const NO_TEAM_ACCESS = 'Your account does not have access to the Team app.'

/**
 * What a number that cannot sign in is told at the code REQUEST — whether it is unknown, inactive,
 * suspended, deleted, without a login or shared by two people: one sentence, so the request does
 * not tell a caller why a number cannot sign in (audit sec-6). The request has to say it: it is
 * where a person learns their number is not set up, and it is throttled and sends a text to the
 * real person. The code CHECK, which is free and sends nothing, answers such a number exactly what
 * a wrong code answers (400 `OTP_GENERIC_ERROR`), or anyone could ask through it whether a number
 * belongs to current staff (final review R1-1). A person who asks for a code too often is still
 * told to wait: only a number that was already given a code can be that person, so it says
 * nothing the first answer did not.
 */
const CANNOT_SIGN_IN = "We can't sign you in with this number. Please contact your administrator."

/** A staff id nobody has: the code check of an unknown number verifies against it (see verify-otp). */
const NO_STAFF_ID = '00000000-0000-0000-0000-000000000000'

/**
 * What the trusted-device step tells a number that is unknown AND a number whose device is not
 * trusted: the same sentence, so this step is no oracle either.
 */
const DEVICE_NEEDS_CODE = 'This device needs to verify with a code first.'

/** Better Auth refused the session because the login is suspended (lib/auth-plugins/server-session.ts). */
function isSuspendedLoginError(err: unknown): boolean {
  return (err as { body?: { code?: unknown } } | null)?.body?.code === 'BANNED_USER'
}

/**
 * Make the session for a person whose phone and code (or trusted device) were accepted. Null when
 * it was made. A login suspended after the code was typed — the staff record can stay active, as
 * when only the specialist side is deactivated — makes the kernel refuse; that is a 403 with the
 * deactivated sentence, as the password sign-in gives, not a 500 and a Sentry report (audit sec-6).
 * Any other failure is not ours to answer and is rethrown.
 */
async function startSession(
  c: Context<HonoEnv>,
  login: { id: string },
  phone: string
): Promise<Response | null> {
  try {
    await issueUserSession(c, login.id)
    return null
  } catch (err) {
    if (!isSuspendedLoginError(err)) throw err
    recordAuthEvent({
      event: 'session_issue',
      outcome: 'blocked',
      userId: login.id,
      identifier: phone,
      reason: 'banned',
      appScope: 'pwa',
      ipAddress: clientIp(c),
      userAgent: c.req.header('User-Agent') ?? null,
    })
    return c.json({ error: SUSPENDED_SIGN_IN_MESSAGE }, 403)
  }
}

// ── POST /login — phone entry ────────────────────────────────────────────────
staffAuthApp.post('/login', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { phone?: string } | null
  const rawPhone = body?.phone
  if (!rawPhone || typeof rawPhone !== 'string') {
    return c.json({ error: 'Phone number is required' }, 400)
  }
  const phone = formatPhoneNumber(rawPhone)
  if (!isValidPhoneNumber(phone)) {
    return c.json({ error: 'Enter a valid phone number' }, 400)
  }

  const db = getDb(env.DATABASE_URL)
  const found = await findActiveStaffByPhone(db, phone)
  // Gate: a number that cannot sign in → ONE sentence for every reason, NO SMS (audit sec-6).
  if (!found) {
    return c.json({ success: false, enabled: false, error: CANNOT_SIGN_IN })
  }

  // Trusted device → skip OTP.
  if (await isTrustedStaffDevice(db, found.staff.id, c)) {
    return c.json({ success: true, requiresOtp: false })
  }

  const result = await requestStaffOtp(db, found.staff.id, 'login_phone', phone)
  recordAuthEvent({
    event: 'otp_issue',
    outcome: result.ok ? 'success' : 'blocked',
    userId: found.user.id,
    identifier: phone,
    reason: result.ok ? null : 'throttled',
    appScope: 'pwa',
    ipAddress: clientIp(c),
    userAgent: c.req.header('User-Agent') ?? null,
  })
  if (!result.ok) return c.json({ error: result.error ?? 'Could not send code' }, 429)
  return c.json({ success: true, requiresOtp: true, phoneHint: phone.slice(-4) })
})

// ── POST /verify-otp — code entry → trust device + issue session ─────────────
staffAuthApp.post('/verify-otp', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { phone?: string; code?: string } | null
  const rawPhone = body?.phone
  const code = body?.code?.trim()
  if (!rawPhone || !code) return c.json({ error: 'Phone and code are required' }, 400)
  const phone = formatPhoneNumber(rawPhone)

  const db = getDb(env.DATABASE_URL)
  const found = await findActiveStaffByPhone(db, phone)
  // Exactly what a wrong code answers (audit sec-6, final review R1-1): this step costs nothing
  // and sends no text, so it must not tell a number that is not current staff from one that is.
  // The code request (`/login`) is where such a number is told it cannot sign in. The stand-in
  // verification reads the same table and makes the same checks against nobody, so the time is
  // alike; whatever it answers is ignored.
  if (!found) {
    await verifyStaffOtp(db, NO_STAFF_ID, 'login_phone', code)
    return c.json({ error: OTP_GENERIC_ERROR }, 400)
  }

  const verify = await verifyStaffOtp(db, found.staff.id, 'login_phone', code)
  if (!verify.ok) {
    recordAuthEvent({
      event: 'otp_verify',
      outcome: 'failure',
      userId: found.user.id,
      identifier: phone,
      // `verify.reason` distinguishes no_code / wrong_code / attempts_exhausted
      // for the log only — the response body stays uniform (M1).
      reason: verify.reason ?? 'invalid',
      appScope: 'pwa',
      ipAddress: clientIp(c),
      userAgent: c.req.header('User-Agent') ?? null,
    })
    return c.json({ error: verify.error ?? 'Invalid or expired code' }, 400)
  }

  if (!(await hasTeamAppAccess(found.user.id))) {
    recordAuthEvent({
      event: 'scope_denied',
      outcome: 'blocked',
      userId: found.user.id,
      identifier: phone,
      reason: 'missing_pwa_scope',
      appScope: 'pwa',
      ipAddress: clientIp(c),
      userAgent: c.req.header('User-Agent') ?? null,
    })
    return c.json({ error: NO_TEAM_ACCESS }, 403)
  }

  recordAuthEvent({
    event: 'otp_verify',
    outcome: 'success',
    userId: found.user.id,
    identifier: phone,
    appScope: 'pwa',
    ipAddress: clientIp(c),
    userAgent: c.req.header('User-Agent') ?? null,
  })

  // The session first: a device is trusted only once the person is really signed in. Trusting it
  // first left a trusted-device row behind when the session was then refused (audit sec-6).
  const refused = await startSession(c, found.user, phone)
  if (refused) return refused
  await trustStaffDevice(db, found.staff.id, c)
  return c.json({ success: true, staff: staffSelfPayload(found.user, found.staff) })
})

// ── POST /session — trusted-device login (no OTP) ────────────────────────────
staffAuthApp.post('/session', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { phone?: string } | null
  const rawPhone = body?.phone
  if (!rawPhone) return c.json({ error: 'Phone number is required' }, 400)
  const phone = formatPhoneNumber(rawPhone)

  const db = getDb(env.DATABASE_URL)
  const found = await findActiveStaffByPhone(db, phone)
  // An unknown number and a device that is not trusted get the same answer, or this free,
  // unauthenticated step would tell a caller which numbers are staff (audit sec-6).
  if (!found || !(await isTrustedStaffDevice(db, found.staff.id, c))) {
    return c.json({ error: DEVICE_NEEDS_CODE }, 401)
  }
  // A device trusted before the user's scope was revoked must not keep minting
  // sessions — trust is about the device, not about current authorization.
  if (!(await hasTeamAppAccess(found.user.id))) return c.json({ error: NO_TEAM_ACCESS }, 403)

  const refused = await startSession(c, found.user, phone)
  if (refused) return refused
  return c.json({ success: true, staff: staffSelfPayload(found.user, found.staff) })
})

// ── GET /me — session probe ──────────────────────────────────────────────────
staffAuthApp.get('/me', async (c) => {
  // Resolves Better Auth sessions AND any legacy `staff_session` still in the
  // wild, via getCurrentUser's dual-source read. Reading getSessionStaff
  // directly would have 401'd every session issued after the switch.
  const sessionUser = await getCurrentUser(c)
  if (!sessionUser) return c.json({ error: 'Not authenticated' }, 401)
  const db = getDb(env.DATABASE_URL)
  const [staffRecord] = await db
    .select()
    .from(staff)
    .where(
      and(eq(staff.userId, sessionUser.id), eq(staff.status, 'active'), isNull(staff.deletedAt))
    )
    .limit(1)
  // staffSelfPayload needs the full user row; getCurrentUser returns the slim
  // AuthUser shape shared by both session mechanisms.
  const [userRow] = await db.select().from(user).where(eq(user.id, sessionUser.id)).limit(1)
  if (!userRow) return c.json({ error: 'Not authenticated' }, 401)
  // An offboarded / inactive / deleted staff must not keep a live session:
  // treat them as signed-out (401) so the Team shell drops them at the next
  // /me probe, rather than trusting the cookie until it expires. This mirrors
  // findActiveStaffByPhone's gate on the login path.
  if (!staffRecord) return c.json({ error: 'Session no longer valid' }, 401)
  return c.json({ success: true, staff: staffSelfPayload(userRow, staffRecord) })
})

// ── POST /logout — clear the staff session (device trust kept) ───────────────
staffAuthApp.post('/logout', async (c) => {
  // Clear both: the Better Auth session this now issues, and any legacy
  // `staff_session` cookie from before the switch. Clearing only one would
  // leave the caller signed in via the other.
  const sessionUser = await getCurrentUser(c)
  if (sessionUser) {
    await getAuth(c)
      .api.signOut({ headers: c.req.raw.headers, returnHeaders: true })
      .then(({ headers }) => {
        for (const cookie of headers.getSetCookie?.() ?? []) {
          c.header('Set-Cookie', cookie, { append: true })
        }
      })
      .catch(() => {})
  }
  await clearStaffSession(c)
  return c.json({ success: true })
})

// ── POST /forget-this-device — un-trust this device (re-OTP next sign-in) ─────
staffAuthApp.post('/forget-this-device', async (c) => {
  const sessionUser = await getCurrentUser(c)
  if (!sessionUser) return c.json({ error: 'Not authenticated' }, 401)
  const db = getDb(env.DATABASE_URL)
  await clearCurrentStaffDeviceTrust(db, c)
  return c.json({ success: true })
})

export { staffAuthApp }
