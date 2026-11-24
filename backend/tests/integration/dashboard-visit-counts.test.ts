/**
 * Task 8.10 (P2-01) — what the Overview counts about today's visits and today's money, now that the
 * receptionist sees it.
 *
 *  - "Checked in" counted `completed` visits only and "booked" counted `scheduled + completed` only, so a
 *    patient who was checked in or in the chair, a confirmed visit and a rescheduled one were in neither
 *    number. `appointmentDayFigures` (one helper, `lib/appointment-day-figures.ts`) now decides both for
 *    the administrator's `/stats` and the receptionist's `/receptionist/stats`: booked = every visit
 *    except cancelled and no-show; arrived = checked in, in the chair or completed.
 *  - The receptionist's "Today's Payments" is money received (Task 8.5's one definition,
 *    `lib/received-payments.ts`): a refund and a wallet-method payment are not in it. It was already so
 *    (this is a regression test for a figure this task starts showing to her).
 *
 * Every test runs in a `withRollback` sandbox against the local database and the routes are handed the
 * sandbox (the `getDb` stand-in below), so nothing is committed and nothing is left behind. Each test
 * reads the figures BEFORE and AFTER it writes its rows, so what is already in the database does not
 * matter. The routes memoise their answers for 30 s, so the memo is cleared before every read.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/dashboard-visit-counts.test.ts
 */
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'

// The routes call `getDb(...)` themselves. While a test is inside its sandbox, hand them the sandbox's
// transaction, so they see the rows the test inserted and everything is rolled back at the end.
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

import { patients, payments } from '../../src/db/schema'
import { cache } from '../../src/lib/cache'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { dayKey } from '../../src/lib/received-payments'
import type { HonoEnv } from '../../src/lib/types'
import { dashboardApp } from '../../src/routes/dashboard'
import { anyUserId, makeAppointment, makeDoctor, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

/** Run `fn` in a sandbox that the routes' `getDb` also sees. */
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

function signInAs(userId: string, roleId: 'receptionist' | 'admin') {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: userId,
    email: `${roleId}@deneldental.com`,
    name: roleId,
    role: roleId,
    roleId,
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true as never)
}

async function get<T>(path: string) {
  const app = new Hono<HonoEnv>()
  app.route('/api/dashboard', dashboardApp)
  const res = await app.request(path, { headers: { Origin: 'http://localhost:5173' } })
  return { status: res.status, body: (await res.json()) as { data: T } }
}

interface ReceptionStats {
  todayPayments: number
  todayCheckedIn: number
  todayBooked: number
}
interface AdminStats {
  checkedIn: number
  booked: number
}

/** The receptionist's Overview figures for today, read through the real route. */
async function receptionStats(): Promise<ReceptionStats> {
  // The stats are memoised for 30 s; a test reads them before and after it writes.
  cache.delete('dashboard:stats:receptionist:day')
  const res = await get<ReceptionStats>('/api/dashboard/receptionist/stats?period=day')
  expect(res.status).toBe(200)
  return res.body.data
}

/** The administrator's Checked-in / Booked for today. */
async function adminStats(): Promise<AdminStats> {
  cache.delete('dashboard:stats:admin:day')
  const res = await get<AdminStats>('/api/dashboard/stats?period=day')
  expect(res.status).toBe(200)
  return res.body.data
}

/** One visit today in each status the clinic writes, the legacy two and the hyphenated no-show too. */
const TODAY_VISITS = [
  'scheduled', //      booked
  'confirmed', //      booked
  'rescheduled', //    booked (a moved visit is still going to happen)
  'checked_in', //     booked, arrived
  'in_chair', //       booked, arrived
  'completed', //      booked, arrived
  'booked', //         booked (legacy)
  'unconfirmed', //    booked (legacy)
  'cancelled', //      neither
  'no_show', //        neither
  'no-show', //        neither (the spelling older rows carry)
]
const BOOKED_TODAY = 8
const ARRIVED_TODAY = 3

async function seedVisitsToday(tx: DB) {
  const patientId = await makePatient(tx, `IT Counts ${randomUUID().slice(0, 8)}`)
  const doctorId = await makeDoctor(tx)
  for (const status of TODAY_VISITS) {
    await makeAppointment(tx, { patientId, doctorId, status, date: new Date() })
  }

  // The same day of visits again, for an ARCHIVED patient (Task 8.20-B2a): an alert or a count is a to-do
  // prompt, so none of them is in any number below. Were they counted, every figure the tests expect would
  // be doubled.
  const archivedId = await makePatient(tx, `IT Counts archived ${randomUUID().slice(0, 8)}`)
  await tx
    .update(patients)
    .set({ archived: true, archivedAt: new Date() })
    .where(eq(patients.id, archivedId))
  for (const status of TODAY_VISITS) {
    await makeAppointment(tx, { patientId: archivedId, doctorId, status, date: new Date() })
  }
}

describe.skipIf(noDb)('Task 8.10 — what the Overview counts about today', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => {
    sandbox.db = null
  })

  it('receptionist stats: checked in counts checked_in + in_chair + completed; booked counts every visit but cancelled and no_show', async () => {
    await inSandbox(async (tx, userId) => {
      signInAs(userId, 'receptionist')

      const before = await receptionStats()
      await seedVisitsToday(tx)
      const after = await receptionStats()

      // Arrived: checked in, in the chair, completed. Booked: those three and the five visits to come,
      // never the cancelled one or either spelling of no-show.
      expect(after.todayCheckedIn - before.todayCheckedIn).toBe(ARRIVED_TODAY)
      expect(after.todayBooked - before.todayBooked).toBe(BOOKED_TODAY)
    })
  })

  it('the administrator’s Checked-in / Booked is counted by the same rule', async () => {
    await inSandbox(async (tx, userId) => {
      signInAs(userId, 'admin')

      const before = await adminStats()
      await seedVisitsToday(tx)
      const after = await adminStats()

      expect(after.checkedIn - before.checkedIn).toBe(ARRIVED_TODAY)
      expect(after.booked - before.booked).toBe(BOOKED_TODAY)
    })
  })

  it("the receptionist's Today's Payments excludes a refund and a wallet-method payment", async () => {
    await inSandbox(async (tx, userId) => {
      signInAs(userId, 'receptionist')

      const before = await receptionStats()
      const patientId = await makePatient(tx, `IT Counts ${randomUUID().slice(0, 8)}`)
      const base = { patientId, paymentDate: dayKey(new Date()), allocatedAmount: 0 }
      await tx.insert(payments).values([
        // The only money received today: 123.45 in cash.
        { ...base, amount: 12345, method: 'it_cash', status: 'posted', unallocatedAmount: 12345 },
        // Paid out of the patient's own credit: money already counted when it came in.
        { ...base, amount: 4000, method: 'wallet', status: 'posted', unallocatedAmount: 4000 },
        // A deposit refunded to the patient: money going out, not received.
        {
          ...base,
          amount: 3000,
          method: 'it_cash',
          status: 'posted',
          direction: 'outgoing',
          unallocatedAmount: 3000,
        },
      ])
      const after = await receptionStats()

      expect(after.todayPayments - before.todayPayments).toBe(12345)
    })
  })
})
