/**
 * What the Integrations "Run" button is told about a job it ran in-process (`runJob`).
 *
 * One reply per outcome, so the screen can say what happened instead of "Run failed":
 *   - ran fine            → 200 { success: true, data: { status, summary? } }
 *   - ran and FAILED      → 200 { success: false, error, data: { status: 'failed' } }
 *   - already running     → 409
 *   - not in the registry → 404
 *
 * A failed run answers 200 on purpose: lib/audit.ts records only responses below 400, and a failed
 * manual run must still leave its audit row. A job that did not run at all leaves none.
 *
 * What went wrong stays in the server log (`runJob` writes it there) and in `cron_job_runs`: the
 * error text of a failed job can carry a whole query with its parameters (phone numbers, message
 * texts) or a connection string, so the browser is told only the job's own summary, if it gave
 * one, or a sentence that says where to look (audit sec-16).
 */

/** What the browser is told when a job failed and gave no summary of its own. */
const FAILED_SENTENCE = 'The job failed. The details are in the server log.'

export type CronRunResult = {
  status: 'success' | 'failed' | 'skipped_locked' | 'unknown_job'
  summary?: string
  error?: string
}

export type CronRunReply = {
  status: 200 | 404 | 409
  body: {
    success: boolean
    error?: string
    data: { status: string; summary?: string }
  }
}

export function cronRunReply(_jobId: string, r: CronRunResult): CronRunReply {
  switch (r.status) {
    case 'success':
      return {
        status: 200,
        body: {
          success: true,
          data: { status: 'success', ...(r.summary !== undefined ? { summary: r.summary } : {}) },
        },
      }
    case 'failed':
      // No log line here: `runJob` has already logged the failure, with its text, under the job's id.
      return {
        status: 200,
        body: {
          success: false,
          error: r.summary?.trim() || FAILED_SENTENCE,
          data: { status: 'failed' },
        },
      }
    case 'skipped_locked':
      return {
        status: 409,
        body: {
          success: false,
          error: 'This job is already running.',
          data: { status: 'skipped_locked' },
        },
      }
    case 'unknown_job':
      return {
        status: 404,
        body: { success: false, error: 'Unknown job.', data: { status: 'unknown_job' } },
      }
  }
}
