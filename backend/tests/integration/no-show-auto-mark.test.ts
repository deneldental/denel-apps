/**
 * Final-fix V-2 (final review R2 #1) — the nightly no-show cron closes a MOVED visit too.
 *
 * `runNoShowAutoMark` flips a visit whose time is more than a day gone to `no_show` while its status is
 * still "open". Its list of open statuses was `scheduled, booked, confirmed, unconfirmed` and left out
 * `rescheduled` — the status the portal gives EVERY moved visit — so a moved visit nobody attended stayed
 * `rescheduled` for ever: the Overview's "booked" kept counting it and the period report's no-show figure
 * never included it. The list is now the shared pre-arrival set (`PRE_ARRIVAL_APPOINTMENT_STATUSES`).
 *
 * Every test runs in a `withRollback` sandbox against the local database, and the job is handed the
 * sandbox (the `getDb` stand-in below), so nothing is committed: the job's UPDATE also reaches whatever
 * old open visits the database already holds, and every one of them is rolled back with the rest. Each
 * visit is looked up by its own id.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/no-show-auto-mark.test.ts
 */
import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'

// The job calls `getDb(...)` itself. While a test is inside its sandbox, hand it the sandbox's
// transaction, so it sees the rows the test inserted and everything is rolled back at the end.
const sandbox = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../src/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/db')>()
  return { ...actual, getDb: (url: string) => (sandbox.db as DB | null) ?? actual.getDb(url) }
})
vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://localhost:5433/framada',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
  isSelfHealEnabled: () => false,
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))

import { appointments } from '../../src/db/schema'
import { runNoShowAutoMark } from '../../src/lib/cron/jobs/no-show-auto-mark'
import { makeAppointment, makeDoctor, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

/** Run `fn` in a sandbox that the job's `getDb` also sees. */
async function inSandbox<T>(fn: (tx: DB) => Promise<T>): Promise<T> {
  return withRollback(async (tx) => {
    sandbox.db = tx
    try {
      return await fn(tx)
    } finally {
      sandbox.db = null
    }
  })
}

const HOUR = 60 * 60 * 1000
const run = () =>
  runNoShowAutoMark({
    jobId: 'no-show-auto-mark',
    firedAt: new Date(),
    source: 'manual',
    log: () => undefined,
  })

describe.skipIf(noDb)('the nightly no-show cron [final-fix V-2]', () => {
  afterEach(() => {
    sandbox.db = null
  })

  it('closes a visit that is still open and more than a day gone — a moved (rescheduled) one included — and nothing else', async () => {
    await inSandbox(async (tx) => {
      const patientId = await makePatient(tx, `IT No-show ${randomUUID().slice(0, 8)}`)
      const doctorId = await makeDoctor(tx)
      const now = Date.now()
      const twoDaysAgo = new Date(now - 48 * HOUR)
      const sixHoursAgo = new Date(now - 6 * HOUR)
      const inTwoDays = new Date(now + 48 * HOUR)

      // [key, status, date, the status it must have after the run]
      const cases: Array<[string, string, Date, string]> = [
        // Still open and more than a day gone: every pre-arrival status, the two legacy ones too.
        ['rescheduled', 'rescheduled', twoDaysAgo, 'no_show'],
        ['scheduled', 'scheduled', twoDaysAgo, 'no_show'],
        ['confirmed', 'confirmed', twoDaysAgo, 'no_show'],
        ['booked', 'booked', twoDaysAgo, 'no_show'],
        ['unconfirmed', 'unconfirmed', twoDaysAgo, 'no_show'],
        // The patient came, or the visit is over: never a no-show, however old.
        ['checked_in', 'checked_in', twoDaysAgo, 'checked_in'],
        ['in_chair', 'in_chair', twoDaysAgo, 'in_chair'],
        ['completed', 'completed', twoDaysAgo, 'completed'],
        ['cancelled', 'cancelled', twoDaysAgo, 'cancelled'],
        ['no_show', 'no_show', twoDaysAgo, 'no_show'],
        // Not yet a day gone, or still to come: left open, a moved visit included.
        ['rescheduled, 6 hours ago', 'rescheduled', sixHoursAgo, 'rescheduled'],
        ['rescheduled, in the future', 'rescheduled', inTwoDays, 'rescheduled'],
        ['scheduled, in the future', 'scheduled', inTwoDays, 'scheduled'],
      ]
      const ids: string[] = []
      for (const [, status, date] of cases) {
        ids.push(await makeAppointment(tx, { patientId, doctorId, status, date }))
      }

      const result = await run()

      const rows = await tx
        .select({ id: appointments.id, status: appointments.status })
        .from(appointments)
        .where(inArray(appointments.id, ids))
      const statusOf = new Map(rows.map((r) => [r.id, r.status]))
      cases.forEach(([key, , , expected], i) => {
        expect(statusOf.get(ids[i]), key).toBe(expected)
      })
      // The five it closed are counted (the database may hold older open visits of its own, so at least).
      expect(result?.details?.markedCount).toBeGreaterThanOrEqual(5)
    })
  })

  it('stamps the visit it closes as updated now', async () => {
    await inSandbox(async (tx) => {
      const patientId = await makePatient(tx, `IT No-show ${randomUUID().slice(0, 8)}`)
      const doctorId = await makeDoctor(tx)
      const id = await makeAppointment(tx, {
        patientId,
        doctorId,
        status: 'rescheduled',
        date: new Date(Date.now() - 48 * HOUR),
      })
      const before = Date.now() - 1000

      await run()

      const [row] = await tx
        .select({ status: appointments.status, updatedAt: appointments.updatedAt })
        .from(appointments)
        .where(eq(appointments.id, id))
      expect(row.status).toBe('no_show')
      expect(row.updatedAt.getTime()).toBeGreaterThanOrEqual(before)
    })
  })
})
