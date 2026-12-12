/**
 * The CORS preflight carries a Max-Age, so a browser asks once and then remembers
 * (the first-visit wait, found 2026-12-11).
 *
 * Every call a frontend makes to the API is cross-origin and carries the `X-App-Id` header, so the
 * browser first sends an OPTIONS preflight and waits for its answer before it sends the call itself.
 * The answer carried no `Access-Control-Max-Age`, and a browser told nothing keeps a preflight for
 * five seconds (Chrome and Firefox), so within any half-minute of use nearly every call paid a second
 * round trip, the session check that decides whether a visitor sees the portal or the sign-in page
 * included. With a Max-Age the browser remembers the answer for what it is told (Chrome caps it at two
 * hours, Firefox at a day): one preflight per origin and call shape, then none.
 *
 * Hono's `cors()` middleware answers every OPTIONS request itself, before any route, so the explicit
 * `app.options('/api/auth/*')` handler below it never runs; the value has to be on `cors()`. The real
 * app is driven here, so this fails if that stops being true.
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
vi.mock('../../src/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/db')>()),
  getDb: () => ({}),
}))

type App = { request: (input: string, init?: RequestInit) => Response | Promise<Response> }
let app: App

const PORTAL_ORIGIN = 'https://portal.deneldental.com'

/** The preflight a browser sends before a credentialed GET that carries `X-App-Id`. */
const preflight = (path: string, origin: string) =>
  app.request(path, {
    method: 'OPTIONS',
    headers: {
      Origin: origin,
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'x-app-id',
    },
  })

beforeAll(async () => {
  // The schema refuses vitest's NODE_ENV=test. Nothing here may reach a database.
  vi.stubEnv('NODE_ENV', 'development')
  vi.stubEnv('DATABASE_URL', 'postgresql://unit:unit@127.0.0.1:9/unit')
  vi.stubEnv('BETTER_AUTH_SECRET', 'unit-test-secret-that-is-at-least-32-characters')
  vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:3000')
  vi.stubEnv('ALLOWED_ORIGINS', `http://localhost:5173,${PORTAL_ORIGIN}`)
  const { validateBackendEnv } = await import('../../src/config/env')
  validateBackendEnv()
  app = (await import('../../src/app')).app as unknown as App
}, 180_000)

afterEach(() => {
  vi.clearAllMocks()
})

describe('the preflight is remembered by the browser', () => {
  it('answers the session check preflight with a Max-Age of two hours, the longest Chrome honours', async () => {
    const res = await preflight('/api/auth/get-session', PORTAL_ORIGIN)

    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe(PORTAL_ORIGIN)
    expect(res.headers.get('access-control-allow-credentials')).toBe('true')
    // The header the frontends send on every call has to be allowed, or the preflight is worthless.
    expect(res.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('x-app-id')
    expect(res.headers.get('access-control-max-age')).toBe('7200')
  })

  it('does so for every family of routes, not only /api/auth', async () => {
    for (const path of ['/api/patients', '/api/auth/permissions', '/api/dashboard/stats']) {
      const res = await preflight(path, PORTAL_ORIGIN)
      expect(res.status, path).toBe(204)
      expect(res.headers.get('access-control-max-age'), path).toBe('7200')
    }
  })

  it('still refuses an origin that is not on the list: the longer memory opens nothing', async () => {
    const res = await preflight('/api/auth/get-session', 'https://evil.example')

    // No Allow-Origin means the browser fails the preflight and never caches a success for it.
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })
})
