// Patient statements (M2.2) — persisted PDF statements per patient.
//
// Endpoints:
//   GET  /patient/:patientId             → list statements for a patient
//   POST /patient/:patientId             → generate + upload + persist (sync)
//   GET  /:statementId/download          → 302 → DO Spaces CDN URL
//
// RBAC: MODULES.PAYMENTS — READ for list/download, CREATE for generate.

import { Money } from '@denel/utils'
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { Hono } from 'hono'
import { getDb } from '../db'
import {
  creditNotes,
  invoiceLines,
  invoices,
  patientStatements,
  patients,
  paymentAllocations,
  paymentPlans,
  payments,
  user,
  walletTransactions,
} from '../db/schema'
import { createAuditLog } from '../lib/audit'
import { getBranding } from '../lib/branding'
import { loadPaymentMethodLabels } from '../lib/channel-accounts'
import { getWalletBalance } from '../lib/ledger-service'
import { logError } from '../lib/logger'
import { ACTIONS, MODULES } from '../lib/modules'
import { renderHtmlToPdf } from '../lib/pdf-render'
import { checkPermission, getCurrentUser, isAdmin } from '../lib/rbac'
import { renderStatementHtml } from '../lib/statement-html'
import {
  buildStatementLines,
  type StatementEntry,
  type StatementTotals,
} from '../lib/statement-lines'
import {
  deleteFromCategory,
  getSignedDownloadUrlForCategory,
  uploadToCategory,
} from '../lib/storage-router'
import type { HonoEnv } from '../lib/types'

const patientStatementsApp = new Hono<HonoEnv>()

const MODULE = MODULES.PAYMENTS

// ── Helpers ──────────────────────────────────────────────────────────────────

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function buildStatementKey(patientId: string, now: Date): string {
  const ts =
    `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}-` +
    `${pad2(now.getHours())}-${pad2(now.getMinutes())}-${pad2(now.getSeconds())}`
  // Lives alongside the patient's photos/documents under `patients/<id>/...` so
  // every file generated for a patient sits in one folder in object storage.
  return `patients/${patientId}/statements/statement-${ts}.pdf`
}

async function loadClinicInfo(): Promise<{
  name: string
  phone: string | null
  address: string | null
}> {
  // Branding integration is the single source of truth — see Integrations
  // → Branding in the portal. The retired `clinic_info` KV is no longer read.
  const branding = await getBranding()
  return {
    name: branding.name,
    phone: branding.phones?.[0] ?? null,
    address: branding.address ?? null,
  }
}

