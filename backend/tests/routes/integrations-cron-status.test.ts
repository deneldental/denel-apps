/**
 * GET /api/integrations/cron-engine — the Cron Engine card's status listing (final review R1-2).
 *
 * `lastRun.errorMessage` was the stored message of the job's last failure, sent to the browser as
 * it was. A failed query's message carries its whole parameter list (phone numbers, message texts)
 * or a connection string, so the screen is told only that the run failed and where to look; the
 * detail stays in `cron_job_runs` and the server log. (The Run button's reply, lib/cron/run-reply.ts,
 * and the webhook's, routes/internal-cron.ts, already keep it out.)
 *
 * The database read and the QStash pipeline snapshot are stubbed.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  runs: [] as Array<Record<string, unknown>>,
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
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => ({
    select: () => ({ from: () => ({ orderBy: () => ({ limit: async () => state.runs }) }) }),
  })),
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/cron', () => ({
  runJob: vi.fn(),
  getCronBootError: vi.fn(() => null),
  reloadCronEngine: vi.fn(),
}))
vi.mock('../../src/lib/cron/pipeline', () => ({
  buildPipelineSnapshot: vi.fn(async () => ({
    nextRuns: [],
    qstash: { configured: false, schedules: [], pending: [], error: null },
  })),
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
    () => async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
      c.set('user', { id: 'u-admin', email: 'a@clinic.test', name: 'Admin', roleId: 'admin' })
      await next()
    },
}))
vi.mock('../../src/rbac/middleware/checkPermission', () => ({
  checkPermission: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))

import { CRON_JOBS } from '../../src/lib/cron/registry'
import { integrationsApp } from '../../src/routes/integrations'

const app = new Hono<HonoEnv>().route('/api/integrations', integrationsApp)

const LEAKY =
  'Failed query: insert into "sms_log" ("phone","message") values ($1,$2) params: 0241234567,Your code is 481516 postgres://app:s3cret@db.internal/denel'

type StatusBody = {
  data: {
    jobs: Array<{
      id: string
      lastRun: { status: string; summary: string | null; errorMessage: string | null } | null
    }>
  }
}

const listing = async () => {
  const res = await app.request('/api/integrations/cron-engine')
  const text = await res.text()
  return { status: res.status, text, body: JSON.parse(text) as StatusBody }
}

const runOf = (jobId: string, over: Record<string, unknown>) => ({
  jobId,
  source: 'manual',
  status: 'success',
  summary: null,
  errorMessage: null,
  startedAt: new Date('2026-10-30T08:00:00Z'),
  finishedAt: new Date('2026-10-30T08:00:02Z'),
  ...over,
})

beforeEach(() => {
  state.runs = []
})
afterEach(() => {
  vi.clearAllMocks()
})

describe('GET /api/integrations/cron-engine, the last run of each job', () => {
  it('a failed run is told as a failure with a fixed sentence, never the stored message', async () => {
    const job = CRON_JOBS[0]
    state.runs = [runOf(job.id, { status: 'failed', errorMessage: LEAKY })]

    const { status, text, body } = await listing()

    expect(status).toBe(200)
    const last = body.data.jobs.find((j) => j.id === job.id)?.lastRun
    expect(last?.status).toBe('failed')
    expect(last?.errorMessage).toBe('The last run failed. The details are in the server log.')
    expect(text).not.toContain('0241234567')
    expect(text).not.toContain('481516')
    expect(text).not.toContain('s3cret')
    expect(text).not.toContain('Failed query')
  })

  it('a run that went well carries no error line', async () => {
    const job = CRON_JOBS[0]
    state.runs = [runOf(job.id, { summary: 'removed 3 codes' })]

    const { body } = await listing()

    const last = body.data.jobs.find((j) => j.id === job.id)?.lastRun
    expect(last?.errorMessage).toBeNull()
    expect(last?.summary).toBe('removed 3 codes')
  })

  it('a job that never ran has no last run', async () => {
    const { body } = await listing()

    expect(body.data.jobs.every((j) => j.lastRun === null)).toBe(true)
  })
})
