/**
 * Task 8.21-A (P2-171) — the nightly `payment-plan-overdue` job, against the real database.
 *
 * The job failed whenever it had an installment to flag (`Failed query: update "payment_plan_schedule_items" …
 * ANY(($3, $4, $5))`: an `sql` array is sent as a row, which Postgres refuses; `cron_job_runs` shows it failing on
 * 2026-11-11 and 2026-11-24), so no installment was ever flagged by time and no Activities reminder was queued. It
 * also never changed `payment_plans.status`, which the Overview's overdue card, the overdue list and the payment
 * reminder all read. Now it flags the due items, queues one reminder per item it flagged, refreshes the stored
 * status of each plan it touched, and does all of it in ONE transaction.
 *
 * The last test follows the plan to the screens (Task 8.21-A, P2-172 too): once the job has run, the overdue list and
 * the payment reminder's figure both state what the schedule says, read by the real SQL of both.
 *
 * Every test runs in a `withRollback` sandbox, and the job is handed the sandbox (the `getDb` stand-in below), as in
 * no-show-auto-mark.test.ts: the job is GLOBAL (it flags every pending installment dated before today, not only the
 * ones a test made), so a committed fixture would flip the clinic's own plans and queue real reminders for them.
 * Here every one of those writes is rolled back with the rest, and each fixture is looked up by its own id. The
 * job's own transaction nests as a savepoint inside the sandbox.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/payment-plan-overdue-job.test.ts
 */
import { randomUUID } from 'node:crypto'
import { and, asc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'
import type { HonoEnv } from '../../src/lib/types'

// The job calls `getDb(...)` itself. While a test is inside its sandbox, hand it the sandbox's transaction, so it
// sees the rows the test inserted and everything is rolled back at the end.
const sandbox = vi.hoisted(() => ({ db: null as unknown }))
// A plan whose status refresh must fail, to prove the job is one transaction (null = every refresh is the real one).
const refresh = vi.hoisted(() => ({ failFor: null as string | null }))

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
vi.mock('../../src/lib/payment-plan-service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/payment-plan-service')>()
  return {
    ...actual,
    refreshPlanStatus: vi.fn(async (db: DB, planId: string) => {
      if (refresh.failFor === planId) throw new Error('refreshPlanStatus failed on purpose')
      return actual.refreshPlanStatus(db, planId)
    }),
  }
})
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

import {
  invoices,
  patientReminders,
  paymentPlanScheduleItems,
  paymentPlans,
} from '../../src/db/schema'
import { runPaymentPlanOverdue } from '../../src/lib/cron/jobs/payment-plan-overdue'
import { issueInvoice } from '../../src/lib/invoice-service'
import { createPlan, refreshPlanStatus } from '../../src/lib/payment-plan-service'
import { overdueAmountForPatient } from '../../src/lib/plan-overdue'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { paymentPlansApp } from '../../src/routes/payment-plans'
import { anyUserId, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

const app = new Hono<HonoEnv>()
app.route('/api/payment-plans', paymentPlansApp)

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

const run = () =>
  runPaymentPlanOverdue({
    jobId: 'payment-plan-overdue',
    firedAt: new Date(),
    source: 'manual',
    log: () => undefined,
  })

const DAY = 24 * 60 * 60 * 1000
/** The calendar day (UTC, the day the job reads as today) `n` days from today: negative is the past. */
const dayFromToday = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10)
/** Each installment of the plans below: GHS 200.00. */
const INSTALLMENT = 20_000

type ItemSpec = { days: number; status?: string }

/**
 * A fixed plan of `items.length` installments of GHS 200.00 whose master invoice is ISSUED (it owes the whole
 * total), with each schedule item put where the scenario needs it. `createPlan` dates the items forward from
 * the start date, so a past one would be born `overdue`; the job's input is what such a plan becomes with time:
 * an installment still `pending` whose day has gone by. `issue: false` leaves the master invoice the draft that
 * `createPlan` makes (balance 0, nothing owed yet).
 */
