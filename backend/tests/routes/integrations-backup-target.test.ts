/**
 * Integrations → Database backup: the Storage target is one of R2, DigitalOcean
 * Spaces or Neon Object Storage; anything else is refused and nothing is saved.
 */
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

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
vi.mock('../../src/lib/integrations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/integrations')>()),
  getBackupConfig: vi.fn(async () => null),
  setBackupConfig: vi.fn(async () => undefined),
}))
vi.mock('../../src/lib/cron', () => ({
  getCronBootError: vi.fn(() => null),
  reloadCronEngine: vi.fn(async () => undefined),
  runJob: vi.fn(),
}))
vi.mock('../../src/rbac/middleware/verifySession', () => ({
  verifySession:
    () => async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
      c.set('user', {
        id: 'u-admin',
        email: 'admin@framada.app',
        name: 'Admin',
        roleId: 'admin',
        role: 'admin',
      })
      await next()
    },
}))
vi.mock('../../src/rbac/middleware/checkPermission', () => ({
  checkPermission: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))

import { setBackupConfig } from '../../src/lib/integrations'
import { integrationsApp } from '../../src/routes/integrations'

const app = () => {
  const a = new Hono<HonoEnv>()
  a.route('/api/integrations', integrationsApp)
  return a
}

const put = (body: Record<string, unknown>) =>
  app().request('/api/integrations/backup', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

beforeEach(() => vi.mocked(setBackupConfig).mockClear())

describe('PUT /api/integrations/backup — storage target', () => {
  it.each(['r2', 'do_spaces', 'neon_storage'])('saves the target %s', async (targetProvider) => {
    const res = await put({ targetProvider, schedule: 'daily-6pm', enabled: true })

    expect(res.status).toBe(200)
    expect(vi.mocked(setBackupConfig)).toHaveBeenCalledWith(
      expect.objectContaining({ targetProvider }),
      'u-admin'
    )
  })

  it('refuses a target that is not one of the three, and saves nothing', async () => {
    const res = await put({ targetProvider: 'bogus', schedule: 'daily-6pm', enabled: true })

    expect(res.status).toBe(400)
    expect(vi.mocked(setBackupConfig)).not.toHaveBeenCalled()
  })

  it('keeps R2 as the default when no target is sent', async () => {
    const res = await put({ schedule: 'daily-6pm', enabled: false })

    expect(res.status).toBe(200)
    expect(vi.mocked(setBackupConfig)).toHaveBeenCalledWith(
      expect.objectContaining({ targetProvider: 'r2' }),
      'u-admin'
    )
  })
})
