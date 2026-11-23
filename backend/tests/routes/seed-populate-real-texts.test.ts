/**
 * POST /api/seed/populate — the portal's Data Inject "populate" (development only).
 *
 * Its demo patients all get the phone number 0553424972, which is not ours
 * (project-docs/secrets-and-integrations.md, Notes). While this machine texts
 * real recipients (SMS_DEV_SEND_TO_REAL_RECIPIENTS), their automatic reminders
 * would text that stranger, so the route refuses before it writes anything.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ realTexts: false }))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
  },
  validateBackendEnv: vi.fn(),
  isDevEnvironment: () => true,
  resolvedEnvironment: () => 'development',
}))
vi.mock('../../src/lib/sms', () => ({
  devTextsRealRecipients: vi.fn(() => state.realTexts),
}))
vi.mock('../../src/lib/rbac', () => ({
  getCurrentUser: vi.fn(async () => ({ id: 'u-admin', roleId: 'admin' })),
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
// No doctor: when the route is allowed through, it stops at its own first check.
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => ({ query: { doctors: { findMany: vi.fn(async () => []) } } })),
}))

import { getDb } from '../../src/db'
import { seedApp } from '../../src/routes/seed'

const populate = () => seedApp.request('/populate', { method: 'POST' })

afterEach(() => {
  state.realTexts = false
  vi.mocked(getDb).mockClear()
})

describe('POST /api/seed/populate while real texts are on', () => {
  it('refuses, and touches no table', async () => {
    state.realTexts = true

    const res = await populate()

    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'REAL_TEXTS_ON' })
    expect(getDb).not.toHaveBeenCalled()
  })

  it('goes ahead as before when the switch is off', async () => {
    const res = await populate()

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: expect.stringMatching(/No doctors exist/) })
    expect(getDb).toHaveBeenCalled()
  })
})
