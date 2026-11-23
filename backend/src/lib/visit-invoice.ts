/**
 * visit-invoice.ts — a payment for services is an invoice, paid (Task 8.1; P2-15, P2-27).
 *
 * A one-time payment used to post as patient credit (2200 Patient Deposits) with no invoice: the check-in
 * fee never became income, the receipt had no invoice behind it, and a visit that came without an estimate
 * had no way to be billed at all. `invoiceAndPay` does it the way an estimate is confirmed:
 *
 *   1. (with a visit) lock the visit's row, refuse a cancelled / no-show visit and a visit that already
 *      has an invoice;
 *   2. price the services on the server — `createEstimateDraft`, so variant, tooth class, quantity,
 *      surcharge, discount, tax and the first-unit / additional-unit tariff are worked out exactly as for
 *      an estimate (the browser's total is never trusted), and each line is given the visit's doctor
 *      unless it names another (`resolveLineCommission`); with no visit there is no such doctor, so a line
 *      that names none is credited to nobody;
 *   3. (`linkToVisit`) link the invoice to the visit and stamp the visit `invoiced`;
 *   4. issue it (`issueInvoice`: DR 1200 AR / CR revenue);
 *   5. (with `sources`) pay it (`recordLegacyPayment`: DR cash / CR 1200), the methods adding up to the
 *      invoice's total — exactly, or up to it for a part payment — and nothing left over as credit.
 *
 * Every step runs on the CALLER'S transaction, which is why the helper refuses to be handed the database
 * itself: `createEstimateDraft`, `issueInvoice` and `recordLegacyPayment` each open their own transaction
 * (a savepoint inside the caller's), so with no transaction around them a payment that fails would leave an
 * issued invoice behind — revenue, receivable and commission with nothing paid. The callers (check-in,
 * `POST /api/payments` with `lines`, `POST /api/worklist/:id/invoice`) each hold one transaction around
 * the helper and whatever else must commit with it.
 *
 * Also here: the shared shape of a line (`visitInvoiceLinesSchema`), and what the day's list reports about
 * a visit's money (`visitPaidTotals`).
 */
import { formatAmount, Money } from '@denel/utils'
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { DB } from '../db'
import { appointments, invoiceLines, invoices, payments } from '../db/schema'
import { NON_PAYABLE_APPOINTMENT_STATUSES } from './appointment-status'
import { resolveSpecialistIdForDoctor } from './doctor-identity'
import {
  createEstimateDraft,
  type EstimateLineInput,
  EstimateValidationError,
} from './estimate-service'
import { issueInvoice } from './invoice-service'
import {
  type LegacyPaymentResult,
  type LegacyPaymentSource,
  recordLegacyPayment,
} from './payment-service'
import { PaymentInputError, parsePaymentSources } from './payment-sources'

// ── The shape of a line ──────────────────────────────────────────────────────

/**
 * A surcharge or a discount on one line. The value is a whole number in both cases — pesewas for an
 * `amount`, a whole percent for a `percent` (the invoice-line columns are integers) — and never
 * negative: a negative surcharge would act as a discount with none of a discount's checks.
 */
const adjustmentSchema = z.object({
  type: z.enum(['percent', 'amount']),
  value: z
    .number()
    .int(
      'a surcharge or discount must be a whole number (pesewas for an amount, a whole percent for a percentage)'
    )
    .min(0, 'a surcharge or discount cannot be negative'),
  reason: z.string().nullish(),
})

/** One service the patient is billed for: what the portal's service editor sends for each line. */
export const visitInvoiceLineSchema = z.object({
  serviceId: z.string().uuid(),
  quantity: z.number().positive('the quantity of a service must be above zero').optional(),
  variantName: z.string().nullish(),
  toothClassId: z.string().uuid().nullish(),
  /**
   * The doctor credited for the line (`specialists.id`). Leave it out for the visit's doctor (a payment
   * with no visit has none: nobody is credited); `null` is no doctor (Task 8.3). The server decides the rate.
   */
  specialistId: z.string().uuid().nullish(),
  surcharge: adjustmentSchema.nullish(),
  discount: adjustmentSchema.nullish(),
})

