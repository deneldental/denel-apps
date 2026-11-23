/**
 * lab-cost-accrual.ts — the lab's cost is booked when the case is ORDERED (Task 8.7, P2-36).
 *
 * Ordering a lab case invoices the patient (DR 1200 / CR 4170) and, until now, booked nothing for what
 * the lab charges the clinic. The cost reached the books only when the receptionist "cleared" it on the
 * daily report, and the report refused to be submitted until she had. Now the clinic owes the lab the
 * moment the case is ordered, and the books say so:
 *
 *   ordered    DR the account the `lab_work` expense category is mapped to (5210 Lab Fees unless an
 *              administrator re-maps it) / CR 2150 Lab Fees Payable, for the case's lab cost
 *   edited     a delta entry for the difference (the units or the cost changed)
 *   cancelled  the net amount back, unless the lab has already been paid
 *   paid       DR 2150 / CR cash, mobile money or bank (`clearLabCaseExpense`), and a true-up to the
 *              expense account when the amount paid is not the amount booked, so 2150 clears
 *
 * 2150 is not 2000 Accounts Payable: that is a control account (a supplier on every line, reconciled to
 * the supplier balances) and a lab vendor is not a supplier row.
 *
 * What is on the books for a case is two columns of the case itself: `costBookedAt` (NULL = not
 * booked) and `costBookedAmount` (the net pesewas accrued: the booking plus every adjustment, minus any
 * reversal). Every function takes the case's row lock (`FOR UPDATE`) first and decides from the locked
 * row, because the entries after the first carry fresh source ids (an entry is unique per source id, so
 * the journal cannot de-duplicate a delta) and two writers at once would post it twice.
 *
 * Four rules keep the books from counting a cost twice:
 *   - A case cleared the old way (`externalExpenseId` set, never booked) is never booked: its cost is
 *     already an expense, and an adjustment or a reversal would post a delta equal to the whole cost on
 *     top of it and strand 2150.
 *   - Adjust and reverse are no-ops unless `costBookedAt` is set.
 *   - A reversal resets both columns, so a case that comes back from `cancelled` is booked again.
 *   - Once the lab is PAID (`externalExpenseId` set) an edit of the case adjusts nothing
 *     (`reason: 'paid'`): the payment trued the booked amount up to what was paid, which can differ from
 *     the case's cost, and an edit that moved it back to the cost would strand the difference in 2150.
 *     Only deleting the case (which reverses the payment first) takes a paid cost off the books.
 *
 * A case that was never booked (it predates the accrual, or the booking failed when it was ordered) is
 * booked in full by its next edit of the cost or the status, or by clear-expense.
 *
 * A closed accounting month books nothing and SAYS so (`reason: 'closed_period'`) without failing the
 * order or the edit: the columns are left as they were, so the next call posts the whole difference.
 *
 * Amounts are integer pesewas. Every entry is balanced by `postJournalEntry`.
 */

import { randomUUID } from 'node:crypto'
import { Money } from '@denel/utils'
import { and, eq } from 'drizzle-orm'
import type { DB } from '../db'
import { expenses, journalEntries, labCases, labVendors } from '../db/schema'
import { getAccountByCode } from './channel-accounts'
import { lockLabCase } from './db-locks'
import {
  ensureExpensePosted,
  payOutMethodRefusal,
  resolveExpenseAccountId,
} from './expense-service'
import { FINANCE_ACCOUNTS } from './finance-accounts'
import { postJournalEntry } from './gl-service'
import { logError } from './logger'

type LabCaseRow = typeof labCases.$inferSelect
type ExpenseRow = typeof expenses.$inferSelect

// ── Results ───────────────────────────────────────────────────────────────────

export type BookSkipReason = 'no_cost' | 'already_booked' | 'paid_directly' | 'closed_period'
export type ChangeSkipReason = 'not_booked' | 'no_change' | 'closed_period' | 'paid'

/** What booking a case's cost did. `amount` and `bookedAt` are set when it posted. */
export interface BookResult {
  posted: boolean
  reason?: BookSkipReason
  amount?: number
  bookedAt?: Date
}

/** What an adjustment or a reversal did. `amount` is the change to the booked amount (signed). */
export interface ChangeResult {
  posted: boolean
  reason?: ChangeSkipReason
  amount?: number
}

// ── Pieces ────────────────────────────────────────────────────────────────────

