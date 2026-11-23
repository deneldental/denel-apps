/**
 * Lab case billing helpers — what the patient (or the referring doctor) is charged for a lab case.
 *
 *   createInternalLabInvoice  — the patient's invoice: draft + line + issue, all in one transaction
 *   createExternalLabInvoice  — the same for a case billed to the referring doctor
 *
 * What the lab charges the CLINIC is a separate matter: it is booked when the case is ordered
 * (`lib/lab-cost-accrual.ts`, DR the lab_work expense account / CR 2150 Lab Fees Payable), whatever the
 * patient has paid. This file used to stamp `lab_cases.expenseReadyAt` once the patient's payments
 * covered the lab's cost (or after 14 days) so the daily report could make the receptionist pay the lab
 * before it would submit; nothing stamps it any more (the column stays, for the image that is serving
 * while a deploy migrates).
 */

import { eq } from 'drizzle-orm'
import type { DB } from '../db'
import * as schema from '../db/schema'
import { getAccountByCode } from './channel-accounts'
import { resolveSpecialistIdForDoctor } from './doctor-identity'
import { FINANCE_ACCOUNTS } from './finance-accounts'
import { issueInvoice } from './invoice-service'
import { generateInvoiceNumber } from './ledger-service'
import { isUuid } from './line-commission'

/**
 * Revenue account for lab work. We map all dental-lab revenue to
 * Prosthodontics (FINANCE_ACCOUNTS.LAB_REVENUE = 4170) since
 * crowns/bridges/dentures are the dominant use case. A dedicated
 * "Revenue — Lab Work" account can be added later via a CoA migration if
 * reporting calls for it.
 */

/**
 * Clinic-wide kv key for "lab work pays doctor commission" (Labs → Vendors; OFF at the clinic). When it
 * is true and the case's assigned doctor can be found, the invoice line carries the doctor
 * (`specialistId`) and the margin the rate applies to (`commissionBase`: the charge minus the lab's
 * cost), so the existing commission engine credits the doctor on payment. The rate stays NULL: the
 * engine reads the doctor's own default when the invoice is issued.
 */
const LAB_COMMISSION_KEY = 'lab_commission_enabled'

/**
 * Resolve the specialist to credit for the assigned doctor. Returns null when the toggle is off or the
 * doctor cannot be found.
 *
 * The case form sends a `doctors.id`. A case saved before it did may hold the specialist's own id, so
 * both are accepted (an id is one or the other, never both). It used to be compared with
 * `specialists.userId`, which a doctors.id never equals, so no commission accrued even with the toggle on.
 */
async function resolveLabCommission(
  db: DB,
  assignedDoctorId: string | null | undefined
): Promise<{ specialistId: string } | null> {
  // `assignedDoctorId` is free text in the case row: something that is no id is no doctor, and is not
  // asked of a uuid column (it would answer with a driver error and fail the whole case).
  if (!isUuid(assignedDoctorId)) return null

  const [setting] = await db
    .select({ value: schema.clinicSettings.value })
    .from(schema.clinicSettings)
    .where(eq(schema.clinicSettings.key, LAB_COMMISSION_KEY))
    .limit(1)
  // value is JSONB; the kv route stores `true`/`false` as raw JSON.
  if (!setting?.value || setting.value === false) return null

  const bySpecialist = await resolveSpecialistIdForDoctor(db, assignedDoctorId)
  if (bySpecialist) return { specialistId: bySpecialist }

  const [specialist] = await db
    .select({ id: schema.specialists.id })
    .from(schema.specialists)
    .where(eq(schema.specialists.id, assignedDoctorId))
    .limit(1)
  return specialist ? { specialistId: specialist.id } : null
}

/**
 * What the doctor's rate applies to on a lab line: the margin, the charge to the patient minus the
 * lab's cost, never below nothing. A case whose cost is not known pays on the whole charge.
 */
function labMargin(patientCharge: number, labCost: number | null | undefined): number {
  return Math.max(0, patientCharge - (labCost ?? 0))
}

/**
 * Create the patient-facing invoice for an internal lab case and link it
 * back on the case row. Wrapped in a transaction so a failure mid-way
 * doesn't leave the case half-billed.
 *
 * Returns the issued invoice. Throws on any error — callers must handle.
 */
