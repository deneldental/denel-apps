/**
 * Task 8.3 (P2-46) — a lab case pays its doctor on the margin, and finds the doctor.
 *
 * "Lab work pays doctor commission" (Labs → Vendors, `clinic_settings.lab_commission_enabled`) is OFF at
 * the clinic and stays off. If it is ever turned on, the doctor earns on the MARGIN of a case: its
 * charge to the patient minus its cost from the lab (GHS 900 charged, GHS 400 cost, 40% → GHS 200, not
 * GHS 360). The invoice line carries that margin as `commission_base` (pesewas; a rate cannot say it
 * exactly in the integer `commission_rate` column) and leaves its rate NULL, so the commission engine
 * reads the doctor's own default when the invoice is issued.
 *
 * Two things were wrong before. The case form sends the assigned doctor as a `doctors.id`, but the
 * lookup compared it with `specialists.userId`, so it never matched and no commission accrued even
 * with the switch on. And, had it matched, the rate would have been taken on the whole charge.
 *
 * Every test runs inside `withRollback`: nothing is committed.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/lab-case-commission.test.ts
 */
import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import {
  clinicSettings,
  doctors,
  invoiceLines,
  journalEntries,
  specialistCommissions,
} from '../../src/db/schema'
import { createExternalLabInvoice, createInternalLabInvoice } from '../../src/lib/lab-case-billing'
import { getOrCreatePeriodFor } from '../../src/lib/period-service'
import { accountIdByCode, anyUserId, makePatient, makeSpecialist } from './_fixtures'
import { noDb, withRollback } from './_setup'

/** withRollback + an OPEN accounting period covering today (issue needs one). */
async function withPostingRollback(fn: (tx: DB) => Promise<void>) {
  await withRollback(async (tx) => {
    await getOrCreatePeriodFor(tx, new Date())
    await fn(tx)
  })
}

/** Set the clinic-wide switch inside the sandbox (the real value, whatever it is, is never touched). */
async function setSwitch(tx: DB, on: boolean) {
  await tx
    .insert(clinicSettings)
    .values({ key: 'lab_commission_enabled', value: on })
    .onConflictDoUpdate({ target: clinicSettings.key, set: { value: on } })
}

/** A `doctors` row sourced from a specialist whose default commission rate is 40%. */
async function makeDoctorAt40(tx: DB) {
  const specialistId = await makeSpecialist(tx, { commissionRate: 40 })
  const [doctor] = await tx
    .insert(doctors)
    .values({ specialistId, specialty: 'IT Dentistry' })
    .returning({ id: doctors.id })
  return { specialistId, doctorId: doctor.id }
}

/** The case the way `POST /api/labs/cases` bills it: GHS 900 to the patient for work the lab costs GHS 400. */
const CHARGE = 90000
const COST = 40000

const caseNumber = () => `IT-LAB-${randomUUID().slice(0, 8)}`

type Line = { accountId: string; debit: number | null; credit: number | null }

async function invoiceEntry(tx: DB, invoiceId: string): Promise<Line[]> {
  const entry = await tx.query.journalEntries.findFirst({
    where: and(
      eq(journalEntries.sourceDocType, 'invoice' as never),
      eq(journalEntries.sourceDocId, invoiceId),
      eq(journalEntries.isReversal, false)
    ),
    with: { lines: true },
  })
  if (!entry) throw new Error('no invoice entry')
  return (entry as unknown as { lines: Line[] }).lines
}
const debitOn = (lines: Line[], id: string) =>
  lines.filter((l) => l.accountId === id).reduce((s, l) => s + Number(l.debit ?? 0), 0)
const creditOn = (lines: Line[], id: string) =>
  lines.filter((l) => l.accountId === id).reduce((s, l) => s + Number(l.credit ?? 0), 0)

async function lineOf(tx: DB, invoiceId: string) {
  const [line] = await tx.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId))
  return line
}
const commissionsOf = (tx: DB, invoiceId: string) =>
  tx.select().from(specialistCommissions).where(eq(specialistCommissions.invoiceId, invoiceId))

