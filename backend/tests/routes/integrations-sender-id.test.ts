/**
 * The name text messages come from is set in ONE place: the Hubtel page (walk problem P1-06).
 *
 * It could be set twice — Hubtel's "Sender ID" and Clinic Info's "SMS Sender ID" — and the Hubtel
 * one silently won whenever it was filled (lib/sms.ts), so editing the other did nothing. Clinic
 * Info dropped its box. What stays true on the server:
 *   - PUT /hubtel carries the 11-character rule (Hubtel's limit) that PUT /branding used to carry;
 *   - PUT /branding ignores a sender name sent to it and never refuses a save over one. The value
 *     stored earlier stays, as the last fallback in lib/sms.ts.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const stored = vi.hoisted(() => ({
  branding: {
    name: 'Denel Dental Clinic',
    shortName: 'Denel',
    smsSenderId: 'LegacyValue',
    emailFromName: 'Denel Dental',
    emailFromAddress: 'info@deneldental.com',
    copyrightHolder: 'Denel Dental Clinic',
    phones: [] as string[],
    social: {} as Record<string, string>,
  } as Record<string, unknown>,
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
vi.mock('../../src/lib/branding', () => ({
  getBranding: vi.fn(async () => ({ ...stored.branding })),
  setBranding: vi.fn(async () => undefined),
}))
vi.mock('../../src/lib/integrations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/integrations')>()),
  getHubtelConfig: vi.fn(async () => ({
    clientId: 'card-id',
    clientSecret: 'card-secret',
    senderId: 'Denel',
  })),
  setHubtelConfig: vi.fn(async () => undefined),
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

import { setBranding } from '../../src/lib/branding'
import { SECRET_SENTINEL, setHubtelConfig } from '../../src/lib/integrations'
import { integrationsApp } from '../../src/routes/integrations'

const mockSetHubtel = vi.mocked(setHubtelConfig)
const mockSetBranding = vi.mocked(setBranding)

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/integrations', integrationsApp)
  return app
}

async function put(path: string, body: unknown) {
  const res = await makeApp().request(`/api/integrations${path}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

const keepKeys = { clientId: SECRET_SENTINEL, clientSecret: SECRET_SENTINEL }

beforeEach(() => {
  stored.branding.smsSenderId = 'LegacyValue'
})
afterEach(() => vi.clearAllMocks())

describe('PUT /api/integrations/hubtel — the Sender ID rule', () => {
  it('PUT /hubtel with 12 characters answers 400 and saves nothing', async () => {
    const { status, body } = await put('/hubtel', { ...keepKeys, senderId: 'ABCDEFGHIJKL' })

    expect(status).toBe(400)
    expect(body).toEqual({ error: 'Sender ID must be 11 characters or fewer' })
    expect(mockSetHubtel).not.toHaveBeenCalled()
  })

  it('11 characters is saved', async () => {
    const { status, body } = await put('/hubtel', { ...keepKeys, senderId: 'ABCDEFGHIJK' })

    expect(status).toBe(200)
    expect(body).toEqual({ success: true })
    expect(mockSetHubtel).toHaveBeenCalledTimes(1)
    expect(mockSetHubtel.mock.calls[0][0]).toMatchObject({
      senderId: 'ABCDEFGHIJK',
      clientId: 'card-id',
      clientSecret: 'card-secret',
    })
  })

  it('counts the name without the spaces around it, and saves it without them', async () => {
    const padded = await put('/hubtel', { ...keepKeys, senderId: '  ABCDEFGHIJK  ' })

    expect(padded.status).toBe(200)
    expect(mockSetHubtel.mock.calls[0][0]).toMatchObject({ senderId: 'ABCDEFGHIJK' })

    mockSetHubtel.mockClear()
    const tooLong = await put('/hubtel', { ...keepKeys, senderId: '  ABCDEFGHIJKL  ' })

    expect(tooLong.status).toBe(400)
    expect(mockSetHubtel).not.toHaveBeenCalled()
  })

  it('a save that leaves the Sender ID out keeps the one on file', async () => {
    const { status } = await put('/hubtel', { ...keepKeys })

    expect(status).toBe(200)
    expect(mockSetHubtel.mock.calls[0][0]).toMatchObject({ senderId: 'Denel' })
  })
})

describe('PUT /api/integrations/branding — no sender name here any more', () => {
  it('PUT /branding ignores smsSenderId — the stored value is unchanged', async () => {
    const { status } = await put('/branding', {
      name: 'Denel Dental Clinic',
      smsSenderId: 'FromTheForm',
    })

    expect(status).toBe(200)
    expect(mockSetBranding).toHaveBeenCalledTimes(1)
    expect(mockSetBranding.mock.calls[0][0]).toMatchObject({ smsSenderId: 'LegacyValue' })
  })

  it('PUT /branding no longer answers 400 for a long smsSenderId', async () => {
    stored.branding.smsSenderId = 'A legacy value of more than eleven characters'

    const { status } = await put('/branding', {
      name: 'Denel Dental Clinic',
      smsSenderId: 'Another value, also much longer than eleven',
    })

    expect(status).toBe(200)
    expect(mockSetBranding.mock.calls[0][0]).toMatchObject({
      smsSenderId: 'A legacy value of more than eleven characters',
    })
  })

  it('PUT /branding still saves the other fields', async () => {
    const { status } = await put('/branding', { name: 'Denel Dental Care', shortName: 'Denel' })

    expect(status).toBe(200)
    expect(mockSetBranding.mock.calls[0][0]).toMatchObject({
      name: 'Denel Dental Care',
      emailFromAddress: 'info@deneldental.com',
    })
  })
})
