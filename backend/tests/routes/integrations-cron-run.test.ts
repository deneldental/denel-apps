/**
 * POST /api/integrations/cron-engine/run/:jobId — the Cron Engine's per-job "Run" button
 * (walk problem P1-15).
 *
 * The route used to call this backend again over HTTP at the fixed address 127.0.0.1:<port> with
 * the cron secret, and then passed whatever came back on without looking. On a machine where that
 * address was not this backend the button failed with a bare "Run failed" and nothing said why. It
 * now runs the job in this process (`runJob`, the same lock, timeout and run record as a
 * scheduled run), reads no secret, and answers one clear reply per outcome.
 *
 * `runJob` is a spy here: no job in the registry (a backup, a reminder, a digest) may really run.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  /** The signed-in user, or null for a request with no session. */
  user: { id: 'u-admin', email: 'admin@framada.app', name: 'Admin', roleId: 'admin' } as {
    id: string
    email: string
    name: string
    roleId: string
  } | null,
  /** Permissions the signed-in user holds, as `module:action`. */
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
vi.mock('../../src/lib/cron', () => ({
  runJob: vi.fn(),
  getCronBootError: vi.fn(() => null),
  reloadCronEngine: vi.fn(),
}))
vi.mock('../../src/lib/integrations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/integrations')>()),
  getCronEngineConfig: vi.fn(async () => ({
    nodeCronEnabled: true,
    qstashEnabled: false,
    enabledJobIds: [],
    internalSecret: 'CRON-SECRET-do-not-leak',
  })),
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

import { runJob } from '../../src/lib/cron'
import { getCronEngineConfig } from '../../src/lib/integrations'
import { logError } from '../../src/lib/logger'
import { integrationsApp } from '../../src/routes/integrations'

const mockRunJob = vi.mocked(runJob)
const fetchSpy = vi.fn(async () => {
  throw new TypeError('fetch failed')
})

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/integrations', integrationsApp)
  return app
}

async function run(jobId: string) {
  const res = await makeApp().request(
    `/api/integrations/cron-engine/run/${encodeURIComponent(jobId)}`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }
  )
  const text = await res.text()
  let body: Record<string, unknown> = {}
  try {
    body = JSON.parse(text) as Record<string, unknown>
  } catch {
    // Not JSON (Hono's plain-text 500 when a handler throws): the assertions say what was wrong.
  }
  return { status: res.status, text, body }
}

beforeEach(() => {
  state.user = { id: 'u-admin', email: 'admin@framada.app', name: 'Admin', roleId: 'admin' }
  state.allowed = new Set(['settings:read', 'settings:update'])
  // The old route reached the job through this backend's own address. Nothing here may.
  vi.stubGlobal('fetch', fetchSpy)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('POST /api/integrations/cron-engine/run/:jobId', () => {
  it('Run calls runJob in-process with source manual and never fetches', async () => {
    mockRunJob.mockResolvedValue({ status: 'success', summary: 'removed 3 codes' })

    const { status, body } = await run('otp-session-cleanup')

    expect(status).toBe(200)
    expect(body).toEqual({
      success: true,
      data: { status: 'success', summary: 'removed 3 codes' },
    })
    expect(mockRunJob).toHaveBeenCalledTimes(1)
    expect(mockRunJob).toHaveBeenCalledWith('otp-session-cleanup', { source: 'manual' })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('reads and sends no cron secret', async () => {
    mockRunJob.mockResolvedValue({ status: 'success' })

    const { text } = await run('otp-session-cleanup')

    expect(getCronEngineConfig).not.toHaveBeenCalled()
    expect(text).not.toContain('CRON-SECRET-do-not-leak')
  })

  it('a failed job answers 200 with success:false and a generic sentence, never its error text', async () => {
    mockRunJob.mockResolvedValue({
      status: 'failed',
      error: 'pg_dump: could not connect to server',
    })

    const { status, body, text } = await run('backup-daily')

    // 200 on purpose: the audit log records only answers below 400, and a failed manual run
    // must still leave its row.
    expect(status).toBe(200)
    expect(body).toEqual({
      success: false,
      error: 'The job failed. The details are in the server log.',
      data: { status: 'failed' },
    })
    // Audit sec-16: the detail (a failed query can carry its parameters) stays in the server log.
    expect(text).not.toContain('pg_dump')
  })

  it('a locked job answers 409', async () => {
    mockRunJob.mockResolvedValue({ status: 'skipped_locked' })

    const { status, body } = await run('backup-daily')

    expect(status).toBe(409)
    expect(body).toEqual({
      success: false,
      error: 'This job is already running.',
      data: { status: 'skipped_locked' },
    })
  })

  it('an unknown job answers 404', async () => {
    mockRunJob.mockResolvedValue({ status: 'unknown_job' })

    const { status, body } = await run('no-such-job')

    expect(status).toBe(404)
    expect(body).toEqual({
      success: false,
      error: 'Unknown job.',
      data: { status: 'unknown_job' },
    })
    expect(mockRunJob).toHaveBeenCalledWith('no-such-job', { source: 'manual' })
  })

  it('a runner that throws answers 500 with a sentence, not its message', async () => {
    const failure = new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2')
    mockRunJob.mockRejectedValue(failure)

    const { status, text, body } = await run('otp-session-cleanup')

    expect(status).toBe(500)
    expect(body).toEqual({ success: false, error: 'The job could not be started.' })
    expect(text).not.toContain('ECONNREFUSED')
    expect(text).not.toContain('hunter2')
    expect(text).not.toContain(' at ')
    // The detail goes to the log, with the job it belongs to.
    expect(logError).toHaveBeenCalledWith(
      failure,
      expect.objectContaining({ jobId: 'otp-session-cleanup' })
    )
  })

  it('needs settings:update — a reader cannot run a job', async () => {
    state.allowed = new Set(['settings:read'])

    const { status } = await run('otp-session-cleanup')

    expect(status).toBe(403)
    expect(mockRunJob).not.toHaveBeenCalled()
  })

  it('needs a session', async () => {
    state.user = null

    const { status } = await run('otp-session-cleanup')

    expect(status).toBe(401)
    expect(mockRunJob).not.toHaveBeenCalled()
  })
})