async function makePlan(
  tx: DB,
  userId: string,
  patientId: string,
  items: ItemSpec[],
  opts: { issue?: boolean } = {}
) {
  const made = await createPlan(
    tx,
    {
      patientId,
      totalAmount: INSTALLMENT * items.length,
      scheduleType: 'fixed',
      startDate: new Date(),
      numberOfInstallments: items.length,
      installmentPeriod: 'weekly',
    },
    userId
  )
  if (opts.issue !== false) await issueInvoice(tx, made.invoice.id, userId)
  for (const [index, spec] of items.entries()) {
    await tx
      .update(paymentPlanScheduleItems)
      .set({
        expectedDate: dayFromToday(spec.days),
        status: spec.status ?? 'pending',
        amountReceived: spec.status === 'paid' ? INSTALLMENT : 0,
      })
      .where(
        and(
          eq(paymentPlanScheduleItems.paymentPlanId, made.plan.id),
          eq(paymentPlanScheduleItems.sequence, index + 1)
        )
      )
  }
  return { planId: made.plan.id, invoiceId: made.invoice.id }
}

const newPatient = (tx: DB) => makePatient(tx, `IT Overdue job ${randomUUID().slice(0, 8)}`)

const statusesOf = async (tx: DB, planId: string) =>
  (
    await tx
      .select({ status: paymentPlanScheduleItems.status })
      .from(paymentPlanScheduleItems)
      .where(eq(paymentPlanScheduleItems.paymentPlanId, planId))
      .orderBy(asc(paymentPlanScheduleItems.sequence))
  ).map((r) => r.status)

const planStatusOf = async (tx: DB, planId: string) =>
  (
    await tx
      .select({ status: paymentPlans.status })
      .from(paymentPlans)
      .where(eq(paymentPlans.id, planId))
  )[0]?.status

const remindersOf = (tx: DB, patientId: string) =>
  tx
    .select()
    .from(patientReminders)
    .where(eq(patientReminders.patientId, patientId))
    .orderBy(asc(patientReminders.title))

/** The plan ids `refreshPlanStatus` was called for since the last `mockClear` (once per call, so a repeat shows). */
const refreshedPlanIds = () => vi.mocked(refreshPlanStatus).mock.calls.map(([, planId]) => planId)

