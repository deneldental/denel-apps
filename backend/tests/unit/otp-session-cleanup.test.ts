/**
 * The nightly auth-table janitor (`otp-session-cleanup`) also purges Better Auth's staff and portal
 * sessions once they have been expired for more than 30 days (audit 2, L2-9).
 *
 * Better Auth never deletes an expired `session` row: the table grows with every sign-in (15 to 40
 * thousand rows a year at clinic size), and every query for one person's sessions reads it. A
 * session that expired yesterday is kept for a month — long enough for "where was this person
 * signed in" to still have an answer — and then goes; one that has not expired, or expired less than
 * 30 days ago, is never touched. The patient tables keep their own rule (gone once expired).
 *
 * The database is faked: every DELETE is recorded with its table and its WHERE read as SQL.
 */
import { getTableName, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  /** Rows each table answers a DELETE … RETURNING with. */
  rows: {} as Record<string, number>,
  deletes: [] as Array<{ table: string; where: SQL }>,
}))

vi.mock('../../src/config/env', () => ({
  env: { DATABASE_URL: 'postgresql://localhost:5432/test' },
}))
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => ({
    delete: (t: Parameters<typeof getTableName>[0]) => {
      const table = getTableName(t)
      return {
        where: (where: SQL) => {
          state.deletes.push({ table, where })
          return {
            returning: async () =>
              Array.from({ length: state.rows[table] ?? 0 }, (_, i) => ({ id: `${table}-${i}` })),
          }
        },
      }
    },
  })),
}))

import { runOtpSessionCleanup } from '../../src/lib/cron/jobs/otp-session-cleanup'

const dialect = new PgDialect()
const NOW = new Date('2026-10-30T02:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000

const ctx = {
  jobId: 'otp-session-cleanup',
  firedAt: NOW,
  source: 'node-cron' as const,
  log: vi.fn(),
}

/** The cut-off a DELETE compares `expiresAt` against, as the date it was sent. */
function cutoffOf(table: string): { sql: string; at: Date } {
  const entry = state.deletes.find((d) => d.table === table)
  if (!entry) throw new Error(`no DELETE on ${table}`)
  const { sql, params } = dialect.sqlToQuery(entry.where)
  // A timestamp parameter is sent as its ISO text.
  return { sql, at: new Date(String(params[0])) }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  state.rows = {}
  state.deletes = []
})
afterEach(() => {
  vi.useRealTimers()
})

describe('otp-session-cleanup', () => {
  it('deletes the patient tables’ expired rows as before: gone once past their expiry', async () => {
    await runOtpSessionCleanup(ctx)
    for (const table of ['patient_otp_codes', 'patient_sessions', 'patient_trusted_devices']) {
      const { sql, at } = cutoffOf(table)
      expect(sql, table).toMatch(/"expiresAt" < \$1/)
      expect(at.getTime(), table).toBe(NOW.getTime())
    }
  })

  it('deletes Better Auth sessions that expired MORE than 30 days ago, and only those', async () => {
    await runOtpSessionCleanup(ctx)
    const { sql, at } = cutoffOf('session')
    expect(sql).toMatch(/"session"\."expiresAt" < \$1/)
    // Exactly 30 days before the run: a session that expired 29 days ago stays.
    expect(at.getTime()).toBe(NOW.getTime() - 30 * DAY)
    expect(new Date(NOW.getTime() - 29 * DAY).getTime()).toBeGreaterThan(at.getTime())
    expect(new Date(NOW.getTime() - 31 * DAY).getTime()).toBeLessThan(at.getTime())
  })

  it('never deletes by anything but the expiry: a live session has no place in the WHERE', async () => {
    await runOtpSessionCleanup(ctx)
    const { sql } = cutoffOf('session')
    expect(sql).not.toMatch(/ or /i)
    expect(sql).not.toMatch(/userId|token/)
    expect(state.deletes.filter((d) => d.table === 'session')).toHaveLength(1)
  })

  it('reports how many staff sessions went, with the other counts', async () => {
    state.rows = {
      patient_otp_codes: 2,
      patient_sessions: 3,
      patient_trusted_devices: 1,
      session: 7,
    }
    const result = await runOtpSessionCleanup(ctx)
    expect(result.summary).toBe('deleted otp:2 sessions:3 devices:1 staffSessions:7')
    expect(result.details).toEqual({
      otpDeleted: 2,
      sessionsDeleted: 3,
      devicesDeleted: 1,
      staffSessionsDeleted: 7,
    })
  })

  it('has nothing to do on a quiet night, and says so', async () => {
    const result = await runOtpSessionCleanup(ctx)
    expect(result.summary).toBe('deleted otp:0 sessions:0 devices:0 staffSessions:0')
  })
})