// Build the statement of a window: its lines with a running balance from an opening balance, the totals
// that add up to the closing balance, PLUS the authoritative current amount due and the credit on account.
//
// The lines are `buildStatementLines`' (lib/statement-lines.ts, Task 8.6 / P2-21): a net-position
// statement, one line per money movement. This function loads what that needs, and only what it needs:
// every query names its columns, so what staff typed (an invoice's description and the doctor's note on
// an estimate, a payment's description, a credit note's reason, a wallet row's description) is never read.
//
// `amountDue` is the same figure the ledger / patient profile shows — the sum of
// the remaining balance on outstanding invoices — NOT a cash-basis running total.
// The closing balance of a window that ends now equals `amountDue - creditOnAccount` for a patient with
// no written-off invoice; for an earlier window it is where the account stood then.
export async function buildLedgerEntries(
  db: ReturnType<typeof getDb>,
  patientId: string,
  fromDate: Date,
  toDate: Date
): Promise<{
  entries: StatementEntry[]
  opening: number
  totals: StatementTotals
  amountDue: number
  creditOnAccount: number
}> {
  const [
    patientInvoices,
    patientPayments,
    patientWalletTxns,
    patientPlans,
    patientCreditNotes,
    methodLabels,
    creditOnAccount,
  ] = await Promise.all([
    db
      .select({
        id: invoices.id,
        invoiceNumber: invoices.invoiceNumber,
        type: invoices.type,
        status: invoices.status,
        archived: invoices.archived,
        amount: invoices.amount,
        balance: invoices.balance,
        issuedAt: invoices.issuedAt,
        createdAt: invoices.createdAt,
        planId: invoices.planId,
        // The deprecated list of treatments an old invoice kept INSTEAD of invoice lines: the only
        // names such an invoice has to be described by.
        treatments: invoices.treatments,
      })
      .from(invoices)
      .where(eq(invoices.patientId, patientId)),
    db
      .select({
        id: payments.id,
        paymentNumber: payments.paymentNumber,
        method: payments.method,
        status: payments.status,
        direction: payments.direction,
        partyType: payments.partyType,
        amount: payments.amount,
        unallocatedAmount: payments.unallocatedAmount,
        createdAt: payments.createdAt,
        postedAt: payments.postedAt,
        reversedAt: payments.reversedAt,
      })
      .from(payments)
      .where(eq(payments.patientId, patientId)),
    db
      .select({
        id: walletTransactions.id,
        type: walletTransactions.type,
        amount: walletTransactions.amount,
        sourceType: walletTransactions.sourceType,
        createdAt: walletTransactions.createdAt,
      })
      .from(walletTransactions)
      .where(eq(walletTransactions.patientId, patientId)),
    db
      .select({
        id: paymentPlans.id,
        numberOfInstallments: paymentPlans.numberOfInstallments,
        amountPerInstallment: paymentPlans.amountPerInstallment,
      })
      .from(paymentPlans)
      .where(eq(paymentPlans.patientId, patientId)),
    db
      .select({
        id: creditNotes.id,
        creditNoteNumber: creditNotes.creditNoteNumber,
        invoiceId: creditNotes.invoiceId,
        status: creditNotes.status,
        amount: creditNotes.amount,
        postedAt: creditNotes.postedAt,
        createdAt: creditNotes.createdAt,
      })
      .from(creditNotes)
      .where(and(eq(creditNotes.patientId, patientId), eq(creditNotes.status, 'posted'))),
    loadPaymentMethodLabels(db),
    getWalletBalance(db, patientId),
  ])

  const invoiceIds = patientInvoices.map((inv) => inv.id)
  const paymentIds = patientPayments.map((p) => p.id)
  const [lineRows, allocationRows] = await Promise.all([
    invoiceIds.length > 0
      ? db
          .select({ invoiceId: invoiceLines.invoiceId, description: invoiceLines.description })
          .from(invoiceLines)
          .where(inArray(invoiceLines.invoiceId, invoiceIds))
          .orderBy(asc(invoiceLines.lineNumber))
      : [],
    paymentIds.length > 0
      ? db
          .select({
            paymentId: paymentAllocations.paymentId,
            invoiceNumber: invoices.invoiceNumber,
            amount: paymentAllocations.amount,
          })
          .from(paymentAllocations)
          .innerJoin(invoices, eq(invoices.id, paymentAllocations.targetId))
          .where(
            and(
              inArray(paymentAllocations.paymentId, paymentIds),
              eq(paymentAllocations.targetType, 'invoice')
            )
          )
          .orderBy(asc(paymentAllocations.allocatedAt))
      : [],
  ])

  // What each invoice was for is the names of its lines; an old invoice that has none falls back to the
  // names its deprecated treatments list kept.
  const invoiceLineNames = new Map<string, string[]>()
  for (const row of lineRows) {
    const names = invoiceLineNames.get(row.invoiceId) ?? []
    names.push(row.description)
    invoiceLineNames.set(row.invoiceId, names)
  }
  for (const inv of patientInvoices) {
    if (invoiceLineNames.has(inv.id) || !Array.isArray(inv.treatments)) continue
    const legacy = inv.treatments
      .map((t) => (t && typeof t.name === 'string' ? t.name : ''))
      .filter(Boolean)
    if (legacy.length > 0) invoiceLineNames.set(inv.id, legacy)
  }

  // Money columns are integer pesewas; `Number` only guards a driver that hands one back as text.
  const num = (v: unknown): number => {
    const n = Number(v)
    return Number.isFinite(n) ? n : 0
  }

  const { opening, entries, totals } = buildStatementLines(
    {
      invoices: patientInvoices.map((inv) => ({
        id: inv.id,
        invoiceNumber: inv.invoiceNumber,
        type: inv.type,
        status: inv.status,
        archived: inv.archived,
        amount: num(inv.amount),
        issuedAt: inv.issuedAt,
        createdAt: inv.createdAt,
        planId: inv.planId,
      })),
      invoiceLineNames,
      plans: new Map(
        patientPlans.map((plan) => [
          plan.id,
          {
            numberOfInstallments: plan.numberOfInstallments,
            amountPerInstallment:
              plan.amountPerInstallment != null ? num(plan.amountPerInstallment) : null,
          },
        ])
      ),
      payments: patientPayments.map((p) => ({
        id: p.id,
        paymentNumber: p.paymentNumber,
        method: p.method,
        status: p.status,
        direction: p.direction,
        partyType: p.partyType,
        amount: num(p.amount),
        unallocatedAmount: num(p.unallocatedAmount),
        createdAt: p.createdAt,
        postedAt: p.postedAt,
        reversedAt: p.reversedAt,
      })),
      allocations: allocationRows.map((a) => ({
        paymentId: a.paymentId,
        invoiceNumber: a.invoiceNumber,
        amount: num(a.amount),
      })),
      creditNotes: patientCreditNotes.map((cn) => ({
        id: cn.id,
        creditNoteNumber: cn.creditNoteNumber,
        invoiceId: cn.invoiceId,
        status: cn.status,
        amount: num(cn.amount),
        postedAt: cn.postedAt,
        createdAt: cn.createdAt,
      })),
      walletTransactions: patientWalletTxns.map((wt) => ({
        id: wt.id,
        type: wt.type,
        amount: num(wt.amount),
        sourceType: wt.sourceType,
        createdAt: wt.createdAt,
      })),
      methodLabels,
    },
    // Inclusive window — anything on fromDate 00:00 up to toDate 23:59:59.999.
    { from: fromDate, to: toDate }
  )

  // Authoritative amount due — Σ remaining balance of outstanding invoices,
  // clamped ≥ 0 per invoice (mirrors GET /:patientId/ledger). Independent of the
  // statement window: it's the balance owed *now*.
  const OUTSTANDING_STATUSES = ['issued', 'partially_paid', 'pending', 'partial', 'overdue']
  const amountDue = Money.sum(
    patientInvoices
      .filter((inv) => !inv.archived && OUTSTANDING_STATUSES.includes(inv.status))
      .map((inv) => Math.max(0, num(inv.balance)))
  ).toDbValue()

  return { entries, opening, totals, amountDue, creditOnAccount }
}

