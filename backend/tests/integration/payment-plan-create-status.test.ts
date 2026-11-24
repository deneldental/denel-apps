/**
 * Task 8.21-A, fix round 1 — `createPlan` makes a plan with a past installment `overdue` at once.
 *
 * `createPlan` writes each schedule item `overdue` when its day is already before today, but it left the plan row
 * `activated`. The Overview's overdue card, `GET /api/payment-plans/overdue` and the payment reminder all read the
 * STORED plan status, so a plan made with a past start date (Kojo Mensimah's, from 1 September: three installments
 * overdue, status `activated`) stayed off the list until a payment or the manual recompute, and the nightly job
 * never reached it (it flags only `pending` items). Now the plan row is written `overdue` in the same transaction,
 * straight after its items, and the plan `createPlan` returns carries it. `refreshPlanStatus` is not used: it reads
 * the master invoice's balance, and that invoice is still a draft at this point.
 *
 * Every test runs in a `withRollback` sandbox (nothing is committed). The last test asks the real list route.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/payment-plan-create-status.test.ts
 */
import { asc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'
import type { HonoEnv } from '../../src/lib/types'

// The route asks `getDb(...)` itself: while a test is inside its sandbox it gets the sandbox's transaction.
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
// For the last test, which asks the plan list a question: the sign-in and what the route writes elsewhere are stand-ins.
vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/audit', () => ({
  createAuditLog: vi.fn(),
  recordDiffAudit: vi.fn(),
  computeChangedFields: vi.fn(() => ({})),
  redactForAudit: vi.fn((row: unknown) => row),
  auditMiddleware: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { paymentPlanScheduleItems, paymentPlans } from '../../src/db/schema'
import { issueInvoice } from '../../src/lib/invoice-service'
import { type CreatePlanInput, createPlan } from '../../src/lib/payment-plan-service'
import { overdueAmountForPatient } from '../../src/lib/plan-overdue'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { paymentPlansApp } from '../../src/routes/payment-plans'
import { anyUserId, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

const app = new Hono<HonoEnv>()
app.route('/api/payment-plans', paymentPlansApp)

/** Run `fn` in a sandbox that the route's `getDb` also sees. */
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

/** The moment `n` days from now (negative: the past), on the same wall clock. */
function daysFromToday(n: number): Date {
  const day = new Date()
  day.setDate(day.getDate() + n)
  return day
}

/**
 * A fixed plan of six monthly installments of GHS 100.00 whose first one is dated 100 days ago, so the dates fall
 * about 100, 70, 40 and 10 days back and 20 and 50 days ahead (a margin of days either side of today): four
 * installments are overdue as the plan is made, two are pending.
 */
const make = (tx: DB, userId: string, patientId: string, over: Partial<CreatePlanInput> = {}) =>
  createPlan(
    tx,
    {
      patientId,
      totalAmount: 60_000,
      scheduleType: 'fixed',
      startDate: daysFromToday(-100),
      numberOfInstallments: 6,
      installmentPeriod: 'monthly',
      ...over,
    },
    userId
  )

const storedStatus = async (tx: DB, planId: string) =>
  (
    await tx
      .select({ status: paymentPlans.status })
      .from(paymentPlans)
      .where(eq(paymentPlans.id, planId))
  )[0]?.status

const itemStatuses = async (tx: DB, planId: string) =>
  (
    await tx
      .select({ status: paymentPlanScheduleItems.status })
      .from(paymentPlanScheduleItems)
      .where(eq(paymentPlanScheduleItems.paymentPlanId, planId))
      .orderBy(asc(paymentPlanScheduleItems.sequence))
  ).map((row) => row.status)

describe.skipIf(noDb)(
  'createPlan: the plan is overdue as soon as it holds a past installment [Task 8.21-A fix round 1]',
  () => {
    it('a fixed plan with a start date in the past is overdue the moment it is made, and the plan it returns says so', async () => {
      await inSandbox(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx, 'IT Plan status past')

        const { plan } = await make(tx, userId, patientId)

        expect(await itemStatuses(tx, plan.id)).toEqual([
          'overdue',
          'overdue',
          'overdue',
          'overdue',
          'pending',
          'pending',
        ])
        // The row that was written, and the row handed back to the caller (the plan route answers with it).
        expect(await storedStatus(tx, plan.id)).toBe('overdue')
        expect(plan.status).toBe('overdue')
      })
    })

    it('a plan whose installments are all still to come stays activated', async () => {
      await inSandbox(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx, 'IT Plan status future')

        const { plan } = await make(tx, userId, patientId, { startDate: daysFromToday(10) })

        expect(await itemStatuses(tx, plan.id)).toEqual(Array(6).fill('pending'))
        expect(await storedStatus(tx, plan.id)).toBe('activated')
        expect(plan.status).toBe('activated')
      })
    })

    it('a plan that starts today stays activated: its first installment is due today, not yet overdue', async () => {
      await inSandbox(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx, 'IT Plan status today')

        const { plan } = await make(tx, userId, patientId, { startDate: new Date() })

        expect((await itemStatuses(tx, plan.id))[0]).toBe('pending')
        expect(await storedStatus(tx, plan.id)).toBe('activated')
        expect(plan.status).toBe('activated')
      })
    })

    it('a flexible plan stays activated, whatever its start date: it has no schedule to fall behind', async () => {
      await inSandbox(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx, 'IT Plan status flexible')

        const { plan, scheduleItems } = await make(tx, userId, patientId, {
          scheduleType: 'flexible',
          numberOfInstallments: undefined,
          installmentPeriod: undefined,
        })

        expect(scheduleItems).toEqual([])
        expect(await storedStatus(tx, plan.id)).toBe('activated')
        expect(plan.status).toBe('activated')
      })
    })

    it('a plan made with a past start date is on the overdue list at once, with the figure its schedule says (Kojo Mensimah’s case)', async () => {
      await inSandbox(async (tx) => {
        vi.mocked(getCurrentUser).mockResolvedValue({
          id: await anyUserId(tx),
          email: 'admin@deneldental.com',
          name: 'Admin',
          role: 'admin',
          roleId: 'admin',
        } as never)
        vi.mocked(checkPermission).mockResolvedValue(true)
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx, 'IT Plan status list')

        // What the plan route does: create the plan, then issue its master invoice (so it owes the whole total).
        const { plan, invoice } = await make(tx, userId, patientId)
        await issueInvoice(tx, invoice.id, userId)

        const res = await app.request('/api/payment-plans/overdue')
        expect(res.status).toBe(200)
        const body = (await res.json()) as {
          data: Array<{ id: string; status: string; overdueAmount: number }>
        }
        // No payment, no recompute and no nightly run: four installments of GHS 100.00 are dated before today.
        expect(body.data.find((listed) => listed.id === plan.id)).toMatchObject({
          status: 'overdue',
          overdueAmount: 40_000,
        })
        expect(await overdueAmountForPatient(tx, patientId)).toBe(40_000)
      })
    })
  }
)
