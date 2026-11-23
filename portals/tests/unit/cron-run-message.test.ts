/**
 * What the Cron Engine's "Run" button tells the admin (walk problem P1-15). It used to say "Run
 * failed" for every outcome; the backend now answers one clear reply per outcome and the screen
 * turns it into one sentence.
 */
import { describe, expect, it } from 'vitest'
import { cronRunOutcome } from '@/features/integrations/lib/cron-run-message'

describe('cronRunOutcome', () => {
  it('a job that ran says so, with its summary', () => {
    expect(
      cronRunOutcome('otp-session-cleanup', {
        success: true,
        data: { status: 'success', summary: 'removed 3 codes' },
      })
    ).toEqual({ ok: true, message: 'otp-session-cleanup: removed 3 codes' })
  })

  it("a job that ran with nothing to report says 'ok'", () => {
    expect(
      cronRunOutcome('otp-session-cleanup', { success: true, data: { status: 'success' } })
    ).toEqual({ ok: true, message: 'otp-session-cleanup: ok' })
    expect(
      cronRunOutcome('otp-session-cleanup', {
        success: true,
        data: { status: 'success', summary: '' },
      })
    ).toEqual({ ok: true, message: 'otp-session-cleanup: ok' })
  })

  it('a job that failed says why', () => {
    expect(
      cronRunOutcome('backup-daily', {
        success: false,
        error: 'pg_dump: could not connect to server',
        data: { status: 'failed' },
      })
    ).toEqual({ ok: false, message: 'backup-daily failed: pg_dump: could not connect to server' })
  })

  it('a job that failed without a reason still says it failed', () => {
    const outcome = cronRunOutcome('backup-daily', { success: false, data: { status: 'failed' } })

    expect(outcome.ok).toBe(false)
    expect(outcome.message).toMatch(/^backup-daily failed: \S/)
  })

  it('a job already running says to try again', () => {
    expect(
      cronRunOutcome('backup-daily', {
        success: false,
        error: 'This job is already running.',
        data: { status: 'skipped_locked' },
      })
    ).toEqual({ ok: false, message: 'backup-daily is already running — try again in a moment.' })
  })

  it('a job that does not exist says so', () => {
    expect(
      cronRunOutcome('no-such-job', {
        success: false,
        error: 'Unknown job.',
        data: { status: 'unknown_job' },
      })
    ).toEqual({ ok: false, message: 'no-such-job is not a known job.' })
  })

  it('no answer at all passes on the reason the request gave', () => {
    expect(
      cronRunOutcome('backup-daily', { success: false, error: 'Request cancelled or timed out' })
    ).toEqual({ ok: false, message: 'Request cancelled or timed out' })
    expect(
      cronRunOutcome('backup-daily', { success: false, error: 'The job could not be started.' })
    ).toEqual({ ok: false, message: 'The job could not be started.' })
  })

  it("no answer and no reason says 'Run failed'", () => {
    expect(cronRunOutcome('backup-daily', { success: false })).toEqual({
      ok: false,
      message: 'Run failed',
    })
  })
})