/**
 * The most services one payment can name. The invoice-number lock is taken before the lines are priced and
 * kept to the end of the transaction, so an unbounded list would stall every other invoice meanwhile (the
 * methods of a split are capped too: `MAX_PAYMENT_SOURCES`).
 */
export const MAX_PAYMENT_LINES = 50

export const visitInvoiceLinesSchema = z
  .array(visitInvoiceLineSchema, 'send the services as a list (lines)')
  .min(1, 'a payment for services needs at least one service')
  .max(MAX_PAYMENT_LINES, `a payment can name at most ${MAX_PAYMENT_LINES} services`)

export type VisitInvoiceLine = z.infer<typeof visitInvoiceLineSchema>

// ── Errors ───────────────────────────────────────────────────────────────────

/** The visit already has an invoice (not a void one): take payment on that one instead of raising another. */
export class VisitAlreadyInvoicedError extends Error {
  constructor(
    readonly invoiceId: string,
    readonly invoiceNumber: string
  ) {
    super(
      `This visit already has invoice ${invoiceNumber}. Take payment on that invoice instead of raising another.`
    )
    this.name = 'VisitAlreadyInvoicedError'
  }
}

/**
 * `createEstimateDraft` speaks of an estimate; here the cashier is taking a payment. Only the two
 * sentences that name an estimate need other words — "service X is not active" and the like read the
 * same for both.
 */
function paymentWording(message: string): string {
  if (message === 'an estimate needs at least one line') {
    return 'a payment for services needs at least one service'
  }
  if (message === 'an estimate must have a positive amount') {
    return 'the services come to nothing: there is nothing to invoice or pay'
  }
  return message
}

// ── The visit ────────────────────────────────────────────────────────────────

/** Lock a visit's row until the caller's transaction ends. Null when there is no such visit. */
export async function lockVisit(
  tx: DB,
  appointmentId: string
): Promise<typeof appointments.$inferSelect | null> {
  const [row] = await tx
    .select()
    .from(appointments)
    .where(eq(appointments.id, appointmentId))
    .for('update')
  return row ?? null
}

/** The invoices linked to the visit that are not void (a draft estimate counts), newest first. */
export async function invoicesOfVisit(
  tx: DB,
  appointmentId: string
): Promise<Array<{ id: string; invoiceNumber: string; status: string }>> {
  return tx
    .select({ id: invoices.id, invoiceNumber: invoices.invoiceNumber, status: invoices.status })
    .from(invoices)
    .where(and(eq(invoices.appointmentId, appointmentId), ne(invoices.status, 'void')))
    .orderBy(desc(invoices.createdAt))
}

// ── invoiceAndPay ────────────────────────────────────────────────────────────

export interface InvoiceAndPayInput {
  patientId: string
  /** The visit the services are for. Locked and checked; the payment names it. */
  appointmentId?: string | null
  /** Also link the invoice to the visit and stamp the visit `invoiced` (Create invoice, not check-in). */
  linkToVisit?: boolean
  lines: EstimateLineInput[]
  /** The methods that pay it. None: the invoice is issued and left to be paid later. */
  sources?: LegacyPaymentSource[]
  /**
   * `exact`: the methods must add up to the invoice's total (a payment for services, taken in full).
   * `up_to_total`: a part payment is allowed; an overpayment is refused.
   */
  coverage: 'exact' | 'up_to_total'
  /** The payment's wording (receipt and text). The invoice itself carries no description. */
  description?: string | null
  paymentDate?: Date
  transactionId?: string | null
  /**
   * The payment's own reference (a slip or receipt number) as the caller sent it for the whole payment:
   * the fallback for a method that names none of its own, after `transactionId` (`recordLegacyPayment`
   * reads the method's own reference, then `transactionId`, then this).
   */
  externalReference?: string | null
  sendNotification?: boolean
}

