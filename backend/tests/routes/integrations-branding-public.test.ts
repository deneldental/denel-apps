/**
 * GET /api/integrations/branding/public — what a signed-out page may read.
 *
 * Since walk problem P1-01 the sign-in page, the kiosk and the public confirmation / X-ray pages
 * ask ONLY this payload (the full config is for the signed-in shell). So everything those pages
 * must show has to be in it:
 *   - P1-07: the wide logo for DARK backgrounds (the sign-in panel and the kiosk card);
 *   - the clinic's short name (the sign-in panel says "for the {shortName} team"; without it the
 *     built-in name flashes first).
 * Neither is sensitive. What must NOT be in it is pinned too: the payload is a whitelist, so a field
 * added to the branding config later does not reach a signed-out visitor by accident.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const branding = vi.hoisted(() => ({
  // Every field of the stored config, including the ones a visitor must never see.
  config: {
    name: 'Denel Dental Clinic',
    shortName: 'Denel',
    logoUrl: 'https://cdn.test/logo.png',
    faviconUrl: 'https://cdn.test/favicon.png',
    logoIconUrl: 'https://cdn.test/icon.png',
    logoHorizontalUrl: 'https://cdn.test/wide-light.png',
    logoHorizontalDarkUrl: 'https://cdn.test/wide-dark.png',
    portalLoginImageUrl: 'https://cdn.test/login-1.jpg',
    portalLoginImageUrls: ['https://cdn.test/login-1.jpg', 'https://cdn.test/login-2.jpg'],
    portalLoginImagePosition: 'center center',
    pwaLoginImageUrl: 'https://cdn.test/pwa-login.jpg',
    pwaLoginImagePosition: 'left top',
    accentColor: '#B8873A',
    smsSenderId: 'SECRET-SENDER',
    emailFromName: 'Secret Sender Name',
    emailFromAddress: 'secret-from@deneldental.com',
    phones: ['+233200000000'],
    email: 'info@deneldental.com',
    address: '12 Sample Street',
    website: 'https://deneldental.com',
    copyrightHolder: 'Secret Holder Ltd',
    themeColor: '#24296a',
    social: { facebook: 'secret-handle' },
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
  getBranding: vi.fn(async () => ({ ...branding.config })),
  setBranding: vi.fn(),
}))
// A visitor has no session: the route must not be behind one.
vi.mock('../../src/rbac/middleware/verifySession', () => ({
  verifySession:
    () =>
    async (c: { json: (body: unknown, status: number) => Response }, _next: () => Promise<void>) =>
      c.json({ error: 'Unauthorized' }, 401),
}))
vi.mock('../../src/rbac/middleware/checkPermission', () => ({
  checkPermission: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))

import { integrationsApp } from '../../src/routes/integrations'

/** Exactly the fields a signed-out visitor may read. */
const PUBLIC_KEYS = [
  'accentColor',
  'address',
  'email',
  'logoHorizontalDarkUrl',
  'logoHorizontalUrl',
  'logoIconUrl',
  'logoUrl',
  'name',
  'phones',
  'portalLoginImagePosition',
  'portalLoginImageUrl',
  'portalLoginImageUrls',
  'pwaLoginImagePosition',
  'pwaLoginImageUrl',
  'shortName',
  'themeColor',
]

async function readPublic() {
  const app = new Hono<HonoEnv>()
  app.route('/api/integrations', integrationsApp)
  const res = await app.request('/api/integrations/branding/public')
  const text = await res.text()
  let body: { success?: boolean; data?: Record<string, unknown> } = {}
  try {
    body = JSON.parse(text)
  } catch {
    // Not JSON: the assertions say what was wrong.
  }
  return { status: res.status, text, body }
}

beforeEach(() => {
  branding.config.logoHorizontalDarkUrl = 'https://cdn.test/wide-dark.png'
})
afterEach(() => vi.clearAllMocks())

describe('GET /api/integrations/branding/public', () => {
  it('the public payload carries logoHorizontalDarkUrl and shortName, and still no secrets', async () => {
    const { status, text, body } = await readPublic()

    expect(status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data?.logoHorizontalDarkUrl).toBe('https://cdn.test/wide-dark.png')
    expect(body.data?.shortName).toBe('Denel')

    // The whitelist: exactly these keys, so nothing else is passed on by accident.
    expect(Object.keys(body.data ?? {}).sort()).toEqual(PUBLIC_KEYS)

    for (const secret of [
      'SECRET-SENDER',
      'secret-from@deneldental.com',
      'Secret Sender Name',
      'Secret Holder Ltd',
      'secret-handle',
    ]) {
      expect(text).not.toContain(secret)
    }
    for (const field of ['smsSenderId', 'emailFromName', 'emailFromAddress', 'copyrightHolder']) {
      expect(body.data).not.toHaveProperty(field)
    }
  })

  it('an empty dark slot reads as null, not as a missing key', async () => {
    branding.config.logoHorizontalDarkUrl = null

    const { body } = await readPublic()

    expect(body.data).toHaveProperty('logoHorizontalDarkUrl', null)
  })

  it('answers a visitor with no session', async () => {
    const { status } = await readPublic()

    expect(status).toBe(200)
  })
})
