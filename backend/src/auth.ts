import { SUSPENDED_SIGN_IN_MESSAGE } from '@denel/rbac'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api'
import { admin, username } from 'better-auth/plugins'
import type { Context } from 'hono'
import { isDevEnvironment } from './config/env'
import type { DB } from './db'
import { getDb, schema } from './db'
import { sendEmail } from './email'
import { revokeAllSessionsForUser } from './lib/account-sessions'
import { recordAuthEvent } from './lib/auth-events'
import { serverSession } from './lib/auth-plugins/server-session'
import { logError, logger } from './lib/logger'
import { hashPassword, verifyPassword } from './lib/password'
import { clearPasswordChange, requirePasswordChange } from './lib/password-change'
import {
  checkPasswordPolicy,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from './lib/password-policy'
import { resetTokenOwner } from './lib/password-reset-token'
import { COOKIE_DOMAIN, sharesSiteWithBackend } from './lib/same-site'
import { selfProfileProblem } from './lib/self-profile'
import { appScopeForCookiePrefix } from './lib/session-app'
import type { HonoEnv } from './lib/types'
import { deriveInterface } from './rbac/middleware/detectInterface'
import { invalidateSessionCacheForAuthPath } from './rbac/session-cache'

/**
 * The only per-caller inputs to the Better Auth kernel. Everything else in the
 * config is read from `process.env`, which is fixed for the life of the process
 * — so two requests with the same values here need the exact same instance, and
 * that instance can be memoised (see `getAuth`).
 *
 * Nothing request-specific may be added here: the instance outlives the request
 * that built it, and the session is always read from the headers handed to
 * `auth.api.*` / `auth.handler` per call.
 */
interface AuthBuildOptions {
  db: DB
  cookiePrefix: string
  isHttps: boolean
  isSameSiteWithFrontend: boolean
}

/**
 * Did the endpoint this `after` hook is running for actually fail?
 *
 * Better Auth runs after-hooks for EVERY request to a path, successful or not.
 * It sets `context.returned` to the handler's value on success and to the
 * thrown `APIError` on failure, then invokes the hooks either way
 * (`dist/api/to-auth-endpoints.mjs`: `context.returned = result.response`
 * immediately before `runAfterHooks`). So any after-hook with a side effect
 * MUST check this, or the side effect also happens on rejected calls.
 *
 * Mirrors better-auth's own `isAPIError`, including the `name` duck-check, so
 * it still holds if two copies of the error class end up loaded.
 */
function endpointFailed(ctx: { context: { returned?: unknown } }): boolean {
  const returned = ctx.context.returned as { name?: unknown } | null | undefined
  return returned?.name === 'APIError'
}

/**
 * The only `user` columns a signed-in user may change about themselves through
 * Better Auth's built-in `POST /api/auth/update-user`.
 *
 * That endpoint writes every field the schema marks as client input — which
 * includes our `roleId` (RBAC), `phone`, and the username plugin's
 * `username` / `displayUsername` (the staff-ID sign-in handle). With `roleId`
 * writable, any session could send `{"roleId":"admin"}` and become an admin:
 * `PermissionEngine` trusts the stored value. Verified end to end in
 * tests/integration/auth-update-user.test.ts (F15 in
 * project-docs/DENEL_FRAMADA_AUDIT_2026-10-25.md).
 *
 * Roles, phones and staff IDs change through the Access Management, Users and
 * HR routes, which check `users:*` / `staff:*`. No client calls `update-user`.
 */
const SELF_EDITABLE_USER_FIELDS: ReadonlySet<string> = new Set(['name', 'image'])

/** A password an endpoint is about to set, and the address it must not contain, when known. */
type PasswordBeingSet = { password: unknown; identifier?: unknown }

/**
 * The four endpoints where Better Auth writes a password itself, and where each takes it:
 * `newPassword` on the change, the e-mailed reset and the admin set-password
 * (`dist/api/routes/password.mjs`, `update-user.mjs`, `dist/plugins/admin/routes.mjs`), and
 * `password` beside the new account's `email` on the admin create-user (the same admin file).
 * Better Auth checks only the length on the first three, and nothing at all on create-user.
 */
const PASSWORD_SETTING_ENDPOINTS = new Map<
  string,
  (body: Record<string, unknown>) => PasswordBeingSet
>([
  ['/change-password', (body) => ({ password: body.newPassword })],
  ['/reset-password', (body) => ({ password: body.newPassword })],
  ['/admin/set-user-password', (body) => ({ password: body.newPassword })],
  // An empty password makes a login with no credential at all: nothing is being set.
  [
    '/admin/create-user',
    (body) => ({ password: body.password || undefined, identifier: body.email }),
  ],
])

/** The rule's own 400, with the sentence every route and screen gives. */
function refuseWeakPassword(password: string, identifier: string | null): void {
  const policy = checkPasswordPolicy(password, identifier)
  if (!policy.ok) throw new APIError('BAD_REQUEST', { message: policy.error })
}

const emailOf = (account: unknown): string | null => {
  const email = (account as { email?: unknown } | null | undefined)?.email
  return typeof email === 'string' && email ? email : null
}

/** The admin plugin's own test for who may set someone's password: the `admin` role. */
const isAdministrator = (account: unknown): boolean => {
  const role = (account as { role?: unknown } | null | undefined)?.role
  return typeof role === 'string' && role.split(',').some((r) => r.trim() === 'admin')
}

/**
 * The e-mail address of the account a password is about to be set for, where Better Auth can tell
 * before its endpoint runs: the signed-in person on a change, the token's owner on an e-mailed
 * reset, and the target on the admin set-password. The last only for an administrator: before the
 * plugin's own check, an answer that depended on the target's address would tell anyone what it
 * starts with. Every read is guarded; a failure means "not known", and the rule runs without it.
 */
async function accountEmailFor(
  ctx: Parameters<typeof getSessionFromCtx>[0]
): Promise<string | null> {
  try {
    const body = (ctx.body ?? {}) as Record<string, unknown>
    if (ctx.path === '/change-password') {
      // The same read the endpoint's own session check makes; it reuses this one.
      return emailOf((await getSessionFromCtx(ctx, { disableCookieCache: true }))?.user)
    }
    if (ctx.path === '/admin/set-user-password') {
      if (!isAdministrator((await getSessionFromCtx(ctx))?.user)) return null
      const userId = body.userId
      if (typeof userId !== 'string' && typeof userId !== 'number') return null
      return emailOf(await ctx.context.internalAdapter.findUserById(String(userId)))
    }
    if (ctx.path === '/reset-password') {
      // Where the endpoint itself looks for the token: the body, then the query.
      const query = (ctx.query ?? {}) as Record<string, unknown>
      const token = body.token || query.token
      if (typeof token !== 'string' || !token) return null
      return (await resetTokenOwner(ctx.context.internalAdapter, token))?.email ?? null
    }
  } catch {
    // Not known: the rule still runs without it.
  }
  return null
}

/**
 * Better Auth's `hooks.before`: it runs before every kernel endpoint, with `ctx.path` the
 * endpoint's own path (basePath relative, '/change-password') and `ctx.body` the parsed request
 * body, before the endpoint has validated it. Exported for the tests in auth-hardening.test.ts.
 *
 * Second layer for `update-user`: an allowlist, not a denylist. `input:
 * false` above covers the fields we know about; this refuses anything else
 * a plugin or a future column adds, including the username plugin's own
 * fields, which cannot be locked from this config. The whole request is
 * rejected — a forbidden key must not ride along with `name`.
 */
export const authBeforeHook = createAuthMiddleware(async (ctx) => {
  // F20 — a forced password change that accepts the same password is no change:
  // the admin who set it would still know it. Better Auth does not check.
  if (ctx.path === '/change-password') {
    const pair = (ctx.body ?? {}) as { currentPassword?: unknown; newPassword?: unknown }
    if (typeof pair.newPassword === 'string' && pair.newPassword === pair.currentPassword) {
      throw new APIError('BAD_REQUEST', {
        message: 'Choose a password different from your current one.',
      })
    }
  }
  // P1-16 — the one password rule (lib/password-policy.ts) wherever Better Auth sets a password
  // itself, with the sentence every route and screen gives; on create-user it is told the new
  // account's address too. Never on a sign-in: a password set before the rule still opens its
  // account. A missing or non-text password is left to the endpoint's own validation.
  const passwordBeingSet = PASSWORD_SETTING_ENDPOINTS.get(ctx.path)
  if (passwordBeingSet) {
    const { password, identifier } = passwordBeingSet((ctx.body ?? {}) as Record<string, unknown>)
    if (typeof password === 'string') {
      refuseWeakPassword(password, typeof identifier === 'string' ? identifier : null)
      // …and against the address of the account it is for, as the screens check it. Read only
      // once the password has passed, so one the rule refuses anyway costs no lookup.
      const accountEmail = await accountEmailFor(ctx)
      if (accountEmail) refuseWeakPassword(password, accountEmail)
    }
    return
  }
  if (ctx.path !== '/update-user') return
  const body = (ctx.body ?? {}) as Record<string, unknown>
  const refused = Object.keys(body).filter((key) => !SELF_EDITABLE_USER_FIELDS.has(key))
  if (refused.length > 0) {
    logger.warn({ fields: refused }, '[auth] update-user refused: non-editable fields sent')
    throw new APIError('BAD_REQUEST', {
      message: 'Only name and image can be changed on your own profile.',
    })
  }
  // The keys are the right ones; the VALUES must be too (audit sec-13): a name another person could
  // pass for, or a ~1 MB picture string every Access listing would then return, is refused here.
  const problem = await selfProfileProblem(body)
  if (problem) throw new APIError('BAD_REQUEST', { message: problem })
})

/**
 * Builds the Better Auth kernel.
 *
 * Kept as its own function on purpose: TypeScript infers the concrete
 * `Auth<{...}>` type — including the `admin()` / `username()` plugin endpoints
 * such as `api.setUserPassword` — from the object literal below. Declaring the
 * memo as `Map<string, ReturnType<typeof betterAuth>>` instead would widen that
 * to `Auth<BetterAuthOptions>` and erase every plugin-inferred endpoint.
 */
function buildAuth({ db, cookiePrefix, isHttps, isSameSiteWithFrontend }: AuthBuildOptions) {
  return betterAuth({
    basePath: '/api/auth',
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema,
    }),
    user: {
      // Expose custom user table columns in the session response so the
      // frontend receives roleId (our custom RBAC FK) alongside the
      // better-auth 'role' field from the admin() plugin.
      //
      // `input: false` keeps them READABLE (still returned in the session) but
      // refuses them as client input. Without it `POST /api/auth/update-user`
      // let any session rewrite its own roleId — see SELF_EDITABLE_USER_FIELDS.
      additionalFields: {
        roleId: {
          type: 'string',
          required: false,
          fieldName: 'roleId',
          input: false,
        },
        phone: {
          type: 'string',
          required: false,
          fieldName: 'phone',
          input: false,
        },
        // F20 / D8 — readable in the session so the portal and HR app can send a
        // flagged user to the change-password screen; `input: false` so no client can
        // clear it with update-user (only changing the password does).
        mustChangePassword: {
          type: 'boolean',
          required: false,
          defaultValue: false,
          fieldName: 'mustChangePassword',
          input: false,
        },
      },
    },
    // P1-25 — the app a session was signed in to, for the staff page's Sessions tab (migration
    // 0237). The app exists only as this instance's cookie prefix (one instance per prefix, see
    // getAuth), so every session this instance creates — a password sign-in, the Team app's text
    // code or trusted device, the kiosk hand-off — is stamped from it. `input: false`: no client
    // can set it. A session made before 0237 keeps NULL ("App not recorded").
    session: {
      additionalFields: {
        appScope: {
          type: 'string',
          required: false,
          fieldName: 'appScope',
          input: false,
        },
      },
    },
    databaseHooks: {
      session: {
        create: {
          before: async () => ({ data: { appScope: appScopeForCookiePrefix(cookiePrefix) } }),
        },
      },
    },
    emailAndPassword: {
      enabled: true,
      // No public account creation. Left at the default, Better Auth mounts
      // POST /api/auth/sign-up/email for anyone, and the catch-all in app.ts
      // passes it straight through. Staff accounts are provisioned by the
      // admin/HR flows, which attach a role; a self-registered user would hold
      // a valid session against a clinical API with no role at all.
      disableSignUp: true,
      // L9 — Better Auth enforces its own minimum on the paths it owns
      // (/reset-password, /change-password). Without this it used its default
      // while our routes required 8 or 10, so the effective policy depended on
      // which door the password came through. `lib/password-policy.ts` is the
      // source of truth; this keeps the kernel in step with it.
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      // Reset links expire after 1 hour. Without this, Better Auth's default
      // is much longer — leaked reset emails would remain valid for days.
      resetPasswordTokenExpiresIn: 60 * 60,
      // Better Auth deletes `session` rows on reset ONLY when this is set
      // (`dist/api/routes/password.mjs`: the delete is guarded by exactly this
      // flag). Left unset, the portal's own forgot-password flow completed
      // while every existing session stayed alive — which is H4 all over again
      // on the path the portal actually uses, and it LOOKED fixed because
      // `/reset-password` is in SESSION_MUTATING_AUTH_PATHS, so the session
      // cache cleared while the database rows survived.
      //
      // `onPasswordReset` below does the full revoke (this flag only covers
      // Better Auth's own table). Both are kept: the hook is the contract, the
      // flag is the kernel agreeing with it.
      revokeSessionsOnPasswordReset: true,
      // argon2id via @node-rs/argon2, at the OWASP 2024 profile — NOT
      // better-auth's default @noble/hashes/scrypt, which is pure JS and far
      // too slow to run on every sign-in.
      //
      // This comment said PBKDF2 for a long time. PBKDF2 was the intermediate
      // step and `verifyPassword` still reads those hashes, but nothing has
      // produced one since the argon2id migration. See src/lib/password.ts for
      // the three formats it accepts and which of them can no longer be
      // verified at all.
      password: {
        hash: hashPassword,
        verify: verifyPassword,
      },
      sendResetPassword: async ({ user, url }, _request) => {
        if (process.env.RESEND_API_KEY) {
          const { success, error } = await sendEmail(
            {
              to: user.email,
              subject: 'Reset your password',
              html: `<p>Use this link to reset your password: <a href="${url}">${url}</a></p><p>If you didn't request this, you can ignore this email.</p>`,
            },
            process.env.RESEND_API_KEY
          )
          if (!success) {
            logError(error, { context: '[Password reset] Failed to send email' })
          }
        } else {
          // M3: the reset URL is NOT logged. It embeds a valid, unexpired reset
          // token, so writing it here turned every log reader — and every log
          // shipper, aggregator and backup — into an account-takeover path the
          // moment RESEND_API_KEY was missing in a deployed environment.
          // Knowing a reset could not be delivered is the useful part; the token
          // is not.
          logger.warn(
            { userId: user.id },
            '[Password reset] RESEND_API_KEY not set — reset email NOT sent (link withheld from logs)'
          )
        }
      },
      onPasswordReset: async ({ user }, _request) => {
        logger.info({ userId: user.id }, 'Password reset completed')

        // Choosing a new password through the e-mailed link is the person replacing
        // whatever an admin set (F20), so it ends the must-change state. Cleared BEFORE
        // the revoke below, which also drops the session cache. Best-effort for the
        // same reason as the revoke: the password is already written.
        try {
          await clearPasswordChange(db, user.id)
        } catch (err) {
          logError(err, {
            context: '[auth] clearing must-change after reset failed',
            userId: user.id,
          })
        }

        // A password change and a session revocation are not separable — the
        // whole point of a reset is that whoever held the old credential is
        // out. `revokeSessionsOnPasswordReset` above only reaches Better
        // Auth's own `session` table; this reaches the rest of the contract in
        // lib/account-sessions.ts (legacy staff_sessions rows, the stateless
        // kiosk operator tokens via their epoch, the session cache and the
        // resolved-permission cache).
        //
        // Best-effort: the password has already been written and committed by
        // the time this hook runs, so throwing here would report a failed
        // reset for one that actually succeeded. A failure is logged and
        // recorded instead.
        try {
          await revokeAllSessionsForUser(db, user.id)
        } catch (err) {
          logError(err, {
            context: '[auth] session revoke on password reset failed',
            userId: user.id,
          })
          recordAuthEvent({
            event: 'password_reset_complete',
            outcome: 'failure',
            userId: user.id,
            identifier: user.email,
            reason: 'revoke_failed',
          })
          return
        }

        recordAuthEvent({
          event: 'password_reset_complete',
          outcome: 'success',
          userId: user.id,
          identifier: user.email,
        })
      },
    },
    secret: process.env.BETTER_AUTH_SECRET!,
    baseURL: process.env.BETTER_AUTH_URL!,
    // Rate limiting — persisted to Postgres so counters survive restarts
    // and shard correctly across horizontally-scaled backend instances.
    // The `rateLimit` table (see schema/auth.ts + migration 0082) holds the
    // per-key counters. Better Auth's Drizzle adapter reads/writes them on
    // every auth call. Custom rules tighten the most-targeted endpoints
    // (sign-in, password reset) beyond the global default.
    rateLimit: {
      // Better Auth's limiter is keyed on the client address, which is trustworthy only where the
      // Cloudflare Tunnel sets the header (`TRUSTED_IP_MODE=enforce`, the default). Since Better Auth
      // 1.6.35 (Task 8.19) it no longer skips when no address can be read: it counts ONE bucket per
      // path for everybody (`no-trusted-ip|/sign-in/email`), so sign-in would be capped at 5 a minute
      // for all users together in local dev, on Render staging and in production before the tunnel.
      // There it stands aside, as it did before; sign-in and password reset are still capped per
      // ACCOUNT by `lib/login-limiter.ts` (app.ts), which never depends on an address. Where the
      // header is trusted every address keeps its own bucket. (Switching address tracking off instead
      // would also stop a session recording its network address.)
      enabled:
        !isDevEnvironment() &&
        (process.env.TRUSTED_IP_MODE ?? 'enforce').toLowerCase() === 'enforce',
      // In local dev the backend talks to a remote (Neon) database, so the
      // database-backed rate limiter adds a read+write round-trip to every auth
      // call (~hundreds of ms on the sign-in path). Use in-memory counters
      // locally; keep the shared DB store for staging/production, where multiple
      // horizontally-scaled instances must agree on the counters.
      storage: isDevEnvironment() ? 'memory' : 'database',
      modelName: 'rateLimit',
      window: 60,
      max: 100,
      customRules: {
        '/sign-in/email': { window: 60, max: 5 },
        '/sign-up/email': { window: 60, max: 5 },
        // Better Auth 1.6 renamed this endpoint. The old key matched nothing,
        // so password reset had only the global 100/min rule. Both are listed
        // because a stale key is silently inert rather than an error.
        '/request-password-reset': { window: 60 * 15, max: 3 },
        '/forget-password': { window: 60 * 15, max: 3 },
        // P1-04 — My profile lets a signed-in person try current passwords here; the global
        // 100 per minute was the only cap.
        '/change-password': { window: 60, max: 5 },
      },
    },
    advanced: {
      cookiePrefix,
      useSecureCookies: isHttps,
      // Client identity for the rate limiter. Better Auth defaults to
      // ['x-forwarded-for'], which any caller can set — rotating it handed out a
      // fresh bucket per request and defeated the /sign-in/email limit entirely
      // (verified). Pin it to the single header the trusted proxy sets.
      //
      // Keep this value in step with TRUSTED_IP_HEADER in lib/rate-limiter.ts. Where the limiter is
      // off (see `rateLimit.enabled` above) a missing header only means a session records no address.
      ipAddress: {
        ipAddressHeaders: [(process.env.TRUSTED_IP_HEADER ?? 'cf-connecting-ip').toLowerCase()],
      },
      ...(isHttps && {
        defaultCookieAttributes: isSameSiteWithFrontend
          ? {
              // Same-site: frontend + backend share deneldental.com, use Lax + parent domain
              secure: true,
              domain: COOKIE_DOMAIN,
              sameSite: 'lax',
            }
          : {
              // Cross-site (Render backend + CF Pages frontend): SameSite=None
              // is required for the browser to send the cookie cross-origin, and
              // SameSite=None mandates Secure.
              secure: true,
              sameSite: 'none',
            },
      }),
    },
    // Pull trusted origins from the same env var as CORS so they stay in sync.
    // Local dev origins are kept hardcoded as a fallback.
    trustedOrigins: [
      'http://localhost:3000',
      'http://localhost:5173',
      'http://localhost:5174',
      'http://localhost:5175',
      'http://localhost:5176',
      ...(process.env.ALLOWED_ORIGINS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ],
    // Better Auth owns every session-revoking endpoint (/sign-out,
    // /revoke-session*, /delete-user, the admin ban/remove routes, …), but the
    // cross-request session cache in rbac/session-cache.ts sits outside that
    // kernel and cannot see those revocations. Without this hook a signed-out
    // cookie kept working for up to AUTH_SESSION_CACHE_TTL_MS (5 s) on every
    // non-/api/auth route.
    //
    // `hooks.after` runs before the response leaves the process, so the cache is
    // already cold by the time the client could re-present the dead credential.
    // `ctx.path` is basePath relative ('/sign-out'); non-mutating paths are a
    // cheap Set miss.
    //
    // IT RUNS WHETHER OR NOT THE ENDPOINT SUCCEEDED — see `endpointFailed`.
    hooks: {
      before: authBeforeHook,
      after: createAuthMiddleware(async (ctx) => {
        // F20 / D8 — keep `user.mustChangePassword` in step with who chose the password.
        // Written BEFORE the session cache is dropped just below, so the next request
        // re-reads the new value rather than re-caching the old one.
        //
        // The person changed their own password: the admin-known one is gone. The id
        // comes from the response, because with revokeOtherSessions the session that
        // made the call no longer exists to be looked up.
        if (ctx.path === '/change-password' && !endpointFailed(ctx)) {
          const userId = (ctx.context.returned as { user?: { id?: unknown } } | undefined)?.user?.id
          if (typeof userId === 'string' && userId) {
            try {
              await clearPasswordChange(db, userId)
            } catch (err) {
              logError(err, { context: '[auth] clearing must-change failed', userId })
            }
          }
        }

        // An admin set someone else's password through Better Auth's own admin
        // endpoint, bypassing the routes that flag it. Flag it here, unless they set
        // their own.
        if (ctx.path === '/admin/set-user-password' && !endpointFailed(ctx)) {
          const targetId = (ctx.body as { userId?: unknown } | undefined)?.userId
          const actor = await getSessionFromCtx(ctx).catch(() => null)
          if (typeof targetId === 'string' && targetId && targetId !== actor?.user?.id) {
            try {
              await requirePasswordChange(db, targetId)
            } catch (err) {
              logError(err, { context: '[auth] flagging must-change failed', userId: targetId })
            }
          }
        }

        // Deliberately unconditional: dropping cached sessions can only ever
        // deny access, never grant it, so flushing after a failed call is
        // wasted work rather than a hazard.
        if (invalidateSessionCacheForAuthPath(ctx.path)) {
          logger.debug({ path: ctx.path }, '[auth] session cache invalidated')
        }

        // Better Auth's /admin/ban-user deletes its own `session` rows but knows
        // nothing about the other mechanisms, so route it through the shared
        // revoke. /admin/remove-user needs no equivalent: staff_sessions.userId
        // cascades on user delete.
        //
        // The success check is load-bearing, not defensive tidiness. Without it
        // this hook fired on REJECTED calls too, so an unauthenticated POST to
        // /admin/ban-user carrying any userId revoked that user's sessions
        // while the attacker got a 401 — remote, unauthenticated logout of any
        // account whose id appears in an API response. Verified and fixed
        // 2026-09-21; see project-docs/auth-security-audit.md.
        if (ctx.path === '/admin/ban-user' && !endpointFailed(ctx)) {
          const userId = (ctx.body as { userId?: unknown } | undefined)?.userId
          if (typeof userId === 'string' && userId) {
            try {
              await revokeAllSessionsForUser(db, userId)
              recordAuthEvent({ event: 'ban', outcome: 'success', userId })
            } catch (err) {
              logError(err, { context: '[auth] staff-session revoke on ban failed', userId })
              recordAuthEvent({
                event: 'ban',
                outcome: 'failure',
                userId,
                reason: 'revoke_failed',
              })
            }
          }
        }
      }),
    },
    plugins: [
      // A suspended login (a deactivated or deleted staff record, a deactivated specialist,
      // offboarding) is refused a new session with 403 BANNED_USER and this sentence, in place of
      // the plugin's English default ("You have been banned from this application…"). It leaks
      // nothing to someone guessing passwords: the plugin checks the ban when it creates the
      // session, which a password sign-in reaches only after the password was verified — a wrong
      // one is refused before, as "Invalid email or password".
      admin({ bannedUserMessage: SUSPENDED_SIGN_IN_MESSAGE }),
      // Lets our own code create a session for a user (staff phone+OTP login,
      // kiosk operator hand-off) inside the kernel, so the cookie, hooks and
      // ban check all apply. Refuses any call that arrived over HTTP — see the
      // module header; unguarded it would be an authentication bypass.
      serverSession(),
      // NOTE: Better Auth's `phoneNumber()` plugin was registered here in stage 1
      // and has been REMOVED. It was never adopted: staff phone+OTP is served by
      // routes/staff-auth.ts + lib/staff-otp.ts, which enforce the active-staff
      // lookup the plugin cannot (its own /phone-number/send-otp texts ANY
      // number). Nothing called its endpoints — every OTP went to
      // `staff_otp_codes` and `verification` stayed empty.
      //
      // Leaving it registered was not neutral. Every plugin endpoint is mounted
      // under /api/auth/*, so it published an UNAUTHENTICATED
      // POST /api/auth/phone-number/send-otp that sent an SMS to any number on
      // earth at the clinic's Hubtel expense — verified: 200 "code sent" for a
      // number with no account. With Better Auth's IP rate limiter skipping
      // whenever no client address resolves, nothing capped it.
      //
      // Do not re-add it without a flow that actually needs it AND a gate in
      // front of send-otp. See project-docs/auth-consolidation-plan.md.
      // PWA staff sign in by staffId (FDM-S0001). The default username
      // validator rejects dashes, so allow them explicitly. Portal sign-ins
      // use signIn.email and bypass this validator entirely.
      username({
        usernameValidator: (value) => /^[a-zA-Z0-9_-]+$/.test(value),
        displayUsernameValidator: (value) => /^[a-zA-Z0-9_-]+$/.test(value),
      }),
    ],
  })
}

