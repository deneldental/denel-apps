/**
 * GET /api/auth/permissions says whether the signed-in person is the recovery administrator
 * (audit 2, L2-13): `recoveryAccount: true` when their e-mail is the seeded administrator's
 * (`SEED_ADMIN_EMAIL`, default `admin@deneldental.com`), `false` for everyone else.
 *
 * The seed re-syncs that account's password from `SEED_ADMIN_PASSWORD` on every production deploy,
 * so a password changed in My profile is silently undone; both My profile pages (portal and HR app)
 * read this payload and say so beside the password form. The address itself is never in the answer.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const envState = vi.hoisted(() => ({ SEED_ADMIN_EMAIL: undefined as string | undefined }))
const dbState = vi.hoisted(() => ({
  user: null as null | { id: string; email: string; roleId: string | null; role: string | null },
}))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'development',
    get SEED_ADMIN_EMAIL() {
      return envState.SEED_ADMIN_EMAIL
    },
  },
  validateBackendEnv: vi.fn(),
}))
vi.mock('../../src/auth')
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/rbac/engine/PermissionEngine', () => ({
  PermissionEngine: class {
    check = vi.fn().mockResolvedValue(false)
    checkScope = vi.fn().mockResolvedValue(true)
  },
}))
vi.mock('../../src/rbac/engine/BundleResolver', () => ({
  getRoleBundleNames: vi.fn().mockResolvedValue([]),
  resolveUserPermissions: vi.fn().mockResolvedValue([]),
}))
vi.mock('../../src/rbac/utils/wildcardMatch', () => ({
  groupPermissionsByModule: vi.fn().mockReturnValue({}),
}))
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => {
    // `select().from().where()` is awaited as a list of rows (the user's scope overrides and the
    // role's scopes): none.
    const rows = () => {
      const b = {
        from: () => b,
        where: () => b,
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
          return Promise.resolve([]).then(resolve, reject)
        },
      }
      return b
    }
    return {
      query: {
        user: { findFirst: vi.fn(async () => dbState.user) },
        roles: { findFirst: vi.fn(async () => ({ id: 'admin', name: 'Administrator' })) },
      },
      select: () => rows(),
    }
  }),
}))

import { getAuth } from '../../src/auth'
import { authApp } from '../../src/routes/auth'

const mockGetAuth = vi.mocked(getAuth as never) as unknown as ReturnType<typeof vi.fn>

function signedInAs(email: string) {
  mockGetAuth.mockReturnValue({
    api: {
      getSession: vi.fn().mockResolvedValue({
        user: { id: 'user-1', email, name: 'Someone', role: 'admin', roleId: 'admin' },
        session: { id: 'sess-1', userId: 'user-1' },
      }),
    },
  })
  dbState.user = { id: 'user-1', email, roleId: 'admin', role: 'admin' }
}

async function permissions() {
  const app = new Hono<HonoEnv>()
  app.route('/api/auth', authApp)
  const res = await app.request('/api/auth/permissions')
  return { status: res.status, text: await res.text() }
}
const dataOf = (text: string) => (JSON.parse(text) as { data: Record<string, unknown> }).data

beforeEach(() => {
  envState.SEED_ADMIN_EMAIL = undefined
})
afterEach(() => vi.clearAllMocks())

describe('GET /api/auth/permissions — recoveryAccount', () => {
  it('is true for the seeded administrator, by the seed’s default address', async () => {
    signedInAs('admin@deneldental.com')
    const { status, text } = await permissions()
    expect(status).toBe(200)
    expect(dataOf(text).recoveryAccount).toBe(true)
  })

  it('follows SEED_ADMIN_EMAIL, whatever the capitals', async () => {
    envState.SEED_ADMIN_EMAIL = 'Owner@Clinic.Test'
    signedInAs('owner@clinic.test')
    expect(dataOf((await permissions()).text).recoveryAccount).toBe(true)

    // …and the default address is then just another administrator.
    signedInAs('admin@deneldental.com')
    expect(dataOf((await permissions()).text).recoveryAccount).toBe(false)
  })

  it('is false for any other signed-in person, an administrator included', async () => {
    signedInAs('another.admin@deneldental.com')
    expect(dataOf((await permissions()).text).recoveryAccount).toBe(false)
  })

  it('is said for a person with no role too (the empty payload has the flag)', async () => {
    signedInAs('admin@deneldental.com')
    dbState.user = { id: 'user-1', email: 'admin@deneldental.com', roleId: null, role: null }
    const { text } = await permissions()
    expect(dataOf(text)).toMatchObject({ roleId: null, recoveryAccount: true })

    signedInAs('nobody@deneldental.com')
    dbState.user = { id: 'user-1', email: 'nobody@deneldental.com', roleId: null, role: null }
    expect(dataOf((await permissions()).text)).toMatchObject({
      roleId: null,
      recoveryAccount: false,
    })
  })

  it('never sends the address: the answer says only yes or no', async () => {
    envState.SEED_ADMIN_EMAIL = 'owner@clinic.test'
    signedInAs('owner@clinic.test')
    const { text } = await permissions()
    expect(text).not.toContain('owner@clinic.test')
    expect(text).not.toContain('clinic.test')
  })
})