/** What the lab charges the clinic for the case, in pesewas (`cost` is the legacy twin of `labCost`). */
function costOf(row: Pick<LabCaseRow, 'labCost' | 'cost'>): number {
  const cost = Math.round(Number(row.labCost ?? row.cost ?? 0))
  return Number.isFinite(cost) && cost > 0 ? cost : 0
}

/** The two refusals `assertPeriodOpen` (lib/period-service.ts) throws when the month is not open. */
const MONTH_NOT_OPEN = /no accounting period covers|already closed/i

function monthIsNotOpen(err: unknown): boolean {
  return MONTH_NOT_OPEN.test(String((err as Error)?.message ?? err))
}

/**
 * The accounts an accrual moves between: the account the `lab_work` expense category is mapped to
 * (falling back to 5210 Lab Fees, so an administrator re-mapping the category moves the debit too) and
 * 2150 Lab Fees Payable.
 */
async function accrualAccounts(db: DB): Promise<{ expenseId: string; payableId: string }> {
  const payable = await getAccountByCode(db, FINANCE_ACCOUNTS.LAB_FEES_PAYABLE)
  const mapped = await resolveExpenseAccountId(db, 'lab_work')
  const expenseId = mapped ?? (await getAccountByCode(db, FINANCE_ACCOUNTS.LAB_FEES_EXPENSE)).id
  return { expenseId, payableId: payable.id }
}

/**
 * Post one balanced entry between the expense account and 2150: `owe_more` is DR expense / CR 2150 (the
 * clinic owes the lab more), `owe_less` the other way. Dated today. A month that is not open books
 * nothing and says so.
 */
async function postAccrual(
  db: DB,
  row: Pick<LabCaseRow, 'caseNumber' | 'serviceName'>,
  entry: {
    direction: 'owe_more' | 'owe_less'
    amount: number
    sourceDocId: string
    userId: string
    what: string
  }
): Promise<'posted' | 'closed_period'> {
  const { expenseId, payableId } = await accrualAccounts(db)
  const money = Money.from(entry.amount)
  const owingMore = entry.direction === 'owe_more'
  const feesLine = `Lab fees: case ${row.caseNumber} (${row.serviceName})`
  const owedLine = `Owed to the lab: case ${row.caseNumber}`
  try {
    await postJournalEntry(db, {
      entryDate: new Date(),
      sourceDocType: 'lab_case_cost',
      sourceDocId: entry.sourceDocId,
      description: `${entry.what}: lab case ${row.caseNumber}`,
      createdBy: entry.userId,
      lines: owingMore
        ? [
            { accountId: expenseId, debit: money, description: feesLine },
            { accountId: payableId, credit: money, description: owedLine },
          ]
        : [
            { accountId: payableId, debit: money, description: owedLine },
            { accountId: expenseId, credit: money, description: feesLine },
          ],
    })
    return 'posted'
  } catch (err) {
    if (monthIsNotOpen(err)) return 'closed_period'
    throw err
  }
}

/**
 * The first entry of a case is filed under the case's own id; the journal then refuses a second entry
 * under it. A case booked, taken back and booked again (cancelled, then brought back) needs a fresh id
 * the second time, or the journal would answer with the first entry and nothing would be posted.
 */
async function bookingSourceId(db: DB, caseId: string): Promise<string> {
  const [earlier] = await db
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(
      and(eq(journalEntries.sourceDocType, 'lab_case_cost'), eq(journalEntries.sourceDocId, caseId))
    )
    .limit(1)
  return earlier ? randomUUID() : caseId
}

// ── The three operations, on a row the caller has already locked ───────────────

async function bookLocked(tx: DB, row: LabCaseRow, userId: string): Promise<BookResult> {
  if (row.costBookedAt) return { posted: false, reason: 'already_booked' }
  // Cleared the old way: the cost is already an expense. Booking it again would expense it twice.
  if (row.externalExpenseId) return { posted: false, reason: 'paid_directly' }
  const cost = costOf(row)
  if (cost <= 0) return { posted: false, reason: 'no_cost' }

  const outcome = await postAccrual(tx, row, {
    direction: 'owe_more',
    amount: cost,
    sourceDocId: await bookingSourceId(tx, row.id),
    userId,
    what: 'Lab fees owed',
  })
  if (outcome === 'closed_period') return { posted: false, reason: 'closed_period' }

  const bookedAt = new Date()
  await tx
    .update(labCases)
    .set({ costBookedAt: bookedAt, costBookedAmount: cost, updatedAt: bookedAt })
    .where(eq(labCases.id, row.id))
  return { posted: true, amount: cost, bookedAt }
}

