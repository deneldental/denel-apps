/**
 * Regression tests for the authentication audit fixes.
 *
 * Every case here corresponds to a finding in
 * `project-docs/auth-security-audit.md` that was fixed and then verified by
 * hand against a running backend. Hand-verification does not survive a
 * refactor, which is the gap these close: each test names its finding, and a
 * failure means that specific defect has come back.
 *
 * Scoped to the pure logic. The parts that need a database or the Better Auth
 * kernel (the ban hook's success gate, OTP atomicity under concurrency, the
 * scope gate) are exercised in the integration suite and by the documented
 * manual probes — they are noted at the bottom so the boundary is explicit
 * rather than accidental.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authBeforeHook } from '../../src/auth'
import { isAccountDisabled } from '../../src/lib/account-sessions'
import { redactSecrets } from '../../src/lib/audit'
import { readAuthIdentifier } from '../../src/lib/auth-identifier'
import { hashOtp, timingSafeEqualHex } from '../../src/lib/otp-hash'
import {
  checkPasswordPolicy,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from '../../src/lib/password-policy'
import { sharesSiteWithBackend } from '../../src/lib/same-site'
import { checkInterfaceMapCoverage } from '../../src/rbac/middleware/detectInterface'

describe('L9 — one password policy at every entry point', () => {
  it('rejects anything shorter than the shared minimum', () => {
    // staff-portal required 8 and staff-core required 10; both are now this.
    const oneShort = `a!${'b'.repeat(MIN_PASSWORD_LENGTH - 3)}`
    expect(oneShort).toHaveLength(MIN_PASSWORD_LENGTH - 1)
    expect(checkPasswordPolicy(oneShort).ok).toBe(false)
    // …and the same string one character longer is accepted, so the test is
    // pinning the boundary rather than just "short things fail".
    expect(checkPasswordPolicy(`${oneShort}c`).ok).toBe(true)
    expect(checkPasswordPolicy('short').ok).toBe(false)
  })

  it('accepts a long passphrase with no symbols or digits', () => {
    // NIST 800-63B: length, not composition. A rule that forces `Password1!`
    // over `correct horse battery staple` makes things worse.
    expect(checkPasswordPolicy('correct horse battery staple').ok).toBe(true)
  })

  it('caps length so hashing cannot be turned into a CPU attack', () => {
    expect(checkPasswordPolicy('a1! '.repeat(200)).ok).toBe(false)
    expect(checkPasswordPolicy('x'.repeat(MAX_PASSWORD_LENGTH + 1)).ok).toBe(false)
  })

  it('rejects guessable content regardless of length', () => {
    expect(checkPasswordPolicy('denelclinic2026password').ok).toBe(false)
    expect(checkPasswordPolicy('framadadental123456').ok).toBe(false)
    expect(checkPasswordPolicy('aaaaaaaaaaaaaaaa').ok).toBe(false)
    expect(checkPasswordPolicy('1234567890123456').ok).toBe(false)
  })

  it('rejects a password containing the account identifier', () => {
    // Guessable by anyone who knows whose account it is — for staff, everyone.
    expect(checkPasswordPolicy('melarc-is-my-password', 'melarc@denel.test').ok).toBe(false)
    // A short local-part must not make every password fail.
    expect(checkPasswordPolicy('unrelated passphrase here', 'ab@denel.test').ok).toBe(true)
  })

  it('requires a password at all', () => {
    expect(checkPasswordPolicy('').ok).toBe(false)
  })
})

describe('P1-16 — Better Auth sets passwords under the same rule', () => {
  // Better Auth checked only the length on the endpoints where it writes a password itself (and
  // nothing on its admin create-user), so the e-mailed reset, the change page and its own admin
  // endpoints took a password every route of ours would refuse. Its `before` hook (auth.ts) now
  // runs the rule first on all four.
  //
  // The hook is called with what Better Auth hands it: `path` is the endpoint's own path and
  // `body` the parsed request body.
  const runHook = (path: string, body: Record<string, unknown>) =>
    authBeforeHook({ path, body } as never).then(
      () => null,
      (err: { name?: string; statusCode?: number; message?: string }) => err
    )
  const STRONG = 'Correct-Horse-Battery-93'

  it("Better Auth's three password endpoints refuse a weak password", async () => {
    for (const path of ['/change-password', '/reset-password', '/admin/set-user-password']) {
      for (const weak of ['too-short-1', 'Denel-Dental-Clinic', '12345678901234']) {
        const refusal = await runHook(path, {
          newPassword: weak,
          currentPassword: 'What-They-Had-Before-9',
          token: 'reset-token',
          userId: 'user-1',
        })
        expect(refusal?.name, `${path} ${weak}`).toBe('APIError')
        expect(refusal?.statusCode, `${path} ${weak}`).toBe(400)
        // The same sentence every route and screen gives.
        expect(refusal?.message, `${path} ${weak}`).toBe(checkPasswordPolicy(weak).error)
      }
      // A password that meets the rule is left to Better Auth.
      expect(
        await runHook(path, { newPassword: STRONG, currentPassword: 'What-They-Had-Before-9' }),
        path
      ).toBeNull()
    }
  })

  it("Better Auth's admin create-user refuses a weak password too, and one that holds the new address", async () => {
    // The fourth endpoint that writes a password itself: the admin plugin's create-user, which
    // takes it as `password` beside the new account's `email`, and checked nothing at all.
    const make = (password: unknown) =>
      runHook('/admin/create-user', {
        email: 'kwame.asante@clinic.test',
        name: 'Kwame Asante',
        role: 'user',
        password,
      })
    for (const weak of ['too-short-1', 'Denel-Dental-Clinic', '12345678901234']) {
      const refusal = await make(weak)
      expect(refusal?.statusCode, weak).toBe(400)
      expect(refusal?.message, weak).toBe(checkPasswordPolicy(weak).error)
    }
    const holdsAddress = 'kwame.asante-blue-river'
    const refusal = await make(holdsAddress)
    expect(refusal?.statusCode).toBe(400)
    expect(refusal?.message).toBe(
      checkPasswordPolicy(holdsAddress, 'kwame.asante@clinic.test').error
    )

    expect(await make(STRONG)).toBeNull()
    // No password at all, or an empty one, makes no credential: nothing is being set.
    expect(await make(undefined)).toBeNull()
    expect(await make('')).toBeNull()
  })

  it('still refuses the same password again on a change', async () => {
    const refusal = await runHook('/change-password', {
      currentPassword: STRONG,
      newPassword: STRONG,
    })
    expect(refusal?.statusCode).toBe(400)
    expect(refusal?.message).toMatch(/different/i)
  })

  it('never judges a password on the way in: a sign-in is not a password being set', async () => {
    // An existing password from before the rule (the seeded administrator's, say) still signs in.
    for (const path of ['/sign-in/email', '/sign-out', '/request-password-reset']) {
      expect(
        await runHook(path, { email: 'someone@clinic.test', password: 'password123' }),
        path
      ).toBeNull()
    }
  })

  describe("…and against the account's e-mail address, as the screens are", () => {
    // Better Auth hands the hook its own context: the session it has read so far and the
    // adapter it reads accounts with. Both are faked here; nothing reaches a database.
    const AMA = { id: 'user-ama', name: 'Ama Owusu', email: 'ama.owusu@clinic.test' }
    const HOLDS_ADDRESS = 'ama.owusu-blue-river'
    const sessionOf = (user: Record<string, unknown>) => ({ user, session: { id: 'session-1' } })

    /** The adapter's two reads; `failing` makes both throw, as an unreachable database would. */
    function accounts({ failing = false } = {}) {
      return {
        findUserById: vi.fn(async (id: string) => {
          if (failing) throw new Error('database unavailable')
          return id === AMA.id ? AMA : null
        }),
        findVerificationValue: vi.fn(async (identifier: string) => {
          if (failing) throw new Error('database unavailable')
          return identifier === 'reset-password:tok-1'
            ? { value: AMA.id, expiresAt: new Date(Date.now() + 60_000) }
            : null
        }),
        deleteVerificationByIdentifier: vi.fn(async () => {}),
      }
    }

    const runIn = (
      path: string,
      body: Record<string, unknown>,
      context: Record<string, unknown>,
      query?: Record<string, unknown>
    ) =>
      authBeforeHook({ path, body, query, context } as never).then(
        () => null,
        (err: { name?: string; statusCode?: number; message?: string }) => err
      )

    /** Each endpoint, with a context in which the account is known. */
    const known = () => [
      {
        path: '/change-password',
        body: { currentPassword: 'What-They-Had-Before-9' },
        context: { session: sessionOf(AMA), internalAdapter: accounts() },
      },
      {
        path: '/admin/set-user-password',
        body: { userId: AMA.id },
        context: {
          session: sessionOf({ id: 'user-boss', email: 'boss@clinic.test', role: 'admin' }),
          internalAdapter: accounts(),
        },
      },
      {
        path: '/reset-password',
        body: { token: 'tok-1' },
        context: { session: null, internalAdapter: accounts() },
      },
    ]

    it("Better Auth's three endpoints refuse a password that holds the account's e-mail address", async () => {
      for (const { path, body, context } of known()) {
        const refusal = await runIn(path, { ...body, newPassword: HOLDS_ADDRESS }, context)
        expect(refusal?.statusCode, path).toBe(400)
        expect(refusal?.message, path).toBe(checkPasswordPolicy(HOLDS_ADDRESS, AMA.email).error)
      }
      // The e-mailed link may carry its token in the query instead of the body.
      const refusal = await runIn(
        '/reset-password',
        { newPassword: HOLDS_ADDRESS },
        { session: null, internalAdapter: accounts() },
        { token: 'tok-1' }
      )
      expect(refusal?.message).toBe(checkPasswordPolicy(HOLDS_ADDRESS, AMA.email).error)
    })

    it('still lets a password that meets the rule through', async () => {
      for (const { path, body, context } of known()) {
        expect(await runIn(path, { ...body, newPassword: STRONG }, context), path).toBeNull()
      }
    })

    it('falls back to the plain rule when a lookup fails or finds nothing', async () => {
      const failing = [
        {
          path: '/change-password',
          context: { session: null, internalAdapter: accounts({ failing: true }) },
        },
        {
          path: '/admin/set-user-password',
          context: {
            session: sessionOf({ id: 'user-boss', role: 'admin' }),
            internalAdapter: accounts({ failing: true }),
          },
        },
        {
          path: '/reset-password',
          context: { session: null, internalAdapter: accounts({ failing: true }) },
        },
      ]
      const body = { currentPassword: 'What-They-Had-Before-9', userId: AMA.id, token: 'tok-1' }
      for (const { path, context } of failing) {
        // Nothing to compare it with: accepted here, as before the lookup existed…
        expect(await runIn(path, { ...body, newPassword: HOLDS_ADDRESS }, context), path).toBeNull()
        // …and the rule itself still holds.
        const refusal = await runIn(path, { ...body, newPassword: 'too-short-1' }, context)
        expect(refusal?.message, path).toBe(checkPasswordPolicy('too-short-1').error)
      }
      // Found nothing: an unknown user, a token nobody holds.
      const nobody = { session: null, internalAdapter: accounts() }
      const admin = { ...nobody, session: sessionOf({ id: 'user-boss', role: 'admin' }) }
      const holds = { newPassword: HOLDS_ADDRESS }
      expect(
        await runIn('/admin/set-user-password', { ...holds, userId: 'user-x' }, admin)
      ).toBeNull()
      expect(await runIn('/reset-password', { ...holds, token: 'tok-x' }, nobody)).toBeNull()
    })

    it("looks at the target's address on the admin set-password only for an administrator", async () => {
      // Before the plugin's own check, an answer that depended on the target's address would tell
      // anyone, signed in or not, what it starts with.
      for (const session of [null, sessionOf({ id: 'user-recep', role: 'user' })]) {
        const adapter = accounts()
        const answer = await runIn(
          '/admin/set-user-password',
          { userId: AMA.id, newPassword: HOLDS_ADDRESS },
          { session, internalAdapter: adapter }
        )
        expect(answer).toBeNull()
        expect(adapter.findUserById).not.toHaveBeenCalled()
      }
    })

    it('only reads the reset token, never spends it', async () => {
      const adapter = accounts()
      await runIn(
        '/reset-password',
        { token: 'tok-1', newPassword: STRONG },
        { session: null, internalAdapter: adapter }
      )
      expect(adapter.findVerificationValue).toHaveBeenCalledWith('reset-password:tok-1')
      expect(adapter.deleteVerificationByIdentifier).not.toHaveBeenCalled()
    })
  })
})

