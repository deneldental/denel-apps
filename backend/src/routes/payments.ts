import { Money } from '@denel/utils'
import { and, asc, count, desc, eq, inArray, isNull, or } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { type DB, getDb } from '../db'
import {
  appointments,
  invoiceLines,
  invoices,
  patientBalances,
  patients,
  paymentAllocations,
  paymentPlans,
  payments,
  walletTransactions,
} from '../db/schema'
import { createAuditLog, recordDiffAudit } from '../lib/audit'
import { getBranding } from '../lib/branding'
import {
  type PaymentMethod,
  resolveChannelAccountId,
  unknownPaymentMethods,
} from '../lib/channel-accounts'
import { errMessage } from '../lib/error-message'
import { getWalletBalance } from '../lib/ledger-service'
import { recalculatePlanBalances } from '../lib/ledger-utils'
import { logError } from '../lib/logger'
import { ACTIONS, MODULES } from '../lib/modules'
import { canSeeArchivedPatients, redactArchivedPatient } from '../lib/patient-visibility'
import { sendPaymentConfirmationSms } from '../lib/payment-confirmation-sms'
import { sendPaymentReceiptSms } from '../lib/payment-receipt-sms'
import {
  applyCreditToInvoice,
  type CreatePaymentInput,
  createDraftPayment,
  getPatientsWithCredit,
  type LegacyPaymentResult,
  type LegacyPaymentSource,
  postPayment,
  postRefund,
  recordLegacyPayment,
  reversePayment,
} from '../lib/payment-service'
import {
  type ParsedPaymentSource,
  PaymentInputError,
  parsePaymentSources,
} from '../lib/payment-sources'
import { checkPermission, getCurrentUser } from '../lib/rbac'
import { buildTreatmentFallbackAllocation } from '../lib/receipt-allocations'
import { claimCreditHeldBack, heldBackOf, refundableOf } from '../lib/refundable-credit'
import type { HonoEnv } from '../lib/types'
import {
  invoiceAndPay,
  VisitAlreadyInvoicedError,
  type VisitInvoiceLine,
  visitInvoiceLinesSchema,
} from '../lib/visit-invoice'

const paymentsApp = new Hono<HonoEnv>()

const MODULE = MODULES.PAYMENTS

// ── L17: zod request schemas ────────────────────────────────────────────────
const moneyLike = z.union([z.string(), z.number()])

const allocationSchema = z.object({
  targetType: z.enum(['invoice', 'bill']),
  targetId: z.string().uuid(),
  amount: moneyLike,
  notes: z.string().nullish(),
})

const draftPaymentSchema = z.object({
  patientId: z.string().uuid(),
  amount: moneyLike,
  method: z.string().min(1),
  paymentDate: z.string().nullish(),
  externalReference: z.string().nullish(),
  description: z.string().nullish(),
  appointmentId: z.string().uuid().nullish(),
  paymentPlanId: z.string().uuid().nullish(),
  allocations: z.array(allocationSchema).optional(),
  paymentGroupId: z.string().uuid().nullish(),
})

const reverseSchema = z.object({ reason: z.string().trim().min(1) })

const applyCreditSchema = z.object({
  invoiceId: z.string().uuid(),
  amount: moneyLike,
})

const refundSchema = z.object({
  patientId: z.string().uuid(),
  amount: moneyLike,
  method: z.string().min(1),
  paymentDate: z.string().nullish(),
  externalReference: z.string().nullish(),
  description: z.string().nullish(),
})

// PATCH /:id allow-list — editable metadata only. Monetary + GL-controlled
// columns (amount, status, balance, allocatedAmount, unallocatedAmount,
// journalEntryId, posting timestamps) and identity (patientId, paymentPlanId,
// patient/party links) are owned by the posting service and the recompute
// pipeline; mutating them here would silently desync cash/AR from the GL. They
// are intentionally excluded so a raw body can't mass-assign them.
//
// `method` and `paymentDate` are editable only while the payment is a draft (final review R1 F6): they
// decide whether it is money received (`method <> 'wallet'`) and on which day (`lib/received-payments.ts`),
// while the journal entry of a posted payment stays as it was posted.
const patchPaymentSchema = z
  .object({
    method: z.string().min(1).optional(),
    description: z.string().nullish(),
    externalReference: z.string().nullish(),
    transactionId: z.string().nullish(),
    paymentDate: z.string().nullish(),
    sendNotification: z.boolean().optional(),
  })
  .strict()

/** What a request that moves the method or day of a payment past `draft` is answered (409). */
const POSTED_KEEPS_METHOD_AND_DATE = {
  error:
    'A payment that has been posted keeps its method and date. Reverse it and record it again.',
  code: 'PAYMENT_ALREADY_POSTED',
} as const

/**
 * A payment's day as YYYY-MM-DD, whatever the caller wrote it as: a bare day, or a full time on it (the
 * `payment_date` column keeps the day part, as Postgres does when it is handed a timestamp). Null stays
 * null. Text that is no date comes back as it is, so it never equals a stored day.
 */
function paymentDayOf(value: string | null | undefined): string | null {
  if (value == null) return null
  const text = value.trim()
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10)
  const parsed = new Date(text)
  return Number.isNaN(parsed.getTime()) ? text : parsed.toISOString().slice(0, 10)
}

