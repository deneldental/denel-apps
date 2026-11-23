/**
 * `verifySession()` (rbac/middleware/verifySession.ts) refuses a suspended login.
 *
 * Audit sec-4: it resolved `auth.api.getSession` and stopped. Better Auth enforces a ban when a
 * session is CREATED, not when one is read, so a session that survived a suspension (a sign-in
 * that read `banned = false` just before the suspension committed) kept working on the 53 routes
 * behind `verifySession()` — integrations, patient cases, reminder templates. `getCurrentUser`
 * (lib/rbac.ts) has refused a disabled account on every read since the 4.8 round; this is the
 * same rule, `isAccountDisabled`, in the other front door.
 */
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const getSession = vi.hoisted(() => vi.fn())

vi.mock('../../src/auth', () => ({ getAuth: () => ({ api: { getSession } }) }))
vi.mock('../../src/lib/staff-session', () => ({ getSessionStaff: vi.fn(async () => null) }))
vi.mock('../../src/lib/logger', () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { verifySession } from '../../src/rbac/middleware/verifySession'

const reached = vi.fn()

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.get('/guarded', verifySession(), (c) => {
    reached()
    return c.json({ user: c.get('user') })
  })
  return app
}

const ama = {
  id: 'user-ama',
  email: 'ama@clinic.test',
  name: 'Ama Owusu',
  roleId: 'receptionist',
  role: null,
}

const sessionOf = (overrides: Record<string, unknown> = {}) => ({
  session: { id: 's-1' },
  user: { ...ama, banned: false, banExpires: null, ...overrides },
})

const call = () => makeApp().request('/guarded')

afterEach(() => {
  vi.clearAllMocks()
})

describe('verifySession() and a suspended login', () => {
  it('control: a live session passes and hands the route its user', async () => {
    getSession.mockResolvedValue(sessionOf())

    const res = await call()

    expect(res.status).toBe(200)
    expect(reached).toHaveBeenCalledTimes(1)
    expect(await res.json()).toEqual({
      user: {
        id: 'user-ama',
        email: 'ama@clinic.test',
        name: 'Ama Owusu',
        roleId: 'receptionist',
        role: null,
      },
    })
  })

  it('a banned login with a surviving session is refused, like no session at all', async () => {
    getSession.mockResolvedValue(sessionOf({ banned: true, banReason: 'Staff deactivated' }))

    const res = await call()

    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Not authenticated' })
    expect(reached).not.toHaveBeenCalled()
  })

  it('a ban that has not run out yet still refuses, whether the expiry is a Date or a string', async () => {
    const later = new Date(Date.now() + 60 * 60 * 1000)
    for (const banExpires of [later, later.toISOString()]) {
      getSession.mockResolvedValue(sessionOf({ banned: true, banExpires }))
      const res = await call()
      expect(res.status, String(banExpires)).toBe(401)
    }
    expect(reached).not.toHaveBeenCalled()
  })

  it('a ban that has run out no longer refuses (the same rule as every other session reader)', async () => {
    const earlier = new Date(Date.now() - 60 * 1000)
    for (const banExpires of [earlier, earlier.toISOString()]) {
      getSession.mockResolvedValue(sessionOf({ banned: true, banExpires }))
      const res = await call()
      expect(res.status, String(banExpires)).toBe(200)
    }
    expect(reached).toHaveBeenCalledTimes(2)
  })

  it('no session at all is still 401, and a failing session read too', async () => {
    getSession.mockResolvedValue(null)
    expect((await call()).status).toBe(401)

    getSession.mockRejectedValue(new Error('database unreachable'))
    expect((await call()).status).toBe(401)
    expect(reached).not.toHaveBeenCalled()
  })
})