type AuthInstance = ReturnType<typeof buildAuth>

/**
 * One Better Auth instance per distinct configuration, not per request.
 *
 * `getAuth(c)` is called 2–3× on an authenticated request (the interface-scope
 * guard, the route's own session read, sometimes the handler itself) and each
 * call used to rebuild the entire kernel: adapter wiring, plugin endpoint
 * tables, route table, rate-limit state. None of that depends on the request
 * beyond the four values in AuthBuildOptions, so it is memoised on exactly
 * those (plus DATABASE_URL, which selects the adapter's pool).
 *
 * The key space is tiny and bounded — four cookie prefixes × http/https ×
 * same-site/cross-site × one connection string — so the map never grows.
 *
 * Interaction with the session cache: memoising the *kernel* does not memoise
 * any *session*. `auth.api.*` and `auth.handler` are handed the live request
 * headers on every call, so a memoised instance still reads the database. The
 * `hooks.after` closure registered above is likewise per-instance but stateless
 * — it only clears the module-level cache in rbac/session-cache.ts, which every
 * instance shares. Sign-out through any cookie prefix therefore invalidates
 * cached resolutions for all of them.
 */
const authInstances = new Map<string, AuthInstance>()

/**
 * Which cookie prefix this request's session will be read from.
 *
 * Exported because the session-resolution cache in `rbac/session-cache.ts` has
 * to key on it. That cache hashes the Cookie header, but WHICH cookie in that
 * header counts as the session is decided here, by `X-App-Id` — so two requests
 * with identical cookies and different app ids resolve to different users.
 * Cookies are scoped to `.deneldental.com`, so a browser signed into the portal
 * and the Team app sends both tokens to `api.deneldental.com` on every request, and
 * without this in the key whichever app asked first owned the cached answer for
 * both. See `credentialKey`.
 */