/** Pull a clean message off an unknown thrown value (L17: `catch` is `unknown`). */
paymentsApp.get('/', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  try {
    const db = getDb(process.env.DATABASE_URL!)
    const page = Math.max(1, Number.parseInt(c.req.query('page') ?? '1', 10) || 1)
    const limit = Math.min(
      200,
      Math.max(1, Number.parseInt(c.req.query('limit') ?? '100', 10) || 100)
    )
    const offset = (page - 1) * limit

    const [rows, countRows] = await Promise.all([
      db
        .select({
          payment: payments,
          patient: patients,
          paymentPlan: paymentPlans,
        })
        .from(payments)
        .leftJoin(patients, eq(payments.patientId, patients.id))
        .leftJoin(paymentPlans, eq(payments.paymentPlanId, paymentPlans.id))
        .orderBy(desc(payments.createdAt))
        .limit(limit)
        .offset(offset),
      db.select({ total: count() }).from(payments),
    ])

    const total = countRows[0]?.total ?? 0
    // Every payment stays on the list (the till and the ledger must reconcile) with its patient's name; an
    // ARCHIVED patient is cut down to its name and code for anyone but an Administrator, not sent whole
    // (Task 8.20-B2b, review M-2).
    const data = rows.map((row) => ({
      ...row.payment,
      patient: redactArchivedPatient(row.patient, user),
      paymentPlan: row.paymentPlan,
    }))

    return c.json({ success: true, data, total, limit, page })
  } catch (error: unknown) {
    logError(error, { context: 'Error fetching payments' })
    return c.json({ error: 'Failed to fetch payments' }, 500)
  }
})

paymentsApp.get('/patient/:patientId', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  try {
    const patientId = c.req.param('patientId')
    const db = getDb(process.env.DATABASE_URL!)
    const data = await db
      .select()
      .from(payments)
      .where(eq(payments.patientId, patientId))
      .orderBy(desc(payments.createdAt))
    return c.json({ success: true, data })
  } catch (error: unknown) {
    logError(error, { context: 'Error fetching patient payments' })
    return c.json({ error: 'Failed to fetch patient payments' }, 500)
  }
})

// GET /patients-with-credit — every patient whose wallet holds credit,
// in one query (remediation H19; replaces the /refunds page's per-patient
// loop). MUST stay registered before the `/:id` route below — otherwise Hono
// matches "patients-with-credit" as a payment id and the UUID lookup 500s.
paymentsApp.get('/patients-with-credit', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  try {
    const db = getDb(process.env.DATABASE_URL!)
    // The list is where a refund is chosen: an archived patient's wallet is the Administrator's (Task 8.20-B2b).
    const data = await getPatientsWithCredit(db, {
      hideArchivedPatients: !canSeeArchivedPatients(user),
    })
    return c.json({ success: true, data })
  } catch (error: unknown) {
    logError(error, { context: 'Error fetching patients with credit' })
    return c.json({ error: 'Failed to fetch patients with credit' }, 500)
  }
})

paymentsApp.get('/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  try {
    const id = c.req.param('id')
    const db = getDb(process.env.DATABASE_URL!)
    const [data] = await db.select().from(payments).where(eq(payments.id, id)).limit(1)
    if (!data) return c.json({ error: 'Not found' }, 404)
    return c.json({ success: true, data })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed to fetch payment' }, 500)
  }
})

