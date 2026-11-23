/**
 * statement-lines.ts — the lines of a patient's account statement (Task 8.6, P2-21).
 *
 * The old statement staged every payment row, every wallet row and every invoice of the patient,
 * gave each a sign by guesswork and added the "credits" up: it printed a reversed payment as
 * received, counted a payment and the wallet row that mirrors it twice, printed the slug of a
 * payment method for a payment nobody had described, and showed the doctor's note on an estimate as
 * what the invoice was for. The walk's patient was shown GHS 980.00 of credits against GHS 600.00 of
 * charges and "No balance due".
 *
 * This is a NET-POSITION statement: one line per money movement, positive = the patient owes. A line's
 * `effect` is signed pesewas, the running balance carries on from an opening balance, and the totals
 * add up to the closing balance. The closing balance of a window that ends now is
 *
 *     what is owed on the invoices  -  the credit on the account (the wallet)
 *
 * for a patient with no written-off invoice (a part-paid write-off keeps its payments on the statement
 * while its charge is left out, as before).
 *
 * What is a line, and what it does to the balance:
 *   - an invoice (not archived, draft, void or written off), at its issue: +amount;
 *   - money received (an incoming payment that is not paid from the patient's own credit, posted or
 *     later reversed), at the moment it was posted: -amount;
 *   - its reversal, at the reversal: +amount;
 *   - a refund paid out to the patient: +amount;
 *   - a posted credit note against an invoice the statement shows: -amount;
 *   - an adjustment of the account credit by the clinic: -amount when credit is added, +amount when removed;
 *   - credit applied to an invoice (a wallet-method payment): a note, effect 0 and in no total. The
 *     money counted when it was received; this only moves it from the credit to an invoice.
 * The wallet's own rows mirror the payments, refunds, credit notes and credit applied above, so only its
 * adjustments are lines.
 *
 * The words come from the invoice LINES, the payment-method lookup and fixed phrases. Nothing a person
 * typed on an invoice (its description, the doctor's note), a payment (its description: reception's notes
 * and the "[Ledger Adjustment by ...]" tags), a credit note (its reason notes) or a wallet row is a field
 * of the source at all, so none of it can reach the page.
 *
 * Pure: no database, no clock. The route loads the rows (`buildLedgerEntries` in
 * routes/patient-statements.ts) and `statement-html.ts` draws the result.
 */
import { formatAmount, Money } from '@denel/utils'
import { paymentMethodLabel } from './channel-accounts'
import { isMoneyIn } from './received-payments'

export type StatementEntryKind =
  | 'charge'
  | 'payment'
  | 'payment_reversed'
  | 'refund'
  | 'credit_note'
  | 'credit_applied'
  | 'credit_reversed'
  | 'adjustment'

export interface StatementEntry {
  /** ISO timestamp of the movement. */
  at: string
  kind: StatementEntryKind
  /** Patient-facing label of the kind of line, e.g. "Payment received". */
  type: string
  /** The document number it is about (INV-…, PMT-…, CN-…), when it has one. */
  reference: string | null
  description: string
  /** Signed pesewas: positive = the patient owes more, negative = owes less, 0 = a note. */
  effect: number
  /** The running balance after this line, from the opening balance. Positive = the patient owes. */
  balanceAfter: number
}

export interface StatementTotals {
  /** Invoices in the window (a positive amount). */
  charges: number
  /** Money received in the window, gross: a reversed payment is still counted here (a positive amount). */
  received: number
  /** Payments reversed in the window (a positive amount). */
  reversed: number
  /** Refunds paid out to the patient (a positive amount). */
  refunds: number
  /** Credit notes posted in the window (a positive amount). */
  creditNotes: number
  /** The clinic's adjustments of the account credit, signed like an `effect` (credit added is negative). */
  adjustments: number
  /** opening + charges - received + reversed + refunds - creditNotes + adjustments. */
  closing: number
}

export interface StatementInvoice {
  id: string
  invoiceNumber: string
  type: string
  status: string
  archived: boolean
  amount: number
  issuedAt: Date | null
  createdAt: Date
  planId: string | null
}

