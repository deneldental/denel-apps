/**
 * What the Cron Engine's "Run" button tells the admin about the job it just ran.
 *
 * The backend answers one reply per outcome (backend `lib/cron/run-reply.ts`): ran, ran and failed
 * (with the job's own reason), already running, or not a known job. The screen used to say "Run
 * failed" for all of them. A request that got no such answer at all (no sign-in, a timeout, a
 * server error) passes on the reason the request itself gave.
 */

/** The part of an API answer the Run button reads. */
export type CronRunResponse = {
  success: boolean
  error?: string
  data?: { status?: string; summary?: string }
}

export function cronRunOutcome(
  jobId: string,
  res: CronRunResponse
): { ok: boolean; message: string } {
  if (res.success) return { ok: true, message: `${jobId}: ${res.data?.summary || 'ok'}` }

  switch (res.data?.status) {
    case 'failed':
      return {
        ok: false,
        message: `${jobId} failed: ${res.error?.trim() || 'no reason was given'}`,
      }
    case 'skipped_locked':
      return { ok: false, message: `${jobId} is already running — try again in a moment.` }
    case 'unknown_job':
      return { ok: false, message: `${jobId} is not a known job.` }
    default:
      return { ok: false, message: res.error || 'Run failed' }
  }
}
