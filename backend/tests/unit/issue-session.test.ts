/**
 * P1-25 — a session our own code creates (the Team app's phone + text-code sign-in, a trusted
 * device, the kiosk hand-off) records the device and the address it came from.
 *
 * `issueUserSession` asked Better Auth's `createServerSession` with no headers, and Better Auth
 * takes the stored `userAgent` and `ipAddress` from the headers of the call
 * (`createSession` in better-auth/dist/db/internal-adapter.mjs), so every Team-app session was
 * stored with both empty and the Sessions tab could not say which phone it was. Passing the
 * request's headers leaves the guard alone: the endpoint refuses only calls that carry a
 * `Request` (`ctx.request`), and headers are not one.
 *
 * Better Auth is stubbed (as in session-cache.test.ts): no database, no kernel.
 */
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const createServerSession = vi.fn(async (_input: Record<string, unknown>) => ({
  headers: new Headers([['set-cookie', 'staff-pwa.session_token=abc; Path=/; HttpOnly']]),
  response: { status: true },
}))

vi.mock('../../src/auth', () => ({
  getAuth: () => ({ api: { createServerSession } }),
  resolveCookiePrefix: () => 'staff-pwa',
}))
vi.mock('../../src/lib/auth-events', () => ({ recordAuthEvent: vi.fn() }))

import { issueUserSession } from '../../src/lib/issue-session'

const app = new Hono<HonoEnv>()
app.post('/sign-in', async (c) => {
  await issueUserSession(c, 'user-ama')
  return c.json({ ok: true })
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('a session our own code creates', () => {
  it("createServerSession receives the request's headers", async () => {
    const res = await app.request('/sign-in', {
      method: 'POST',
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Mobile Safari/604.1',
        'cf-connecting-ip': '41.66.10.20',
        'X-App-Id': 'pwa',
      },
    })

    expect(res.status).toBe(200)
    expect(createServerSession).toHaveBeenCalledTimes(1)
    const input = createServerSession.mock.calls[0][0] as { headers?: Headers; body?: unknown }
    expect(input.body).toEqual({ userId: 'user-ama' })
    expect(input.headers).toBeInstanceOf(Headers)
    expect(input.headers?.get('user-agent')).toContain('iPhone')
    expect(input.headers?.get('cf-connecting-ip')).toBe('41.66.10.20')
    // Never a Request: that is what the endpoint's server-only guard refuses.
    expect(input).not.toHaveProperty('request')
  })

  it('still forwards the cookie Better Auth set', async () => {
    const res = await app.request('/sign-in', { method: 'POST' })
    expect(res.headers.getSetCookie()).toEqual(['staff-pwa.session_token=abc; Path=/; HttpOnly'])
  })
})