describe('L10 — one-time codes are keyed, not bare SHA-256', () => {
  beforeEach(() => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret-that-is-at-least-32-chars-long')
  })

  it('does not produce SHA-256(code)', async () => {
    // The whole finding: a 6-digit space is exhaustible instantly, so an
    // unkeyed digest is not a hash — anyone who can read the table recovers
    // every live code.
    const { createHash } = await import('node:crypto')
    const bare = createHash('sha256').update('123456').digest('hex')
    expect(await hashOtp('123456', 'staff')).not.toBe(bare)
  })

  it('is stable for the same input', async () => {
    expect(await hashOtp('123456', 'staff')).toBe(await hashOtp('123456', 'staff'))
  })

  it('separates the staff and patient domains', async () => {
    // A digest captured from one table must not verify against the other.
    expect(await hashOtp('123456', 'staff')).not.toBe(await hashOtp('123456', 'patient'))
  })

  it('refuses to hash without a key rather than falling back to a constant', async () => {
    // The key is imported once and cached for the life of the process, so this
    // needs a fresh module instance — stubbing the env after another test has
    // already hashed something would assert nothing.
    vi.resetModules()
    vi.stubEnv('BETTER_AUTH_SECRET', '')
    const fresh = await import('../../src/lib/otp-hash')
    await expect(fresh.hashOtp('123456', 'staff')).rejects.toThrow(/BETTER_AUTH_SECRET/)
  })
})