// GET /:id/receipt — receipt-ready payload for the view/print dialog.
// Shape matches `ReceiptViewDialogProps` in portals/src/features/payments/components/receipt-view-dialog.tsx.
//
// `?source=payment` (default) — look up the payments table.
// `?source=wallet`            — look up wallet_transactions (for wallet credits/debits).
paymentsApp.get('/:id/receipt', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  try {
    const id = c.req.param('id')
    const source = c.req.query('source') === 'wallet' ? 'wallet' : 'payment'
    const db = getDb(process.env.DATABASE_URL!)

    // Clinic identity always comes from Integrations → Branding (the single
    // source of truth after the Settings cleanup). `getBranding()` already
    // layers env-var defaults under the persisted config.
    const branding = await getBranding()
    const clinicName = branding.name
    const clinicPhone = branding.phones?.[0] ?? null
    const clinicAddress = branding.address ?? null
    const clinicWebsite = branding.website ?? null

    if (source === 'wallet') {
      const [wt] = await db
        .select()
        .from(walletTransactions)
        .where(eq(walletTransactions.id, id))
        .limit(1)
      if (!wt) return c.json({ error: 'Not found' }, 404)

      const [patient] = await db
        .select()
        .from(patients)
        .where(eq(patients.id, wt.patientId))
        .limit(1)

      return c.json({
        success: true,
        data: {
          patientName: patient?.name ?? 'Unknown Patient',
          appointmentDate: undefined,
          amountPaid: Math.abs(wt.amount),
          totalAmount: undefined,
          balance: wt.balanceAfter,
          paymentType: wt.type === 'credit' ? 'wallet_credit' : 'wallet_debit',
          paymentFor: wt.description,
          notes: null,
          clinicName,
          clinicPhone,
          clinicAddress,
          clinicWebsite,
          // ISO-8601, never locale text: a browser cannot read a day-first "12/11/2026" back.
          generatedAt: new Date(wt.createdAt).toISOString(),
        },
      })
    }

    const [payment] = await db.select().from(payments).where(eq(payments.id, id)).limit(1)
    if (!payment) return c.json({ error: 'Not found' }, 404)

    // Sibling payments in the same split (if any). The receipt represents the
    // whole group, not just the clicked row, so wallet+cash split shows as
    // "Payment Method 1: wallet 500 | Payment Method 2: cash 200".
    // A group is one patient's payment; an older row of another patient in it is not this receipt's.
    const siblingPayments = payment.paymentGroupId
      ? await db
          .select()
          .from(payments)
          .where(
            and(
              eq(payments.paymentGroupId, payment.paymentGroupId),
              payment.patientId
                ? eq(payments.patientId, payment.patientId)
                : isNull(payments.patientId)
            )
          )
          // A split is recorded in one transaction, so its rows share a creation time: the payment
          // number (taken in order) is what keeps Method 1 before Method 2.
          .orderBy(asc(payments.createdAt), asc(payments.paymentNumber))
      : [payment]

    // Patient (for cardholder name).
    const [patient] = payment.patientId
      ? await db.select().from(patients).where(eq(patients.id, payment.patientId)).limit(1)
      : [null]

    // Optional appointment linkage — used for the "Date" line on the receipt.
    const [appointment] = payment.appointmentId
      ? await db
          .select()
          .from(appointments)
          .where(eq(appointments.id, payment.appointmentId))
          .limit(1)
      : [null]

    // Per-invoice allocations across every sibling payment in the group so
    // a split-payment receipt shows the combined "Applied to" picture.
    const siblingIds = siblingPayments.map((p) => p.id)
    const allocRows = await db
      .select()
      .from(paymentAllocations)
      .where(inArray(paymentAllocations.paymentId, siblingIds))
    const invIds = [
      ...new Set(allocRows.filter((a) => a.targetType === 'invoice').map((a) => a.targetId)),
    ]
    const allocInvoices = invIds.length
      ? await db.select().from(invoices).where(inArray(invoices.id, invIds))
      : []
    const invById = new Map(allocInvoices.map((i) => [i.id, i]))
    // Pull every line item for the allocated invoices in one batch so the
    // receipt can show the real treatment names (linked via services).
    const allocLines = invIds.length
      ? await db
          .select()
          .from(invoiceLines)
          .where(inArray(invoiceLines.invoiceId, invIds))
          .orderBy(asc(invoiceLines.invoiceId), asc(invoiceLines.lineNumber))
      : []
    const linesByInvoice = allocLines.reduce((map, line) => {
      const arr = map.get(line.invoiceId) ?? []
      arr.push(line)
      map.set(line.invoiceId, arr)
      return map
    }, new Map<string, typeof allocLines>())

    // Aggregate allocations across siblings — one row per invoice, even when
    // multiple sibling payments contributed to the same invoice.
    type AggAlloc = {
      invoiceNumber: string
      invoiceTotal: number | null
      invoiceSubtotal: number | null
      invoiceTaxTotal: number | null
      amountApplied: number
      remainingBalance: number | null
      status: string | null
      treatments: string[]
      items: { name: string; cost: number }[]
    }
    const aggByInvoice = new Map<string, AggAlloc>()
    for (const a of allocRows) {
      if (a.targetType !== 'invoice') continue
      const inv = invById.get(a.targetId)
      const lines = linesByInvoice.get(a.targetId) ?? []
      const treatmentNames = lines.map((l) => l.description?.trim()).filter((s): s is string => !!s)
      const items = lines.map((l) => ({
        name: l.description?.trim() || 'Unknown Item',
        cost: Number(l.lineTotal),
      }))
      const existing = aggByInvoice.get(a.targetId)
      if (existing) {
        existing.amountApplied += Number(a.amount)
      } else {
        aggByInvoice.set(a.targetId, {
          invoiceNumber: inv?.invoiceNumber ?? a.targetId.slice(0, 8),
          invoiceTotal: inv ? Number(inv.total ?? inv.amount) : null,
          invoiceSubtotal: inv ? Number(inv.subtotal ?? 0) : null,
          invoiceTaxTotal: inv ? Number(inv.taxTotal ?? 0) : null,
          amountApplied: Number(a.amount),
          remainingBalance: inv
            ? Number(inv.balance ?? Number(inv.amount) - Number(inv.paidAmount))
            : null,
          status: inv?.status ?? null,
          treatments: treatmentNames,
          items: items,
        })
      }
    }
    const allocations = [...aggByInvoice.values()]
    // A reversed payment is no longer money the patient has paid, nor credit they hold: the
    // receipt counts the payments still in force and reports the rest as reversed.
    const inForce = siblingPayments.filter((p) => p.status !== 'reversed')
    const reversedAmount = siblingPayments
      .filter((p) => p.status === 'reversed')
      .reduce((s, p) => s + Number(p.amount), 0)
    const unallocatedAmount = inForce.reduce((s, p) => s + Number(p.unallocatedAmount ?? 0), 0)

    // "Service" label = aggregated treatment names across all allocated
    // invoices. Falls back to legacy `payment.treatments` JSONB, then free-
    // text description for older / non-allocated payments.
    // A split stores what it was for once, on its first payment: take it from whichever payment of
    // the group carries it.
    const itemised = siblingPayments.find(
      (p) => Array.isArray(p.treatments) && p.treatments.length > 0
    )
    const legacyTreatments = Array.isArray(itemised?.treatments) ? itemised.treatments : []
    const allTreatmentNames = allocations.flatMap((a) => a.treatments)
    const paymentFor =
      allTreatmentNames.length > 0
        ? [...new Set(allTreatmentNames)].join(', ')
        : legacyTreatments.length > 0
          ? legacyTreatments.map((t) => t.name).join(', ')
          : (payment.description?.split(' - ')[0] ?? payment.description ?? 'Service Payment')

    // ISO-8601, like `generatedAt`: the screens write it with the project's one date helper.
    const appointmentDate = appointment?.date ? new Date(appointment.date).toISOString() : undefined

    const totalPaid = inForce.reduce((s, p) => s + Number(p.amount), 0)
    const methods = siblingPayments.map((p) => ({
      method: p.method,
      amount: Number(p.amount),
      reference: p.externalReference ?? null,
      paymentNumber: p.paymentNumber ?? null,
      status: p.status,
    }))
    const receiptStatus =
      reversedAmount === 0 ? payment.status : inForce.length === 0 ? 'reversed' : 'partly_reversed'
    // Reference shown on the slip = the invoice number(s) this payment
    // settled, plus the underlying payment numbers for audit. The frontend
    // can pick which to display.
    const invoiceNumbers = allocations.map((a) => a.invoiceNumber)
    const paymentNumbers = siblingPayments
      .map((p) => p.paymentNumber)
      .filter((n): n is string => !!n)

    // Resolve total amount and actual remaining balance:
    // 1. If payment is linked to a payment plan, resolve plan total and actual plan balance.
    // 2. Otherwise, if allocated to invoices, resolve aggregate invoice total and remaining balance.
    let totalAmount: number | undefined
    let balance: number | undefined

    if (payment.paymentPlanId) {
      const [plan] = await db
        .select()
        .from(paymentPlans)
        .where(eq(paymentPlans.id, payment.paymentPlanId))
        .limit(1)

      if (plan) {
        totalAmount = Number(plan.totalAmount)
        if (plan.invoiceId) {
          const [masterInv] = await db
            .select()
            .from(invoices)
            .where(eq(invoices.id, plan.invoiceId))
            .limit(1)
          if (masterInv) {
            balance = Number(masterInv.balance)
          }
        }
        if (balance === undefined) {
          const planPayments = await db
            .select()
            .from(payments)
            .where(
              and(
                eq(payments.paymentPlanId, plan.id),
                or(eq(payments.status, 'posted'), eq(payments.status, 'completed'))
              )
            )
          const totalPlanPaid = planPayments.reduce((sum, p) => sum + Number(p.amount), 0)
          balance = Math.max(0, Number(plan.totalAmount) - totalPlanPaid)
        }
      }
    } else if (allocations.length > 0) {
      const hasTotals = allocations.some((a) => a.invoiceTotal != null)
      if (hasTotals) {
        totalAmount = allocations.reduce((sum, a) => sum + (a.invoiceTotal ?? 0), 0)
      }
      const hasBalances = allocations.some((a) => a.remainingBalance != null)
      if (hasBalances) {
        balance = allocations.reduce((sum, a) => sum + (a.remainingBalance ?? 0), 0)
      }
    }

    // A payment that paid no invoice has no invoice lines to itemise: a one-time payment from before
    // Task 8.1, or a deposit / lines-less body (a payment for services is now an invoice, paid, and
    // takes the branch above). Its items live on the payment itself; list them without inventing an
    // invoice. `invoiceNumbers`, `totalAmount` and `balance` above come from the real allocations only.
    const receiptAllocations =
      allocations.length > 0
        ? allocations
        : (() => {
            const fallback = buildTreatmentFallbackAllocation(legacyTreatments, totalPaid)
            return fallback ? [fallback] : allocations
          })()

    return c.json({
      success: true,
      data: {
        patientName: patient?.name ?? 'Unknown Patient',
        appointmentDate,
        amountPaid: totalPaid,
        status: receiptStatus,
        ...(reversedAmount > 0 ? { reversedAmount } : {}),
        totalAmount,
        balance,
        // Legacy single-method field kept for back-compat; new UI reads `methods`.
        paymentType: payment.method,
        methods,
        paymentFor,
        notes: payment.description ?? null,
        paymentNumber: payment.paymentNumber ?? null,
        paymentNumbers,
        invoiceNumbers,
        allocations: receiptAllocations,
        unallocatedAmount,
        clinicName,
        clinicPhone,
        clinicAddress,
        clinicWebsite,
        // The payment's own moment (ISO-8601): the same on every reprint, in any server locale.
        generatedAt: new Date(payment.createdAt).toISOString(),
      },
    })
  } catch (error: unknown) {
    logError(error, { context: 'Error fetching payment receipt' })
    return c.json({ error: 'Failed to fetch payment receipt' }, 500)
  }
})