export interface StatementPayment {
  id: string
  paymentNumber: string | null
  method: string
  /** draft | posted | reversed. */
  status: string
  /** incoming | outgoing. */
  direction: string
  /** patient | supplier | specialist: only a patient's outgoing payment is a refund. */
  partyType: string
  amount: number
  /** The part no invoice took, which stayed as credit on the account. */
  unallocatedAmount: number
  createdAt: Date
  /**
   * When the payment became money (null on an old row). A payment is dated at this, not at `createdAt`:
   * the row is created when the transaction starts, so a payment taken together with its invoice (the
   * check-in fee, the estimate confirm) was "created" a moment BEFORE the invoice it pays was issued, and
   * would be printed above it.
   */
  postedAt: Date | null
  reversedAt: Date | null
}

/** One invoice a payment was applied to (the route joins the invoice number in). */
export interface StatementAllocation {
  paymentId: string
  invoiceNumber: string
  amount: number
}

export interface StatementCreditNote {
  id: string
  creditNoteNumber: string
  invoiceId: string
  status: string
  amount: number
  postedAt: Date | null
  createdAt: Date
}

export interface StatementWalletRow {
  id: string
  /** credit | debit. */
  type: string
  amount: number
  /**
   * payment | refund | credit_note | invoice_charge | adjustment | payment_reversal (the credit a reversed
   * wallet-method payment gives back). Only `adjustment` is a line of its own: every other value mirrors a
   * payment, a refund, a credit note, credit applied to an invoice or a reversal that is a line (or a
   * note) already.
   */
  sourceType: string
  createdAt: Date
}

export interface StatementPlan {
  numberOfInstallments: number | null
  amountPerInstallment: number | null
}

export interface StatementSource {
  invoices: StatementInvoice[]
  /** The names of each invoice's lines, in line order (the route may repeat a name). */
  invoiceLineNames: Map<string, string[]>
  plans: Map<string, StatementPlan>
  payments: StatementPayment[]
  allocations: StatementAllocation[]
  creditNotes: StatementCreditNote[]
  walletTransactions: StatementWalletRow[]
  /** Payment-method slug -> the name a person reads (`loadPaymentMethodLabels`). */
  methodLabels: Map<string, string>
}

/** Both ends are inside the window. */
export interface StatementWindow {
  from: Date
  to: Date
}

export interface StatementLines {
  /** The balance at the start of the window: the effect of everything before it. */
  opening: number
  entries: StatementEntry[]
  totals: StatementTotals
}

/** A line before it has a running balance. */
interface Staged {
  at: Date
  kind: StatementEntryKind
  type: string
  reference: string | null
  description: string
  effect: number
}

/**
 * Lines at the same moment come out charge first, then what settled it, then what undid it, so the
 * running balance does not depend on the order the rows were loaded in.
 */
const RANK: Record<StatementEntryKind, number> = {
  charge: 0,
  credit_note: 1,
  adjustment: 2,
  payment: 3,
  credit_applied: 4,
  payment_reversed: 5,
  credit_reversed: 5,
  refund: 6,
}

/** `GHS 1,234.50`: an amount (pesewas in) as it is written inside a line's text. */
const ghs = (pesewas: number): string => `GHS ${formatAmount(Math.abs(pesewas))}`

/** The names once each, in order, without blanks. */
function distinct(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of names) {
    const name = raw.trim()
    if (name && !seen.has(name)) {
      seen.add(name)
      out.push(name)
    }
  }
  return out
}

/** Invoices the statement shows as charges: the ones that are really owed. */
function shownInvoices(src: StatementSource): StatementInvoice[] {
  return src.invoices.filter(
    (inv) =>
      !inv.archived &&
      inv.status !== 'void' &&
      inv.status !== 'written_off' &&
      inv.status !== 'draft'
  )
}

/**
 * What an invoice was for, from its LINES. A payment plan is billed as one master invoice and said in
 * a sentence; an invoice with no lines is its number. Never the invoice's own description, which has
 * held reception's typed text and, until Task 8.6, the doctor's note on the estimate.
 */