describe('timingSafeEqualHex', () => {
  it('compares correctly', () => {
    expect(timingSafeEqualHex('abcd', 'abcd')).toBe(true)
    expect(timingSafeEqualHex('abcd', 'abce')).toBe(false)
    expect(timingSafeEqualHex('abcd', 'abcde')).toBe(false)
    expect(timingSafeEqualHex('', '')).toBe(true)
  })
})

describe('H5 / P2 — isAccountDisabled is the one account-status rule', () => {
  it('treats an unbanned account as enabled', () => {
    expect(isAccountDisabled({ banned: false })).toBe(false)
    expect(isAccountDisabled({})).toBe(false)
    expect(isAccountDisabled({ banned: null })).toBe(false)
  })

  it('treats a live ban as disabled', () => {
    expect(isAccountDisabled({ banned: true })).toBe(true)
    expect(isAccountDisabled({ banned: true, banExpires: new Date(Date.now() + 60_000) })).toBe(
      true
    )
  })

  it('treats a lapsed ban as enabled, matching the admin plugin', () => {
    // Mirrors better-auth's own semantics. One stack accepting a credential the
    // other rejects is the bug class this function exists to close.
    expect(isAccountDisabled({ banned: true, banExpires: new Date(Date.now() - 60_000) })).toBe(
      false
    )
  })
})