export interface InvoiceAndPayResult {
  /** The invoice as it stands after the payment. */
  invoice: typeof invoices.$inferSelect
  /** One per method, in the order given; empty when nothing was paid. */
  payments: LegacyPaymentResult['payments']
  /** Shared by the payments of a split; null for one method or none. */
  paymentGroupId: string | null
}

/** Drizzle's transaction handle can be rolled back; the database itself cannot. */
function assertInTransaction(db: DB): void {
  if (typeof (db as unknown as { rollback?: unknown }).rollback !== 'function') {
    throw new Error(
      'invoiceAndPay must run inside a transaction: hand it the transaction handle, not the database'
    )
  }
}

export async function invoiceAndPay(
  db: DB,
  input: InvoiceAndPayInput,
  userId: string
): Promise<InvoiceAndPayResult> {
  assertInTransaction(db)

  // The routes check the body too; this is the one place the money is worked out, so it does not
  // depend on every caller having done so (a negative surcharge acts as a discount nobody approved).
  const parsedLines = visitInvoiceLinesSchema.safeParse(input.lines)
  if (!parsedLines.success) {
    throw new PaymentInputError(
      parsedLines.error.issues[0]?.message ?? 'the services are not valid'
    )
  }
  const parsedSources = input.sources?.length ? parsePaymentSources(input.sources) : null
  if (parsedSources && 'error' in parsedSources) throw new PaymentInputError(parsedSources.error)
  if (input.linkToVisit && !input.appointmentId) {
    throw new Error('linkToVisit needs the visit (appointmentId) to link the invoice to')
  }

  const now = new Date()

  // 1. The visit: locked first, so a second request for it waits here and then finds the first one's
  // invoice, instead of racing it.
  let visitId: string | null = null
  // The visit's doctor, as a specialist: the doctor every line that names none of its own is credited to.
  // No visit, no "visit's doctor": a payment for services with no visit credits nobody by default, NOT the
  // cashier's own specialist (an estimate's fallback for a doctor's own estimate), or an administrator who
  // is also a doctor would earn commission on every sale rung up with no visit. A line that names a doctor
  // still gets that doctor (`resolveLineCommission`).
  let visitSpecialistId: string | null = null
  if (input.appointmentId) {
    const visit = await lockVisit(db, input.appointmentId)
    if (!visit) throw new PaymentInputError('That visit does not exist')
    if (visit.patientId !== input.patientId) {
      throw new PaymentInputError('That visit belongs to another patient')
    }
    if (NON_PAYABLE_APPOINTMENT_STATUSES.has(visit.status)) {
      throw new PaymentInputError(
        `This visit is ${visit.status === 'no_show' ? 'marked as a no-show' : visit.status}, so it cannot be invoiced or paid`
      )
    }
    const [existing] = await invoicesOfVisit(db, visit.id)
    if (existing) throw new VisitAlreadyInvoicedError(existing.id, existing.invoiceNumber)
    visitId = visit.id
    visitSpecialistId = await resolveSpecialistIdForDoctor(db, visit.doctorId)
  }

  // 2. Price the services as an estimate does. The PATIENT is named, not the visit: naming the visit
  // would delete the visit's draft estimates and stamp it `estimate_ready`. No note: internal text
  // does not belong on the invoice's description.
  let draft: typeof invoices.$inferSelect
  try {
    const created = await createEstimateDraft(
      db,
      { patientId: input.patientId, lines: parsedLines.data, note: null, visitSpecialistId },
      userId
    )
    draft = created.invoice
  } catch (err) {
    if (err instanceof EstimateValidationError) {
      throw new PaymentInputError(paymentWording(err.message))
    }
    throw err
  }

  // 3. Create invoice: the invoice becomes the visit's, and the visit reads "invoiced".
  if (input.linkToVisit && visitId) {
    await db.update(invoices).set({ appointmentId: visitId }).where(eq(invoices.id, draft.id))
    await db
      .update(appointments)
      .set({ estimateStatus: 'invoiced', updatedAt: now })
      .where(eq(appointments.id, visitId))
  }

  // 4. Issue it: revenue and the receivable are booked. On the day of the payment when the payment is
  // dated (a back-dated one), else today, so the two ledger entries fall in the same period.
  const { invoice: issued } = await issueInvoice(db, draft.id, userId, {
    entryDate: input.paymentDate ?? now,
  })

  // 5. Pay it.
  let recorded: LegacyPaymentResult | null = null
  if (parsedSources) {
    const owed = Money.from(issued.total)
    const paying = parsedSources.sources.reduce(
      (sum, source) => sum.add(source.amount),
      Money.zero()
    )
    const wrongTotal = input.coverage === 'exact' ? !paying.eq(owed) : paying.gt(owed)
    if (wrongTotal) {
      throw new PaymentInputError(
        `The services come to GHS ${formatAmount(owed.toDbValue())} (tax included); the payment methods add up to GHS ${formatAmount(paying.toDbValue())}`
      )
    }

    // What the payment was for, from the invoice's own lines. Stored once, on the group's first payment:
    // the Payments page label and the revenue-by-treatment figures read it.
    const lines = await db
      .select({
        serviceId: invoiceLines.serviceId,
        description: invoiceLines.description,
        lineTotal: invoiceLines.lineTotal,
      })
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, issued.id))
      .orderBy(asc(invoiceLines.lineNumber))

    recorded = await recordLegacyPayment(
      db,
      {
        patientId: input.patientId,
        // The methods were checked above; a method nobody has set up is refused by the ledger.
        sources: parsedSources.sources as LegacyPaymentSource[],
        invoiceId: issued.id,
        appointmentId: visitId,
        description: input.description ?? null,
        treatments: lines.map((l) => ({
          treatmentId: l.serviceId ?? '',
          name: l.description,
          amount: l.lineTotal,
        })),
        paymentDate: input.paymentDate,
        transactionId: input.transactionId ?? null,
        externalReference: input.externalReference ?? null,
        sendNotification: input.sendNotification,
      },
      userId
    )
  }

  // 6. The invoice as it stands now (the payment moved its balance and status).
  const [invoice] = await db.select().from(invoices).where(eq(invoices.id, issued.id))
  return {
    invoice,
    payments: recorded?.payments ?? [],
    paymentGroupId: recorded?.payments[0]?.payment.paymentGroupId ?? null,
  }
}