// ── GET /patient/:patientId — list statements ────────────────────────────────

patientStatementsApp.get('/patient/:patientId', async (c) => {
  const currentUser = await getCurrentUser(c)
  if (!currentUser) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, currentUser.id, MODULE as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const patientId = c.req.param('patientId')
  try {
    const db = getDb(process.env.DATABASE_URL!)

    const patient = await db.query.patients.findFirst({ where: eq(patients.id, patientId) })
    if (!patient) return c.json({ error: 'Patient not found' }, 404)

    const rows = await db
      .select({
        id: patientStatements.id,
        patientId: patientStatements.patientId,
        fromDate: patientStatements.fromDate,
        toDate: patientStatements.toDate,
        fileKey: patientStatements.fileKey,
        generatedBy: patientStatements.generatedBy,
        generatedAt: patientStatements.generatedAt,
        sizeBytes: patientStatements.sizeBytes,
        createdAt: patientStatements.createdAt,
        generatedByName: user.name,
      })
      .from(patientStatements)
      .leftJoin(user, eq(patientStatements.generatedBy, user.id))
      .where(eq(patientStatements.patientId, patientId))
      .orderBy(desc(patientStatements.generatedAt))

    return c.json({ success: true, data: rows })
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error))
    logError(err, { userId: currentUser.id, patientId, action: 'list_patient_statements' })
    return c.json({ error: 'Failed to fetch patient statements' }, 500)
  }
})

// ── POST /patient/:patientId — generate statement ────────────────────────────

patientStatementsApp.post('/patient/:patientId', async (c) => {
  const currentUser = await getCurrentUser(c)
  if (!currentUser) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, currentUser.id, MODULE as string, ACTIONS.CREATE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const patientId = c.req.param('patientId')

  let body: { fromDate?: string; toDate?: string }
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400)
  }

  if (!body.fromDate || !body.toDate) {
    return c.json({ error: 'fromDate and toDate are required (ISO 8601)' }, 400)
  }

  const fromDate = new Date(body.fromDate)
  const toDate = new Date(body.toDate)
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
    return c.json({ error: 'Invalid date format — expected ISO 8601' }, 400)
  }

  if (fromDate.getTime() > toDate.getTime()) {
    return c.json({ error: 'fromDate must be on or before toDate' }, 400)
  }

  // Expand toDate to end-of-day so same-day ranges include the whole day.
  const toDateInclusive = new Date(toDate)
  toDateInclusive.setHours(23, 59, 59, 999)

  try {
    const db = getDb(process.env.DATABASE_URL!)

    const patient = await db.query.patients.findFirst({ where: eq(patients.id, patientId) })
    if (!patient) return c.json({ error: 'Patient not found' }, 404)

    const clinic = await loadClinicInfo()
    const { entries, opening, totals, amountDue, creditOnAccount } = await buildLedgerEntries(
      db,
      patientId,
      fromDate,
      toDateInclusive
    )

    const generatedAt = new Date()
    // Server-rendered via headless Chromium (HTML → PDF) — see statement-html.ts.
    const statementHtml = renderStatementHtml({
      clinicName: clinic.name,
      clinicPhone: clinic.phone,
      clinicAddress: clinic.address,
      patientName: patient.name,
      patientIdDisplay: patient.patientId ?? null,
      fromDate,
      toDate: toDateInclusive,
      entries,
      opening,
      totals,
      amountDue,
      creditOnAccount,
      generatedAt,
      generatedByName: currentUser.name ?? currentUser.email ?? 'Unknown',
    })
    const pdfBuffer = await renderHtmlToPdf(statementHtml)

    const key = buildStatementKey(patientId, generatedAt)
    let uploadResult: { url: string }
    try {
      uploadResult = await uploadToCategory(
        'patient_records',
        key,
        Buffer.from(pdfBuffer),
        'application/pdf'
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Storage provider not configured'
      return c.json({ error: msg }, 500)
    }

    const [inserted] = await db
      .insert(patientStatements)
      .values({
        patientId,
        fromDate,
        toDate: toDateInclusive,
        fileKey: key,
        generatedBy: currentUser.id,
        generatedAt,
        sizeBytes: pdfBuffer.byteLength,
      })
      .returning()

    // Audit log — explicit call (not via diff helper) per spec.
    await createAuditLog(db, {
      userId: currentUser.id,
      action: 'create',
      module: MODULES.PAYMENTS,
      entityId: inserted.id,
      entityName: `Statement for ${patient.name}`,
      changes: {
        fromDate: fromDate.toISOString(),
        toDate: toDateInclusive.toISOString(),
        fileKey: key,
        sizeBytes: pdfBuffer.byteLength,
      },
    })

    return c.json({
      success: true,
      data: {
        ...inserted,
        downloadUrl: uploadResult.url,
      },
    })
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error))
    logError(err, { userId: currentUser.id, patientId, action: 'generate_patient_statement' })
    return c.json({ error: 'Failed to generate statement' }, 500)
  }
})