/**
 * A payment may name the visit it is for — a walk-in, which is already checked in
 * (F33), or a plan payment at check-in. Naming only links it; nothing is checked in.
 * The visit must exist and be this patient's: an unknown id reached the foreign key (a
 * raw 500, or the SQL in the error text on the draft route), and another patient's
 * visit was linked without complaint (F33, F41). Returns the problem, or null.
 */
async function visitProblem(
  db: ReturnType<typeof getDb>,
  appointmentId: unknown,
  patientId: unknown
): Promise<string | null> {
  if (appointmentId == null || appointmentId === '') return null
  if (!z.string().uuid().safeParse(appointmentId).success) return 'Invalid appointmentId'
  const [visit] = await db
    .select({ patientId: appointments.patientId })
    .from(appointments)
    .where(eq(appointments.id, appointmentId as string))
    .limit(1)
  if (!visit) return 'That visit does not exist'
  if (visit.patientId !== patientId) return 'That visit belongs to another patient'
  return null
}

paymentsApp.post('/', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.CREATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  try {
    const data = await c.req.json()
    const db = getDb(process.env.DATABASE_URL!)

    // C4: the legacy direct-insert path wrote a `posted` payment with NO
    // journal entry — it was invisible to the GL, so cash and AR drifted
    // permanently. `recordLegacyPayment` routes the same request shape through
    // the Phase-3 service so every payment writes a balanced JE. The request
    // and response shapes stay backward-compatible for the existing portal
    // dialogs; R6 migrates those dialogs to the explicit /draft + /:id/post flow.
    // With no invoice and no plan to pay, the amount is unapplied patient credit (a deposit).
    //
    // G03: the body is either the one-method shape (`amount` + `method`) or `sources`, a list of
    // `{ method, amount }` that splits one payment across several methods (e.g. part cash, part
    // card). The list replaces the pair, so sending both is a mistake, not a choice for us to make.
    if (!data.patientId) return c.json({ error: 'patientId is required' }, 400)
    let sources: ParsedPaymentSource[] | undefined
    if (data.sources !== undefined && data.sources !== null) {
      if (data.amount !== undefined || data.method !== undefined) {
        return c.json(
          { error: 'send the methods as sources, or one amount and method, not both' },
          400
        )
      }
      const parsed = parsePaymentSources(data.sources)
      if ('error' in parsed) return c.json({ error: parsed.error }, 400)
      sources = parsed.sources
    } else {
      if (data.amount === undefined || Number(data.amount) <= 0)
        return c.json({ error: 'amount must be a positive number' }, 400)
      if (!data.method) return c.json({ error: 'method is required' }, 400)
    }

    // Task 8.1 (P2-15): a payment that names the SERVICES it is for (`lines`) is an invoice, paid: the
    // server prices the lines, issues the invoice and pays it, so the fee is income and nothing lands on
    // 2200 Patient Deposits. A body with no `lines` (a deposit, an old browser tab) is recorded as it
    // always was. The services and an invoice or plan to pay are two different requests.
    let lines: VisitInvoiceLine[] | undefined
    if (data.lines !== undefined && data.lines !== null) {
      if (data.invoiceId || data.paymentPlanId) {
        return c.json(
          {
            error:
              'send the services this payment is for (lines), or an invoice or plan to pay (invoiceId, paymentPlanId), not both',
          },
          400
        )
      }
      const parsedLines = visitInvoiceLinesSchema.safeParse(data.lines)
      if (!parsedLines.success) {
        return c.json(
          { error: parsedLines.error.issues[0]?.message ?? 'the services are not valid' },
          400
        )
      }
      lines = parsedLines.data
    }

    // F33: a named visit must exist and be this patient's (see visitProblem).
    const visitError = await visitProblem(db, data.appointmentId, data.patientId)
    if (visitError) return c.json({ error: visitError }, 400)

    let postedPayments: LegacyPaymentResult['payments']
    let targetInvoiceId: string | null
    let paidInvoice: typeof invoices.$inferSelect | null = null
    if (lines) {
      // The one-method shape pays the services as one method of a list of one.
      let methods = sources
      if (!methods) {
        const one = parsePaymentSources([
          {
            method: data.method,
            amount: typeof data.amount === 'string' ? Number(data.amount) : data.amount,
            externalReference: data.transactionId || data.externalReference || null,
          },
        ])
        if ('error' in one) return c.json({ error: one.error }, 400)
        methods = one.sources
      }
      // ONE transaction round the invoice and its payment: `createEstimateDraft`, `issueInvoice` and
      // `recordLegacyPayment` each open their own (a savepoint inside this one), so with no transaction
      // here a payment that fails would leave an issued invoice behind — revenue, receivable and
      // commission with nothing paid.
      const done = await db.transaction((tx) =>
        invoiceAndPay(
          tx as unknown as DB,
          {
            patientId: data.patientId,
            appointmentId: data.appointmentId ?? null,
            // The visit is named on the payment (and checked, and locked), not given the invoice: that
            // slot belongs to the doctor's estimate.
            linkToVisit: false,
            lines: lines as VisitInvoiceLine[],
            // Methods are admin-defined lookup slugs, so they are cast at this boundary.
            sources: methods as LegacyPaymentSource[],
            coverage: 'exact',
            description: data.description ?? null,
            paymentDate: data.paymentDate ? new Date(data.paymentDate) : undefined,
            transactionId: data.transactionId ?? null,
            externalReference: data.externalReference ?? null,
            sendNotification: data.sendNotification,
          },
          user.id
        )
      )
      postedPayments = done.payments
      targetInvoiceId = done.invoice.id
      paidInvoice = done.invoice
    } else {
      const recorded = await recordLegacyPayment(
        db,
        {
          patientId: data.patientId,
          // Methods are admin-defined lookup slugs, so they are cast at this boundary; a split's
          // methods are checked against the lookup by the service.
          ...(sources
            ? { sources: sources as LegacyPaymentSource[] }
            : { amount: data.amount, method: data.method }),
          paymentDate: data.paymentDate ? new Date(data.paymentDate) : undefined,
          description: data.description ?? null,
          appointmentId: data.appointmentId ?? null,
          paymentPlanId: data.paymentPlanId ?? null,
          invoiceId: data.invoiceId ?? null,
          transactionId: data.transactionId ?? null,
          externalReference: data.externalReference ?? null,
          treatments: data.treatments,
          sendNotification: data.sendNotification,
        },
        user.id
      )
      postedPayments = recorded.payments
      targetInvoiceId = recorded.targetInvoiceId
    }

    // `data` is the first payment, as the one-method shape's answer always was; a split also
    // answers with every payment and the group they share (null for a single payment).
    const newItem = postedPayments[0].payment
    const paymentGroupId = newItem.paymentGroupId ?? null
    // What was recorded, not what the client said: this number drives the text and the audit entry.
    const totalAmount = postedPayments
      .reduce((sum, p) => sum.add(Money.from(p.payment.amount)), Money.zero())
      .toDbValue()

    // SMS balance: for a plan / invoice payment, the outstanding figure is the
    // target invoice's balance after this posting.
    let balance: number | null = null
    if (targetInvoiceId) {
      const inv = await db.query.invoices.findFirst({ where: eq(invoices.id, targetInvoiceId) })
      balance = inv ? Number(inv.balance) : null
      newItem.balance = balance
    }

    c.set('skipAudit', true)
    const [patient] = await db
      .select()
      .from(patients)
      .where(eq(patients.id, data.patientId))
      .limit(1)

    await createAuditLog(db, {
      userId: user.id,
      action: 'create',
      module: 'payments',
      entityId: newItem.id,
      entityName: patient ? `Payment for ${patient.name}` : 'Payment',
      changes: {
        ...data,
        total: totalAmount,
        paymentGroupId,
        paymentIds: postedPayments.map((p) => p.payment.id),
        // The invoice raised for the services, when the body named any.
        ...(paidInvoice
          ? { invoiceId: paidInvoice.id, invoiceNumber: paidInvoice.invoiceNumber }
          : {}),
      },
    })

    // The payment is committed by now. A receipt text that fails must NOT turn
    // that into an error: the cashier would charge again. The helper never
    // throws; its failure rides along as `smsError` (F31). A split is texted once, for its total.
    let smsError: string | undefined
    if (data.sendNotification && data.patientId && patient) {
      const sms = await sendPaymentReceiptSms(db, {
        patient,
        amount: totalAmount,
        balance,
        description: data.description,
        paymentPlanId: data.paymentPlanId,
        userId: user.id,
      })
      smsError = sms.error
    }

    return c.json({
      success: true,
      data: newItem,
      payments: postedPayments.map((p) => p.payment),
      paymentGroupId,
      // The paid invoice, when the payment named its services: so the screen and the receipt can say which.
      ...(paidInvoice
        ? {
            invoice: {
              id: paidInvoice.id,
              invoiceNumber: paidInvoice.invoiceNumber,
              status: paidInvoice.status,
              total: paidInvoice.total,
              balance: paidInvoice.balance,
            },
          }
        : {}),
      ...(smsError ? { smsError } : {}),
    })
  } catch (error: unknown) {
    // A refusal the sender can fix (a bad list of methods, an unknown method) is shown as written.
    if (error instanceof PaymentInputError) return c.json({ error: error.message }, 400)
    // The visit already has an invoice: another one is not raised, and the number says which.
    if (error instanceof VisitAlreadyInvoicedError) {
      return c.json(
        {
          error: error.message,
          code: 'VISIT_ALREADY_INVOICED',
          invoiceNumber: error.invoiceNumber,
        },
        409
      )
    }
    logError(error, { context: 'Error creating payment' })
    return c.json({ error: 'Failed to create payment' }, 500)
  }
})

