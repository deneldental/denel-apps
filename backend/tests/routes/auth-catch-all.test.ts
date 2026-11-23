/**
 * The Better Auth catch-all in app.ts (`/api/auth/*`), with the kernel mocked. Production
 * walkthrough, Task 4.2 (project-docs/production-walkthrough-plan.md).
 *
 * P1-36 — the username plugin mounts POST /api/auth/sign-in/username, the staff-ID sign-in. No
 * app uses it (the Team app signs in with a phone number and a text code), and it sat outside
 * the per-account lockout and the sign-in record, which read /sign-in/email only. The catch-all
 * answers 404 for it before the kernel sees the request; the plugin stays, because it owns the
 * staff-ID columns. The plugin's /is-username-available, which told anyone whether a staff ID
 * exists, is closed the same way, and so is the admin plugin's /admin/create-user, which made a
 * bare login outside the routes that make a whole person (no app uses any of them).
 *
 * P1-23 — what the catch-all records for a sign-in, a password change and a reset through the
 * e-mailed link: one audit entry naming the person (from Better Auth's answer, or the reset
 * token's owner), the app and the address, never a token or a password, and no generic row from
 * the audit middleware beside it. The real-database version of this is
 * tests/integration/auth-audit-trail.test.ts.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const handler = vi.fn<(req: Request) => Promise<Response>>()
const getSession = vi.fn<() => Promise<unknown>>(async () => null)

/** Better Auth's own account reads: one live reset token, spent by a successful reset. */
const resetTokens = new Map<string, string>()
const AMA = { id: 'user-ama', name: 'Ama Owusu', email: 'ama@clinic.test' }
const internalAdapter = {
  findVerificationValue: vi.fn(async (identifier: string) => {
    const userId = resetTokens.get(identifier)
    return userId ? { value: userId, expiresAt: new Date(Date.now() + 60_000) } : null
  }),
  findUserById: vi.fn(async (id: string) => (id === AMA.id ? AMA : null)),
}

vi.mock('../../src/auth', async (importOriginal) => ({
  // The real prefix rule: the audit entry names the app the way the new session is stamped (P1-25).
  resolveCookiePrefix: (await importOriginal<typeof import('../../src/auth')>())
    .resolveCookiePrefix,
  getAuth: () => ({
    handler,
    api: { getSession },
    $context: Promise.resolve({ internalAdapter }),
  }),
}))
vi.mock('../../src/lib/login-limiter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/login-limiter')>()),
  checkIdentifierThrottle: vi.fn(async () => ({ allowed: true, retryAfterMs: 0 })),
  recordFailure: vi.fn(async () => {}),
  recordSuccess: vi.fn(async () => {}),
}))
vi.mock('../../src/lib/auth-events', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/auth-events')>()),
  recordAuthEvent: vi.fn(),
}))
vi.mock('../../src/lib/auth-audit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/auth-audit')>()),
  recordAuthAudit: vi.fn(async () => {}),
}))
// The audit middleware calls createAuditLog from inside lib/audit.ts, where a mock of the export
// cannot reach, so the rows are watched where they are written: every insert lands here.
const written: Array<Record<string, unknown>> = []
const fakeDb = {
  insert: () => ({
    values: (row: Record<string, unknown>) => {
      written.push(row)
      return { returning: async () => [row] }
    },
  }),
}
vi.mock('../../src/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/db')>()),
  getDb: () => fakeDb,
}))

import { recordAuthAudit } from '../../src/lib/auth-audit'
import { recordAuthEvent } from '../../src/lib/auth-events'

type App = { request: (input: string, init?: RequestInit) => Response | Promise<Response> }
let app: App

/** What the catch-all handed to the audit trail (the database handle left out). */
const recordedEntries = () => vi.mocked(recordAuthAudit).mock.calls.map(([, input]) => input)
/** The generic rows the audit middleware wrote (recordAuthAudit itself is mocked). */
const genericAuditRows = () => written.filter((row) => 'module' in row)

const IP_HEADER = (process.env.TRUSTED_IP_HEADER ?? 'cf-connecting-ip').toLowerCase()
const PORTAL = { Origin: 'http://localhost:5173', 'X-App-Id': 'portal' }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...PORTAL, ...headers },
    body: JSON.stringify(body),
  })

