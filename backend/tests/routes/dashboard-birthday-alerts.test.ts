/**
 * Final-fix V-11 (V-10's follow-up) — the SQL behind the Overview's upcoming-birthday alerts.
 *
 * `GET /api/dashboard/alerts` lists the patients whose birthday falls in the next seven days. An online
 * booking's one-time patient is stored with the placeholder date of birth 1900-01-01, so each of them
 * was listed from 25 December to 1 January; the query now asks for a real date of birth too
 * (`hasRealBirthdayWhere`, `lib/patient-birthday.ts`). Across the New Year the window is an OR of two
 * month-day bounds, which must sit inside parentheses next to the new condition: `a OR b AND c` would
 * let a patient born on 30 December 1850 through.
 *
 * The database is a fake that records the condition each `where(…)` is handed, so the SQL is read, for a
 * clock in the middle of a year and for one in the week before the New Year (only `Date` is faked). The
 * same rule runs against a real Postgres in tests/integration/dashboard-birthday-alerts.test.ts.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  /** The condition of every `where(…)` the route asked, in order. */
  wheres: [] as unknown[],
}))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
  isSelfHealEnabled: () => false,
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => fakeDb()),
}))

function fakeDb() {
  const query = () => {
    const b: Record<string, unknown> = {
      from: () => b,
      where: (condition: unknown) => {
        state.wheres.push(condition)
        return b
      },
      orderBy: () => b,
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then: (resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve([]).then(resolve, reject),
    }
    return b
  }
  return {
    select: query,
    query: { appointments: { findMany: async () => [] } },
  } as unknown as DB
}

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { dashboardApp } from '../../src/routes/dashboard'

const app = new Hono<HonoEnv>().route('/api/dashboard', dashboardApp)
const USER = { id: 'u-1', email: 'u@x.test', name: 'U', role: null, roleId: 'receptionist' }

/** Ask the alerts as a server whose clock reads `at`; the birthday query's condition is the first asked. */
async function birthdayConditionAt(at: string) {
  state.wheres = []
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(at))
  try {
    const res = await app.request('/api/dashboard/alerts')
    expect(res.status).toBe(200)
  } finally {
    vi.useRealTimers()
  }
  return new PgDialect().sqlToQuery(state.wheres[0] as never)
}

beforeEach(() => {
  vi.mocked(getCurrentUser).mockResolvedValue(USER as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('the Overview birthday alerts ask for a real date of birth (V-11)', () => {
  it('in the middle of a year: the seven-day window and the year after 1900', async () => {
    // 10 June 2026, noon UTC: the window is 06-10 .. 06-17 whatever the server's zone.
    const { sql, params } = await birthdayConditionAt('2026-06-10T12:00:00Z')

    expect(sql).toContain(`to_char("patients"."dob", 'MM-DD') BETWEEN $1 AND $2`)
    expect(sql).toContain('EXTRACT(YEAR FROM "patients"."dob") > $3')
    expect(params).toEqual(['06-10', '06-17', 1900])
  })

  it('across the New Year: the OR of the two bounds is in parentheses and joined to the date check by AND', async () => {
    // 28 December 2026: the window runs 12-28 .. 01-04 and wraps the year.
    const { sql, params } = await birthdayConditionAt('2026-12-28T12:00:00Z')

    expect(sql).toMatch(
      /^\(\(to_char\("patients"\."dob", 'MM-DD'\) >= \$1\s+OR to_char\("patients"\."dob", 'MM-DD'\) <= \$2\) and EXTRACT\(YEAR FROM "patients"\."dob"\) > \$3\)$/
    )
    expect(params).toEqual(['12-28', '01-04', 1900])
  })
})