paymentsApp.patch('/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.UPDATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  try {
    const id = c.req.param('id')
    const parsed = patchPaymentSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: 'Invalid request', issues: parsed.error.issues }, 400)
    }
    const data = parsed.data
    const db = getDb(process.env.DATABASE_URL!)

    // The payment is read first: past `draft` (posted, reversed) it keeps its method and its day. Only a
    // CHANGE is refused — a value sent back as it is, a note, a reference, a transaction id and the text
    // message flag are not — and the day is compared as YYYY-MM-DD, whatever the caller wrote it as.
    const [existing] = await db.select().from(payments).where(eq(payments.id, id)).limit(1)
    if (!existing) return c.json({ error: 'Payment not found' }, 404)
    const movesMethodOrDay =
      (data.method !== undefined && data.method !== existing.method) ||
      (data.paymentDate !== undefined &&
        paymentDayOf(data.paymentDate) !== paymentDayOf(existing.paymentDate))
    if (movesMethodOrDay && existing.status !== 'draft') {
      return c.json(POSTED_KEEPS_METHOD_AND_DATE, 409)
    }

    // A DRAFT whose method changes keeps its edit, but the books and the wallet logic must follow the
    // same method (follow-up M-9). `createDraftPayment` stamped `channelAccountId` from the method the
    // draft was made with, and refused a method nobody set up (D23); the post debits
    // `payment.channelAccountId` while its wallet logic reads `payment.method`. So a changed method is
    // judged by the same rule and takes the GL account of its own. Only a draft gets here with a changed
    // method (any other status was answered 409 above), and nothing is written when it is refused.
    let channelAccountId: string | undefined
    if (data.method !== undefined && data.method !== existing.method) {
      const [unknownMethod] = await unknownPaymentMethods(db, [data.method])
      if (unknownMethod !== undefined) {
        return c.json({ error: `unknown payment method "${unknownMethod}"` }, 400)
      }
      channelAccountId = await resolveChannelAccountId(db, data.method as PaymentMethod)
    }

    // Build the update object from the allow-list only — never spread raw input.
    const updateData: Partial<typeof payments.$inferInsert> = {}
    if (data.method !== undefined) updateData.method = data.method
    if (channelAccountId !== undefined) updateData.channelAccountId = channelAccountId
    if (data.description !== undefined) updateData.description = data.description ?? null
    if (data.externalReference !== undefined)
      updateData.externalReference = data.externalReference ?? null
    if (data.transactionId !== undefined) updateData.transactionId = data.transactionId ?? null
    if (data.paymentDate !== undefined) updateData.paymentDate = data.paymentDate ?? null
    if (data.sendNotification !== undefined) updateData.sendNotification = data.sendNotification

    // A write that moves the method or day asks for a draft again: the payment may have been posted
    // since the read above.
    const [updated] = await db
      .update(payments)
      .set(updateData)
      .where(
        movesMethodOrDay
          ? and(eq(payments.id, id), eq(payments.status, 'draft'))
          : eq(payments.id, id)
      )
      .returning()
    if (!updated) {
      // Nothing matched: the payment is gone, or (when the method or day was being moved) it was posted
      // after it was read.
      if (movesMethodOrDay) {
        const [still] = await db
          .select({ id: payments.id })
          .from(payments)
          .where(eq(payments.id, id))
          .limit(1)
        if (still) return c.json(POSTED_KEEPS_METHOD_AND_DATE, 409)
      }
      return c.json({ error: 'Payment not found' }, 404)
    }

    if (updated.paymentPlanId) {
      await recalculatePlanBalances(db, updated.paymentPlanId)
    }

    c.set('skipAudit', true)
    const [patient] = updated.patientId
      ? await db.select().from(patients).where(eq(patients.id, updated.patientId)).limit(1)
      : [null]

    await createAuditLog(db, {
      userId: user.id,
      action: 'update',
      module: 'payments',
      entityId: id,
      entityName: patient ? `Payment for ${patient.name}` : 'Payment',
      changes: data,
    })

    return c.json({ success: true, data: updated })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed to update payment' }, 500)
  }
})