/** Bring the booked amount to `target`: a delta entry for the difference, under a fresh source id. */
async function retargetLocked(
  tx: DB,
  row: LabCaseRow,
  target: number,
  userId: string,
  what: string
): Promise<ChangeResult> {
  if (!row.costBookedAt) return { posted: false, reason: 'not_booked' }
  // Once the lab is paid the books follow the payment: `clearLabCaseExpense` trued the booked amount up
  // to what was PAID, which can differ from the case's cost, and re-targeting it to the cost would undo
  // that and strand the difference in 2150. A person corrects a paid case by hand. The true-up itself
  // runs before the case is linked to its payment, on the row as it was locked, so it is not stopped.
  if (row.externalExpenseId) return { posted: false, reason: 'paid' }
  const delta = target - row.costBookedAmount
  if (delta === 0) return { posted: false, reason: 'no_change' }

  const outcome = await postAccrual(tx, row, {
    direction: delta > 0 ? 'owe_more' : 'owe_less',
    amount: Math.abs(delta),
    sourceDocId: randomUUID(),
    userId,
    what,
  })
  if (outcome === 'closed_period') return { posted: false, reason: 'closed_period' }

  await tx
    .update(labCases)
    .set({ costBookedAmount: target, updatedAt: new Date() })
    .where(eq(labCases.id, row.id))
  return { posted: true, amount: delta }
}

async function reverseLocked(tx: DB, row: LabCaseRow, userId: string): Promise<ChangeResult> {
  if (!row.costBookedAt) return { posted: false, reason: 'not_booked' }
  const net = row.costBookedAmount
  if (net > 0) {
    const outcome = await postAccrual(tx, row, {
      direction: 'owe_less',
      amount: net,
      sourceDocId: randomUUID(),
      userId,
      what: 'Lab fees owed, taken back',
    })
    if (outcome === 'closed_period') return { posted: false, reason: 'closed_period' }
  }
  // Both columns go back to "not booked": a case that comes back is booked again, not skipped as booked.
  await tx
    .update(labCases)
    .set({ costBookedAt: null, costBookedAmount: 0, updatedAt: new Date() })
    .where(eq(labCases.id, row.id))
  return net > 0 ? { posted: true, amount: -net } : { posted: false, reason: 'no_change' }
}

async function lockedOrThrow(tx: DB, labCaseId: string): Promise<LabCaseRow> {
  const row = await lockLabCase(tx, labCaseId)
  if (!row) throw new Error(`Lab case ${labCaseId} not found`)
  return row
}

// ── The public operations ─────────────────────────────────────────────────────

/**
 * Book the lab's cost for the case: DR the expense account / CR 2150 for its lab cost, and stamp
 * `costBookedAt` and `costBookedAmount`. One transaction. Skipped (nothing posted) when the case is
 * already booked, cost nothing, was cleared the old way, or the month is closed.
 */
export async function bookLabCaseCost(
  db: DB,
  labCaseId: string,
  userId: string
): Promise<BookResult> {
  return db.transaction(async (tx) => bookLocked(tx, await lockedOrThrow(tx, labCaseId), userId))
}

/**
 * The case's cost changed (its units or its lab cost): post the difference between what is booked and
 * what it costs now, under a fresh source id. A no-op unless the case is booked, and once the lab is
 * paid (`reason: 'paid'`): the books then follow the payment.
 */
export async function adjustLabCaseCost(
  db: DB,
  labCaseId: string,
  userId: string
): Promise<ChangeResult> {
  return db.transaction(async (tx) => {
    const row = await lockedOrThrow(tx, labCaseId)
    return retargetLocked(tx, row, costOf(row), userId, 'Lab fees owed, adjusted')
  })
}

/**
 * Take the net amount back (DR 2150 / CR the expense account) and reset both columns. A no-op unless
 * the case is booked. It does not look at whether the lab was paid: that is the caller's rule (a
 * cancellation leaves a paid case alone; deleting a case reverses the payment first).
 */
export async function reverseLabCaseCost(
  db: DB,
  labCaseId: string,
  userId: string
): Promise<ChangeResult> {
  return db.transaction(async (tx) => reverseLocked(tx, await lockedOrThrow(tx, labCaseId), userId))
}