export function resolveCookiePrefix(c: Context<HonoEnv>): string {
  // Each frontend sends X-App-Id so the backend can assign an isolated cookie
  // prefix without fragile origin-sniffing. This prevents session collisions
  // when multiple apps share a domain (especially on localhost in dev).
  //
  // Not every caller sets the header, though — e.g. bare fetches that don't go
  // through the shared api-client (the portal's /api/auth/permissions probe), or
  // top-level new-tab navigations that open a backend URL directly (the "Download
  // statement" / receipt-print links, which browsers can't attach headers to).
  // Fall back through progressively weaker signals so those still resolve to the
  // right cookie prefix instead of defaulting to 'pwa' (staff-pwa.session_token)
  // and 401ing despite a valid portal.session_token:
  //   1. Origin-derived interface (detectInterface middleware)
  //   2. Referer-derived interface — a new-tab navigation carries no Origin but
  //      still sends the Referer of the page that opened it (e.g. the portal).
  const ifaceFromOrigin =
    c.var.interface && c.var.interface !== 'unknown' ? c.var.interface : undefined
  let ifaceFromReferer: string | undefined
  if (!ifaceFromOrigin) {
    const referer = c.req.header('Referer')
    if (referer) {
      try {
        const derived = deriveInterface(new URL(referer).origin)
        if (derived !== 'unknown') ifaceFromReferer = derived
      } catch {}
    }
  }
  const appId = c.req.header('X-App-Id') ?? ifaceFromOrigin ?? ifaceFromReferer ?? 'pwa'
  // Each Better-Auth app gets its own cookie prefix so sessions never collide
  // when multiple apps share a browser / domain. hr had been falling into the
  // generic 'staff-pwa' bucket — give it its own. Unknown callers keep the
  // legacy 'staff-pwa' default.
  //
  // `patient` is mapped for the same reason hr was: the Patient app sends
  // `X-App-Id: patient` and Team sends `pwa`, so both used to fall through to
  // `staff-pwa.session_token` and clobber each other. Cookies are port-agnostic,
  // so on localhost that collision fires regardless of dev-server ports.
  //
  // Team is deliberately LEFT on the legacy 'staff-pwa' default rather than
  // given a 'pwa' entry: renaming its prefix would invalidate every live staff
  // session on deploy. Mapping `patient` alone breaks the collision, and the
  // Patient app is the newer of the two. Give Team its own prefix only as a
  // deliberate, announced change.
  return (
    { portal: 'portal', reports: 'reports', hr: 'hr', patient: 'patient' }[appId] ?? 'staff-pwa'
  )
}