paymentsApp.delete('/:id', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.DELETE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  try {
    const id = c.req.param('id')
    const db = getDb(process.env.DATABASE_URL!)

    const [payment] = await db.select().from(payments).where(eq(payments.id, id)).limit(1)
    if (!payment) return c.json({ error: 'Not found' }, 404)

    await db.delete(payments).where(eq(payments.id, id))

    if (payment.paymentPlanId) {
      await recalculatePlanBalances(db, payment.paymentPlanId)
    }

    c.set('skipAudit', true)
    const [patient] = payment.patientId
      ? await db.select().from(patients).where(eq(patients.id, payment.patientId)).limit(1)
      : [null]

    await createAuditLog(db, {
      userId: user.id,
      action: 'delete',
      module: 'payments',
      entityId: id,
      entityName: patient ? `Payment for ${patient.name}` : 'Payment',
    })

    return c.json({ success: true })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed to delete payment' }, 500)
  }
})

// ── Phase 3: draft → post lifecycle with allocations ────────────────────────

// POST /api/payments/draft — create a draft payment (optionally pre-allocated)
paymentsApp.post('/draft', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.CREATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const parsed = draftPaymentSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', issues: parsed.error.issues }, 400)
  }
  const body = parsed.data

  try {
    const db = getDb(process.env.DATABASE_URL!)
    const input: CreatePaymentInput = {
      patientId: body.patientId,
      amount: body.amount,
      method: body.method as CreatePaymentInput['method'],
      paymentDate: body.paymentDate ? new Date(body.paymentDate) : undefined,
      externalReference: body.externalReference ?? null,
      description: body.description ?? null,
      appointmentId: body.appointmentId ?? null,
      paymentPlanId: body.paymentPlanId ?? null,
      allocations: body.allocations,
      paymentGroupId: body.paymentGroupId ?? null,
    }
    // F41: the same rule as POST / — a named visit must exist and be this patient's.
    const visitError = await visitProblem(db, body.appointmentId, body.patientId)
    if (visitError) return c.json({ error: visitError }, 400)
    const result = await createDraftPayment(db, input, user.id)
    return c.json({ success: true, data: result.payment })
  } catch (err) {
    logError(err, { context: 'createDraftPayment', patientId: body.patientId })
    return c.json({ error: errMessage(err, 'Failed to create draft payment') }, 400)
  }
})