function describeInvoice(inv: StatementInvoice, src: StatementSource): string {
  const plan = inv.planId ? src.plans.get(inv.planId) : undefined
  if (inv.type === 'plan_total' && plan?.numberOfInstallments && plan.amountPerInstallment) {
    return `Treatment plan total — ${plan.numberOfInstallments} installments of ${ghs(plan.amountPerInstallment)}`
  }
  const names = distinct(src.invoiceLineNames.get(inv.id) ?? [])
  if (names.length > 0) return names.join(', ')
  return inv.type === 'plan_total'
    ? `Treatment plan total (${inv.invoiceNumber})`
    : `Invoice ${inv.invoiceNumber}`
}

function chargeLines(src: StatementSource): Staged[] {
  return shownInvoices(src).map((inv) => ({
    at: inv.issuedAt ?? inv.createdAt,
    kind: 'charge' as const,
    type: 'Invoice',
    reference: inv.invoiceNumber,
    description: describeInvoice(inv, src),
    effect: Money.from(inv.amount).toDbValue(),
  }))
}

/** How a payment was paid and what it paid for: "Cash, for INV-3", "Cash, kept as credit on account". */
function receivedText(label: string, invoiceNumbers: string[], unallocated: number): string {
  if (invoiceNumbers.length === 0) {
    // A payment that names no invoice and kept nothing as credit is an old one: say only how it was paid.
    return unallocated > 0 ? `${label}, kept as credit on account` : label
  }
  const base = `${label}, for ${invoiceNumbers.join(', ')}`
  return unallocated > 0 ? `${base}, with ${ghs(unallocated)} kept as credit on account` : base
}

function paymentLines(src: StatementSource): Staged[] {
  const invoicesOf = new Map<string, string[]>()
  for (const allocation of src.allocations) {
    const list = invoicesOf.get(allocation.paymentId) ?? []
    list.push(allocation.invoiceNumber)
    invoicesOf.set(allocation.paymentId, list)
  }

  const out: Staged[] = []
  for (const payment of src.payments) {
    const amount = Money.from(payment.amount)
    const label = paymentMethodLabel(src.methodLabels, payment.method)
    const invoiceNumbers = distinct(invoicesOf.get(payment.id) ?? [])
    const reference = payment.paymentNumber
    const happenedAt = payment.postedAt ?? payment.createdAt

    if (payment.direction === 'incoming') {
      // A draft is not money yet; every other status has been given back or kept, and is shown.
      if (payment.status !== 'posted' && payment.status !== 'reversed') continue
      const reversedAt = payment.reversedAt ?? happenedAt

      if (!isMoneyIn(payment)) {
        // Paid from the patient's own credit: a move from the credit to an invoice. The money counted
        // when it was received, so these are notes, with no effect and in no total.
        const to =
          invoiceNumbers.length > 0 ? ` applied to ${invoiceNumbers.join(', ')}` : ' applied'
        out.push({
          at: happenedAt,
          kind: 'credit_applied',
          type: 'Credit applied',
          reference,
          description: `${ghs(payment.amount)} of your credit${to}`,
          effect: 0,
        })
        if (payment.status === 'reversed') {
          out.push({
            at: reversedAt,
            kind: 'credit_reversed',
            type: 'Payment reversed',
            reference,
            description: `${ghs(payment.amount)} of your credit${to} was reversed`,
            effect: 0,
          })
        }
        continue
      }

      out.push({
        at: happenedAt,
        kind: 'payment',
        type: 'Payment received',
        reference,
        description: receivedText(label, invoiceNumbers, payment.unallocatedAmount),
        effect: amount.neg().toDbValue(),
      })
      if (payment.status === 'reversed') {
        // No reason: the reason a payment was reversed is staff's, typed for the clinic.
        out.push({
          at: reversedAt,
          kind: 'payment_reversed',
          type: 'Payment reversed',
          reference,
          description: label,
          effect: amount.toDbValue(),
        })
      }
    } else if (
      payment.direction === 'outgoing' &&
      payment.partyType === 'patient' &&
      payment.status === 'posted'
    ) {
      // Money paid back to the patient out of their credit (a deposit refund). A supplier's payment
      // is not the patient's.
      out.push({
        at: happenedAt,
        kind: 'refund',
        type: 'Refund',
        reference,
        description: label,
        effect: amount.toDbValue(),
      })
    }
  }
  return out
}

