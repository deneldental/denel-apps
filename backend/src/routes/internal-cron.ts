/**
 * Internal cron webhook endpoints.
 *
 * Two auth paths:
 *   - `Upstash-Signature` header → verified against the configured QStash
 *     signing keys. Path for prod schedules.
 *   - `X-Cron-Secret` header → matched against `CronEngineConfig.internalSecret`.
 *     Path for local node-cron when running in QStash-only prod mode. (The
 *     Integrations page's per-job Run button does not come through here: it runs
 *     the job in-process under the signed-in administrator's own session,
 *     routes/integrations.ts.)
 *
 * Mounted at `/api/internal/cron` in `app.ts`.
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { runJob } from '../lib/cron'
import { CRON_JOBS } from '../lib/cron/registry'
import { verifyQStashSignature } from '../lib/cron/verify-qstash'
import { getCronEngineConfig } from '../lib/integrations'
import { logger } from '../lib/logger'
import type { HonoEnv } from '../lib/types'

const internalCron = new Hono<HonoEnv>()

/**
 * Is `provided` the shared secret? Compared in constant time (audit sec-16): `!==` stops at the
 * first differing character, so on a route that needs no session the time a guess took said how
 * much of it was right. Both sides are hashed first, so the two buffers handed to
 * `timingSafeEqual` always have the same length — it throws on unequal lengths, and answering
 * early on a length mismatch would tell a caller how long the secret is.
 */
function secretMatches(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(provided, 'utf8').digest()
  const b = createHash('sha256').update(expected, 'utf8').digest()
  return timingSafeEqual(a, b)
}

internalCron.get('/jobs', async (c) => {
  // List the registry so the UI can render the table. No secrets needed —
  // job ids + descriptions are not sensitive.
  return c.json({
    success: true,
    data: CRON_JOBS.map((j) => ({
      id: j.id,
      description: j.description,
      cron: j.cron,
      timeoutMs: j.timeoutMs,
    })),
  })
})

internalCron.post('/:jobId', async (c) => {
  const jobId = c.req.param('jobId')
  const rawBody = await c.req.text()

  // Auth route A: QStash signature.
  const signature = c.req.header('upstash-signature')
  let source: 'qstash' | 'manual' = 'manual'
  if (signature) {
    const targetUrl = `${c.req.url.split('?')[0]}`
    const verify = await verifyQStashSignature(signature, rawBody, targetUrl)
    if (!verify.valid) {
      logger.warn({ jobId, reason: verify.reason }, '[internal-cron] qstash sig invalid')
      return c.json({ error: 'invalid signature' }, 401)
    }
    source = 'qstash'
  } else {
    // Auth route B: shared secret.
    const provided = c.req.header('x-cron-secret') ?? ''
    const cfg = await getCronEngineConfig()
    if (!cfg?.internalSecret) {
      return c.json({ error: 'cron engine not configured' }, 409)
    }
    if (!secretMatches(provided, cfg.internalSecret)) {
      return c.json({ error: 'unauthorized' }, 401)
    }
    source = 'manual'
  }

  const result = await runJob(jobId, { source })
  if (result.status === 'unknown_job') {
    return c.json({ error: 'unknown job', jobId }, 404)
  }
  // The status and the job's own summary only. A failed job's `error` can carry a whole query with
  // its parameters (phone numbers, message texts) and the caller here is QStash, a third party that
  // keeps response bodies: runJob has already logged it and recorded it in `cron_job_runs` (final
  // review R1-2).
  return c.json({
    success: result.status === 'success',
    status: result.status,
    summary: result.summary,
  })
})

export { internalCron }
