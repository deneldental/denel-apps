/**
 * expense-service.ts — admin-v1 Phase 4 (Option A: the books are the single truth).
 *
 * A PAID expense carries the GL expense account it belongs to (`expense.accountId`,
 * stamped at record time). Posting is DR that account / CR the cash/MoMo/bank/card
 * channel. Idempotent on ('expense', id).
 *
 *  - `resolveExpenseAccountId` maps a category name -> its GL account (case-insensitive).
 *  - `ensureExpensePosted` is the ONE routine every create/update path calls. It posts
 *    if postable, else returns a REASON (never silently swallows). Idempotent.
 *  - Posting resolves the debit account from the STAMPED id, so a later category
 *    rename/re-map never corrupts an already-posted entry.
 *  - `reverseExpenseGL` reverses in the ORIGINAL period (per-month totals stay right);
 *    throws if that period is closed so delete can be blocked.
 *  - `backfillCategory` / `postUnpostedInRange` are the sweeps that file the backlog
 *    when a category is mapped or a month is reopened.
 */

import { Money } from '@denel/utils'
import { and, desc, eq, gt, isNotNull, isNull, notInArray, sql } from 'drizzle-orm'
import type { DB } from '../db'
import { expenseCategories, expenses, journalEntries } from '../db/schema'
import { type PaymentMethod, resolveChannelAccountId } from './channel-accounts'
import { postJournalEntry, reverseJournalEntry } from './gl-service'
import { LAB_WORK_CATEGORY } from './lab-summary'

type ExpenseRow = typeof expenses.$inferSelect

export type EnsureReason = 'not_paid' | 'zero_amount' | 'unmapped_category' | 'closed_period'
export interface EnsureResult {
  posted: boolean
  entryId?: string
  reason?: EnsureReason
}

const KNOWN_METHODS: PaymentMethod[] = [
  'cash',
  'card',
  'momo',
  'bank_transfer',
  'transfer',
  'cheque',
]
/** Map free-text payment method to a real channel (card/cheque/bank no longer collapse to cash). */
function normalizeMethod(m: string | null): PaymentMethod {
  const s = (m ?? '').toLowerCase().trim().replace(/\s+/g, '_')
  if ((KNOWN_METHODS as string[]).includes(s)) return s as PaymentMethod
  if (s.includes('momo') || s.includes('mobile') || s.includes('mtn')) return 'momo'
  if (s.includes('card')) return 'card'
  if (s.includes('cheque') || s.includes('check')) return 'cheque'
  if (s.includes('bank') || s.includes('transfer')) return 'bank_transfer'
  return 'cash'
}

/** What an expense can be paid by: the sentence a person is told when the method they picked cannot pay one. */
export const PAY_OUT_METHOD_SENTENCE =
  'An expense is paid by cash, bank transfer, card or mobile money.'

/** The payment methods that are not a way for money to leave the clinic (see `payOutMethodRefusal`). */
const NOT_A_PAY_OUT = new Set(['wallet', 'wallet_credit', 'insurance'])

/**
 * The sentence that refuses a payment method an expense cannot be paid by, or null when the method is
 * fine (or none was named: an expense with no method posts to Cash, as it always did).
 *
 * `wallet` is a patient's credit and `insurance` is what an insurer owes: neither is a channel the
 * clinic's money leaves by. `normalizeMethod` sends every method it does not know to Cash, so an expense
 * "paid" by either was posted as cash that left the till while nothing was taken from the wallet or the
 * insurer. The method is read the way `normalizeMethod` reads it, plus hyphens: capitals, spaces and
 * hyphens do not matter (`Wallet Credit` is `wallet_credit`). Only these whole names are refused; a
 * method an administrator added in Settings is judged as itself. Old rows are not touched.
 *
 * Used by `POST /api/labs/cases/:id/clear-expense` (Task 8.7), and by every door a person types an
 * expense into (Task 8.11): `POST` and `PATCH /api/expenses` (the Expenses page's CSV import posts its
 * rows one at a time through `POST`), the Ledger Adjustments entries and the Financial Records import.
 */
export function payOutMethodRefusal(method: string | null | undefined): string | null {
  return NOT_A_PAY_OUT.has(payOutMethodSlug(method)) ? PAY_OUT_METHOD_SENTENCE : null
}