// ── What the day's list says about a visit's money ───────────────────────────

/**
 * What was RECEIVED for each visit, in pesewas: the posted, incoming, non-wallet payments that name it.
 * A wallet payment only moves credit the patient already held, a reversed or draft payment is not
 * money in hand, and a refund goes out. One query for any number of visits.
 */
export async function visitPaidTotals(
  db: DB,
  appointmentIds: string[]
): Promise<Map<string, number>> {
  const totals = new Map<string, number>()
  if (appointmentIds.length === 0) return totals
  const rows = await db
    .select({
      appointmentId: payments.appointmentId,
      total: sql<string>`coalesce(sum(${payments.amount}), 0)`,
    })
    .from(payments)
    .where(
      and(
        inArray(payments.appointmentId, appointmentIds),
        eq(payments.status, 'posted'),
        eq(payments.direction, 'incoming'),
        ne(payments.method, 'wallet')
      )
    )
    .groupBy(payments.appointmentId)
  for (const row of rows) {
    if (row.appointmentId) totals.set(row.appointmentId, Number(row.total))
  }
  return totals
}

/** `visitPaidTotals` for one visit: 0 when nothing was received. */
export async function visitPaidTotalOf(db: DB, appointmentId: string): Promise<number> {
  return (await visitPaidTotals(db, [appointmentId])).get(appointmentId) ?? 0
}