function creditNoteLines(src: StatementSource): Staged[] {
  const shown = new Map(shownInvoices(src).map((inv) => [inv.id, inv]))
  const out: Staged[] = []
  for (const note of src.creditNotes) {
    if (note.status !== 'posted') continue
    // A credit note belongs with the charge it reduces: against an invoice the statement leaves out (a
    // write-off, a voided one) it would subtract from nothing. The line subtracts the credit note's own
    // `amount`; the invoice is credited that amount PLUS its proportional tax, so on a taxed invoice the
    // statement would be short by the tax (exact for the tax-exempt services the clinic sells; register
    // P2-62, with the other limits of "closing = amount due - credit").
    const invoice = shown.get(note.invoiceId)
    if (!invoice) continue
    out.push({
      at: note.postedAt ?? note.createdAt,
      kind: 'credit_note',
      type: 'Credit note',
      reference: note.creditNoteNumber,
      description: `Credit against ${invoice.invoiceNumber}`,
      effect: Money.from(note.amount).neg().toDbValue(),
    })
  }
  return out
}

function adjustmentLines(src: StatementSource): Staged[] {
  const out: Staged[] = []
  for (const row of src.walletTransactions) {
    // Every other wallet row mirrors a payment, a refund, a credit note or credit applied to an
    // invoice, which are lines (or notes) of their own. Counting them again was the old statement's bug.
    if (row.sourceType !== 'adjustment') continue
    if (row.type !== 'credit' && row.type !== 'debit') continue
    const added = row.type === 'credit'
    const amount = Money.from(row.amount)
    out.push({
      at: row.createdAt,
      kind: 'adjustment',
      type: 'Account credit',
      reference: null,
      // Not the text the clinic typed for it.
      description: added ? 'Credit added by the clinic' : 'Credit removed by the clinic',
      effect: (added ? amount.neg() : amount).toDbValue(),
    })
  }
  return out
}

function compareStaged(a: Staged, b: Staged): number {
  const byTime = a.at.getTime() - b.at.getTime()
  if (byTime !== 0) return byTime
  const byRank = RANK[a.kind] - RANK[b.kind]
  if (byRank !== 0) return byRank
  const left = a.reference ?? ''
  const right = b.reference ?? ''
  return left < right ? -1 : left > right ? 1 : 0
}

export function buildStatementLines(src: StatementSource, window: StatementWindow): StatementLines {
  const staged = [
    ...chargeLines(src),
    ...paymentLines(src),
    ...creditNoteLines(src),
    ...adjustmentLines(src),
  ].sort(compareStaged)

  const fromMs = window.from.getTime()
  const toMs = window.to.getTime()

  // Everything before the window folds into the opening balance; the window's own lines carry on from it;
  // what happened after the window is not on this statement.
  let running = Money.zero()
  let opening = Money.zero()
  const entries: StatementEntry[] = []
  for (const line of staged) {
    const at = line.at.getTime()
    if (at > toMs) break
    running = running.add(line.effect)
    if (at < fromMs) {
      opening = running
      continue
    }
    entries.push({
      at: line.at.toISOString(),
      kind: line.kind,
      type: line.type,
      reference: line.reference,
      description: line.description,
      effect: line.effect,
      balanceAfter: running.toDbValue(),
    })
  }

  const sumOf = (kind: StatementEntryKind): Money =>
    Money.sum(entries.filter((entry) => entry.kind === kind).map((entry) => entry.effect))

  return {
    opening: opening.toDbValue(),
    entries,
    totals: {
      charges: sumOf('charge').toDbValue(),
      received: sumOf('payment').neg().toDbValue(),
      reversed: sumOf('payment_reversed').toDbValue(),
      refunds: sumOf('refund').toDbValue(),
      creditNotes: sumOf('credit_note').neg().toDbValue(),
      adjustments: sumOf('adjustment').toDbValue(),
      closing: running.toDbValue(),
    },
  }
}
