/**
 * The Failed messages tab lists the texts that were not sent (batch B1, 3-1).
 *
 * `sendSMS` now records a text it refused — one with a placeholder left in it — as a row whose status
 * says why ("failed: The text still contains {url}; it was not sent"), the way it already recorded a
 * Hubtel refusal ("failed: [400] …"). The tab asked for `status = 'failed'` exactly, so neither kind
 * of row was ever listed there. `?status=failed` now means "failed, whatever the reason".
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({ args: [] as Array<Record<string, unknown>> }))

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
vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => ({
    query: {
      smsMessages: {
        findMany: vi.fn(async (args: Record<string, unknown>) => {
          state.args.push(args)
          return []
        }),
      },
    },
  })),
}))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))
vi.mock('../../src/lib/comms-cost', () => ({ recordCommsCost: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
  getHubtelCredentials: vi.fn(async () => ({ clientId: 'id', clientSecret: 'secret' })),
}))

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { smsApp } from '../../src/routes/sms'

const app = new Hono<HonoEnv>()
app.route('/api/sms', smsApp)

/** The SQL the list asked the database to filter by. */
function listedBy(): { sql: string; params: unknown[] } {
  const where = state.args[0]?.where
  expect(where, 'a status filter').toBeDefined()
  return new PgDialect().sqlToQuery(where as never)
}

beforeEach(() => {
  vi.clearAllMocks()
  state.args.length = 0
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'u-1',
    email: 'u@x.test',
    name: 'U',
    role: null,
    roleId: 'receptionist',
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})

describe('GET /api/sms/messages?status=', () => {
  it('failed lists a refused text and a Hubtel refusal, whatever their reason', async () => {
    const res = await app.request('/api/sms/messages?status=failed')

    expect(res.status).toBe(200)
    const { sql, params } = listedBy()
    expect(sql).toContain('"sms_messages"."status" = $1')
    expect(sql).toContain('"sms_messages"."status" like $2')
    expect(params).toEqual(['failed', 'failed:%'])
  })

  it('any other status is still matched exactly', async () => {
    await app.request('/api/sms/messages?status=sent')

    const { sql, params } = listedBy()
    expect(sql).toBe('"sms_messages"."status" = $1')
    expect(params).toEqual(['sent'])
  })

  it('no status lists everything', async () => {
    await app.request('/api/sms/messages')

    expect(state.args[0]?.where).toBeUndefined()
  })
})
