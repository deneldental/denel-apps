/**
 * Task 8.7 (P2-36, owner answer 6) — the lab's cost is booked when the case is ORDERED.
 *
 * Ordering a lab case used to invoice the patient and book nothing for what the lab charges the
 * clinic. The cost reached the books only when the receptionist "cleared" it on the daily report (an
 * `expenses` row, then DR 5210 Lab Fees / CR cash), and the report refused to be submitted until she
 * had. Now the cost is accrued as a liability the moment the case is ordered and paid later:
 *
 *   ordered   DR the account the lab_work category is mapped to (5210 unless re-mapped) / CR 2150 Lab Fees Payable
 *   edited    a delta entry for the difference (a fresh source id each time: an entry is unique per source)
 *   cancelled the whole net amount back, unless the lab was already paid (then the books are left alone)
 *   paid      DR 2150 / CR cash, and a true-up to 5210 when the amount paid is not the amount booked
 *
 * `lib/lab-cost-accrual.ts` does it. A case already cleared the old way (`externalExpenseId` set, never
 * booked) is never touched: its cost is already an expense. A case never booked (it predates the
 * accrual, or the booking failed when it was ordered) is booked in full by its next edit or by
 * clear-expense. A closed accounting month books nothing and says so.
 *
 * Every test runs inside `withRollback` (always rolled back), against the clinic's own chart of accounts:
 * nothing is committed and the walk database's lab case is never read or changed.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/lab-cost-accrual.test.ts
 */
import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import { expenses, labCases } from '../../src/db/schema'
import { resolveChannelAccountId } from '../../src/lib/channel-accounts'
import {
  adjustLabCaseCost,
  bookLabCaseCost,
  clearLabCaseExpense,
  reverseLabCaseCost,
  syncLabCaseCostAfterEdit,
} from '../../src/lib/lab-cost-accrual'
import { accountIdByCode, anyUserId } from './_fixtures'
import {
  caseRow,
  closeTodaysMonth,
  creditOn,
  debitOn,
  entryLines,
  isBalanced,
  type LabCaseRow,
  labCostEntries,
  makeLabCase,
  mapLabWork,
  nets,
  reopenTodaysMonth,
  withPostingRollback,
} from './_lab-ledger'
import { noDb } from './_setup'

const COST = 40000

/** The GL code of the cash / bank / mobile-money account a payment method posts to. */
async function channelCode(tx: DB, method: string): Promise<string> {
  const id = await resolveChannelAccountId(tx, method as never)
  const { rows } = await tx.execute<{ code: string }>(
    sql`SELECT code FROM accounts WHERE id = ${id}`
  )
  return rows[0].code
}

/** Change what the case costs the clinic, the way an edit of its units does. */
async function setCost(tx: DB, row: LabCaseRow, cost: number | null) {
  await tx
    .update(labCases)
    .set({ labCost: cost, cost, updatedAt: new Date() })
    .where(eq(labCases.id, row.id))
}

