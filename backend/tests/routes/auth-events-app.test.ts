/**
 * The app an `auth_events` row names is the app the sign-in's audit entry and its session name
 * (Task 4.5, review M11).
 *
 * The audit entry and the session stamp name the app from the cookie prefix
 * (`appScopeForCookiePrefix`), so a reports sign-in is 'reports'. The catch-all's `auth_events`
 * rows still used `resolveAppScope`, which knows no reports app, so the same sign-in read 'portal'
 * there. The label now comes from the same place. The throttle and lockout keys are the e-mail
 * address alone (`reset:` + address for resets) and never had the app in them: these tests pin
 * that they stay exactly that.
 *
 * Better Auth's kernel is mocked (as in auth-catch-all.test.ts, which this file leaves alone).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const handler = vi.fn<(req: Request) => Promise<Response>>()
const getSession = vi.fn<() => Promise<unknown>>(async () => null)

vi.mock('../../src/auth', async (importOriginal) => ({
  resolveCookiePrefix: (await importOriginal<typeof import('../../src/auth')>())
    .resolveCookiePrefix,
  getAuth: () => ({
    handler,
    api: { getSession },
    $context: Promise.resolve({ internalAdapter: {} }),
  }),
}))
const throttle = vi.hoisted(() => ({ allowed: true }))
vi.mock('../../src/lib/login-limiter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/login-limiter')>()),
  checkIdentifierThrottle: vi.fn(async () => ({
    allowed: throttle.allowed,
    retryAfterMs: throttle.allowed ? 0 : 30_000,
  })),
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
const fakeDb = {
  insert: () => ({ values: (row: unknown) => ({ returning: async () => [row] }) }),
}
vi.mock('../../src/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/db')>()),
  getDb: () => fakeDb,
}))

import { recordAuthAudit } from '../../src/lib/auth-audit'
import { recordAuthEvent } from '../../src/lib/auth-events'
import { checkIdentifierThrottle, recordFailure, recordSuccess } from '../../src/lib/login-limiter'

type App = { request: (input: string, init?: RequestInit) => Response | Promise<Response> }
let app: App

const REPORTS = { Origin: 'https://reports.deneldental.com', 'X-App-Id': 'reports' }
const HR = { Origin: 'http://localhost:5176', 'X-App-Id': 'hr' }
const IP_HEADER = (process.env.TRUSTED_IP_HEADER ?? 'cf-connecting-ip').toLowerCase()

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const post = (path: string, body: unknown, headers: Record<string, string>) =>
  app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [IP_HEADER]: '203.0.113.20', ...headers },
    body: JSON.stringify(body),
  })

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The app each recorded auth event named, by event. */
const eventApps = () =>
  vi.mocked(recordAuthEvent).mock.calls.map(([e]) => [e.event, e.outcome, e.appScope])

const AMA = { id: 'user-ama', name: 'Ama Owusu', email: 'ama@clinic.test' }

beforeAll(async () => {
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
  throttle.allowed = true
  getSession.mockImplementation(async () => null)
})

describe('auth_events name the app as the session and the audit do', () => {
  it("a reports sign-in is 'reports' in auth_events too, the same as in its audit entry", async () => {
    handler.mockImplementation(async () => json({ token: 't', user: AMA }))
    const res = await post(
      '/api/auth/sign-in/email',
      { email: AMA.email, password: 'Correct-Horse-Battery-93' },
      REPORTS
    )
    await settle()

    expect(res.status).toBe(200)
    expect(eventApps()).toEqual([['sign_in', 'success', 'reports']])
    expect(vi.mocked(recordAuthAudit).mock.calls.map(([, e]) => e.appScope)).toEqual(['reports'])
    // The lockout's keys are the address alone, as before.
    expect(recordSuccess).toHaveBeenCalledWith(AMA.email, '203.0.113.20')
    expect(checkIdentifierThrottle).toHaveBeenCalledWith(AMA.email)
  })

  it("a failed reports sign-in is 'reports', and the failure is counted against the address alone", async () => {
    handler.mockImplementation(async () => json({ message: 'Invalid email or password' }, 401))
    await post('/api/auth/sign-in/email', { email: AMA.email, password: 'wrong' }, REPORTS)
    expect(eventApps()).toEqual([['sign_in', 'failure', 'reports']])
    expect(recordFailure).toHaveBeenCalledWith(AMA.email, '203.0.113.20')
  })

  it("a throttled reports sign-in is recorded as 'reports'; the throttle key is still the address", async () => {
    throttle.allowed = false
    const res = await post(
      '/api/auth/sign-in/email',
      { email: AMA.email, password: 'whatever-it-is' },
      REPORTS
    )
    expect(res.status).toBe(429)
    expect(eventApps()).toEqual([['sign_in', 'blocked', 'reports']])
    expect(checkIdentifierThrottle).toHaveBeenCalledWith(AMA.email)
    expect(handler).not.toHaveBeenCalled()
  })

  it("a reset request from reports is 'reports'; its key keeps the reset: prefix", async () => {
    handler.mockImplementation(async () => json({ status: true }))
    await post('/api/auth/request-password-reset', { email: AMA.email }, REPORTS)
    expect(eventApps()).toEqual([['password_reset_request', 'success', 'reports']])
    expect(checkIdentifierThrottle).toHaveBeenCalledWith(`reset:${AMA.email}`)
    expect(recordFailure).toHaveBeenCalledWith(`reset:${AMA.email}`, '203.0.113.20')
  })

  it("a sign-out from reports is 'reports'", async () => {
    getSession.mockImplementation(async () => ({ user: AMA, session: { id: 's-1' } }))
    handler.mockImplementation(async () => json({ success: true }))
    await post('/api/auth/sign-out', {}, { ...REPORTS, Cookie: 'reports.session_token=abc' })
    expect(eventApps()).toEqual([['sign_out', 'success', 'reports']])
  })

  it("a password change in the HR app is 'hr' in both records", async () => {
    getSession.mockImplementation(async () => ({ user: AMA, session: { id: 's-1' } }))
    handler.mockImplementation(async () => json({ token: 'fresh', user: AMA }))
    await post(
      '/api/auth/change-password',
      { currentPassword: 'Old-One-Given-By-Admin-1', newPassword: 'Chosen-By-Ama-Alone-2' },
      { ...HR, Cookie: 'hr.session_token=abc' }
    )
    await settle()
    expect(eventApps()).toEqual([['password_changed', 'success', 'hr']])
    expect(vi.mocked(recordAuthAudit).mock.calls.map(([, e]) => e.appScope)).toEqual(['hr'])
  })
})