/**
 * A method's name the way `payOutMethodRefusal` reads it: capitals, surrounding spaces, inner spaces and
 * hyphens do not tell two methods apart (`Wallet Credit`, `wallet-credit` and `wallet_credit` are one).
 * `PATCH /api/expenses/:id` compares a method with the stored one through this, so a value sent back
 * unchanged (in other capitals) is not a change.
 */
export function payOutMethodSlug(method: string | null | undefined): string {
  return (method ?? '')
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, '_')
}

/**
 * What a person is told when they type a lab bill in as an expense (the controller's ruling on P2-65).
 * The lab was already booked as a liability when the case was ordered (account 2150), so an expense in
 * the `lab_work` category would expense the cost a second time, leave 2150 standing and leave the case
 * in "Lab bills to pay". Paying the lab from that list on the daily report books the payment once and
 * clears the case.
 */
export const LAB_BILL_USE_DAILY_REPORT =
  'A lab bill is paid from "Lab bills to pay" on the daily report, so its cost is booked once and the case is cleared. Choose another category, or open the daily report.'

/** Is this the `lab_work` category? Capitals and surrounding spaces do not matter (the books compare `lower(trim(category))`). */
export function isLabWorkCategory(category: string | null | undefined): boolean {
  return (category ?? '').trim().toLowerCase() === LAB_WORK_CATEGORY
}

/**
 * The sentence that refuses an expense typed in the `lab_work` category, or null when the category is
 * fine. `clearLabCaseExpense` writes the expense the Record button makes in-process, with this category
 * on purpose, and never comes through here. The doors a receptionist types an expense into judge it:
 * `POST /api/expenses` on create and `PATCH` on a change TO it (an expense that already has it stays
 * editable), and the Financial Records import for each expense row. The Ledger Adjustments entries
 * (administrators only, back-dated records) do not: they are the way to record a lab bill that has no
 * case in the system.
 */
export function labBillRefusal(category: string | null | undefined): string | null {
  return isLabWorkCategory(category) ? LAB_BILL_USE_DAILY_REPORT : null
}

/** The GL expense account for a category name (case-insensitive), or null if unmapped. */
export async function resolveExpenseAccountId(
  db: DB,
  categoryName: string | null
): Promise<string | null> {
  if (!categoryName) return null
  const [cat] = await db
    .select({ accountId: expenseCategories.accountId })
    .from(expenseCategories)
    .where(sql`lower(trim(${expenseCategories.name})) = lower(trim(${categoryName}))`)
    .limit(1)
  return cat?.accountId ?? null
}

/** The live (non-reversed) GL entry for an expense, or null if it never posted. */
async function findExpenseEntry(
  db: DB,
  expenseId: string
): Promise<{ id: string; entryDate: string } | null> {
  const [row] = await db
    .select({ id: journalEntries.id, entryDate: journalEntries.entryDate })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.sourceDocType, 'expense'),
        eq(journalEntries.sourceDocId, expenseId),
        eq(journalEntries.isReversal, false)
      )
    )
    .limit(1)
  return row ?? null
}

/** True if this expense has a live GL entry (so its money fields are locked). */
export async function expenseIsPosted(db: DB, expenseId: string): Promise<boolean> {
  return (await findExpenseEntry(db, expenseId)) !== null
}

/**
 * Idempotently ensure a PAID expense is on the books, using its STAMPED accountId.
 * Returns whether it's posted and, if not, why — so callers surface it instead of
 * losing it. Throws only on a genuine GL bug (missing channel / unbalanced).
 */