describe.skipIf(noDb)('the lab cost is booked when the case is ordered (Task 8.7)', () => {
  it('ordering a case with cost 40000 posts DR 5210 / CR 2150 40000 and stamps costBookedAt', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await mapLabWork(tx, '5210')
      const lc = await makeLabCase(tx, { labCost: COST })

      const result = await bookLabCaseCost(tx, lc.id, userId)

      expect(result).toMatchObject({ posted: true })
      const lines = await entryLines(tx, 'lab_case_cost', lc.id)
      expect(lines).not.toBeNull()
      expect(lines).toHaveLength(2)
      expect(isBalanced(lines ?? [])).toBe(true)
      expect(debitOn(lines ?? [], '5210')).toBe(COST)
      expect(creditOn(lines ?? [], '2150')).toBe(COST)
      const row = await caseRow(tx, lc.id)
      expect(row.costBookedAt).not.toBeNull()
      expect(row.costBookedAmount).toBe(COST)
    })
  })

  it('booking twice posts once', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const lc = await makeLabCase(tx)

      await bookLabCaseCost(tx, lc.id, userId)
      const again = await bookLabCaseCost(tx, lc.id, userId)

      expect(again).toMatchObject({ posted: false, reason: 'already_booked' })
      expect(await labCostEntries(tx, lc.caseNumber)).toHaveLength(1)
      expect((await caseRow(tx, lc.id)).costBookedAmount).toBe(COST)
      expect(await nets(tx, lc.caseNumber)).toMatchObject({ '5210': COST, '2150': -COST })
    })
  })

  it('a case with no cost books nothing', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const noCost = await makeLabCase(tx, { labCost: 0 })
      const unknown = await makeLabCase(tx, { labCost: null, cost: null })

      expect(await bookLabCaseCost(tx, noCost.id, userId)).toMatchObject({
        posted: false,
        reason: 'no_cost',
      })
      expect(await bookLabCaseCost(tx, unknown.id, userId)).toMatchObject({
        posted: false,
        reason: 'no_cost',
      })
      expect(await labCostEntries(tx, noCost.caseNumber)).toEqual([])
      expect((await caseRow(tx, noCost.id)).costBookedAt).toBeNull()
    })
  })

  it('raising the cost to 45000 posts a 5000 delta', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await mapLabWork(tx, '5210')
      const lc = await makeLabCase(tx)
      await bookLabCaseCost(tx, lc.id, userId)
      const bookedAt = (await caseRow(tx, lc.id)).costBookedAt

      await setCost(tx, lc, 45000)
      const result = await adjustLabCaseCost(tx, lc.id, userId)

      expect(result).toMatchObject({ posted: true })
      const entries = await labCostEntries(tx, lc.caseNumber)
      expect(entries).toHaveLength(2)
      const delta = entries[1].lines
      expect(isBalanced(delta)).toBe(true)
      expect(debitOn(delta, '5210')).toBe(5000)
      expect(creditOn(delta, '2150')).toBe(5000)
      const row = await caseRow(tx, lc.id)
      expect(row.costBookedAmount).toBe(45000)
      // The case was booked when it was ordered: an adjustment does not move that moment.
      expect(row.costBookedAt).toEqual(bookedAt)
      expect(await nets(tx, lc.caseNumber)).toMatchObject({ '5210': 45000, '2150': -45000 })

      // Nothing more to adjust, and the two entries have a source id each (an entry is unique per source).
      expect(await adjustLabCaseCost(tx, lc.id, userId)).toMatchObject({
        posted: false,
        reason: 'no_change',
      })
      expect(await labCostEntries(tx, lc.caseNumber)).toHaveLength(2)
      const { rows } = await tx.execute<{ n: number }>(
        sql`SELECT count(DISTINCT source_doc_id)::int AS n FROM journal_entries
          WHERE source_doc_type = 'lab_case_cost' AND description LIKE ${`%${lc.caseNumber}%`}`
      )
      expect(rows[0].n).toBe(2)
    })
  })

  it('lowering the cost posts the reverse delta', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await mapLabWork(tx, '5210')
      const lc = await makeLabCase(tx)
      await bookLabCaseCost(tx, lc.id, userId)

      await setCost(tx, lc, 35000)
      expect(await adjustLabCaseCost(tx, lc.id, userId)).toMatchObject({ posted: true })

      const entries = await labCostEntries(tx, lc.caseNumber)
      expect(entries).toHaveLength(2)
      expect(debitOn(entries[1].lines, '2150')).toBe(5000)
      expect(creditOn(entries[1].lines, '5210')).toBe(5000)
      expect((await caseRow(tx, lc.id)).costBookedAmount).toBe(35000)
      expect(await nets(tx, lc.caseNumber)).toMatchObject({ '5210': 35000, '2150': -35000 })
    })
  })

  it('cancelling an unpaid case nets 2150 to zero', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await mapLabWork(tx, '5210')
      const lc = await makeLabCase(tx)
      await bookLabCaseCost(tx, lc.id, userId)

      await tx.update(labCases).set({ status: 'cancelled' }).where(eq(labCases.id, lc.id))
      const sync = await syncLabCaseCostAfterEdit(tx, lc.id, userId, {
        costTouched: false,
        statusTouched: true,
      })

      expect(sync.action).toBe('reversed')
      const totals = await nets(tx, lc.caseNumber)
      expect(totals['2150']).toBe(0)
      expect(totals['5210']).toBe(0)
      // The reversing entry takes the net amount back, and the case reads as not booked again.
      const entries = await labCostEntries(tx, lc.caseNumber)
      expect(entries).toHaveLength(2)
      expect(debitOn(entries[1].lines, '2150')).toBe(COST)
      expect(creditOn(entries[1].lines, '5210')).toBe(COST)
      const row = await caseRow(tx, lc.id)
      expect(row.costBookedAt).toBeNull()
      expect(row.costBookedAmount).toBe(0)
    })
  })

  it('cancelling a paid case leaves the books', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await mapLabWork(tx, '5210')
      const lc = await makeLabCase(tx)
      await bookLabCaseCost(tx, lc.id, userId)
      const paid = await clearLabCaseExpense(tx, {
        labCaseId: lc.id,
        userId,
        paymentMethod: 'cash',
      })
      expect(paid.ok).toBe(true)
      const expenseId = paid.ok ? paid.expense.id : ''
      const before = await nets(tx, lc.caseNumber, [expenseId])

      await tx.update(labCases).set({ status: 'cancelled' }).where(eq(labCases.id, lc.id))
      const sync = await syncLabCaseCostAfterEdit(tx, lc.id, userId, {
        costTouched: false,
        statusTouched: true,
      })

      // The lab has been paid: nothing is reversed (a person corrects it by hand), nothing is booked.
      expect(sync.action).toBe('none')
      expect(await nets(tx, lc.caseNumber, [expenseId])).toEqual(before)
      expect(await labCostEntries(tx, lc.caseNumber)).toHaveLength(1)
      const row = await caseRow(tx, lc.id)
      expect(row.costBookedAt).not.toBeNull()
      expect(row.costBookedAmount).toBe(COST)
    })
  })

  it('a cancelled case that comes back is booked again', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await mapLabWork(tx, '5210')
      const lc = await makeLabCase(tx)
      await bookLabCaseCost(tx, lc.id, userId)
      await tx.update(labCases).set({ status: 'cancelled' }).where(eq(labCases.id, lc.id))
      await syncLabCaseCostAfterEdit(tx, lc.id, userId, { costTouched: false, statusTouched: true })

      await tx.update(labCases).set({ status: 'sent' }).where(eq(labCases.id, lc.id))
      const back = await syncLabCaseCostAfterEdit(tx, lc.id, userId, {
        costTouched: false,
        statusTouched: true,
      })

      expect(back.action).toBe('booked')
      expect(await labCostEntries(tx, lc.caseNumber)).toHaveLength(3)
      expect((await caseRow(tx, lc.id)).costBookedAmount).toBe(COST)
      expect(await nets(tx, lc.caseNumber)).toMatchObject({ '5210': COST, '2150': -COST })
    })
  })

  it('reversing resets both columns, so the case can be booked again', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const lc = await makeLabCase(tx)
      await bookLabCaseCost(tx, lc.id, userId)

      expect(await reverseLabCaseCost(tx, lc.id, userId)).toMatchObject({ posted: true })
      const row = await caseRow(tx, lc.id)
      expect(row.costBookedAt).toBeNull()
      expect(row.costBookedAmount).toBe(0)
      // Reversing a case that is not booked is a no-op.
      expect(await reverseLabCaseCost(tx, lc.id, userId)).toMatchObject({
        posted: false,
        reason: 'not_booked',
      })
      expect(await bookLabCaseCost(tx, lc.id, userId)).toMatchObject({ posted: true })
    })
  })

  it('clear-expense after booking posts DR 2150 / CR cash and nothing on 5210', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await mapLabWork(tx, '5210')
      const lc = await makeLabCase(tx)
      await bookLabCaseCost(tx, lc.id, userId)
      const payable = await accountIdByCode(tx, '2150')

      const paid = await clearLabCaseExpense(tx, {
        labCaseId: lc.id,
        userId,
        paymentMethod: 'cash',
      })

      expect(paid.ok).toBe(true)
      if (!paid.ok) return
      expect(paid.expense).toMatchObject({
        category: 'lab_work',
        amount: COST,
        status: 'paid',
        paymentMethod: 'cash',
        accountId: payable,
      })
      const cash = await channelCode(tx, 'cash')
      const lines = await entryLines(tx, 'expense', paid.expense.id)
      expect(lines).not.toBeNull()
      expect(isBalanced(lines ?? [])).toBe(true)
      expect(debitOn(lines ?? [], '2150')).toBe(COST)
      expect(creditOn(lines ?? [], cash)).toBe(COST)
      expect((lines ?? []).filter((l) => l.code === '5210')).toEqual([])
      // The cost was expensed once, at the order; paying the lab clears the liability.
      expect(await labCostEntries(tx, lc.caseNumber)).toHaveLength(1)
      const totals = await nets(tx, lc.caseNumber, [paid.expense.id])
      expect(totals['5210']).toBe(COST)
      expect(totals['2150']).toBe(0)
      expect(totals[cash]).toBe(-COST)
      const row = await caseRow(tx, lc.id)
      expect(row.externalExpenseId).toBe(paid.expense.id)
      expect(row.costBookedAmount).toBe(COST)
    })
  })

  it('clear-expense for another amount trues up to 5210', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await mapLabWork(tx, '5210')
      const lc = await makeLabCase(tx)
      await bookLabCaseCost(tx, lc.id, userId)

      const paid = await clearLabCaseExpense(tx, {
        labCaseId: lc.id,
        userId,
        amount: 45000,
        paymentMethod: 'cash',
      })

      expect(paid.ok).toBe(true)
      if (!paid.ok) return
      const cash = await channelCode(tx, 'cash')
      const lines = await entryLines(tx, 'expense', paid.expense.id)
      expect(debitOn(lines ?? [], '2150')).toBe(45000)
      expect(creditOn(lines ?? [], cash)).toBe(45000)
      // The extra 50.00 is a cost nobody had booked: it goes to 5210 so that 2150 clears.
      const entries = await labCostEntries(tx, lc.caseNumber)
      expect(entries).toHaveLength(2)
      expect(debitOn(entries[1].lines, '5210')).toBe(5000)
      expect(creditOn(entries[1].lines, '2150')).toBe(5000)
      const totals = await nets(tx, lc.caseNumber, [paid.expense.id])
      expect(totals['5210']).toBe(45000)
      expect(totals['2150']).toBe(0)
      expect((await caseRow(tx, lc.id)).costBookedAmount).toBe(45000)
    })
  })

  it('clear-expense for a smaller amount trues up the other way', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await mapLabWork(tx, '5210')
      const lc = await makeLabCase(tx)
      await bookLabCaseCost(tx, lc.id, userId)

      const paid = await clearLabCaseExpense(tx, {
        labCaseId: lc.id,
        userId,
        amount: 35000,
        paymentMethod: 'cash',
      })

      expect(paid.ok).toBe(true)
      if (!paid.ok) return
      const entries = await labCostEntries(tx, lc.caseNumber)
      expect(entries).toHaveLength(2)
      expect(debitOn(entries[1].lines, '2150')).toBe(5000)
      expect(creditOn(entries[1].lines, '5210')).toBe(5000)
      const totals = await nets(tx, lc.caseNumber, [paid.expense.id])
      expect(totals['5210']).toBe(35000)
      expect(totals['2150']).toBe(0)
    })
  })

  it('clear-expense on a case never booked books it first', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await mapLabWork(tx, '5210')
      const lc = await makeLabCase(tx)
      expect(lc.costBookedAt).toBeNull()

      const paid = await clearLabCaseExpense(tx, {
        labCaseId: lc.id,
        userId,
        paymentMethod: 'cash',
      })

      expect(paid.ok).toBe(true)
      if (!paid.ok) return
      const entries = await labCostEntries(tx, lc.caseNumber)
      expect(entries).toHaveLength(1)
      expect(debitOn(entries[0].lines, '5210')).toBe(COST)
      expect(creditOn(entries[0].lines, '2150')).toBe(COST)
      const totals = await nets(tx, lc.caseNumber, [paid.expense.id])
      expect(totals['5210']).toBe(COST)
      expect(totals['2150']).toBe(0)
      expect((await caseRow(tx, lc.id)).costBookedAt).not.toBeNull()
    })
  })

  it('clear-expense twice pays once', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const lc = await makeLabCase(tx)
      await bookLabCaseCost(tx, lc.id, userId)
      const first = await clearLabCaseExpense(tx, {
        labCaseId: lc.id,
        userId,
        paymentMethod: 'cash',
      })
      expect(first.ok).toBe(true)

      const second = await clearLabCaseExpense(tx, {
        labCaseId: lc.id,
        userId,
        paymentMethod: 'cash',
      })

      expect(second).toMatchObject({ ok: false, status: 400 })
      const paidRows = await tx.select().from(expenses).where(eq(expenses.linkedEntityId, lc.id))
      expect(paidRows).toHaveLength(1)
    })
  })

  it('a legacy case with externalExpenseId is not booked', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      // Cleared the old way: the cost is already an expense, and the case was never booked.
      const lc = await makeLabCase(tx, { externalExpenseId: randomUUID() })

      expect(await bookLabCaseCost(tx, lc.id, userId)).toMatchObject({
        posted: false,
        reason: 'paid_directly',
      })
      // Neither an adjustment nor a reversal may touch it: that would double-expense the cost.
      await setCost(tx, lc, 45000)
      expect(await adjustLabCaseCost(tx, lc.id, userId)).toMatchObject({
        posted: false,
        reason: 'not_booked',
      })
      expect(await reverseLabCaseCost(tx, lc.id, userId)).toMatchObject({
        posted: false,
        reason: 'not_booked',
      })
      for (const edit of [
        { costTouched: true, statusTouched: false },
        { costTouched: false, statusTouched: true },
      ]) {
        expect((await syncLabCaseCostAfterEdit(tx, lc.id, userId, edit)).action).toBe('none')
      }
      expect(await labCostEntries(tx, lc.caseNumber)).toEqual([])
      const row = await caseRow(tx, lc.id)
      expect(row.costBookedAt).toBeNull()
      expect(row.costBookedAmount).toBe(0)
    })
  })

  // Fix round 1 (review C1): once the lab is paid the books follow the payment. `clearLabCaseExpense` trues
  // the booked amount up to what was PAID, which can differ from the case's cost; an edit that re-targeted
  // the booking to the cost would undo the true-up and strand money in 2150.
  it('once the lab is paid, adjusting posts nothing and says why: the books follow the payment', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await mapLabWork(tx, '5210')
      const lc = await makeLabCase(tx)
      await bookLabCaseCost(tx, lc.id, userId)
      // The lab is paid 450.00 for a case that costs 400.00: the booking is trued up to what was paid.
      const paid = await clearLabCaseExpense(tx, {
        labCaseId: lc.id,
        userId,
        amount: 45000,
        paymentMethod: 'cash',
      })
      expect(paid.ok).toBe(true)
      if (!paid.ok) return
      const before = await nets(tx, lc.caseNumber, [paid.expense.id])
      expect(before['2150']).toBe(0)
      expect(before['5210']).toBe(45000)
      expect((await caseRow(tx, lc.id)).costBookedAmount).toBe(45000)

      // The case's own cost is 400.00: re-targeting to it would post DR 2150 50.00 / CR 5210 50.00.
      expect(await adjustLabCaseCost(tx, lc.id, userId)).toMatchObject({
        posted: false,
        reason: 'paid',
      })
      // An edit that makes the cost the amount paid has nothing to follow either.
      await setCost(tx, lc, 45000)
      expect(await adjustLabCaseCost(tx, lc.id, userId)).toMatchObject({
        posted: false,
        reason: 'paid',
      })
      for (const edit of [
        { costTouched: true, statusTouched: false },
        { costTouched: false, statusTouched: true },
        { costTouched: true, statusTouched: true },
      ]) {
        expect(await syncLabCaseCostAfterEdit(tx, lc.id, userId, edit)).toEqual({
          action: 'none',
          reason: 'paid',
        })
      }

      expect(await nets(tx, lc.caseNumber, [paid.expense.id])).toEqual(before)
      // The booking and the true-up, and nothing after them.
      expect(await labCostEntries(tx, lc.caseNumber)).toHaveLength(2)
      expect((await caseRow(tx, lc.id)).costBookedAmount).toBe(45000)
    })
  })

  it('a cancellation the closed month stopped is finished when the cancellation is saved again', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await mapLabWork(tx, '5210')
      const lc = await makeLabCase(tx)
      await bookLabCaseCost(tx, lc.id, userId)
      await closeTodaysMonth(tx)
      await tx.update(labCases).set({ status: 'cancelled' }).where(eq(labCases.id, lc.id))

      const stopped = await syncLabCaseCostAfterEdit(tx, lc.id, userId, {
        costTouched: false,
        statusTouched: true,
      })

      // The cancellation is saved; taking the cost back is what the month stopped.
      expect(stopped).toMatchObject({
        action: 'reversed',
        result: { posted: false, reason: 'closed_period' },
      })
      expect((await caseRow(tx, lc.id)).costBookedAmount).toBe(COST)
      expect(await nets(tx, lc.caseNumber)).toMatchObject({ '5210': COST, '2150': -COST })

      // Once the month is open, saving the same status again finishes the job.
      await reopenTodaysMonth(tx)
      const retried = await syncLabCaseCostAfterEdit(tx, lc.id, userId, {
        costTouched: false,
        statusTouched: true,
      })
      expect(retried).toMatchObject({ action: 'reversed', result: { posted: true } })
      const totals = await nets(tx, lc.caseNumber)
      expect(totals['2150']).toBe(0)
      expect(totals['5210']).toBe(0)
      expect((await caseRow(tx, lc.id)).costBookedAt).toBeNull()
    })
  })

  it('re-mapping the lab_work category moves the debit', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      // Dental Supplies stands in for whatever the accountant maps lab work to.
      await mapLabWork(tx, '5200')
      const lc = await makeLabCase(tx)

      await bookLabCaseCost(tx, lc.id, userId)

      const lines = await entryLines(tx, 'lab_case_cost', lc.id)
      expect(debitOn(lines ?? [], '5200')).toBe(COST)
      expect(creditOn(lines ?? [], '2150')).toBe(COST)
      expect((lines ?? []).filter((l) => l.code === '5210')).toEqual([])
    })
  })

  it('a lab_work category with no account falls back to 5210', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await mapLabWork(tx, null)
      const lc = await makeLabCase(tx)

      await bookLabCaseCost(tx, lc.id, userId)

      const lines = await entryLines(tx, 'lab_case_cost', lc.id)
      expect(debitOn(lines ?? [], '5210')).toBe(COST)
    })
  })

  it('a closed period books nothing and says so', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const lc = await makeLabCase(tx)
      await closeTodaysMonth(tx)

      const result = await bookLabCaseCost(tx, lc.id, userId)

      expect(result).toMatchObject({ posted: false, reason: 'closed_period' })
      expect(await labCostEntries(tx, lc.caseNumber)).toEqual([])
      // Nothing is stamped, so the case is booked by its next edit once the month is open.
      const row = await caseRow(tx, lc.id)
      expect(row.costBookedAt).toBeNull()
      expect(row.costBookedAmount).toBe(0)
    })
  })

  it('a closed period leaves an adjustment and a reversal for later, and the payment is not blocked', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const lc = await makeLabCase(tx)
      await bookLabCaseCost(tx, lc.id, userId)
      await closeTodaysMonth(tx)

      await setCost(tx, lc, 45000)
      expect(await adjustLabCaseCost(tx, lc.id, userId)).toMatchObject({
        posted: false,
        reason: 'closed_period',
      })
      expect(await reverseLabCaseCost(tx, lc.id, userId)).toMatchObject({
        posted: false,
        reason: 'closed_period',
      })
      // The booked amount did not move, so the next adjustment will post the whole difference.
      const row = await caseRow(tx, lc.id)
      expect(row.costBookedAt).not.toBeNull()
      expect(row.costBookedAmount).toBe(COST)
      expect(await labCostEntries(tx, lc.caseNumber)).toHaveLength(1)

      // Paying the lab at the amount booked needs no true-up, so it is recorded (and filed once the
      // month is open); paying another amount would leave 2150 wrong, so that one is refused whole.
      await setCost(tx, lc, COST)
      const refused = await clearLabCaseExpense(tx, {
        labCaseId: lc.id,
        userId,
        amount: 45000,
        paymentMethod: 'cash',
      })
      expect(refused).toMatchObject({ ok: false, status: 409 })
      expect(await tx.select().from(expenses).where(eq(expenses.linkedEntityId, lc.id))).toEqual([])
      expect((await caseRow(tx, lc.id)).externalExpenseId).toBeNull()

      const recorded = await clearLabCaseExpense(tx, {
        labCaseId: lc.id,
        userId,
        paymentMethod: 'cash',
      })
      expect(recorded.ok).toBe(true)
      if (!recorded.ok) return
      // It is on the books' list of expenses still to file, not lost: the month is closed, so it waits.
      expect(await entryLines(tx, 'expense', recorded.expense.id)).toBeNull()
      expect(recorded.expense.accountId).toBe(await accountIdByCode(tx, '2150'))
    })
  })

  it('clear-expense on a case that cannot be booked is recorded the old way', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await mapLabWork(tx, '5210')
      // No cost on the case, but the receptionist is paying the lab 120.00 for it.
      const lc = await makeLabCase(tx, { labCost: 0 })

      const paid = await clearLabCaseExpense(tx, {
        labCaseId: lc.id,
        userId,
        amount: 12000,
        paymentMethod: 'cash',
      })

      expect(paid.ok).toBe(true)
      if (!paid.ok) return
      // Not stamped with 2150 (nothing was accrued): it posts as it always did, DR 5210 / CR cash.
      const [stored] = await tx.select().from(expenses).where(eq(expenses.id, paid.expense.id))
      expect(stored.accountId).toBe(await accountIdByCode(tx, '5210'))
      const lines = await entryLines(tx, 'expense', paid.expense.id)
      expect(debitOn(lines ?? [], '5210')).toBe(12000)
      expect(await labCostEntries(tx, lc.caseNumber)).toEqual([])
      const row = await caseRow(tx, lc.id)
      expect(row.costBookedAt).toBeNull()
      expect(row.externalExpenseId).toBe(paid.expense.id)
    })
  })
})
