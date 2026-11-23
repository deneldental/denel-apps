/**
 * POST /api/internal/cron/:jobId — the webhook the schedulers call (routes/internal-cron.ts).
 *
 * Audit sec-16: the shared secret (`X-Cron-Secret`) was compared with `!==` on a route that needs
 * no session, so the time a wrong guess took depended on how much of it was right. It is compared
 * in constant time now (`crypto.timingSafeEqual` on two digests of equal length, so a guess of the
 * wrong length neither throws nor answers faster).
 *
 * Everything the route reaches is mocked: no job runs, nothing is sent, no database is read.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const SECRET = 'a3f1c9e07b8d4a6e91c2d5f08b7e3a14c6d9f2e5a8b1c4d7e0f3a6b9c2d5e8f1'

const timingSafeEqualSpy = vi.hoisted(() => vi.fn())

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>()
  timingSafeEqualSpy.mockImplementation(actual.timingSafeEqual)
  return { ...actual, timingSafeEqual: timingSafeEqualSpy }
})
vi.mock('../../src/lib/cron', () => ({
  runJob: vi.fn(async () => ({ status: 'success', summary: 'done' })),
}))
vi.mock('../../src/lib/cron/registry', () => ({ CRON_JOBS: [] }))
vi.mock('../../src/lib/cron/verify-qstash', () => ({
  verifyQStashSignature: vi.fn(async () => ({ valid: false, reason: 'unused' })),
}))
vi.mock('../../src/lib/integrations', () => ({
  getCronEngineConfig: vi.fn(async () => ({ internalSecret: SECRET })),
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { runJob } from '../../src/lib/cron'
import { getCronEngineConfig } from '../../src/lib/integrations'
import { internalCron } from '../../src/routes/internal-cron'

const app = new Hono<HonoEnv>().route('/api/internal/cron', internalCron)

const fire = (secret?: string) =>
  app.request('/api/internal/cron/otp-session-cleanup', {
    method: 'POST',
    headers: secret === undefined ? {} : { 'x-cron-secret': secret },
    body: '{}',
  })

beforeEach(() => {
  vi.mocked(getCronEngineConfig).mockResolvedValue({ internalSecret: SECRET } as never)
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('the shared secret of the internal cron webhook', () => {
  it('the right secret runs the job', async () => {
    const res = await fire(SECRET)

    expect(res.status).toBe(200)
    expect(runJob).toHaveBeenCalledWith('otp-session-cleanup', { source: 'manual' })
  })

  it('a wrong secret of the same length is refused and runs nothing', async () => {
    const res = await fire(`${SECRET.slice(0, -1)}0`)

    expect(res.status).toBe(401)
    expect(runJob).not.toHaveBeenCalled()
  })

  it('a secret of another length — shorter, longer, empty, absent — is refused, not a 500', async () => {
    for (const secret of [SECRET.slice(0, 10), `${SECRET}00`, '', undefined]) {
      const res = await fire(secret)
      expect(res.status, JSON.stringify(secret)).toBe(401)
    }
    expect(runJob).not.toHaveBeenCalled()
  })

  it('an engine with no secret configured answers 409, whatever is sent', async () => {
    vi.mocked(getCronEngineConfig).mockResolvedValue({ internalSecret: '' } as never)

    const res = await fire('anything')

    expect(res.status).toBe(409)
    expect(runJob).not.toHaveBeenCalled()
  })

  it('is compared with crypto.timingSafeEqual, on buffers of equal length, for every guess', async () => {
    await fire(SECRET)
    await fire('short')
    await fire(`${SECRET}-and-more`)

    expect(timingSafeEqualSpy).toHaveBeenCalledTimes(3)
    for (const [a, b] of timingSafeEqualSpy.mock.calls as Array<[Buffer, Buffer]>) {
      expect(a.length).toBe(b.length)
    }
  })

  it('the answer to a refusal does not echo the secret or say how it differed', async () => {
    const res = await fire('short')

    expect(res.status).toBe(401)
    const text = await res.text()
    expect(text).not.toContain(SECRET)
    expect(text).toBe(JSON.stringify({ error: 'unauthorized' }))
  })
})

// Final review R1-2: the reply of a FAILED job went back with the job's own error text
// (`{ success, ...result }`), and in production the caller is QStash, a third party that keeps
// response bodies: a failed query carries its parameters (phone numbers, texts). Only the status
// and the job's own summary go back; the detail stays in the run record and the server log.
describe('what the webhook answers about a job that failed', () => {
  const LEAKY =
    'Failed query: insert into "sms_log" ("phone","message") values ($1,$2) params: 0241234567,Your code is 481516 postgres://app:s3cret@db.internal/denel'

  it('says the status, never the error text', async () => {
    vi.mocked(runJob).mockResolvedValueOnce({ status: 'failed', error: LEAKY })

    const res = await fire(SECRET)
    const text = await res.text()

    expect(JSON.parse(text)).toEqual({ success: false, status: 'failed' })
    expect(text).not.toContain('0241234567')
    expect(text).not.toContain('481516')
    expect(text).not.toContain('s3cret')
    expect(text).not.toContain('Failed query')
  })

  it('a job that ran fine answers its status and its own summary', async () => {
    vi.mocked(runJob).mockResolvedValueOnce({ status: 'success', summary: 'removed 3 codes' })

    const res = await fire(SECRET)

    expect(await res.json()).toEqual({
      success: true,
      status: 'success',
      summary: 'removed 3 codes',
    })
  })

  it('a job that is already running elsewhere answers its status', async () => {
    vi.mocked(runJob).mockResolvedValueOnce({ status: 'skipped_locked' })

    const res = await fire(SECRET)

    expect(await res.json()).toEqual({ success: false, status: 'skipped_locked' })
  })

  it('an unknown job is still a 404', async () => {
    vi.mocked(runJob).mockResolvedValueOnce({ status: 'unknown_job' })

    const res = await fire(SECRET)

    expect(res.status).toBe(404)
  })
})
