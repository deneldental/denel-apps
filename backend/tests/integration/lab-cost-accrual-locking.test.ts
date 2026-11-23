/**
 * Task 8.7 — the case row is locked while its cost is booked, adjusted or paid.
 *
 * Only the first entry of a case is filed under the case's own id, which the journal de-duplicates.
 * Every later entry (a delta, a reversal, a true-up) carries a fresh id, so the journal cannot tell that
 * two of them are the same edit made twice. What stops a double click, two receptionists, or a retry
 * from booking the cost twice is the row lock (`SELECT … FOR UPDATE`, `lockLabCase`) that every
 * operation takes first and decides under. These tests prove it with two real connections: one holds
 * the case's row lock, the callers are let loose and are shown to be WAITING for it (not racing past
 * it), the lock is let go, and exactly one of them acted.
 *
 * ── Safety ── this file COMMITS (a second connection has to see the case): a vendor and cases named
 * `IT Lock …` / `IT-LOCK-…`, their journal entries, and their expenses, all deleted again in
 * `afterAll` (and swept in `beforeAll` for a run that was killed half-way). Local Postgres only.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/lab-cost-accrual-locking.test.ts
 */
import { eq, inArray, like, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import { expenses, labCases, labVendors } from '../../src/db/schema'
import { lockLabCase } from '../../src/lib/db-locks'
import {
  adjustLabCaseCost,
  bookLabCaseCost,
  clearLabCaseExpense,
} from '../../src/lib/lab-cost-accrual'
import { getOrCreatePeriodFor } from '../../src/lib/period-service'
import { anyUserId, waitForBlockedSessions } from './_fixtures'
import { isLocalDb, localDb } from './_session'

const skip = !isLocalDb
const TAG = `IT-LOCK-${Date.now()}`
const COST = 40000

let db: DB
let userId = ''
let vendorId = ''
let made = 0

/** A case on the committed vendor, numbered `IT-LOCK-…` so the ledger readers and the sweep find it. */
async function committedCase(over: Partial<typeof labCases.$inferInsert> = {}) {
  made += 1
  const [row] = await db
    .insert(labCases)
    .values({
      caseNumber: `${TAG}-${made}`,
      vendorId,
      serviceName: 'IT Crown',
      domain: 'internal',
      status: 'sent',
      labCost: COST,
      cost: COST,
      patientCharge: 90000,
      ...over,
    })
    .returning()
  return row
}

/** Everything this file made, entries first (journal entries do not cascade). */
async function sweep() {
  const pattern = '%IT-LOCK-%'
  const { rows: entries } = await db.execute<{ id: string }>(sql`
    SELECT DISTINCT je.id FROM journal_entries je
    LEFT JOIN journal_lines jl ON jl.entry_id = je.id
    WHERE je.description LIKE ${pattern} OR jl.description LIKE ${pattern}`)
  const ids = entries.map((e) => e.id)
  if (ids.length > 0) {
    await db.execute(sql`DELETE FROM journal_lines WHERE entry_id IN (${sql.join(ids, sql`, `)})`)
    await db.execute(sql`DELETE FROM journal_entries WHERE id IN (${sql.join(ids, sql`, `)})`)
  }
  const cases = await db
    .select({ id: labCases.id })
    .from(labCases)
    .where(like(labCases.caseNumber, 'IT-LOCK-%'))
  if (cases.length > 0) {
    await db.delete(expenses).where(
      inArray(
        expenses.linkedEntityId,
        cases.map((c) => c.id)
      )
    )
    await db.delete(labCases).where(like(labCases.caseNumber, 'IT-LOCK-%'))
  }
  await db.delete(labVendors).where(like(labVendors.name, 'IT Lock Vendor%'))
}

/**
 * Take the case's row lock on a connection of its own, and return the function that lets it go. The
 * callers started while it is held can only wait for it.
 */
async function holdCaseLock(caseId: string): Promise<() => Promise<void>> {
  let held!: () => void
  const isHeld = new Promise<void>((resolve) => {
    held = resolve
  })
  let open!: () => void
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  const holder = db.transaction(async (tx) => {
    await lockLabCase(tx as unknown as DB, caseId)
    held()
    await opened
  })
  holder.catch(() => held())
  await isHeld
  return async () => {
    open()
    await holder
  }
}

/** Start the callers behind the lock, show that both are waiting for it, let it go, and return what they said. */
async function raceBehindCaseLock<T>(caseId: string, start: () => Array<Promise<T>>): Promise<T[]> {
  const release = await holdCaseLock(caseId)
  let pending: Array<Promise<T>> = []
  try {
    pending = start()
    // Both are stuck on the row, not past it: without the lock they would have finished by now.
    await waitForBlockedSessions(pending.length)
  } catch (error) {
    await release()
    await Promise.allSettled(pending)
    throw error
  }
  await release()
  return Promise.all(pending)
}

const entriesOf = async (caseNumber: string) => {
  const { rows } = await db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM journal_entries
    WHERE source_doc_type = 'lab_case_cost' AND description LIKE ${`%${caseNumber}%`}`)
  return rows[0].n
}

describe.skipIf(skip)(
  'the lab cost is booked once however many callers arrive at once (Task 8.7)',
  () => {
    beforeAll(async () => {
      db = localDb() as DB
      userId = await anyUserId(db)
      await sweep()
      await getOrCreatePeriodFor(db, new Date())
      const [vendor] = await db
        .insert(labVendors)
        .values({ name: `IT Lock Vendor ${Date.now()}`, type: 'external' })
        .returning({ id: labVendors.id })
      vendorId = vendor.id
    })

    afterAll(async () => {
      if (skip || !db) return
      await sweep()
    })

    it('two bookings of one case at the same moment post once', async () => {
      const lc = await committedCase()

      const results = await raceBehindCaseLock(lc.id, () => [
        bookLabCaseCost(db, lc.id, userId),
        bookLabCaseCost(db, lc.id, userId),
      ])

      expect(results.filter((r) => r.posted)).toHaveLength(1)
      expect(results.filter((r) => r.reason === 'already_booked')).toHaveLength(1)
      expect(await entriesOf(lc.caseNumber)).toBe(1)
      const [row] = await db.select().from(labCases).where(eq(labCases.id, lc.id))
      expect(row.costBookedAmount).toBe(COST)
    })

    it('two adjustments of one case at the same moment post the difference once', async () => {
      const lc = await committedCase()
      await bookLabCaseCost(db, lc.id, userId)
      await db.update(labCases).set({ labCost: 45000, cost: 45000 }).where(eq(labCases.id, lc.id))

      const results = await raceBehindCaseLock(lc.id, () => [
        adjustLabCaseCost(db, lc.id, userId),
        adjustLabCaseCost(db, lc.id, userId),
      ])

      expect(results.filter((r) => r.posted)).toHaveLength(1)
      expect(results.filter((r) => r.reason === 'no_change')).toHaveLength(1)
      // The booking and one delta, not the booking and two.
      expect(await entriesOf(lc.caseNumber)).toBe(2)
      const [row] = await db.select().from(labCases).where(eq(labCases.id, lc.id))
      expect(row.costBookedAmount).toBe(45000)
    })

    it('two payments of one lab bill at the same moment record one expense', async () => {
      const lc = await committedCase()
      await bookLabCaseCost(db, lc.id, userId)

      const results = await raceBehindCaseLock(lc.id, () => [
        clearLabCaseExpense(db, { labCaseId: lc.id, userId, paymentMethod: 'cash' }),
        clearLabCaseExpense(db, { labCaseId: lc.id, userId, paymentMethod: 'cash' }),
      ])

      expect(results.filter((r) => r.ok)).toHaveLength(1)
      expect(results.filter((r) => !r.ok)).toEqual([
        expect.objectContaining({ ok: false, status: 400 }),
      ])
      expect(
        await db.select().from(expenses).where(eq(expenses.linkedEntityId, lc.id))
      ).toHaveLength(1)
    })
  }
)
