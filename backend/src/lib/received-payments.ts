/**
 * received-payments.ts — the ONE definition of "money received" (Task 8.5, P2-35).
 *
 * Seven screens used to count it seven ways (every row of the day, any status, any direction, wallet
 * rows included), so the daily report, the digest, the dashboards and the period reports disagreed
 * about the same day. Money received is a payment that is
 *
 *   - INCOMING (a refund or a supplier payment is money going out),
 *   - POSTED (a draft is not yet money, a reversed payment is money given back),
 *   - NOT paid from the patient's own credit (`method = 'wallet'`: a transfer from credit that was
 *     counted when it was received), and
 *   - counted on its PAYMENT DAY: the day the cashier dated it (a back-dated `payment_date`), else the
 *     day it was created. That is the day the general ledger books it on.
 *
 * A patient refund paid out of the till (a deposit refund) is not subtracted from "money received": it
 * is subtracted from what should be in the till (`refundedOn`).
 *
 * Readers build their WHERE from `receivedOn`; a place that has the row already (a statement line)
 * asks `isMoneyIn`.
 */
import { and, asc, count, eq, type SQL, sql } from 'drizzle-orm'
import type { DB } from '../db'
import { patients, payments } from '../db/schema'
import { loadPaymentMethodLabels, paymentMethodLabel } from './channel-accounts'

/** The method of a payment made out of the patient's own credit (not new money). */
export const WALLET_METHOD = 'wallet'

/**
 * A payment's calendar day: the explicit `payment_date` when set, else the row's creation day.
 * Matches how the finance module dates cash (`glDayReconciliation`).
 */
export const paymentDay = sql`COALESCE(${payments.paymentDate}, (${payments.createdAt})::date)`

/** `paymentDay` between two ISO days (YYYY-MM-DD), both included. */
function onDays(from: string, to: string): SQL {
  return sql`${paymentDay} BETWEEN ${from}::date AND ${to}::date`
}

/** The payments that count as money received on the days `from`..`to` (ISO days, both included). */
export function receivedOn(from: string, to: string): SQL {
  return and(
    eq(payments.direction, 'incoming'),
    eq(payments.status, 'posted'),
    sql`${payments.method} <> ${WALLET_METHOD}`,
    onDays(from, to)
  ) as SQL
}

/**
 * The refunds a clinic paid out to patients on the days `from`..`to`: posted outgoing payments to a
 * patient (a deposit refund, Task 8.2). Cash that left the till, so it lowers what should be in it.
 * A supplier or specialist payment is not a refund.
 */
export function refundedOn(from: string, to: string): SQL {
  return and(
    eq(payments.direction, 'outgoing'),
    eq(payments.status, 'posted'),
    eq(payments.partyType, 'patient'),
    onDays(from, to)
  ) as SQL
}

/**
 * The same rule for a payment already in hand, without its status and day (the caller chooses those:
 * a statement shows a reversed payment as received and then as reversed). True for an incoming payment
 * that is not paid from the patient's credit.
 */
export function isMoneyIn(p: { direction: string; method: string }): boolean {
  return p.direction === 'incoming' && p.method !== WALLET_METHOD
}

/**
 * The ISO day (YYYY-MM-DD) of a `Date` in the server's own calendar: the day the day-sheet and the
 * digest key a date by (`glDayReconciliation` in routes/reports.ts uses it too), and the inverse of
 * the `setHours(0, 0, 0, 0)` the readers build their windows with. It is the payment day only while
 * the backend runs in UTC, as Accra does (no daylight saving).
 */
export function dayKey(d: Date): string {
  const pad = (n: number) => `${n}`.padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * `receivedOn` for a window of instants that stops BEFORE `toExclusive`, which is how the analytics
 * pages state theirs (`createdAt >= from AND createdAt < to`): the days from `from`'s day through the
 * day of the window's last instant. The window keeps the span it always had; what changes is the day
 * a payment is counted on (its payment day) and which payments count. Days are whole: a window that
 * starts or stops part-way through a day counts that day.
 */
export function receivedBetween(from: Date, toExclusive: Date): SQL {
  return receivedOn(dayKey(from), dayKey(new Date(toExclusive.getTime() - 1)))
}

/**
 * The moment a payment counts at, for a list that is filed by day: its creation moment, unless the
 * cashier dated it to another day, when it is that day at the time it was recorded.
 */
export function paymentMoment(p: { createdAt: Date; paymentDate: string | null }): Date {
  if (!p.paymentDate) return p.createdAt
  return new Date(`${p.paymentDate}T${p.createdAt.toISOString().slice(11)}`)
}

export interface DailyPayments {
  /** Money received on the day, in pesewas. */
  totalPayments: number
  paymentCount: number
  /** Refunds paid out to patients on the day, in pesewas. */
  refundsTotal: number
  refundCount: number
  /** The day's payments, oldest first. Empty (and `paymentsHidden`) for a caller who may not see them. */
  payments: Array<{
    id: string
    patientName: string | null
    methodLabel: string
    amount: number
    /** When the payment was recorded (ISO-8601). */
    at: string
  }>
  paymentsHidden: boolean
}

/**
 * The day's money, from the books: what the daily report, the report detail page and the digest show.
 * `withRows` is false for a caller who may total the day but not see who paid what; the totals are
 * still the day's. The total is the sum of the rows when they are loaded, so a screen never shows a
 * list that does not add up to its own total.
 */
export async function loadDailyPayments(
  db: DB,
  day: string,
  opts: { withRows: boolean }
): Promise<DailyPayments> {
  const [refunds] = await db
    .select({ n: count(), total: sql<string>`coalesce(sum(${payments.amount}), 0)` })
    .from(payments)
    .where(refundedOn(day, day))
  const refundCount = Number(refunds?.n ?? 0)
  const refundsTotal = Number(refunds?.total ?? 0)

  if (!opts.withRows) {
    const [received] = await db
      .select({ n: count(), total: sql<string>`coalesce(sum(${payments.amount}), 0)` })
      .from(payments)
      .where(receivedOn(day, day))
    return {
      totalPayments: Number(received?.total ?? 0),
      paymentCount: Number(received?.n ?? 0),
      refundsTotal,
      refundCount,
      payments: [],
      paymentsHidden: true,
    }
  }

  const [rows, labels] = await Promise.all([
    db
      .select({
        id: payments.id,
        amount: payments.amount,
        method: payments.method,
        createdAt: payments.createdAt,
        patientName: patients.name,
      })
      .from(payments)
      .leftJoin(patients, eq(patients.id, payments.patientId))
      .where(receivedOn(day, day))
      .orderBy(asc(payments.createdAt), asc(payments.paymentNumber)),
    loadPaymentMethodLabels(db),
  ])

  return {
    totalPayments: rows.reduce((sum, row) => sum + Number(row.amount), 0),
    paymentCount: rows.length,
    refundsTotal,
    refundCount,
    payments: rows.map((row) => ({
      id: row.id,
      patientName: row.patientName ?? null,
      methodLabel: paymentMethodLabel(labels, row.method),
      amount: Number(row.amount),
      at: row.createdAt.toISOString(),
    })),
    paymentsHidden: false,
  }
}