describe('L4 — CORS origins and the interface map must agree', () => {
  it('reports an allowed origin that has no interface mapping', () => {
    // The pwa → patient/team split moved the portal and staff PWA to new
    // hostnames; ALLOWED_ORIGINS was updated and the map was not, so both
    // resolved to "unknown" in production with no symptom.
    expect(checkInterfaceMapCoverage(['https://brand-new-app.example.com'])).toEqual([
      'https://brand-new-app.example.com',
    ])
  })

  it('stays quiet for mapped origins', () => {
    expect(
      checkInterfaceMapCoverage(['https://portal.deneldental.com', 'http://localhost:5173'])
    ).toEqual([])
  })

  it('stays quiet for deliberately unmapped origins and wildcards', () => {
    // The apex (marketing), app. (patient) and reports. are authorised by other
    // means; the substring entry covers every deneldental.com origin the map
    // does not name.
    expect(
      checkInterfaceMapCoverage(['https://deneldental.com', '*.portal-22g.pages.dev', '  '])
    ).toEqual([])
    expect(checkInterfaceMapCoverage(['https://app.deneldental.com'])).toEqual([])
  })
})

describe('session cookie same-site detection (single deneldental.com domain)', () => {
  // The whole app suite now lives under one registrable domain, so a browser on
  // any app sends its session cookie to api.deneldental.com as a same-site
  // request → SameSite=Lax + a .deneldental.com parent-domain cookie. Anything
  // NOT on that domain (staging on *.pages.dev, a Render backend) must fall to
  // SameSite=None or the cookie never flows. Getting this wrong silently breaks
  // sign-in on deploy, which is why it is pinned here.
  it('treats a deneldental.com app with the deneldental.com API as same-site', () => {
    expect(
      sharesSiteWithBackend('https://portal.deneldental.com', 'https://api.deneldental.com', true)
    ).toBe(true)
    expect(
      sharesSiteWithBackend('https://app.deneldental.com', 'https://api.deneldental.com', true)
    ).toBe(true)
  })

  it('is cross-site when the frontend is a pages.dev preview', () => {
    expect(
      sharesSiteWithBackend('https://staging.portal.pages.dev', 'https://api.deneldental.com', true)
    ).toBe(false)
  })

  it('is cross-site when the backend is a Render staging URL', () => {
    expect(
      sharesSiteWithBackend(
        'https://portal.deneldental.com',
        'https://denel-api.onrender.com',
        true
      )
    ).toBe(false)
  })

  it('is never same-site over http, so local dev is unaffected', () => {
    expect(sharesSiteWithBackend('http://localhost:5173', 'http://localhost:3000', false)).toBe(
      false
    )
  })

  it('does not treat a lookalike domain as same-site', () => {
    // The check is on the registrable-domain boundary, not a bare substring:
    // neither a suffix collision nor a subdomain trick counts.
    expect(
      sharesSiteWithBackend('https://notdeneldental.com', 'https://api.deneldental.com', true)
    ).toBe(false)
    expect(
      sharesSiteWithBackend(
        'https://portal.deneldental.com.evil.test',
        'https://api.deneldental.com',
        true
      )
    ).toBe(false)
  })
})