describe.skipIf(noDb)('a lab case pays its doctor on the margin (Task 8.3, P2-46)', () => {
  it('case cost 40000 / charge 90000, doctor assigned by doctors.id → one commission row of 20000', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await setSwitch(tx, true)
      const { specialistId, doctorId } = await makeDoctorAt40(tx)

      const { invoiceId } = await createInternalLabInvoice(tx, {
        labCaseId: randomUUID(),
        caseNumber: caseNumber(),
        patientId: await makePatient(tx),
        serviceName: 'IT Crown',
        patientCharge: CHARGE,
        labCost: COST,
        createdBy: userId,
        assignedDoctorId: doctorId,
      })

      // The patient is charged the whole GHS 900.
      const line = await lineOf(tx, invoiceId)
      expect(line.lineTotal).toBe(CHARGE)
      // The doctor is on the line, with the margin as the base and no copied rate.
      expect(line.specialistId).toBe(specialistId)
      expect(line.commissionBase).toBe(CHARGE - COST)
      expect(line.commissionRate).toBeNull()

      const rows = await commissionsOf(tx, invoiceId)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        specialistId,
        invoiceLineId: line.id,
        grossAmount: 50000,
        commissionAmount: 20000,
        payableAmount: 0,
        status: 'accrued',
      })
      // The doctor's default, as the engine used it (the column is a numeric, read back as text).
      expect(Number(rows[0].commissionRate)).toBe(40)

      // 40% of GHS 500.00 on the invoice's own entry, balanced with the sale.
      const entry = await invoiceEntry(tx, invoiceId)
      expect(debitOn(entry, await accountIdByCode(tx, '5110'))).toBe(20000)
      expect(creditOn(entry, await accountIdByCode(tx, '2100'))).toBe(20000)
      expect(entry.reduce((s, l) => s + Number(l.debit ?? 0), 0)).toBe(
        entry.reduce((s, l) => s + Number(l.credit ?? 0), 0)
      )
    })
  })

  it('switch off → none', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await setSwitch(tx, false)
      const { doctorId } = await makeDoctorAt40(tx)

      const { invoiceId } = await createInternalLabInvoice(tx, {
        labCaseId: randomUUID(),
        caseNumber: caseNumber(),
        patientId: await makePatient(tx),
        serviceName: 'IT Crown',
        patientCharge: CHARGE,
        labCost: COST,
        createdBy: userId,
        assignedDoctorId: doctorId,
      })

      const line = await lineOf(tx, invoiceId)
      expect(line.lineTotal).toBe(CHARGE)
      expect(line.specialistId).toBeNull()
      expect(line.commissionBase).toBeNull()
      expect(await commissionsOf(tx, invoiceId)).toHaveLength(0)
    })
  })

  it('assignedDoctorId given as a specialists.id also resolves', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await setSwitch(tx, true)
      const { specialistId } = await makeDoctorAt40(tx)

      const { invoiceId } = await createInternalLabInvoice(tx, {
        labCaseId: randomUUID(),
        caseNumber: caseNumber(),
        patientId: await makePatient(tx),
        serviceName: 'IT Crown',
        patientCharge: CHARGE,
        labCost: COST,
        createdBy: userId,
        // Cases saved before the form sent a doctors.id may hold the specialist's id.
        assignedDoctorId: specialistId,
      })

      const rows = await commissionsOf(tx, invoiceId)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ specialistId, grossAmount: 50000, commissionAmount: 20000 })
    })
  })

  it('an external case pays the assigned doctor on the margin, and bills the referring doctor', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await setSwitch(tx, true)
      const { specialistId, doctorId } = await makeDoctorAt40(tx)
      const referringDoctorId = await makeSpecialist(tx, { commissionRate: 0 })

      const { invoiceId } = await createExternalLabInvoice(tx, {
        labCaseId: randomUUID(),
        caseNumber: caseNumber(),
        referringDoctorId,
        externalPatientName: 'IT External Patient',
        serviceName: 'IT Crown',
        patientCharge: CHARGE,
        labCost: COST,
        createdBy: userId,
        assignedDoctorId: doctorId,
      })

      const line = await lineOf(tx, invoiceId)
      expect(line.specialistId).toBe(specialistId)
      expect(line.commissionBase).toBe(CHARGE - COST)
      const rows = await commissionsOf(tx, invoiceId)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ grossAmount: 50000, commissionAmount: 20000 })
    })
  })

  it('a charge below the cost has no margin to pay on', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await setSwitch(tx, true)
      const { doctorId } = await makeDoctorAt40(tx)

      const { invoiceId } = await createInternalLabInvoice(tx, {
        labCaseId: randomUUID(),
        caseNumber: caseNumber(),
        patientId: await makePatient(tx),
        serviceName: 'IT Crown',
        patientCharge: COST,
        labCost: CHARGE,
        createdBy: userId,
        assignedDoctorId: doctorId,
      })

      // A base of 0, never a negative one: the doctor earns nothing, the patient is still invoiced.
      expect((await lineOf(tx, invoiceId)).commissionBase).toBe(0)
      expect(await commissionsOf(tx, invoiceId)).toHaveLength(0)
    })
  })

  it('a case whose cost is not known pays on the whole charge', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await setSwitch(tx, true)
      const { doctorId } = await makeDoctorAt40(tx)

      const { invoiceId } = await createInternalLabInvoice(tx, {
        labCaseId: randomUUID(),
        caseNumber: caseNumber(),
        patientId: await makePatient(tx),
        serviceName: 'IT Crown',
        patientCharge: CHARGE,
        labCost: null,
        createdBy: userId,
        assignedDoctorId: doctorId,
      })

      expect((await commissionsOf(tx, invoiceId))[0]).toMatchObject({
        grossAmount: CHARGE,
        commissionAmount: 36000,
      })
    })
  })

  it('a doctor that cannot be found still gets the invoice, without commission', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      await setSwitch(tx, true)

      for (const assignedDoctorId of [randomUUID(), 'not-an-id', null, undefined]) {
        const { invoiceId } = await createInternalLabInvoice(tx, {
          labCaseId: randomUUID(),
          caseNumber: caseNumber(),
          patientId: await makePatient(tx),
          serviceName: 'IT Crown',
          patientCharge: CHARGE,
          labCost: COST,
          createdBy: userId,
          assignedDoctorId,
        })

        const line = await lineOf(tx, invoiceId)
        expect(line.lineTotal, String(assignedDoctorId)).toBe(CHARGE)
        expect(line.specialistId, String(assignedDoctorId)).toBeNull()
        expect(await commissionsOf(tx, invoiceId), String(assignedDoctorId)).toHaveLength(0)
      }
    })
  })
})