// POST /api/payments/:id/post — transition draft → posted (writes JE)
// Body (optional): { sendSms?: boolean } — text the patient a payment confirmation (G08). Send it
// with the LAST payment of a group: the text names the posted total of the whole group.
paymentsApp.post('/:id/post', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.UPDATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const { id } = c.req.param()
  // The body is optional and may be any JSON (or none): read it after the posting, so it must not throw.
  const body = (await c.req.json().catch(() => null)) as { sendSms?: unknown } | null
  const db = getDb(process.env.DATABASE_URL!)
  try {
    const result = await postPayment(db, id, user.id)
    await recordDiffAudit(db, {
      userId: user.id,
      action: 'update',
      module: 'payments',
      entityId: id,
      entityName: `Payment ${result.payment.paymentNumber ?? id}`,
      before: { status: 'draft' },
      after: { status: result.payment.status, journalEntryId: result.journalEntry.id },
      reason: null,
    })
    // The posting is committed. The text cannot undo it: it never throws, its amount is what was
    // posted, it goes out at most once per event, and a failure rides along as `smsError` (F31).
    let smsError: string | undefined
    if (body?.sendSms === true) {
      smsError = (await sendPaymentConfirmationSms(db, { paymentId: id, userId: user.id })).error
    }
    return c.json({ success: true, data: result, ...(smsError ? { smsError } : {}) })
  } catch (err) {
    logError(err, { context: 'postPayment', paymentId: id })
    return c.json({ error: errMessage(err, 'Failed to post payment') }, 400)
  }
})