// ── An edit of the case ───────────────────────────────────────────────────────

/** What an edit of the case touched: its cost (units, lab cost) and/or its status. */
export interface LabCaseEdit {
  costTouched: boolean
  statusTouched: boolean
}

export type LabCostSync =
  /** `reason: 'paid'`: the lab is paid, so the books follow the payment and the edit moved nothing. */
  | { action: 'none'; reason?: 'paid' }
  | { action: 'booked'; result: BookResult }
  | { action: 'adjusted' | 'reversed'; result: ChangeResult }

/**
 * What an edit of a case (`PATCH /api/labs/cases/:id`, after the case was saved) does to its booked
 * cost, decided on the saved row under its lock:
 *
 *   - cancelled, with nothing paid        → the cost comes back (reverse)
 *   - cancelled, and the lab was paid     → nothing: the books are left as they are and a person
 *                                           corrects them by hand
 *   - not cancelled, booked, not paid     → adjusted to what the case costs now (a no-op when it has
 *                                           not changed); this is also how a case that comes back from
 *                                           `cancelled` after a cancellation that left the cost on the
 *                                           books is brought in line
 *   - not cancelled, booked, and the lab
 *     was paid                            → nothing (`reason: 'paid'`): the books follow the payment,
 *                                           which `clearLabCaseExpense` trued up to the amount PAID, and
 *                                           a person corrects them by hand
 *   - not cancelled, never booked, not
 *     cleared the old way                 → booked in full (so a case that came back from `cancelled`,
 *                                           one that predates the accrual and one whose booking at
 *                                           order failed are all booked by their next edit)
 *   - cleared the old way                 → nothing, ever
 *
 * An edit that touched neither the cost nor the status changes nothing.
 */
export async function syncLabCaseCostAfterEdit(
  db: DB,
  labCaseId: string,
  userId: string,
  edit: LabCaseEdit
): Promise<LabCostSync> {
  return db.transaction(async (tx): Promise<LabCostSync> => {
    const row = await lockLabCase(tx, labCaseId)
    if (!row) return { action: 'none' }

    if (row.status === 'cancelled') {
      if (!edit.statusTouched || !row.costBookedAt) return { action: 'none' }
      if (row.externalExpenseId) return { action: 'none', reason: 'paid' }
      return { action: 'reversed', result: await reverseLocked(tx, row, userId) }
    }

    if (!edit.costTouched && !edit.statusTouched) return { action: 'none' }

    if (row.costBookedAt) {
      const result = await retargetLocked(tx, row, costOf(row), userId, 'Lab fees owed, adjusted')
      if (result.reason === 'paid') return { action: 'none', reason: 'paid' }
      return result.reason === 'no_change' ? { action: 'none' } : { action: 'adjusted', result }
    }
    if (row.externalExpenseId) return { action: 'none', reason: 'paid' }
    return { action: 'booked', result: await bookLocked(tx, row, userId) }
  })
}

// ── Paying the lab ────────────────────────────────────────────────────────────

export interface ClearLabExpenseInput {
  labCaseId: string
  userId: string
  /** Pesewas paid to the lab; the case's lab cost when none is given. */
  amount?: number | string | null
  paymentMethod?: string | null
  date?: Date | string | null
}

export type ClearLabExpenseResult =
  | {
      ok: true
      expense: ExpenseRow
      caseNumber: string
      /** The expense pays off the booked cost (DR 2150) rather than expensing it again. */
      accrued: boolean
      /** The signed change the true-up made to the booked amount (0 when the amount paid is the amount booked). */
      trueUp: number
    }
  | { ok: false; status: 400 | 404 | 409; error: string }

/** A refusal found half-way through the transaction, which must roll back whatever it had done. */
class Refused extends Error {
  constructor(
    readonly status: 409,
    message: string
  ) {
    super(message)
  }
}

const MONTH_CLOSED_SENTENCE =
  'The accounting month is closed or not open yet, so this payment cannot be recorded. Open the month, or record the payment once it is open.'

