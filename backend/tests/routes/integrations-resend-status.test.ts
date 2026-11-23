/**
 * GET /api/integrations/resend — what the Integrations page's e-mail tile reads (walk problem P1-05).
 *
 * The tile said "Needs Config" whatever the truth, because nothing ever asked. E-mail is set up on
 * the server (RESEND_API_KEY in Doppler or the VPS), not on the page, so the page can only be told
 * one thing: does this server hold the key `routes/email.ts` checks before it sends? The answer is
 * a yes or a no. The key itself, a part of it, and its length never leave the server.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  user: { id: 'u-admin', email: 'admin@framada.app', name: 'Admin', roleId: 'admin' } as {
    id: string
    email: string
    name: string
    roleId: string
  } | null,
  allowed: new Set<string>(),
}))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
  },
  validateBackendEnv: vi.fn(),
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => ({})) }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/rbac/middleware/verifySession', () => ({
  verifySession:
    () =>
    async (
      c: {
        set: (key: string, value: unknown) => void
        json: (body: unknown, status: number) => Response
      },
      next: () => Promise<void>
    ) => {
      if (!state.user) return c.json({ error: 'Unauthorized' }, 401)
      c.set('user', state.user)
      await next()
    },
}))
vi.mock('../../src/rbac/middleware/checkPermission', () => ({
  checkPermission:
    (module: string, action: string) =>
    async (c: { json: (body: unknown, status: number) => Response }, next: () => Promise<void>) => {
      if (!state.allowed.has(`${module}:${action}`)) {
        return c.json({ error: `Insufficient permissions: ${module}:${action}` }, 403)
      }
      await next()
    },
}))

import { integrationsApp } from '../../src/routes/integrations'

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/integrations', integrationsApp)
  return app
}

async function ask() {
  const res = await makeApp().request('/api/integrations/resend')
  const text = await res.text()
  let body: Record<string, unknown> = {}
  try {
    body = JSON.parse(text) as Record<string, unknown>
  } catch {
    // Not JSON (an unknown address answers plain text): the assertions below say what was wrong.
  }
  return { status: res.status, text, body }
}

beforeEach(() => {
  state.user = { id: 'u-admin', email: 'admin@framada.app', name: 'Admin', roleId: 'admin' }
  state.allowed = new Set(['settings:read'])
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('GET /api/integrations/resend', () => {
  it('configured is true when RESEND_API_KEY is set, false when blank or missing', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_a_fake_key_for_the_test')
    expect((await ask()).body).toEqual({ success: true, data: { configured: true } })

    vi.stubEnv('RESEND_API_KEY', '')
    expect((await ask()).body).toEqual({ success: true, data: { configured: false } })

    // A variable holding only spaces is not a key either.
    vi.stubEnv('RESEND_API_KEY', '   ')
    expect((await ask()).body).toEqual({ success: true, data: { configured: false } })

    vi.stubEnv('RESEND_API_KEY', undefined)
    expect((await ask()).body).toEqual({ success: true, data: { configured: false } })
  })

  it('the response never contains the key', async () => {
    const key = 're_ZQ93kLmPx_this-is-a-recognisable-fake-key-7f3a91'
    vi.stubEnv('RESEND_API_KEY', key)

    const { status, text, body } = await ask()

    expect(status).toBe(200)
    // The whole answer is the one yes — nothing else can be carrying part of the key.
    expect(body).toEqual({ success: true, data: { configured: true } })
    expect(text).not.toContain(key)
    expect(text).not.toContain(key.slice(0, 6))
    expect(text).not.toContain(key.slice(-6))
    expect(text).not.toContain(String(key.length))
  })

  it('needs settings:read', async () => {
    state.allowed = new Set()
    vi.stubEnv('RESEND_API_KEY', 're_a_fake_key_for_the_test')

    const { status, text } = await ask()

    expect(status).toBe(403)
    expect(text).not.toContain('configured')
  })

  it('needs a session', async () => {
    state.user = null

    const { status } = await ask()

    expect(status).toBe(401)
  })
})