// ── GET /:statementId/download — redirect to the CDN URL ────────────────────

patientStatementsApp.get('/:statementId/download', async (c) => {
  const currentUser = await getCurrentUser(c)
  if (!currentUser) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, currentUser.id, MODULE as string, ACTIONS.READ as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const statementId = c.req.param('statementId')

  try {
    const db = getDb(process.env.DATABASE_URL!)
    const [row] = await db
      .select()
      .from(patientStatements)
      .where(eq(patientStatements.id, statementId))
      .limit(1)

    if (!row) return c.json({ error: 'Statement not found' }, 404)

    // Patient statements are private PHI — never a permanent public URL. Mint a
    // short-lived presigned GET (5-min TTL) so the browser can open + print the
    // PDF inline, then the link dies.
    let url: string
    try {
      url = await getSignedDownloadUrlForCategory('patient_records', row.fileKey, {
        expiresIn: 300,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Storage provider not configured'
      return c.json({ error: msg }, 500)
    }
    // `?format=json` returns the presigned URL as JSON so the SPA can fetch it
    // through the authenticated api-client (which sends X-App-Id) and then
    // window.open() it. A plain <a href> navigation to this endpoint can't carry
    // X-App-Id (or a Referer, when the link is rel="noreferrer"), so it would
    // 401. Default remains a 302 redirect for any direct/bookmarked use.
    if (c.req.query('format') === 'json') {
      return c.json({ success: true, data: { url } })
    }
    return c.redirect(url, 302)
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error))
    logError(err, { userId: currentUser.id, statementId, action: 'download_patient_statement' })
    return c.json({ error: 'Failed to load statement' }, 500)
  }
})

// ── DELETE /:statementId — admin-only: remove a statement + its stored PDF ────

patientStatementsApp.delete('/:statementId', async (c) => {
  const currentUser = await getCurrentUser(c)
  if (!currentUser) return c.json({ error: 'Not authenticated' }, 401)

  // Statements are financial PHI records — restrict deletion to admins.
  if (!(await isAdmin(c, currentUser.id))) {
    return c.json({ error: 'Admin only' }, 403)
  }

  const statementId = c.req.param('statementId')

  try {
    const db = getDb(process.env.DATABASE_URL!)
    const [row] = await db
      .select()
      .from(patientStatements)
      .where(eq(patientStatements.id, statementId))
      .limit(1)

    if (!row) return c.json({ error: 'Statement not found' }, 404)

    // Best-effort delete of the stored object; proceed with the DB delete even if
    // storage cleanup fails (a dangling object is preferable to a dangling record
    // the admin can no longer act on).
    try {
      await deleteFromCategory('patient_records', row.fileKey)
    } catch (err) {
      logError(err, { userId: currentUser.id, statementId, action: 'delete_statement_object' })
    }

    await db.delete(patientStatements).where(eq(patientStatements.id, statementId))

    await createAuditLog(db, {
      userId: currentUser.id,
      action: 'delete',
      module: MODULES.PAYMENTS,
      entityId: statementId,
      entityName: 'Patient statement',
      changes: {
        patientId: row.patientId,
        fromDate: row.fromDate?.toISOString?.() ?? String(row.fromDate),
        toDate: row.toDate?.toISOString?.() ?? String(row.toDate),
        fileKey: row.fileKey,
      },
    })

    return c.json({ success: true })
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error))
    logError(err, { userId: currentUser.id, statementId, action: 'delete_patient_statement' })
    return c.json({ error: 'Failed to delete statement' }, 500)
  }
})

export { patientStatementsApp }
