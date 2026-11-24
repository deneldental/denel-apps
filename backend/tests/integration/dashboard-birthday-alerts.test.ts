/**
 * Final-fix V-11 (V-10's follow-up) — the Overview's upcoming-birthday alerts skip a placeholder date of
 * birth.
 *
 * `GET /api/dashboard/alerts` lists the patients whose birthday falls in the next seven days, filtered by
 * month and day in SQL. An online booking's one-time patient is stored with the placeholder 1900-01-01, so
 * every one of them was listed from 25 December to 1 January. The query now asks for a real date of birth
 * too (`hasRealBirthdayWhere`, `lib/patient-birthday.ts`: the year after 1900).
 *
 * The window is asked of the server's clock (`new Date()`), and across the New Year it is an OR of two
 * month-day bounds, which has to sit inside parentheses next to the new condition: written without them,
 * `a OR b AND c` would let a patient born on 30 December 1850 through. So the clock is fixed for the call
 * (only `Date` is faked, and only while the route runs), once in the middle of a year and once in the
 * week before the New Year.
 *
 * Every test runs in a `withRollback` sandbox against the local database and the route is handed the
 * sandbox (the `getDb` stand-in below), so nothing is committed and nothing is left behind. Patients are
 * looked up by their own ids.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/dashboard-birthday-alerts.test.ts
 */
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'

// The route calls `getDb(...)` itself. While a test is inside its sandbox, hand it the sandbox's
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
vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/audit', () => ({
  createAuditLog: vi.fn(),
  recordDiffAudit: vi.fn(),
  computeChangedFields: vi.fn(() => ({})),
  redactForAudit: vi.fn((row: unknown) => row),
  auditMiddleware: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))

import { patients } from '../../src/db/schema'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import type { HonoEnv } from '../../src/lib/types'
import { dashboardApp } from '../../src/routes/dashboard'
import { anyUserId, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

/** Run `fn` in a sandbox that the route's `getDb` also sees. */
async function inSandbox<T>(fn: (tx: DB, userId: string) => Promise<T>): Promise<T> {
  return withRollback(async (tx) => {
    sandbox.db = tx
    try {
      return await fn(tx, await anyUserId(tx))
    } finally {
      sandbox.db = null
    }
  })
}

function signIn(userId: string) {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: userId,
    email: 'admin@deneldental.com',
    name: 'admin',
    role: 'admin',
    roleId: 'admin',
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true as never)
}

/**
 * The birthdays the Overview lists when the server's clock reads `at`. Only `Date` is faked, and only
 * while the route runs: the clock is the one thing the route reads that the test must decide.
 */
async function birthdaysAt(at: string): Promise<string[]> {
  const app = new Hono<HonoEnv>()
  app.route('/api/dashboard', dashboardApp)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(at))
  try {
    const res = await app.request('/api/dashboard/alerts', {
      headers: { Origin: 'http://localhost:5173' },
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { birthdays: Array<{ id: string }> } }
    return body.data.birthdays.map((b) => b.id)
  } finally {
    vi.useRealTimers()
  }
}

/** A patient with a phone, born on this day (UTC midnight, as the app stores a date of birth). */
async function bornOn(tx: DB, label: string, year: number, month: number, day: number) {
  const id = await makePatient(tx, `IT Alerts ${label} ${randomUUID().slice(0, 6)}`)
  await tx
    .update(patients)
    .set({ dob: new Date(Date.UTC(year, month - 1, day)), phone: '+233241234567' })
    .where(eq(patients.id, id))
  return id
}

/**
 * Control: the patients (of these) whose month and day the window alone keeps, as the route asked before
 * the year check. It shows the fixtures are the kind the old query listed, so a test that now leaves them
 * out is not passing over nothing.
 */
async function keptByTheWindowAlone(tx: DB, ids: string[], window: ReturnType<typeof sql>) {
  const rows = await tx
    .select({ id: patients.id })
    .from(patients)
    .where(and(inArray(patients.id, ids), window))
  return rows.map((r) => r.id)
}