describe('post-remediation: the throttle must see what the kernel sees', () => {
  const form = (body: string, contentType: string) =>
    new Request('http://x/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'Content-Type': contentType },
      body,
    })

  it('reads the identifier from a JSON body', async () => {
    const req = form(JSON.stringify({ email: 'a@b.test', password: 'x' }), 'application/json')
    expect(await readAuthIdentifier(req)).toEqual({ kind: 'found', identifier: 'a@b.test' })
  })

  it('reads the identifier from a form-encoded body', async () => {
    // THE BYPASS. Better Auth's /sign-in/email declares
    // allowedMediaTypes: ["application/x-www-form-urlencoded", "application/json"],
    // so this body authenticates normally — but `request.json()` throws on it,
    // which left `identifier` null and skipped the throttle, the failure
    // counter and the auth-event record entirely.
    const req = form('email=a%40b.test&password=guess', 'application/x-www-form-urlencoded')
    expect(await readAuthIdentifier(req)).toEqual({ kind: 'found', identifier: 'a@b.test' })
  })

  it('reads the identifier from a multipart body', async () => {
    const fd = new FormData()
    fd.set('email', 'a@b.test')
    fd.set('password', 'guess')
    const req = new Request('http://x/api/auth/sign-in/email', { method: 'POST', body: fd })
    expect(await readAuthIdentifier(req)).toEqual({ kind: 'found', identifier: 'a@b.test' })
  })

  it('reports a parsed body with no identifier as absent, not found', async () => {
    const req = form(JSON.stringify({ password: 'x' }), 'application/json')
    expect(await readAuthIdentifier(req)).toEqual({ kind: 'absent' })
  })

  it('reports an unreadable body as unparseable so the caller can fail closed', async () => {
    const req = form('not json at all', 'application/json')
    expect(await readAuthIdentifier(req)).toEqual({ kind: 'unparseable' })
  })

  it('leaves the original body readable for the kernel', async () => {
    const req = form(JSON.stringify({ email: 'a@b.test' }), 'application/json')
    await readAuthIdentifier(req)
    await expect(req.json()).resolves.toEqual({ email: 'a@b.test' })
  })
})

