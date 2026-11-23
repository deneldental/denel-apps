/**
 * The address the generic audit middleware (lib/audit.ts) writes into `audit_logs.ipAddress`.
 *
 * Audit sec-14: it wrote the first `x-forwarded-for` value — a header any caller can set — into
 * every generic row, so a row could name an address of the caller's choosing. It now writes
 * `clientIp(c)` like the sign-in rows (P1-23): the one header the trusted proxy sets
 * (`cf-connecting-ip` behind Cloudflare Tunnel), never `x-forwarded-for`. Until the tunnel is live
 * that header is still the caller's own, which is why "tunnel live and TRUSTED_IP_MODE=enforce"
 * is a go-live item (project-docs/api-edge-topology.md).
 *
 * The database is a fake that remembers what was inserted.
 */
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const written: Array<Record<string, unknown>> = []
const fakeDb = {
  insert: () => ({
    values: (row: Record<string, unknown>) => {
      written.push(row)
      return { returning: async () => [row] }
    },
  }),
}

vi.mock('../../src/config/env', () => ({
  env: { DATABASE_URL: 'postgresql://unit:unit@127.0.0.1:9/unit' },
  isDevEnvironment: () => false,
}))
vi.mock('../../src/db', () => ({ getDb: () => fakeDb }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logWarn: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/rbac', () => ({
  getCurrentUser: vi.fn(async () => ({ id: 'user-ama', email: 'ama@clinic.test', name: 'Ama' })),
}))

import { auditMiddleware } from '../../src/lib/audit'

const IP_HEADER = (process.env.TRUSTED_IP_HEADER ?? 'cf-connecting-ip').toLowerCase()

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.use('*', auditMiddleware())
  app.post('/api/patients', (c) => c.json({ ok: true }))
  app.get('/api/patients', (c) => c.json({ ok: true }))
  return app
}

const post = (headers: Record<string, string>) =>
  makeApp().request('/api/patients', { method: 'POST', headers, body: '{}' })

afterEach(() => {
  written.length = 0
})

describe('the address in a generic audit row', () => {
  it('is the one the trusted proxy reports', async () => {
    await post({ [IP_HEADER]: '203.0.113.9' })

    expect(written).toHaveLength(1)
    expect(written[0]).toMatchObject({ userId: 'user-ama', module: 'patients', action: 'create' })
    expect(written[0].ipAddress).toBe('203.0.113.9')
  })

  it('is not an address the caller wrote into x-forwarded-for', async () => {
    await post({ 'x-forwarded-for': '6.6.6.6, 7.7.7.7' })

    expect(written).toHaveLength(1)
    expect(written[0].ipAddress).toBeNull()
  })

  it('ignores x-forwarded-for even when the trusted header is there too', async () => {
    await post({ 'x-forwarded-for': '6.6.6.6', [IP_HEADER]: '203.0.113.9' })

    expect(written[0].ipAddress).toBe('203.0.113.9')
  })

  it('control: a read leaves no row, so the checks above can see a row when there is one', async () => {
    await makeApp().request('/api/patients', { headers: { [IP_HEADER]: '203.0.113.9' } })

    expect(written).toHaveLength(0)
  })
})