/** Lets a fire-and-forget write that was started during the request run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeAll(async () => {
  // The schema refuses vitest's NODE_ENV=test. Nothing here may reach a database: an address
  // nobody listens on makes sure of it.
  vi.stubEnv('NODE_ENV', 'development')
  vi.stubEnv('DATABASE_URL', 'postgresql://unit:unit@127.0.0.1:9/unit')
  vi.stubEnv('BETTER_AUTH_SECRET', 'unit-test-secret-that-is-at-least-32-characters')
  vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:3000')
  const { validateBackendEnv } = await import('../../src/config/env')
  validateBackendEnv()
  app = (await import('../../src/app')).app as unknown as App
}, 180_000)

afterEach(() => {
  vi.clearAllMocks()
  getSession.mockImplementation(async () => null)
  written.length = 0
  resetTokens.clear()
})

describe('the staff-ID sign-in is closed (P1-36)', () => {
  it('/api/auth/sign-in/username answers 404 and never reaches Better Auth', async () => {
    handler.mockImplementation(async () => json({ token: 't', user: { id: 'u' } }))
    for (const path of ['/api/auth/sign-in/username', '/api/auth/sign-in/username/']) {
      const res = await post(path, { username: 'fdm-s0001', password: 'Correct-Horse-Battery-93' })
      expect(res.status, path).toBe(404)
    }
    expect(handler).not.toHaveBeenCalled()
  })

  it('/api/auth/is-username-available answers 404 too: nobody can ask whether a staff ID exists', async () => {
    handler.mockImplementation(async () => json({ available: false }))
    for (const path of ['/api/auth/is-username-available', '/api/auth/is-username-available/']) {
      const res = await post(path, { username: 'fdm-s0001' })
      expect(res.status, path).toBe(404)
    }
    expect(handler).not.toHaveBeenCalled()
  })

  it('/api/auth/admin/create-user answers 404: a login is made only by the routes that make the whole person', async () => {
    handler.mockImplementation(async () => json({ user: { id: 'u' } }))
    for (const path of ['/api/auth/admin/create-user', '/api/auth/admin/create-user/']) {
      const res = await post(path, {
        email: 'someone@clinic.test',
        name: 'Someone',
        password: 'Correct-Horse-Battery-93',
      })
      expect(res.status, path).toBe(404)
    }
    expect(handler).not.toHaveBeenCalled()
  })

  it('the admin plugin is closed as a whole: not one of its endpoints reaches Better Auth', async () => {
    handler.mockImplementation(async () =>
      json({ ok: true, sessions: [{ token: 'secret-token' }] })
    )
    const endpoints = [
      'impersonate-user',
      'stop-impersonating',
      'set-role',
      'update-user',
      'remove-user',
      'ban-user',
      'unban-user',
      'set-user-password',
      'revoke-user-session',
      'revoke-user-sessions',
      'list-users',
      'list-user-sessions',
      'get-user',
      'has-permission',
      'create-user',
    ]
    for (const endpoint of endpoints) {
      for (const path of [`/api/auth/admin/${endpoint}`, `/api/auth/admin/${endpoint}/`]) {
        const res = await post(path, { userId: 'someone', role: 'admin' })
        expect(res.status, path).toBe(404)
        expect(await res.text(), path).not.toContain('secret-token')
      }
    }
    // A GET too (list-users, get-user, list-user-sessions are GET/POST endpoints).
    const get = await app.request('/api/auth/admin/list-users?limit=1', { headers: PORTAL })
    expect(get.status).toBe(404)
    expect(handler).not.toHaveBeenCalled()
  })

  it('no spelling of an admin path slips by: encoded, doubled slashes, capitals, the bare prefix', async () => {
    handler.mockImplementation(async () => json({ ok: true }))
    for (const path of [
      '/api/auth/admin',
      '/api/auth/admin/',
      '/api/auth//admin/list-users',
      '/api/auth/admin//impersonate-user',
      '/api/auth/ADMIN/impersonate-user',
      '/api/auth/Admin/Set-Role',
      '/api/auth/%61dmin/impersonate-user',
      '/api/auth/admin%2Fimpersonate-user',
      '/api/auth/admin/impersonate-user%2F',
      '/api/auth/List-Sessions',
    ]) {
      const res = await post(path, { userId: 'someone' })
      expect(res.status, path).toBe(404)
    }
    expect(handler).not.toHaveBeenCalled()
  })

  it('/api/auth/list-sessions answers 404: a session token never leaves the server', async () => {
    handler.mockImplementation(async () => json([{ token: 'secret-token', id: 's1' }]))
    for (const path of ['/api/auth/list-sessions', '/api/auth/list-sessions/']) {
      const res = await app.request(path, { headers: PORTAL })
      expect(res.status, path).toBe(404)
      expect(await res.text(), path).not.toContain('secret-token')
    }
    expect(handler).not.toHaveBeenCalled()
  })

  it('the neighbours of the closed doors stay open', async () => {
    handler.mockImplementation(async () => json({ ok: true }))
    // A path that only STARTS like the admin prefix is not behind it, and the app's real paths
    // are untouched: each one reaches Better Auth (the sign-in goes through the app's own
    // lockout first, so it is checked by status only).
    for (const [path, method] of [
      ['/api/auth/get-session', 'GET'],
      ['/api/auth/sign-out', 'POST'],
      ['/api/auth/administrator-note', 'POST'],
    ] as const) {
      handler.mockClear()
      const res = await app.request(path, { method, headers: PORTAL })
      expect(res.status, path).not.toBe(404)
      expect(handler, path).toHaveBeenCalledTimes(1)
    }
    const signIn = await app.request('/api/auth/sign-in/email', { method: 'POST', headers: PORTAL })
    expect(signIn.status).not.toBe(404)
  })

  it('every other Better Auth path still reaches the kernel', async () => {
    handler.mockImplementation(async () => json(null))
    const res = await app.request('/api/auth/get-session', { headers: PORTAL })
    expect(res.status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(1)
  })
})

describe('two more Better Auth doors that no app uses are closed (audit sec-5)', () => {
  // /verify-password lets any session holder (an unlocked desk, a stolen cookie) test passwords at
  // the global rate, outside the per-account lockout that guards /sign-in/email, and without the
  // 5-a-minute limit /change-password has. /update-session writes session fields from the browser
  // (the admin plugin's `impersonatedBy` is client-writable there). The apps call only
  // getSession, signOut, signIn.email, changePassword, resetPassword and requestPasswordReset.
  it('/api/auth/verify-password answers 404 and never reaches Better Auth', async () => {
    handler.mockImplementation(async () => json({ status: true }))
    for (const path of [
      '/api/auth/verify-password',
      '/api/auth/verify-password/',
      '/api/auth/Verify-Password',
      '/api/auth/verify%2Dpassword',
      '/api/auth//verify-password',
    ]) {
      const res = await post(path, { password: 'a-guess' }, { Cookie: 'portal.session_token=abc' })
      expect(res.status, path).toBe(404)
    }
    expect(handler).not.toHaveBeenCalled()
  })

  it('/api/auth/update-session answers 404 and never reaches Better Auth', async () => {
    handler.mockImplementation(async () => json({ status: true }))
    for (const path of [
      '/api/auth/update-session',
      '/api/auth/update-session/',
      '/api/auth/UPDATE-SESSION',
      '/api/auth/update%2Dsession',
      '/api/auth//update-session',
    ]) {
      const res = await post(
        path,
        { impersonatedBy: 'someone' },
        { Cookie: 'portal.session_token=abc' }
      )
      expect(res.status, path).toBe(404)
    }
    expect(handler).not.toHaveBeenCalled()
  })

  it('a path that only starts like a closed one is not behind the door', async () => {
    handler.mockImplementation(async () => json({ ok: true }))
    for (const path of ['/api/auth/verify-password-note', '/api/auth/update-session-note']) {
      handler.mockClear()
      const res = await post(path, {})
      expect(res.status, path).not.toBe(404)
      expect(handler, path).toHaveBeenCalledTimes(1)
    }
  })
})

describe('a sign-in and a password change leave one record each (P1-23)', () => {
  const SIGNED_IN = {
    redirect: false,
    token: 'session-token-from-better-auth',
    user: { id: 'user-ama', name: 'Ama Owusu', email: 'ama@clinic.test', mustChangePassword: true },
  }

  it('a successful sign-in names the person from the answer, the app and the address', async () => {
    // The browser still holds the previous person's cookie: the generic audit row used to name them.
    getSession.mockImplementation(async () => ({
      user: { id: 'user-previous', name: 'Kofi Mensah', email: 'kofi@clinic.test' },
      session: { id: 's-0' },
    }))
    handler.mockImplementation(async () => json(SIGNED_IN))
    const res = await post(
      '/api/auth/sign-in/email',
      { email: 'ama@clinic.test', password: 'Correct-Horse-Battery-93' },
      {
        [IP_HEADER]: '203.0.113.9',
        'User-Agent': 'unit-browser',
        Cookie: 'portal.session_token=previous-person',
      }
    )
    await settle()

    expect(res.status).toBe(200)
    // The browser still gets the whole answer.
    expect(await res.json()).toEqual(SIGNED_IN)
    expect(recordedEntries()).toEqual([
      {
        action: 'sign_in',
        userId: 'user-ama',
        name: 'Ama Owusu',
        appScope: 'portal',
        wasForced: true,
        ipAddress: '203.0.113.9',
        userAgent: 'unit-browser',
      },
    ])
    expect(JSON.stringify(recordedEntries())).not.toContain(SIGNED_IN.token)

    // The sign-in event names the account now, too.
    expect(recordAuthEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'sign_in', outcome: 'success', userId: 'user-ama' })
    )
    // …and the audit middleware adds no row of its own (it would name the previous person).
    expect(genericAuditRows()).toEqual([])
  })

  it("names the app as the sign-in's session is stamped: a reports sign-in is 'reports', not 'portal'", async () => {
    // P1-25 — the Sessions tab shows the app each session was stamped with
    // (appScopeForCookiePrefix). The entry used `resolveAppScope`, which knows no reports app and
    // called a reports sign-in 'portal'; the audit and the tab now say the same thing.
    handler.mockImplementation(async () => json(SIGNED_IN))
    const signInFrom = (headers: Record<string, string>) =>
      app.request('/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ email: 'ama@clinic.test', password: 'Correct-Horse-Battery-93' }),
      })

    await signInFrom({ Origin: 'https://reports.deneldental.com', 'X-App-Id': 'reports' })
    await signInFrom({ Origin: 'http://localhost:5176', 'X-App-Id': 'hr' })
    await settle()

    expect(recordedEntries().map((e) => e.appScope)).toEqual(['reports', 'hr'])
  })

  it('a refused sign-in leaves the auth event only, with nobody named', async () => {
    handler.mockImplementation(async () => json({ message: 'Invalid email or password' }, 401))
    const res = await post('/api/auth/sign-in/email', {
      email: 'ama@clinic.test',
      password: 'not-the-password',
    })
    await settle()

    expect(res.status).toBe(401)
    expect(recordAuthAudit).not.toHaveBeenCalled()
    expect(recordAuthEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'sign_in', outcome: 'failure', userId: null })
    )
  })

  it('a password change names the person who made it, read before Better Auth ends the session', async () => {
    getSession.mockImplementation(async () => ({
      user: {
        id: 'user-ama',
        name: 'Ama Owusu',
        email: 'ama@clinic.test',
        mustChangePassword: true,
      },
      session: { id: 's-1' },
    }))
    // Better Auth deletes the caller's sessions during the change, so after it nobody is signed in.
    // Its answer names the person whose password it changed.
    handler.mockImplementation(async () => {
      getSession.mockImplementation(async () => null)
      return json({ token: 'fresh-session-token', user: AMA })
    })
    const res = await post(
      '/api/auth/change-password',
      {
        currentPassword: 'Given-By-Someone-Else-1',
        newPassword: 'Chosen-By-Ama-Alone-2',
        revokeOtherSessions: true,
      },
      { [IP_HEADER]: '203.0.113.10', Cookie: 'portal.session_token=abc' }
    )
    await settle()

    expect(res.status).toBe(200)
    expect(recordedEntries()).toEqual([
      {
        action: 'password_changed',
        userId: 'user-ama',
        name: 'Ama Owusu',
        appScope: 'portal',
        wasForced: true,
        ipAddress: '203.0.113.10',
        userAgent: null,
      },
    ])
    const recorded = JSON.stringify(recordedEntries())
    for (const secret of [
      'fresh-session-token',
      'Chosen-By-Ama-Alone-2',
      'Given-By-Someone-Else-1',
    ])
      expect(recorded).not.toContain(secret)
    expect(recordAuthEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'password_changed', outcome: 'success', userId: 'user-ama' })
    )
    expect(genericAuditRows()).toEqual([])
  })

  it("a password change is put down to the person Better Auth's answer names, not to whoever the cookies suggested", async () => {
    // The read before the kernel finds someone else — a leftover cookie of another person, say.
    getSession.mockImplementation(async () => ({
      user: {
        id: 'user-previous',
        name: 'Kofi Mensah',
        email: 'kofi@clinic.test',
        mustChangePassword: true,
      },
      session: { id: 's-0' },
    }))
    handler.mockImplementation(async () => json({ token: 'fresh-session-token', user: AMA }))
    const res = await post(
      '/api/auth/change-password',
      { currentPassword: 'Given-By-Someone-Else-1', newPassword: 'Chosen-By-Ama-Alone-2' },
      { [IP_HEADER]: '203.0.113.11', Cookie: 'portal.session_token=abc' }
    )
    await settle()

    expect(res.status).toBe(200)
    expect(recordedEntries()).toEqual([
      {
        action: 'password_changed',
        userId: 'user-ama',
        name: 'Ama Owusu',
        appScope: 'portal',
        // The other person's must-change flag says nothing about Ama.
        wasForced: false,
        ipAddress: '203.0.113.11',
        userAgent: null,
      },
    ])
    expect(recordAuthEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'password_changed',
        outcome: 'success',
        userId: 'user-ama',
        identifier: 'ama@clinic.test',
      })
    )
  })

  it('a refused change leaves the auth event only', async () => {
    getSession.mockImplementation(async () => ({
      user: { id: 'user-ama', name: 'Ama Owusu', email: 'ama@clinic.test' },
      session: { id: 's-1' },
    }))
    handler.mockImplementation(async () => json({ message: 'Invalid password' }, 400))
    const res = await post(
      '/api/auth/change-password',
      { currentPassword: 'wrong-one', newPassword: 'Chosen-By-Ama-Alone-2' },
      { Cookie: 'portal.session_token=abc' }
    )
    await settle()

    expect(res.status).toBe(400)
    expect(recordAuthAudit).not.toHaveBeenCalled()
    expect(recordAuthEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'password_changed',
        outcome: 'failure',
        userId: 'user-ama',
        reason: 'http_400',
      })
    )
  })

  describe('a reset through the e-mailed link is a password change too', () => {
    const CHOSEN = 'Chosen-By-Ama-Alone-2'
    /** Better Auth spends the token as it sets the password. */
    const resetAndSpend = (status = 200) =>
      handler.mockImplementation(async () => {
        if (status === 200) resetTokens.clear()
        return status === 200
          ? json({ status: true })
          : json({ message: 'Invalid token', code: 'INVALID_TOKEN' }, status)
      })

    it('is recorded once, against the token’s owner, read before Better Auth spends the token', async () => {
      resetTokens.set('reset-password:tok-1', AMA.id)
      // A leftover cookie of someone else: the generic row would have named them.
      getSession.mockImplementation(async () => ({
        user: { id: 'user-previous', name: 'Kofi Mensah', email: 'kofi@clinic.test' },
        session: { id: 's-0' },
      }))
      resetAndSpend()
      const res = await post(
        '/api/auth/reset-password',
        { newPassword: CHOSEN, token: 'tok-1' },
        {
          [IP_HEADER]: '203.0.113.12',
          'User-Agent': 'unit-browser',
          Cookie: 'portal.session_token=previous-person',
        }
      )
      await settle()

      expect(res.status).toBe(200)
      expect(recordedEntries()).toEqual([
        {
          action: 'password_reset',
          userId: 'user-ama',
          name: 'Ama Owusu',
          appScope: 'portal',
          via: 'link',
          ipAddress: '203.0.113.12',
          userAgent: 'unit-browser',
        },
      ])
      const recorded = JSON.stringify(recordedEntries())
      expect(recorded).not.toContain('tok-1')
      expect(recorded).not.toContain(CHOSEN)
      expect(genericAuditRows()).toEqual([])
    })

    it('finds the owner from a token carried in the query, too', async () => {
      resetTokens.set('reset-password:tok-2', AMA.id)
      resetAndSpend()
      const res = await post('/api/auth/reset-password?token=tok-2', { newPassword: CHOSEN })
      await settle()

      expect(res.status).toBe(200)
      expect(recordedEntries()).toEqual([
        expect.objectContaining({ action: 'password_reset', userId: 'user-ama', via: 'link' }),
      ])
    })

    it('a refused reset leaves no audit row', async () => {
      resetTokens.set('reset-password:tok-3', AMA.id)
      resetAndSpend(400)
      const res = await post('/api/auth/reset-password', { newPassword: CHOSEN, token: 'tok-3' })
      await settle()

      expect(res.status).toBe(400)
      expect(recordAuthAudit).not.toHaveBeenCalled()
    })
  })

  it('control: another Better Auth write still gets the generic row, so the checks above can see one', async () => {
    getSession.mockImplementation(async () => ({
      user: { id: 'user-ama', name: 'Ama Owusu', email: 'ama@clinic.test' },
      session: { id: 's-1' },
    }))
    handler.mockImplementation(async () => json({ status: true }))
    const res = await post(
      '/api/auth/update-user',
      { name: 'Ama O.' },
      { Cookie: 'portal.session_token=abc' }
    )

    expect(res.status).toBe(200)
    expect(genericAuditRows()).toEqual([
      expect.objectContaining({ userId: 'user-ama', module: 'auth', action: 'create' }),
    ])
    expect(recordAuthAudit).not.toHaveBeenCalled()
  })
})
