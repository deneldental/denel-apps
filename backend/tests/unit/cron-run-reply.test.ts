/**
 * What the Integrations "Run" button is told about the job it just ran (walk problem P1-15).
 *
 * The button used to answer only "Run failed": the backend called itself over HTTP, got the real
 * outcome back inside a 200 with `success: false`, and the screen never read it. The outcome of
 * `runJob` now maps to one reply per case, and the mapping is this pure function.
 *
 * A job that ran and FAILED answers 200 on purpose: lib/audit.ts records only responses below 400,
 * and a failed manual run must still leave its audit row. A job that did not run at all (already
 * running elsewhere, not in the registry) is a 409 / 404 and leaves none.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { cronRunReply } from '../../src/lib/cron/run-reply'
import { logger } from '../../src/lib/logger'

/**
 * Audit sec-16 — a failed job's error text stays in the server log. It used to be cut at 500
 * characters and sent to the browser, and "a failed query can carry its whole parameter list".
 */
const GENERIC_FAILURE = 'The job failed. The details are in the server log.'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('cronRunReply', () => {
  it('a job that ran answers 200 with its summary', () => {
    expect(
      cronRunReply('otp-session-cleanup', { status: 'success', summary: 'removed 3 codes' })
    ).toStrictEqual({
      status: 200,
      body: { success: true, data: { status: 'success', summary: 'removed 3 codes' } },
    })
  })

  it('a job that ran and had nothing to say carries no summary', () => {
    expect(cronRunReply('otp-session-cleanup', { status: 'success' })).toStrictEqual({
      status: 200,
      body: { success: true, data: { status: 'success' } },
    })
  })

  it('a job that failed answers 200 (so its audit row is kept) with success false and a generic sentence', () => {
    expect(
      cronRunReply('backup-daily', { status: 'failed', error: 'pg_dump: connection refused' })
    ).toStrictEqual({
      status: 200,
      body: {
        success: false,
        error: GENERIC_FAILURE,
        data: { status: 'failed' },
      },
    })
  })

  it('the error text never reaches the reply: a query error that carries its parameters stays out', () => {
    const leaky =
      'insert into "sms_log" ("phone","message") values ($1,$2) -- params: +233241234567,Your code is 481516 postgres://app:s3cret@db.internal:5432/denel'
    const reply = cronRunReply('sms-queue', { status: 'failed', error: leaky })

    const sent = JSON.stringify(reply)
    expect(sent).not.toContain('+233241234567')
    expect(sent).not.toContain('481516')
    expect(sent).not.toContain('s3cret')
    expect(sent).not.toContain('postgres://')
    expect(reply.status).toBe(200)
  })

  it('writes no log line of its own: runJob already logged the failure with its text (final review R1-2)', () => {
    cronRunReply('backup-daily', { status: 'failed', error: 'pg_dump: connection refused' })

    expect(logger.error).not.toHaveBeenCalled()
  })

  it("a failed job's own summary is sent when it gave one, and still not its error", () => {
    const reply = cronRunReply('reminders', {
      status: 'failed',
      error: 'connect ECONNREFUSED 10.0.0.5:5432',
      summary: 'processed 3 of 9 reminders',
    })

    expect(reply.body.error).toBe('processed 3 of 9 reminders')
    expect(JSON.stringify(reply)).not.toContain('ECONNREFUSED')
  })

  it('a job that succeeded or was not run logs no failure', () => {
    cronRunReply('a', { status: 'success', summary: 'ok' })
    cronRunReply('b', { status: 'skipped_locked' })
    cronRunReply('c', { status: 'unknown_job' })

    expect(logger.error).not.toHaveBeenCalled()
  })

  it('a job that is already running answers 409', () => {
    expect(cronRunReply('backup-daily', { status: 'skipped_locked' })).toStrictEqual({
      status: 409,
      body: {
        success: false,
        error: 'This job is already running.',
        data: { status: 'skipped_locked' },
      },
    })
  })

  it('a job that does not exist answers 404', () => {
    expect(cronRunReply('no-such-job', { status: 'unknown_job' })).toStrictEqual({
      status: 404,
      body: { success: false, error: 'Unknown job.', data: { status: 'unknown_job' } },
    })
  })

  it('a very long error is not sent in any length', () => {
    const reply = cronRunReply('backup-daily', { status: 'failed', error: 'x'.repeat(2000) })

    expect(reply.body.error).toBe(GENERIC_FAILURE)
    expect(JSON.stringify(reply)).not.toContain('xxxx')
  })

  it('a failure that came without a message still says that it failed', () => {
    const reply = cronRunReply('backup-daily', { status: 'failed' })

    expect(reply.status).toBe(200)
    expect(reply.body.success).toBe(false)
    expect(reply.body.error).toBe(GENERIC_FAILURE)
  })
})
