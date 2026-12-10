/**
 * Integrations → Neon Object Storage (a backup target): settings are saved
 * trimmed, secrets are only ever shown as a masked tail and are kept when the
 * screen sends the sentinel back, bad input is refused, and Test reports a
 * single private bucket.
 */
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const STORED = {
  endpoint: 'https://s3.example.neon.tech',
  bucket: 'db-backups',
  region: 'eu-central-1',
  accessKeyId: 'AKIDEXAMPLE1234',
  secretAccessKey: 'secretEXAMPLE5678',
}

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
  getNeonStorageConfig: vi.fn(),
  setNeonStorageConfig: vi.fn(async () => undefined),
}))
vi.mock('../../src/lib/neon-storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/neon-storage')>()),
  testNeonStorage: vi.fn(),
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

import {
  getNeonStorageConfig,
  SECRET_SENTINEL,
  setNeonStorageConfig,
} from '../../src/lib/integrations'
import { testNeonStorage } from '../../src/lib/neon-storage'
import { integrationsApp } from '../../src/routes/integrations'

const app = () => {
  const a = new Hono<HonoEnv>()
  a.route('/api/integrations', integrationsApp)
  return a
}

const put = (body: Record<string, unknown>) =>
  app().request('/api/integrations/neon-storage', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

beforeEach(() => {
  vi.mocked(getNeonStorageConfig).mockReset()
  vi.mocked(getNeonStorageConfig).mockResolvedValue({ ...STORED })
  vi.mocked(setNeonStorageConfig).mockClear()
  vi.mocked(testNeonStorage).mockReset()
})

describe('GET /api/integrations/neon-storage', () => {
  it('shows the settings with the keys only as a masked tail, never in full', async () => {
    const res = await app().request('/api/integrations/neon-storage')
    const text = await res.text()
    const body = JSON.parse(text) as { data: Record<string, unknown> }

    expect(body.data).toEqual({
      endpoint: STORED.endpoint,
      bucket: STORED.bucket,
      region: STORED.region,
      hasAccessKey: true,
      hasSecretKey: true,
      accessKeyMasked: '••••1234',
      secretKeyMasked: '••••5678',
    })
    expect(text).not.toContain(STORED.accessKeyId)
    expect(text).not.toContain(STORED.secretAccessKey)
  })

  it('answers empty fields and false flags when nothing is saved', async () => {
    vi.mocked(getNeonStorageConfig).mockResolvedValue(null)

    const body = (await (await app().request('/api/integrations/neon-storage')).json()) as {
      data: Record<string, unknown>
    }

    expect(body.data).toEqual({
      endpoint: '',
      bucket: '',
      region: '',
      hasAccessKey: false,
      hasSecretKey: false,
      accessKeyMasked: null,
      secretKeyMasked: null,
    })
  })
})

describe('PUT /api/integrations/neon-storage', () => {
  it('saves the settings trimmed, with no trailing slash on the endpoint', async () => {
    vi.mocked(getNeonStorageConfig).mockResolvedValue(null)

    const res = await put({
      endpoint: ' https://s3.example.neon.tech/ ',
      bucket: ' db-backups ',
      region: ' eu-central-1 ',
      accessKeyId: 'NEWKEY',
      secretAccessKey: 'NEWSECRET',
    })

    expect(res.status).toBe(200)
    expect(vi.mocked(setNeonStorageConfig)).toHaveBeenCalledWith(
      {
        endpoint: 'https://s3.example.neon.tech',
        bucket: 'db-backups',
        region: 'eu-central-1',
        accessKeyId: 'NEWKEY',
        secretAccessKey: 'NEWSECRET',
      },
      'u-admin'
    )
  })

  it('keeps the saved keys when the screen sends the sentinel back', async () => {
    const res = await put({
      endpoint: STORED.endpoint,
      bucket: 'other-bucket',
      region: STORED.region,
      accessKeyId: SECRET_SENTINEL,
      secretAccessKey: SECRET_SENTINEL,
    })

    expect(res.status).toBe(200)
    expect(vi.mocked(setNeonStorageConfig)).toHaveBeenCalledWith(
      { ...STORED, bucket: 'other-bucket' },
      'u-admin'
    )
  })

  it.each([
    ['an endpoint that is not an https:// address', { endpoint: 'http://s3.example.neon.tech' }],
    ['an empty endpoint', { endpoint: '   ' }],
    ['a blank bucket', { bucket: '  ' }],
    ['a blank region', { region: '' }],
  ])('refuses %s and saves nothing', async (_name, change) => {
    const res = await put({ ...STORED, ...change })

    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string }
    expect(body.error).toEqual(expect.any(String))
    expect(vi.mocked(setNeonStorageConfig)).not.toHaveBeenCalled()
  })
})

describe('POST /api/integrations/neon-storage/test', () => {
  it('reports the private bucket as reachable', async () => {
    vi.mocked(testNeonStorage).mockResolvedValue({ ok: true, bucket: 'db-backups' })

    const res = await app().request('/api/integrations/neon-storage/test', { method: 'POST' })
    const body = (await res.json()) as { success: boolean; data: unknown }

    expect(body.success).toBe(true)
    expect(body.data).toEqual({
      ok: true,
      buckets: [{ role: 'private', bucket: 'db-backups', ok: true }],
    })
  })

  it('reports the failure message and does not throw', async () => {
    vi.mocked(testNeonStorage).mockResolvedValue({ ok: false, error: 'AccessDenied' })

    const res = await app().request('/api/integrations/neon-storage/test', { method: 'POST' })
    const body = (await res.json()) as { data: unknown }

    expect(res.status).toBe(200)
    expect(body.data).toEqual({ ok: false, error: 'AccessDenied', buckets: [] })
  })
})