describe.skipIf(noDb)('the Overview birthday alerts [final-fix V-11]', () => {
  afterEach(() => {
    vi.useRealTimers()
    sandbox.db = null
  })

  it('in the middle of a year: a real date of birth in the next seven days is listed, the placeholder year is not', async () => {
    await inSandbox(async (tx, userId) => {
      signIn(userId)
      // 10 June 2026, noon UTC: the window is 06-10 .. 06-17 whatever the server's zone.
      const earlier = await bornOn(tx, 'earlier', 1896, 6, 12)
      const placeholderYear = await bornOn(tx, 'placeholder year', 1900, 6, 12)
      const after = await bornOn(tx, 'after', 1904, 6, 12)
      const real = await bornOn(tx, 'real', 1992, 6, 12)
      const outside = await bornOn(tx, 'outside the window', 1992, 6, 25)
      expect(
        await keptByTheWindowAlone(
          tx,
          [earlier, placeholderYear, after, real, outside],
          sql`to_char(${patients.dob}, 'MM-DD') BETWEEN '06-10' AND '06-17'`
        )
      ).toEqual(expect.arrayContaining([earlier, placeholderYear, after, real]))

      const listed = await birthdaysAt('2026-06-10T12:00:00Z')

      expect(listed).toContain(after)
      expect(listed).toContain(real)
      expect(listed).not.toContain(earlier)
      expect(listed).not.toContain(placeholderYear)
      expect(listed).not.toContain(outside)
    })
  })

  it('across the New Year: the placeholder 1900-01-01 and an old date are left out, a real 1 January and 30 December are listed', async () => {
    await inSandbox(async (tx, userId) => {
      signIn(userId)
      // 28 December 2026, noon UTC: the window runs 12-28 .. 01-04 and wraps the year.
      const placeholder = await bornOn(tx, 'placeholder', 1900, 1, 1)
      const old30Dec = await bornOn(tx, 'old 30 December', 1850, 12, 30)
      const real1Jan = await bornOn(tx, 'real 1 January', 1990, 1, 1)
      const real30Dec = await bornOn(tx, 'real 30 December', 1990, 12, 30)
      const real2Jan = await bornOn(tx, 'real 2 January', 1904, 1, 2)
      const outside = await bornOn(tx, 'outside the window', 1990, 6, 15)
      expect(
        await keptByTheWindowAlone(
          tx,
          [placeholder, old30Dec, real1Jan, real30Dec, real2Jan, outside],
          sql`(to_char(${patients.dob}, 'MM-DD') >= '12-28' OR to_char(${patients.dob}, 'MM-DD') <= '01-04')`
        )
      ).toEqual(expect.arrayContaining([placeholder, old30Dec, real1Jan, real30Dec, real2Jan]))

      const listed = await birthdaysAt('2026-12-28T12:00:00Z')

      expect(listed).toContain(real1Jan)
      expect(listed).toContain(real30Dec)
      expect(listed).toContain(real2Jan)
      // The placeholder, and a date of 1850 that matches the window's December side (the case a
      // missing pair of parentheses around the OR would let through).
      expect(listed).not.toContain(placeholder)
      expect(listed).not.toContain(old30Dec)
      expect(listed).not.toContain(outside)
    })
  })

  // Task 8.20-B2a: an alert is a to-do prompt, so an ARCHIVED patient's birthday is left out for everyone, the
  // administrator (whom `signIn` makes here) included. The same two patients, one archived: the real
  // birthday of the active one is listed, so the other's absence is the archived flag and not the window.
  it('an archived patient with a real birthday in the window is left out, for the administrator too', async () => {
    await inSandbox(async (tx, userId) => {
      signIn(userId)
      const active = await bornOn(tx, 'active', 1992, 6, 12)
      const archived = await bornOn(tx, 'archived', 1992, 6, 12)
      await tx
        .update(patients)
        .set({ archived: true, archivedAt: new Date(), archivedBy: userId })
        .where(eq(patients.id, archived))

      // 10 June 2026, noon UTC: the window is 06-10 .. 06-17.
      const listed = await birthdaysAt('2026-06-10T12:00:00Z')

      expect(listed).toContain(active)
      expect(listed).not.toContain(archived)
    })
  })
})