// POST /api/payments/:id/reverse — reverse a posted payment
//
// Guarded on `payments:update`, not `payments:delete`: a reversal is a
// non-destructive status change that posts its own reversing journal entry and
// leaves a full audit trail, and front-desk staff need it to undo a mis-keyed
// payment. Every reversal also lands on that day's daily report (see the
// 'reversals' digest provider in lib/digest.ts). The genuinely destructive
// paths — deleting a payment, voiding an invoice — still require
// `payments:delete`.
paymentsApp.post('/:id/reverse', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.UPDATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const { id } = c.req.param()
  const db = getDb(process.env.DATABASE_URL!)
  const parsed = reverseSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'reason is required' }, 400)
  const reason = parsed.data.reason

  try {
    const result = await reversePayment(db, id, { userId: user.id, reason })
    await recordDiffAudit(db, {
      userId: user.id,
      action: 'update',
      module: 'payments',
      entityId: id,
      entityName: `Payment ${result.payment.paymentNumber ?? id}`,
      before: { status: 'posted' },
      after: { status: 'reversed' },
      reason,
    })
    return c.json({ success: true, data: result })
  } catch (err) {
    logError(err, { context: 'reversePayment', paymentId: id })
    return c.json({ error: errMessage(err, 'Failed to reverse payment') }, 400)
  }
})

// POST /api/payments/:id/apply-credit — apply unallocated credit to an invoice
paymentsApp.post('/:id/apply-credit', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.UPDATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const { id } = c.req.param()
  const parsed = applyCreditSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', issues: parsed.error.issues }, 400)
  }
  const body = parsed.data

  const db = getDb(process.env.DATABASE_URL!)
  try {
    const result = await applyCreditToInvoice(db, id, body.invoiceId, body.amount, user.id)
    return c.json({ success: true, data: result })
  } catch (err) {
    logError(err, { context: 'applyCreditToInvoice', paymentId: id, invoiceId: body.invoiceId })
    return c.json({ error: errMessage(err, 'Failed to apply credit') }, 400)
  }
})

// GET /api/payments/:id/allocations — list allocations for a payment
paymentsApp.get('/:id/allocations', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const { id } = c.req.param()
  const db = getDb(process.env.DATABASE_URL!)
  const rows = await db.query.paymentAllocations.findMany({
    where: eq(paymentAllocations.paymentId, id),
    orderBy: [asc(paymentAllocations.allocatedAt)],
  })
  return c.json({ success: true, data: rows })
})

// POST /api/payments/refund — outgoing patient refund, paid out of the patient's wallet credit. Credit an
// insurance claim put in the wallet before the insurer paid is not refundable: `postRefund` answers a
// 400 sentence for a refund that reaches into it (P2-81a).
paymentsApp.post('/refund', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.CREATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const parsed = refundSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', issues: parsed.error.issues }, 400)
  }
  const body = parsed.data

  const db = getDb(process.env.DATABASE_URL!)
  try {
    const result = await postRefund(
      db,
      {
        patientId: body.patientId,
        amount: body.amount,
        method: body.method as Parameters<typeof postRefund>[1]['method'],
        paymentDate: body.paymentDate ? new Date(body.paymentDate) : undefined,
        externalReference: body.externalReference ?? null,
        description: body.description ?? null,
      },
      user.id
    )
    return c.json({ success: true, data: result })
  } catch (err) {
    logError(err, { context: 'postRefund', patientId: body.patientId })
    return c.json({ error: errMessage(err, 'Failed to post refund') }, 400)
  }
})

// GET /api/payments/patient/:patientId/credit — what the patient has in credit and what they owe.
// `depositBalance` is the patient's WALLET (`patient_wallets`): the same figure the refund list, the
// ledger's Wallet card and `postRefund` use. It used to be `patient_balances.deposit_balance`, which
// only the legacy backfill (`recomputeFromLedger`) writes and the application never maintains, so a
// patient holding credit read GH₵0 here (P2-41). `arBalance` is still the patient_balances
// sub-ledger figure. `depositBalance` stays the whole wallet (Receive Payment and the invoice composer pay
// invoices with it, which credit from an insurance claim may do), and `refundableBalance` / `heldBack`
// say how much of it a refund may pay out: credit an insurance claim put there before the insurer paid is
// held back until the Administrator records the insurer's payment (`lib/refundable-credit.ts`, P2-81a).
paymentsApp.get('/patient/:patientId/credit', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const { patientId } = c.req.param()
  const db = getDb(process.env.DATABASE_URL!)
  const [bal] = await db
    .select({ arBalance: patientBalances.arBalance })
    .from(patientBalances)
    .where(eq(patientBalances.patientId, patientId))
    .limit(1)
  const wallet = await getWalletBalance(db, patientId)
  const claimCredit = await claimCreditHeldBack(db, patientId)
  return c.json({
    success: true,
    data: {
      depositBalance: wallet,
      refundableBalance: refundableOf(wallet, claimCredit),
      heldBack: heldBackOf(wallet, claimCredit),
      arBalance: bal?.arBalance ?? 0,
    },
  })
})

export { paymentsApp }