/**
 * The receptionist pays the lab (`POST /api/labs/cases/:id/clear-expense`): an `expenses` row of
 * category `lab_work`, the case linked to it, and the payment on the books. One transaction.
 *
 *   - A case never booked is booked first, in full.
 *   - A booked case's expense is stamped with 2150's account, so it posts DR 2150 / CR cash and the
 *     cost is not expensed a second time.
 *   - When the amount paid is not the amount booked, the booking is trued up first (DR the expense
 *     account / CR 2150 for more, the other way for less), so 2150 clears.
 *   - A case that cannot be booked (no cost on the case, or the month is closed) is recorded as it
 *     always was: DR the category's account / CR cash, with nothing accrued.
 *   - A method that is not a pay-out (`wallet`, `insurance`) is refused before anything is written.
 *
 * The payment's own posting is best-effort, as before: a month that is closed, or a category that is
 * not mapped, leaves the expense on the list of expenses still to be filed rather than failing.
 */
export async function clearLabCaseExpense(
  db: DB,
  input: ClearLabExpenseInput
): Promise<ClearLabExpenseResult> {
  try {
    return await db.transaction(async (tx): Promise<ClearLabExpenseResult> => {
      const row = await lockLabCase(tx, input.labCaseId)
      if (!row) return { ok: false, status: 404, error: 'Not found' }
      if (row.externalExpenseId) {
        return { ok: false, status: 400, error: 'Lab expense already cleared for this case' }
      }

      const amount = Math.round(Number(input.amount ?? row.labCost ?? row.cost ?? 0))
      if (!Number.isFinite(amount) || amount <= 0) {
        return { ok: false, status: 400, error: 'Amount must be > 0' }
      }
      const refusal = payOutMethodRefusal(input.paymentMethod)
      if (refusal) return { ok: false, status: 400, error: refusal }
      const when = input.date ? new Date(input.date) : new Date()
      if (Number.isNaN(when.getTime())) return { ok: false, status: 400, error: 'Invalid date' }

      // Put the cost on the books if it never was, then bring it to what is being paid.
      let current = row
      if (!current.costBookedAt) {
        const booked = await bookLocked(tx, current, input.userId)
        if (booked.posted) {
          current = {
            ...current,
            costBookedAt: booked.bookedAt ?? new Date(),
            costBookedAmount: booked.amount ?? 0,
          }
        }
      }
      const accrued = current.costBookedAt != null
      let trueUp = 0
      if (accrued && amount !== current.costBookedAmount) {
        const adjusted = await retargetLocked(
          tx,
          current,
          amount,
          input.userId,
          'Lab fees owed, trued up to the amount paid'
        )
        // Paying a different amount without the true-up would leave 2150 wrong: refuse the whole payment.
        if (!adjusted.posted) throw new Refused(409, MONTH_CLOSED_SENTENCE)
        trueUp = adjusted.amount ?? 0
      }

      const [vendor] = await tx
        .select({ name: labVendors.name })
        .from(labVendors)
        .where(eq(labVendors.id, row.vendorId))
        .limit(1)
      const vendorName = vendor?.name ?? 'Lab'
      const payable = accrued ? await getAccountByCode(tx, FINANCE_ACCOUNTS.LAB_FEES_PAYABLE) : null

      const [expense] = await tx
        .insert(expenses)
        .values({
          date: when,
          category: 'lab_work',
          description: `Lab case ${row.caseNumber} — ${vendorName}: ${row.serviceName}`,
          amount,
          paidTo: vendorName,
          paymentMethod: input.paymentMethod ?? null,
          status: 'paid',
          // Stamped with 2150 when the cost is already on the books: posting uses this id.
          accountId: payable?.id,
          linkedEntityType: 'lab_case',
          linkedEntityId: row.id,
          createdById: input.userId,
        })
        .returning()

      await tx
        .update(labCases)
        .set({ externalExpenseId: expense.id, updatedAt: new Date() })
        .where(eq(labCases.id, row.id))

      // Put the payment on the books (best-effort; it surfaces on the unposted list if it cannot). Its
      // own savepoint, so a failure cannot take the recorded expense with it.
      try {
        await tx.transaction(async (savepoint) => {
          await ensureExpensePosted(savepoint as unknown as DB, expense, input.userId)
        })
      } catch (glError) {
        logError(glError, { context: 'lab expense GL posting (non-fatal)' })
      }

      const [recorded] = await tx.select().from(expenses).where(eq(expenses.id, expense.id))
      return { ok: true, expense: recorded ?? expense, caseNumber: row.caseNumber, accrued, trueUp }
    })
  } catch (err) {
    if (err instanceof Refused) return { ok: false, status: err.status, error: err.message }
    throw err
  }
}