export async function ensureExpensePosted(
  db: DB,
  expense: ExpenseRow,
  createdBy: string
): Promise<EnsureResult> {
  if (expense.status !== 'paid') return { posted: false, reason: 'not_paid' }
  if (!expense.amount || expense.amount <= 0) return { posted: false, reason: 'zero_amount' }

  const existing = await findExpenseEntry(db, expense.id)
  if (existing) return { posted: true, entryId: existing.id }

  // Use the stamped account; if a path inserted without one, resolve from the
  // category and stamp it back so reports + future posts use the stable id.
  let accountId = expense.accountId
  if (!accountId) {
    accountId = await resolveExpenseAccountId(db, expense.category)
    if (!accountId) return { posted: false, reason: 'unmapped_category' }
    await db.update(expenses).set({ accountId }).where(eq(expenses.id, expense.id))
  }

  const channelId = await resolveChannelAccountId(db, normalizeMethod(expense.paymentMethod))
  const amount = Money.from(expense.amount)
  try {
    const entry = await postJournalEntry(db, {
      entryDate: expense.date ?? new Date(),
      sourceDocType: 'expense',
      sourceDocId: expense.id,
      description: `Expense: ${expense.category}${expense.paidTo ? ` — ${expense.paidTo}` : ''}`,
      createdBy,
      lines: [
        {
          accountId,
          debit: amount,
          description: expense.description ?? expense.category,
        },
        {
          accountId: channelId,
          credit: amount,
          description: `Paid via ${expense.paymentMethod ?? 'cash'}`,
        },
      ],
    })
    return { posted: true, entryId: entry.id }
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).toLowerCase()
    if (msg.includes('period') || msg.includes('closed')) {
      return { posted: false, reason: 'closed_period' }
    }
    throw e // genuine GL bug — must surface, not hide
  }
}

/**
 * Reverse an expense's GL entry IN ITS ORIGINAL PERIOD. Throws if that period is
 * closed (callers must treat as "can't delete — reopen or correct"). No-op if it
 * never posted. The catch-all in callers must distinguish "already reversed".
 */
export async function reverseExpenseGL(
  db: DB,
  expenseId: string,
  createdBy: string
): Promise<void> {
  const entry = await findExpenseEntry(db, expenseId)
  if (!entry) return
  await reverseJournalEntry(db, entry.id, {
    createdBy,
    reversalDate: new Date(entry.entryDate),
  })
}

/**
 * Paid expenses that should be on the books but aren't yet (unmapped category,
 * closed month, or a path that didn't post). Surfaced so the gap is never silent.
 */
export async function getUnpostedExpenses(db: DB, limit = 1000) {
  const postedExpenseIds = db
    .select({ id: journalEntries.sourceDocId })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.sourceDocType, 'expense'),
        eq(journalEntries.isReversal, false),
        // Guard NOT IN against a stray NULL (which would drop every row).
        isNotNull(journalEntries.sourceDocId)
      )
    )

  return db
    .select()
    .from(expenses)
    .where(
      and(
        eq(expenses.status, 'paid'),
        gt(expenses.amount, 0),
        notInArray(expenses.id, postedExpenseIds)
      )
    )
    .orderBy(desc(expenses.date))
    .limit(limit)
}

/**
 * Sweep: when a category is mapped to `accountId`, stamp it onto every paid,
 * not-yet-stamped expense in that category and file them. Returns the count filed.
 */
export async function backfillCategory(
  db: DB,
  categoryName: string,
  accountId: string,
  createdBy: string
): Promise<number> {
  const rows = await db
    .select()
    .from(expenses)
    .where(
      and(
        sql`lower(trim(${expenses.category})) = lower(trim(${categoryName}))`,
        isNull(expenses.accountId),
        eq(expenses.status, 'paid')
      )
    )
  let filed = 0
  for (const row of rows) {
    await db.update(expenses).set({ accountId }).where(eq(expenses.id, row.id))
    try {
      const r = await ensureExpensePosted(db, { ...row, accountId }, createdBy)
      if (r.posted) filed++
    } catch {
      // genuine GL error on one row must not abort the whole sweep
    }
  }
  return filed
}

/**
 * Sweep: after a month is reopened, file any stamped-but-unposted paid expenses
 * dated in that window. Returns the count filed.
 */
export async function postUnpostedInRange(
  db: DB,
  start: Date,
  end: Date,
  createdBy: string
): Promise<number> {
  const rows = await getUnpostedExpenses(db, 5000)
  let filed = 0
  for (const row of rows) {
    if (!row.accountId || !row.date) continue
    const d = new Date(row.date)
    if (d < start || d > end) continue
    try {
      const r = await ensureExpensePosted(db, row, createdBy)
      if (r.posted) filed++
    } catch {
      // skip a row that genuinely errors; it stays on the unposted list
    }
  }
  return filed
}