/**
 * Returns the Better Auth instance for this request's configuration, building
 * it on first use.
 */
export function getAuth(c: Context<HonoEnv>): AuthInstance {
  const connectionString = process.env.DATABASE_URL!
  const requestHostname = new URL(c.req.url).hostname
  const isLocalhost = requestHostname === 'localhost' || requestHostname === '127.0.0.1'
  const isHttps = !isLocalhost

  const cookiePrefix = resolveCookiePrefix(c)

  // Same-site requires BOTH the frontend and the backend to share deneldental.com.
  // Checking only BETTER_AUTH_URL is insufficient: in staging the backend is on
  // Render (*.onrender.com) but frontends are on *.pages.dev — different
  // registrable domains — so the cookie must be SameSite=None to flow at all.
  // The decision lives in lib/same-site.ts alongside the cookie domain it pairs with.
  const origin = c.req.header('Origin') || c.req.header('Referer') || ''
  const isSameSiteWithFrontend = sharesSiteWithBackend(origin, process.env.BETTER_AUTH_URL, isHttps)

  const key = `${cookiePrefix}|${isHttps}|${isSameSiteWithFrontend}|${connectionString}`
  const existing = authInstances.get(key)
  if (existing) return existing

  const instance = buildAuth({
    db: getDb(connectionString),
    cookiePrefix,
    isHttps,
    isSameSiteWithFrontend,
  })
  authInstances.set(key, instance)
  return instance
}