export async function createInternalLabInvoice(
  db: DB,
  args: {
    labCaseId: string
    caseNumber: string
    patientId: string
    serviceName: string
    patientCharge: number
    /** What the lab charges the clinic (pesewas); the doctor, when one is paid, earns on charge minus cost. */
    labCost: number | null
    createdBy: string
    /** When the clinic-wide toggle is on, the doctor (doctors.id, or a specialists.id) credited with the case. */
    assignedDoctorId?: string | null
  }
): Promise<{ invoiceId: string; invoiceNumber: string }> {
  const commission = await resolveLabCommission(db, args.assignedDoctorId)
  const revenue = await getAccountByCode(db, FINANCE_ACCOUNTS.LAB_REVENUE)
  if (!revenue) {
    throw new Error(
      `Lab billing requires the revenue account ${FINANCE_ACCOUNTS.LAB_REVENUE} to exist`
    )
  }

  return await db.transaction(async (tx) => {
    const invoiceNumber = await generateInvoiceNumber(tx)

    // 1. Draft invoice
    const [invoice] = await tx
      .insert(schema.invoices)
      .values({
        invoiceNumber,
        patientId: args.patientId,
        type: 'one_time',
        status: 'draft',
        amount: 0,
        paidAmount: 0,
        subtotal: 0,
        discountTotal: 0,
        taxableAmount: 0,
        taxTotal: 0,
        total: 0,
        balance: 0,
        currency: 'GHS',
        description: `Lab: ${args.serviceName} (${args.caseNumber})`,
        createdBy: args.createdBy,
      })
      .returning()

    // 2. One line — service @ patientCharge.
    //    If the lab-commission toggle is on, attribute the line to the
    //    assigned doctor's specialist record so the existing commission
    //    engine pays them when the invoice gets paid down, on the margin.
    await tx.insert(schema.invoiceLines).values({
      invoiceId: invoice.id,
      lineNumber: 1,
      description: `${args.serviceName} (Lab case ${args.caseNumber})`,
      quantity: 1,
      unitPrice: args.patientCharge,
      discountType: 'none',
      discountValue: 0,
      discountAmount: 0,
      lineSubtotal: args.patientCharge,
      lineAfterDiscount: args.patientCharge,
      taxRate: 0,
      taxAmount: 0,
      lineTotal: args.patientCharge,
      revenueAccountId: revenue.id,
      deferRevenue: false,
      specialistId: commission?.specialistId ?? null,
      commissionBase: commission ? labMargin(args.patientCharge, args.labCost) : null,
    })

    // 3. Issue — writes journal entry, transitions to 'issued', rolls up totals.
    await issueInvoice(tx, invoice.id, args.createdBy, {})

    // 4. Link the invoice back on the case so a screen or a report can go from the case to its
    //    invoice in one read.
    await tx
      .update(schema.labCases)
      .set({ invoiceId: invoice.id, updatedAt: new Date() })
      .where(eq(schema.labCases.id, args.labCaseId))

    return { invoiceId: invoice.id, invoiceNumber }
  })
}

/**
 * External-case variant — bills the referring doctor (specialist) instead
 * of a patient. Same skeleton as `createInternalLabInvoice`: draft invoice,
 * one line @ patientCharge (the doctor pays whatever we charge), issue,
 * link back on the case.
 *
 * The invoice has `billToType='specialist'` and `billToSpecialistId` set;
 * `patientId` is left null since no patient row exists for external cases.
 */
export async function createExternalLabInvoice(
  db: DB,
  args: {
    labCaseId: string
    caseNumber: string
    referringDoctorId: string
    externalPatientName: string
    serviceName: string
    patientCharge: number
    /** What the lab charges the clinic (pesewas); the doctor, when one is paid, earns on charge minus cost. */
    labCost: number | null
    createdBy: string
    /** When the clinic-wide toggle is on, the doctor (doctors.id, or a specialists.id) credited with the case. */
    assignedDoctorId?: string | null
  }
): Promise<{ invoiceId: string; invoiceNumber: string }> {
  const commission = await resolveLabCommission(db, args.assignedDoctorId)
  const revenue = await getAccountByCode(db, FINANCE_ACCOUNTS.LAB_REVENUE)
  if (!revenue) {
    throw new Error(
      `Lab billing requires the revenue account ${FINANCE_ACCOUNTS.LAB_REVENUE} to exist`
    )
  }

  return await db.transaction(async (tx) => {
    const invoiceNumber = await generateInvoiceNumber(tx)

    const [invoice] = await tx
      .insert(schema.invoices)
      .values({
        invoiceNumber,
        patientId: null,
        billToType: 'specialist',
        billToSpecialistId: args.referringDoctorId,
        type: 'one_time',
        status: 'draft',
        amount: 0,
        paidAmount: 0,
        subtotal: 0,
        discountTotal: 0,
        taxableAmount: 0,
        taxTotal: 0,
        total: 0,
        balance: 0,
        currency: 'GHS',
        description: `External lab: ${args.serviceName} (${args.caseNumber}) — for ${args.externalPatientName}`,
        createdBy: args.createdBy,
      })
      .returning()

    await tx.insert(schema.invoiceLines).values({
      invoiceId: invoice.id,
      lineNumber: 1,
      description: `${args.serviceName} — patient: ${args.externalPatientName} (Lab case ${args.caseNumber})`,
      quantity: 1,
      unitPrice: args.patientCharge,
      discountType: 'none',
      discountValue: 0,
      discountAmount: 0,
      lineSubtotal: args.patientCharge,
      lineAfterDiscount: args.patientCharge,
      taxRate: 0,
      taxAmount: 0,
      lineTotal: args.patientCharge,
      revenueAccountId: revenue.id,
      deferRevenue: false,
      specialistId: commission?.specialistId ?? null,
      commissionBase: commission ? labMargin(args.patientCharge, args.labCost) : null,
    })

    await issueInvoice(tx, invoice.id, args.createdBy, {})

    await tx
      .update(schema.labCases)
      .set({ invoiceId: invoice.id, updatedAt: new Date() })
      .where(eq(schema.labCases.id, args.labCaseId))

    return { invoiceId: invoice.id, invoiceNumber }
  })
}