describe.skipIf(noDb)('the nightly payment-plan overdue job [Task 8.21-A, P2-171]', () => {
  beforeEach(() => {
    vi.mocked(refreshPlanStatus).mockClear()
  })
  afterEach(() => {
    sandbox.db = null
    refresh.failFor = null
  })

  it('flags the installments that fell due, queues one reminder for each, and makes the plan overdue', async () => {
    await inSandbox(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await newPatient(tx)
      // Three installments dated before today, one dated TODAY (due, not yet overdue), one still to come.
      const { planId } = await makePlan(tx, userId, patientId, [
        { days: -15 },
        { days: -8 },
        { days: -1 },
        { days: 0 },
        { days: 6 },
      ])
      expect(await planStatusOf(tx, planId)).toBe('activated')

      const result = await run()

      expect(await statusesOf(tx, planId)).toEqual([
        'overdue',
        'overdue',
        'overdue',
        'pending',
        'pending',
      ])
      // The overdue card, the list and the reminder read this stored status: it follows the schedule.
      expect(await planStatusOf(tx, planId)).toBe('overdue')
      // Refreshed once, though three of its installments were flagged.
      expect(refreshedPlanIds().filter((id) => id === planId)).toHaveLength(1)

      const reminders = await remindersOf(tx, patientId)
      expect(reminders.map((r) => r.title)).toEqual([
        'Payment plan installment #1 overdue (GHS 200.00)',
        'Payment plan installment #2 overdue (GHS 200.00)',
        'Payment plan installment #3 overdue (GHS 200.00)',
      ])
      expect(reminders.map((r) => r.notes)).toEqual([
        `Plan ${planId} · expected ${dayFromToday(-15)}`,
        `Plan ${planId} · expected ${dayFromToday(-8)}`,
        `Plan ${planId} · expected ${dayFromToday(-1)}`,
      ])
      for (const reminder of reminders) {
        expect(reminder.status).toBe('pending')
        expect(reminder.createdById).toBeNull()
      }
      // The database may hold pending past-due installments of its own, so at least these.
      expect(result.details?.flagged).toBeGreaterThanOrEqual(3)
      expect(result.details?.reminders).toBeGreaterThanOrEqual(3)
      expect(result.details?.plans).toBeGreaterThanOrEqual(1)
    })
  })

  it('refreshes each plan it touched, whoever the patient: two plans are each made overdue and each reminded', async () => {
    await inSandbox(async (tx) => {
      const userId = await anyUserId(tx)
      const patientA = await newPatient(tx)
      const patientB = await newPatient(tx)
      const planA = await makePlan(tx, userId, patientA, [{ days: -3 }, { days: 4 }])
      const planB = await makePlan(tx, userId, patientB, [{ days: -9 }, { days: -2 }])

      await run()

      expect(await planStatusOf(tx, planA.planId)).toBe('overdue')
      expect(await planStatusOf(tx, planB.planId)).toBe('overdue')
      expect((await remindersOf(tx, patientA)).map((r) => r.title)).toEqual([
        'Payment plan installment #1 overdue (GHS 200.00)',
      ])
      expect((await remindersOf(tx, patientB)).map((r) => r.title)).toEqual([
        'Payment plan installment #1 overdue (GHS 200.00)',
        'Payment plan installment #2 overdue (GHS 200.00)',
      ])
    })
  })

  it('refreshes every plan it flagged an installment on, whatever its stored status is: overdue plans too (the reconcile looks only at activated ones)', async () => {
    await inSandbox(async (tx) => {
      const userId = await anyUserId(tx)
      const planA = await makePlan(tx, userId, await newPatient(tx), [{ days: -8 }, { days: 6 }])
      const planB = await makePlan(tx, userId, await newPatient(tx), [{ days: -3 }, { days: 9 }])
      // An artificial fixture, built only to tell the flag step's own refresh from the reconcile's: plans stored
      // `overdue` (live for the flag step, but not `activated`, so the reconcile never selects them) whose master
      // invoice is still OPEN (`issued`, so the plan is live) yet has nothing left to pay (balance 0). A refresh turns
      // such a plan `completed`; so a plan that is still `overdue` shows that the refresh of a plan the run FLAGGED an
      // installment on did not happen.
      for (const { planId, invoiceId } of [planA, planB]) {
        await tx.update(paymentPlans).set({ status: 'overdue' }).where(eq(paymentPlans.id, planId))
        await tx.update(invoices).set({ balance: 0 }).where(eq(invoices.id, invoiceId))
      }

      await run()

      expect(await planStatusOf(tx, planA.planId)).toBe('completed')
      expect(await planStatusOf(tx, planB.planId)).toBe('completed')
    })
  })

  it('is idempotent: a second run flags nothing and queues no second reminder', async () => {
    await inSandbox(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await newPatient(tx)
      const { planId } = await makePlan(tx, userId, patientId, [{ days: -10 }, { days: -3 }])

      await run()
      // Once per plan, however many of its installments were flagged (two here).
      expect(refreshedPlanIds().filter((id) => id === planId)).toHaveLength(1)
      vi.mocked(refreshPlanStatus).mockClear()
      await run()

      // Judged by this plan, not by the whole database: its installments are not flagged again, no second reminder is
      // queued for them, and the plan is not refreshed again (it is no longer pending, nor activated).
      expect(await statusesOf(tx, planId)).toEqual(['overdue', 'overdue'])
      expect(await remindersOf(tx, patientId)).toHaveLength(2)
      expect(await planStatusOf(tx, planId)).toBe('overdue')
      expect(refreshedPlanIds()).not.toContain(planId)
    })
  })

  it('leaves an installment alone that is not pending: paid, part paid, waived or already overdue are never re-flagged or re-queued', async () => {
    await inSandbox(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await newPatient(tx)
      const { planId } = await makePlan(tx, userId, patientId, [
        { days: -30, status: 'paid' },
        { days: -20, status: 'partial' },
        { days: -10, status: 'waived' },
        { days: -5, status: 'overdue' },
      ])

      await run()

      expect(await statusesOf(tx, planId)).toEqual(['paid', 'partial', 'waived', 'overdue'])
      expect(await remindersOf(tx, patientId)).toEqual([])
    })
  })

  it('leaves a plan whose installments are all paid untouched: no flag, no reminder, no status change', async () => {
    await inSandbox(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await newPatient(tx)
      const { planId, invoiceId } = await makePlan(tx, userId, patientId, [
        { days: -20, status: 'paid' },
        { days: -10, status: 'paid' },
      ])
      // Settled in full (a PAID master: not an open receivable, so the plan is not live either; the payment flow
      // completes a settled plan, not this job): a refresh of this plan WOULD make it 'completed', so a status that
      // stays 'activated' shows the job never refreshed a plan it had not flagged anything on.
      await tx
        .update(invoices)
        .set({ balance: 0, paidAmount: INSTALLMENT * 2, status: 'paid' })
        .where(eq(invoices.id, invoiceId))

      await run()

      expect(await statusesOf(tx, planId)).toEqual(['paid', 'paid'])
      expect(await remindersOf(tx, patientId)).toEqual([])
      expect(await planStatusOf(tx, planId)).toBe('activated')
    })
  })

  it('flags the installments of a plan stored overdue, and it stays overdue (a live plan: activated or overdue)', async () => {
    await inSandbox(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await newPatient(tx)
      const { planId } = await makePlan(tx, userId, patientId, [
        { days: -30, status: 'overdue' },
        { days: -5 },
        { days: 10 },
      ])
      await tx.update(paymentPlans).set({ status: 'overdue' }).where(eq(paymentPlans.id, planId))

      await run()

      expect(await statusesOf(tx, planId)).toEqual(['overdue', 'overdue', 'pending'])
      expect((await remindersOf(tx, patientId)).map((r) => r.title)).toEqual([
        'Payment plan installment #2 overdue (GHS 200.00)',
      ])
      expect(await planStatusOf(tx, planId)).toBe('overdue')
    })
  })

  it('flags the installments of a plan whose master invoice is PART PAID: an open receivable is live (issued or partially_paid)', async () => {
    await inSandbox(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await newPatient(tx)
      const { planId, invoiceId } = await makePlan(tx, userId, patientId, [
        { days: -12 },
        { days: -4 },
        { days: 9 },
      ])
      await tx
        .update(invoices)
        .set({ status: 'partially_paid', paidAmount: INSTALLMENT, balance: INSTALLMENT * 2 })
        .where(eq(invoices.id, invoiceId))

      await run()

      expect(await statusesOf(tx, planId)).toEqual(['overdue', 'overdue', 'pending'])
      expect((await remindersOf(tx, patientId)).map((r) => r.title)).toEqual([
        'Payment plan installment #1 overdue (GHS 200.00)',
        'Payment plan installment #2 overdue (GHS 200.00)',
      ])
      expect(await planStatusOf(tx, planId)).toBe('overdue')
    })
  })

  /**
   * Fix round 2 (the controller's ruling), narrowed in fix round 3: the job deals only with LIVE plans. A plan that is
   * archived, stored anything but `activated` or `overdue`, or whose master invoice is missing or NOT OPEN (open = an
   * open receivable: `issued` or `partially_paid`; so a draft, a void, a written-off and a paid master are all out),
   * keeps its installments `pending`, gets no reminder and is not refreshed. (A paused plan used to have its
   * installments flagged: that is changed on purpose. A paid master is a settled plan: the payment flow completes it,
   * not this job; a void or written-off master must never turn a plan `completed` here.) Each case is a plan with
   * pending past installments for the flag step, and a plan with overdue ones for the reconcile.
   */
  const notLive: Array<{
    label: string
    /** The stored status the plan must keep. */
    keeps: string
    /** Leave the master invoice a draft (`createPlan`'s own, balance 0). */
    draftMaster?: boolean
    prepare: (tx: DB, planId: string, invoiceId: string) => Promise<void>
  }> = [
    {
      label: 'a plan whose master invoice is still a draft',
      keeps: 'activated',
      draftMaster: true,
      prepare: async () => undefined,
    },
    {
      label: 'a plan whose master invoice is void',
      keeps: 'activated',
      prepare: async (tx, _planId, invoiceId) => {
        await tx
          .update(invoices)
          .set({ status: 'void', balance: 0 })
          .where(eq(invoices.id, invoiceId))
      },
    },
    {
      label: 'a plan whose master invoice is written off',
      keeps: 'activated',
      prepare: async (tx, _planId, invoiceId) => {
        await tx
          .update(invoices)
          .set({ status: 'written_off', balance: 0 })
          .where(eq(invoices.id, invoiceId))
      },
    },
    {
      label: 'a plan whose master invoice is paid (a settled plan)',
      keeps: 'activated',
      prepare: async (tx, _planId, invoiceId) => {
        await tx
          .update(invoices)
          .set({ status: 'paid', balance: 0 })
          .where(eq(invoices.id, invoiceId))
      },
    },
    {
      label: 'a plan with no master invoice',
      keeps: 'activated',
      prepare: async (tx, planId) => {
        await tx.update(paymentPlans).set({ invoiceId: null }).where(eq(paymentPlans.id, planId))
      },
    },
    {
      label: 'an archived plan',
      keeps: 'activated',
      prepare: async (tx, planId) => {
        await tx.update(paymentPlans).set({ archived: true }).where(eq(paymentPlans.id, planId))
      },
    },
    ...['paused', 'completed', 'cancelled'].map((status) => ({
      label: `a ${status} plan`,
      keeps: status,
      prepare: async (tx: DB, planId: string) => {
        await tx.update(paymentPlans).set({ status }).where(eq(paymentPlans.id, planId))
      },
    })),
  ]

  it.each(
    notLive
  )('leaves the installments of $label alone: still pending, no reminder, the plan not refreshed', async ({
    keeps,
    draftMaster,
    prepare,
  }) => {
    await inSandbox(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await newPatient(tx)
      const { planId, invoiceId } = await makePlan(
        tx,
        userId,
        patientId,
        [{ days: -12 }, { days: -4 }],
        { issue: !draftMaster }
      )
      await prepare(tx, planId, invoiceId)

      await run()

      expect(await statusesOf(tx, planId)).toEqual(['pending', 'pending'])
      expect(await remindersOf(tx, patientId)).toEqual([])
      expect(await planStatusOf(tx, planId)).toBe(keeps)
      expect(refreshedPlanIds()).not.toContain(planId)
    })
  })

  describe('reconciling a plan that is activated while an installment is overdue (fix round 1)', () => {
    // How such a plan comes to be: a plan made with a past start date had its installments written `overdue` by
    // `createPlan` while the plan itself stayed `activated` (before the fix); a plan unpaused by hand comes back
    // `activated` whatever its schedule says. `makePlan` builds the same state: future installments, then moved.
    const overdueSchedule: ItemSpec[] = [
      { days: -60, status: 'overdue' },
      { days: -30, status: 'overdue' },
      { days: -1, status: 'overdue' },
      { days: 20 },
    ]

    it('refreshes it, even on a night when nothing is pending, queues no reminder, and a second run finds nothing', async () => {
      await inSandbox(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await newPatient(tx)
        // Flag every pending installment first, wherever it is in the database: the run under test then has nothing
        // pending, which is the night the old early return skipped the reconcile.
        await run()
        const { planId } = await makePlan(tx, userId, patientId, overdueSchedule)
        // A bystander: activated, installments all still to come, a LIVE plan (its master is open) with nothing left to
        // pay (an artificial balance of 0), so a refresh of it WOULD make it `completed`: that it stays `activated`
        // shows the reconcile never picked it (it holds no overdue item).
        const bystander = await makePlan(tx, userId, patientId, [{ days: 5 }, { days: 12 }])
        await tx.update(invoices).set({ balance: 0 }).where(eq(invoices.id, bystander.invoiceId))
        expect(await planStatusOf(tx, planId)).toBe('activated')
        vi.mocked(refreshPlanStatus).mockClear()

        const result = await run()

        // Judged by plan id, not by the whole database (it may hold stale plans of its own: `>=`).
        expect(await planStatusOf(tx, planId)).toBe('overdue')
        expect(await planStatusOf(tx, bystander.planId)).toBe('activated')
        expect(result.details?.reconciled).toBeGreaterThanOrEqual(1)
        expect(result.summary).toMatch(
          /^flagged 0 overdue items, queued 0 reminders, refreshed 0 plans, reconciled \d+ plans$/
        )
        // Refreshed once, though three of its installments are overdue; the bystander not at all.
        expect(refreshedPlanIds().filter((id) => id === planId)).toHaveLength(1)
        expect(refreshedPlanIds()).not.toContain(bystander.planId)
        // The installments were flagged long ago: nothing to remind about again.
        expect(await remindersOf(tx, patientId)).toEqual([])
        expect(await statusesOf(tx, planId)).toEqual(['overdue', 'overdue', 'overdue', 'pending'])

        // A second run does not reconcile it again: it is no longer activated.
        vi.mocked(refreshPlanStatus).mockClear()
        await run()
        expect(refreshedPlanIds()).not.toContain(planId)
        expect(await planStatusOf(tx, planId)).toBe('overdue')
      })
    })

    it('reconciles beside the installments it flags: the plan with a pending past installment and the plan with only overdue ones', async () => {
      await inSandbox(async (tx) => {
        const userId = await anyUserId(tx)
        const flaggedPatient = await newPatient(tx)
        const stalePatient = await newPatient(tx)
        const flagged = await makePlan(tx, userId, flaggedPatient, [{ days: -8 }, { days: 6 }])
        const stale = await makePlan(tx, userId, stalePatient, overdueSchedule)

        const result = await run()

        expect(await planStatusOf(tx, flagged.planId)).toBe('overdue')
        expect(await planStatusOf(tx, stale.planId)).toBe('overdue')
        expect((await remindersOf(tx, flaggedPatient)).map((r) => r.title)).toEqual([
          'Payment plan installment #1 overdue (GHS 200.00)',
        ])
        expect(await remindersOf(tx, stalePatient)).toEqual([])
        expect(result.details?.reconciled).toBeGreaterThanOrEqual(1)
      })
    })

    // The same six kinds of plan as the flag step's table above, here holding OVERDUE installments (the reconcile's input).
    // A completed, paused or cancelled plan is not `activated`; the others are `activated` but not live. A refresh of any
    // of them would move it (to `overdue`, or to `completed` for a draft or missing master), so a status that stays
    // shows the reconcile never refreshed it.
    it.each(notLive)('leaves $label alone: not refreshed, status unchanged', async ({
      keeps,
      draftMaster,
      prepare,
    }) => {
      await inSandbox(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await newPatient(tx)
        const { planId, invoiceId } = await makePlan(tx, userId, patientId, overdueSchedule, {
          issue: !draftMaster,
        })
        await prepare(tx, planId, invoiceId)

        await run()

        expect(await planStatusOf(tx, planId)).toBe(keeps)
        expect(refreshedPlanIds()).not.toContain(planId)
        expect(await remindersOf(tx, patientId)).toEqual([])
      })
    })

    it('refreshes a plan whose master invoice is PART PAID too: an open receivable is live (issued or partially_paid)', async () => {
      await inSandbox(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await newPatient(tx)
        const { planId, invoiceId } = await makePlan(tx, userId, patientId, overdueSchedule)
        await tx
          .update(invoices)
          .set({ status: 'partially_paid', paidAmount: INSTALLMENT, balance: INSTALLMENT * 3 })
          .where(eq(invoices.id, invoiceId))

        await run()

        expect(await planStatusOf(tx, planId)).toBe('overdue')
        expect(refreshedPlanIds().filter((id) => id === planId)).toHaveLength(1)
      })
    })

    it('completes a live plan with nothing left to pay, by refreshPlanStatus’s own rule (an open master with a zero balance)', async () => {
      await inSandbox(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await newPatient(tx)
        const { planId, invoiceId } = await makePlan(tx, userId, patientId, [
          { days: -20, status: 'overdue' },
          { days: -10, status: 'overdue' },
        ])
        // An artificial fixture: the master is still OPEN (`issued`, so the plan is live) but has nothing left to pay.
        // (A master that is PAID is a settled plan: the payment flow completes it, and this job leaves it alone.)
        await tx.update(invoices).set({ balance: 0 }).where(eq(invoices.id, invoiceId))

        await run()

        expect(await planStatusOf(tx, planId)).toBe('completed')
      })
    })
  })

  it('is ONE transaction: a refresh that fails leaves every installment pending, no reminder queued, and the next run can start again', async () => {
    await inSandbox(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await newPatient(tx)
      const { planId } = await makePlan(tx, userId, patientId, [{ days: -14 }, { days: -7 }])

      refresh.failFor = planId
      await expect(run()).rejects.toThrow('refreshPlanStatus failed on purpose')

      // Nothing the run did before the failure is left behind: the flags, the reminders and the status all roll back.
      expect(await statusesOf(tx, planId)).toEqual(['pending', 'pending'])
      expect(await remindersOf(tx, patientId)).toEqual([])
      expect(await planStatusOf(tx, planId)).toBe('activated')

      refresh.failFor = null
      await run()

      expect(await statusesOf(tx, planId)).toEqual(['overdue', 'overdue'])
      expect(await remindersOf(tx, patientId)).toHaveLength(2)
      expect(await planStatusOf(tx, planId)).toBe('overdue')
    })
  })

  it('puts the plan on the overdue list, and on the reminder, with the figure its schedule says (P2-171 + P2-172)', async () => {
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
      const patientId = await newPatient(tx)
      const { planId } = await makePlan(tx, userId, patientId, [
        { days: -15 },
        { days: -8 },
        { days: -1 },
        { days: 0 },
        { days: 6 },
      ])
      const listed = async () => {
        const res = await app.request('/api/payment-plans/overdue')
        expect(res.status).toBe(200)
        const body = (await res.json()) as {
          data: Array<{ id: string; status: string; overdueAmount: number }>
        }
        return body.data.find((plan) => plan.id === planId)
      }

      // Before the job the plan still says 'activated', so neither the card nor the reminder knows it.
      expect(await listed()).toBeUndefined()
      expect(await overdueAmountForPatient(tx, patientId)).toBe(0)

      await run()

      // Three installments are dated before today (GHS 600.00), none paid: the figure is the schedule's, and the
      // card and the reminder's text agree on it.
      expect(await listed()).toMatchObject({
        id: planId,
        status: 'overdue',
        overdueAmount: 3 * INSTALLMENT,
      })
      expect(await overdueAmountForPatient(tx, patientId)).toBe(3 * INSTALLMENT)
    })
  })
})