describe('audit_logs must never hold a credential', () => {
  it('redacts password-like keys but keeps the surrounding record', () => {
    // routes/users.ts passed the raw request body as `changes` on user-create
    // and admin-password-set, so the CLEARTEXT password of every portal-created
    // account was persisted to a table /api/audit-logs serves.
    expect(redactSecrets({ email: 'a@b.test', password: 'hunter2', roleId: 'doctor' })).toEqual({
      email: 'a@b.test',
      password: '[redacted]',
      roleId: 'doctor',
    })
  })

  it('redacts nested and aliased secrets', () => {
    expect(
      redactSecrets({
        user: { newPassword: 'x', confirmPassword: 'x' },
        apiKey: 'k',
        items: [{ secret: 's' }],
        name: 'keep me',
      })
    ).toEqual({
      user: { newPassword: '[redacted]', confirmPassword: '[redacted]' },
      apiKey: '[redacted]',
      items: [{ secret: '[redacted]' }],
      name: 'keep me',
    })
  })

  it('leaves records with no secrets untouched', () => {
    const clean = { amount: 100, note: 'passed review' }
    expect(redactSecrets(clean)).toEqual(clean)
  })
})

/**
 * Covered elsewhere, deliberately:
 *
 *  - P1 (the ban hook firing on rejected calls) needs the Better Auth kernel to
 *    produce a real `APIError` in `context.returned`; asserting on a hand-built
 *    stub would test the stub. Verified against a running backend: an
 *    unauthenticated POST to /admin/ban-user returns 401 and leaves the
 *    victim's session intact.
 *  - M4 (OTP replay) is a concurrency property — two simultaneous requests with
 *    the same correct code must yield exactly one session. Verified live.
 *  - M1's uniform failure message spans route handlers and the OTP library;
 *    verified live across all three branches of the forgot-password flow.
 *  - `resolvedEnvironment()` reads process.env at call time and is asserted by
 *    the dev-behaviour smoke checks; a unit test would mostly restate the
 *    implementation.
 *  - The portal reset revoking every session needs the kernel to run
 *    `onPasswordReset`; the hook body is a single call into
 *    `revokeAllSessionsForUser`, which the offboarding integration test
 *    already covers.
 *  - The PermissionEngine admin bypass on `roleId` alone needs a database —
 *    asserted by the RBAC matrix suite.
 */
