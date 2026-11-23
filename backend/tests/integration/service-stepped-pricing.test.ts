/**
 * G01 — first-unit / additional-unit tariff.
 * See project-docs/DENEL_FRAMADA_AUDIT_2026-10-25.md (G01) and step-10-handover.md.
 *
 * A service whose application type is billed in steps costs `unitPrice` for the first unit and
 * `additionalUnitPrice` for each further one, whichever variant is chosen. The type must have the
 * toggle on AND the service must have the additional price; without both it is billed flat, as it
 * always was. The price is worked out on the server (`resolveServicePrice` → `computeLine`), so an
 * estimate carries it; and an invoice already raised is never recomputed when the toggle moves.
 *
 * Every test runs inside `withRollback`: nothing is committed.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/service-stepped-pricing.test.ts
 */
import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import {
  applicationScopes,
  doctors,
  invoiceLines,
  invoices,
  servicePrices,
  services,
  specialists,
  treatmentTypes,
  user,
} from '../../src/db/schema'
import { createEstimateDraft } from '../../src/lib/estimate-service'
import { issueInvoice } from '../../src/lib/invoice-service'
import { resolveServicePrice } from '../../src/lib/service-pricing'
import { anyUserId, makeAppointment, makePatient, makeSpecialist } from './_fixtures'
import { noDb, withRollback } from './_setup'

/** An application type; `stepped` is the toggle under test. */
async function makeScope(
  tx: DB,
  opts: { multi?: boolean; max?: number | null; stepped: boolean }
): Promise<string> {
  const [row] = await tx
    .insert(applicationScopes)
    .values({
      name: `it_g01_${randomUUID().slice(0, 8)}`,
      displayName: 'IT G01 type',
      quantityMode: opts.multi === false ? 'single' : 'multi',
      maxQuantity: opts.max ?? null,
      additionalUnitPriceEnabled: opts.stepped,
    })
    .returning({ id: applicationScopes.id })
  return row.id
}

/** A catalog service of the type, 100.00 for the first unit, with `additionalUnitPrice` after. */
async function makeService(
  tx: DB,
  opts: {
    userId: string
    scopeId: string | null
    amount?: number
    additionalUnitPrice?: number | null
    cells?: Array<{ variantName: string; price: number }>
  }
): Promise<string> {
  const [tt] = await tx
    .insert(treatmentTypes)
    .values({ name: `it-g01-${randomUUID().slice(0, 10)}`, adaGroup: 'Restorative' })
    .returning({ id: treatmentTypes.id })
  const [svc] = await tx
    .insert(services)
    .values({
      category: 'clinic',
      name: `IT G01 ${randomUUID().slice(0, 6)}`,
      amount: opts.amount ?? 10000,
      treatmentTypeId: tt.id,
      scopeId: opts.scopeId,
      additionalUnitPrice: opts.additionalUnitPrice ?? null,
      status: 'active',
      createdById: opts.userId,
    })
    .returning({ id: services.id })
  for (const [i, cell] of (opts.cells ?? []).entries()) {
    await tx.insert(servicePrices).values({
      serviceId: svc.id,
      variantName: cell.variantName,
      price: cell.price,
      sortOrder: i,
    })
  }
  return svc.id
}

describe.skipIf(noDb)('G01 — resolveServicePrice reports the additional-unit price', () => {
  it('gives it when the type is billed in steps and the service has the price', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const scopeId = await makeScope(tx, { stepped: true })
      const serviceId = await makeService(tx, { userId, scopeId, additionalUnitPrice: 6000 })

      const r = await resolveServicePrice(tx, { serviceId, quantity: 3 })

      expect(r?.unitPrice).toBe(10000)
      expect(r?.quantity).toBe(3)
      expect(r?.additionalUnitPrice).toBe(6000)
    })
  })

  it('gives none when the type’s toggle is off, even though the service has the price', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const scopeId = await makeScope(tx, { stepped: false })
      const serviceId = await makeService(tx, { userId, scopeId, additionalUnitPrice: 6000 })

      const r = await resolveServicePrice(tx, { serviceId, quantity: 3 })

      expect(r?.additionalUnitPrice).toBeNull()
    })
  })

  it('gives none when the type is stepped but the service has no additional price', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const scopeId = await makeScope(tx, { stepped: true })
      const serviceId = await makeService(tx, { userId, scopeId, additionalUnitPrice: null })

      const r = await resolveServicePrice(tx, { serviceId, quantity: 3 })

      expect(r?.additionalUnitPrice).toBeNull()
    })
  })

  it('gives none for a service with no application type at all', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const serviceId = await makeService(tx, { userId, scopeId: null, additionalUnitPrice: 6000 })

      const r = await resolveServicePrice(tx, { serviceId, quantity: 3 })

      expect(r?.additionalUnitPrice).toBeNull()
    })
  })

  it('keeps a free further unit (0) as a price, not as “none”', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const scopeId = await makeScope(tx, { stepped: true })
      const serviceId = await makeService(tx, { userId, scopeId, additionalUnitPrice: 0 })

      const r = await resolveServicePrice(tx, { serviceId, quantity: 3 })

      expect(r?.additionalUnitPrice).toBe(0)
    })
  })

  it('pairs the chosen variant’s first-unit price with the same additional price', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const scopeId = await makeScope(tx, { stepped: true })
      const serviceId = await makeService(tx, {
        userId,
        scopeId,
        additionalUnitPrice: 6000,
        cells: [
          { variantName: 'Simple', price: 10000 },
          { variantName: 'Surgical', price: 20000 },
        ],
      })

      const simple = await resolveServicePrice(tx, {
        serviceId,
        variantName: 'Simple',
        quantity: 2,
      })
      const surgical = await resolveServicePrice(tx, {
        serviceId,
        variantName: 'Surgical',
        quantity: 2,
      })

      expect([simple?.unitPrice, simple?.additionalUnitPrice]).toEqual([10000, 6000])
      expect([surgical?.unitPrice, surgical?.additionalUnitPrice]).toEqual([20000, 6000])
    })
  })

  it('still caps the quantity at the type’s maximum', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const scopeId = await makeScope(tx, { stepped: true, max: 4 })
      const serviceId = await makeService(tx, { userId, scopeId, additionalUnitPrice: 6000 })

      const r = await resolveServicePrice(tx, { serviceId, quantity: 9 })

      expect(r?.quantity).toBe(4)
    })
  })
})

describe.skipIf(noDb)('G01 — an estimate prices a stepped service on the server', () => {
  async function estimateOf(tx: DB, serviceId: string, quantity: number, userId: string) {
    const patientId = await makePatient(tx)
    const { invoice } = await createEstimateDraft(
      tx,
      { patientId, lines: [{ serviceId, quantity }] },
      userId
    )
    const lines = await tx.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoice.id))
    return { invoice, line: lines[0] }
  }

  it('bills the first unit and the further units at their own prices', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const scopeId = await makeScope(tx, { stepped: true })
      const serviceId = await makeService(tx, { userId, scopeId, additionalUnitPrice: 6000 })

      const { invoice, line } = await estimateOf(tx, serviceId, 3, userId)

      expect(Number(line.quantity)).toBe(3)
      expect(line.unitPrice).toBe(10000)
      expect(line.lineSubtotal).toBe(22000) // 10000 + 2 × 6000
      expect(invoice.subtotal).toBe(22000)
      expect(invoice.total).toBe(22000)
    })
  })

  it('bills flat when the type’s toggle is off, whatever the service carries', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const scopeId = await makeScope(tx, { stepped: false })
      const serviceId = await makeService(tx, { userId, scopeId, additionalUnitPrice: 6000 })

      const { invoice, line } = await estimateOf(tx, serviceId, 3, userId)

      expect(line.lineSubtotal).toBe(30000)
      expect(invoice.total).toBe(30000)
    })
  })

  it('bills the chosen variant’s first unit plus the further units at the additional price', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const scopeId = await makeScope(tx, { stepped: true })
      const serviceId = await makeService(tx, {
        userId,
        scopeId,
        additionalUnitPrice: 6000,
        cells: [
          { variantName: 'Simple', price: 10000 },
          { variantName: 'Surgical', price: 20000 },
        ],
      })
      const patientId = await makePatient(tx)

      const { invoice } = await createEstimateDraft(
        tx,
        { patientId, lines: [{ serviceId, quantity: 3, variantName: 'Surgical' }] },
        userId
      )

      expect(invoice.subtotal).toBe(32000) // 20000 + 2 × 6000
    })
  })

  it('leaves an estimate already made as it was when the toggle is switched on later', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const scopeId = await makeScope(tx, { stepped: false })
      const serviceId = await makeService(tx, { userId, scopeId, additionalUnitPrice: 6000 })
      const before = await estimateOf(tx, serviceId, 3, userId)
      expect(before.invoice.total).toBe(30000)

      await tx
        .update(applicationScopes)
        .set({ additionalUnitPriceEnabled: true })
        .where(eq(applicationScopes.id, scopeId))

      // The one already made is stored as it was: nothing recomputes it.
      const [stored] = await tx.select().from(invoices).where(eq(invoices.id, before.invoice.id))
      const [storedLine] = await tx
        .select()
        .from(invoiceLines)
        .where(eq(invoiceLines.invoiceId, before.invoice.id))
      expect(stored.total).toBe(30000)
      expect(storedLine.lineSubtotal).toBe(30000)

      // A new one is priced by the new rule.
      const after = await estimateOf(tx, serviceId, 3, userId)
      expect(after.invoice.total).toBe(22000)
    })
  })

  it('bills one unit at the first-unit price alone', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const scopeId = await makeScope(tx, { stepped: true })
      const serviceId = await makeService(tx, { userId, scopeId, additionalUnitPrice: 6000 })

      const { invoice } = await estimateOf(tx, serviceId, 1, userId)

      expect(invoice.total).toBe(10000)
    })
  })
})

// Task 8.3 (P2-16, owner answer 4) — an estimate carries a doctor on every line without the browser
// naming one. A visit's estimate takes the visit's doctor (`appointments.doctorId` is a `doctors.id`,
// which is sourced from a specialist OR from a login); an estimate for a patient with no visit takes the
// author's own specialist, else none. The rate is the doctor↔service link's, or NULL (the commission
// engine reads the doctor's default when the invoice is issued).
describe.skipIf(noDb)('Task 8.3 — an estimate puts the visit’s doctor on its lines', () => {
  async function plainService(tx: DB, userId: string, over: { earnsCommission?: boolean } = {}) {
    const [tt] = await tx
      .insert(treatmentTypes)
      .values({ name: `it-t83-${randomUUID().slice(0, 10)}`, adaGroup: 'Restorative' })
      .returning({ id: treatmentTypes.id })
    const [svc] = await tx
      .insert(services)
      .values({
        category: 'clinic',
        name: `IT T83 ${randomUUID().slice(0, 6)}`,
        amount: 20000,
        treatmentTypeId: tt.id,
        earnsCommission: over.earnsCommission ?? true,
        status: 'active',
        createdById: userId,
      })
      .returning({ id: services.id })
    return svc.id
  }

  /** A login of its own (an author must not be a login that already owns a specialist). */
  async function makeLogin(tx: DB): Promise<string> {
    const id = randomUUID()
    await tx.insert(user).values({
      id,
      name: 'IT Author',
      email: `it-t83-${id}@it.local`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    return id
  }

  async function linesOf(tx: DB, invoiceId: string) {
    return tx
      .select()
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, invoiceId))
      .orderBy(invoiceLines.lineNumber)
  }

  /** A `doctors` row sourced from a fresh specialist whose default rate is `rate`. */
  async function makeDoctorOf(tx: DB, rate: number) {
    const specialistId = await makeSpecialist(tx, { commissionRate: rate })
    const [doctor] = await tx
      .insert(doctors)
      .values({ specialistId, specialty: 'IT Dentistry' })
      .returning({ id: doctors.id })
    return { specialistId, doctorId: doctor.id }
  }

  it("an appointment estimate's lines carry the appointment doctor's specialist", async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const { specialistId, doctorId } = await makeDoctorOf(tx, 40)
      const appointmentId = await makeAppointment(tx, { patientId, doctorId })
      const serviceId = await plainService(tx, userId)

      const { invoice } = await createEstimateDraft(
        tx,
        { appointmentId, lines: [{ serviceId }] },
        userId
      )

      const [line] = await linesOf(tx, invoice.id)
      expect(line.specialistId).toBe(specialistId)
      // The doctor's default is read when the invoice is issued; it is never copied onto the line.
      expect(line.commissionRate).toBeNull()
      // Credited through the specialist alone: a line that named the login too would be counted twice by
      // the revenue-by-provider figures.
      expect(line.providerId).toBeNull()
    })
  })

  it('a doctor sourced from a login resolves to that login’s specialist', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const loginId = await makeLogin(tx)
      const [specialist] = await tx
        .insert(specialists)
        .values({ name: 'IT Login Specialist', userId: loginId, defaultCommissionRate: 40 })
        .returning({ id: specialists.id })
      const [doctor] = await tx
        .insert(doctors)
        .values({ userId: loginId, specialty: 'IT Dentistry' })
        .returning({ id: doctors.id })
      const appointmentId = await makeAppointment(tx, { patientId, doctorId: doctor.id })
      const serviceId = await plainService(tx, userId)

      const { invoice } = await createEstimateDraft(
        tx,
        { appointmentId, lines: [{ serviceId }] },
        userId
      )

      expect((await linesOf(tx, invoice.id))[0].specialistId).toBe(specialist.id)
    })
  })

  it('a doctor sourced from a login that owns no specialist leaves the lines without a doctor', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const loginId = await makeLogin(tx)
      const [doctor] = await tx
        .insert(doctors)
        .values({ userId: loginId, specialty: 'IT Dentistry' })
        .returning({ id: doctors.id })
      const appointmentId = await makeAppointment(tx, { patientId, doctorId: doctor.id })
      const serviceId = await plainService(tx, userId)

      const { invoice } = await createEstimateDraft(
        tx,
        { appointmentId, lines: [{ serviceId }] },
        userId
      )

      const [line] = await linesOf(tx, invoice.id)
      expect(line.specialistId).toBeNull()
      expect(line.commissionRate).toBeNull()
    })
  })

  it("a standalone estimate carries the author's specialist or none", async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const serviceId = await plainService(tx, userId)

      // An author who is a doctor: their own specialist.
      const doctorLogin = await makeLogin(tx)
      const [specialist] = await tx
        .insert(specialists)
        .values({ name: 'IT Author Specialist', userId: doctorLogin, defaultCommissionRate: 40 })
        .returning({ id: specialists.id })
      const byDoctor = await createEstimateDraft(
        tx,
        { patientId: await makePatient(tx), lines: [{ serviceId }] },
        doctorLogin
      )
      expect((await linesOf(tx, byDoctor.invoice.id))[0].specialistId).toBe(specialist.id)

      // An author who owns no specialist (reception): no doctor.
      const receptionLogin = await makeLogin(tx)
      const byReception = await createEstimateDraft(
        tx,
        { patientId: await makePatient(tx), lines: [{ serviceId }] },
        receptionLogin
      )
      expect((await linesOf(tx, byReception.invoice.id))[0].specialistId).toBeNull()
    })
  })

  it('a doctor named on the line replaces the visit’s doctor, and null removes it', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const { doctorId } = await makeDoctorOf(tx, 40)
      const appointmentId = await makeAppointment(tx, { patientId, doctorId })
      const otherSpec = await makeSpecialist(tx, { commissionRate: 30 })
      const first = await plainService(tx, userId)
      const second = await plainService(tx, userId)

      const { invoice } = await createEstimateDraft(
        tx,
        {
          appointmentId,
          lines: [
            { serviceId: first, specialistId: otherSpec },
            { serviceId: second, specialistId: null },
          ],
        },
        userId
      )

      const [a, b] = await linesOf(tx, invoice.id)
      expect(a.specialistId).toBe(otherSpec)
      expect(b.specialistId).toBeNull()
    })
  })

  it('a Consultation (earnsCommission=false) line keeps the visit’s doctor at rate 0', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const { specialistId, doctorId } = await makeDoctorOf(tx, 40)
      const appointmentId = await makeAppointment(tx, { patientId, doctorId })
      const serviceId = await plainService(tx, userId, { earnsCommission: false })

      const { invoice } = await createEstimateDraft(
        tx,
        { appointmentId, lines: [{ serviceId }] },
        userId
      )

      const [line] = await linesOf(tx, invoice.id)
      expect(line.specialistId).toBe(specialistId)
      expect(line.commissionRate).toBe(0)
    })
  })

  it('a doctor that does not exist is refused with a sentence', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const serviceId = await plainService(tx, userId)

      const refused = createEstimateDraft(
        tx,
        { patientId: await makePatient(tx), lines: [{ serviceId, specialistId: randomUUID() }] },
        userId
      )

      // The routes answer an EstimateValidationError with a 400 and its sentence.
      await expect(refused).rejects.toMatchObject({
        name: 'EstimateValidationError',
        message: expect.stringMatching(/doctor/i),
      })
    })
  })
})

// Task 8.6 (P2-22) — the doctor's note on an estimate is for the clinic. It used to be stored as the
// invoice's own description, which the patient's statement printed and the patient app was sent. It has a
// column of its own now (`invoices.internal_note`, migration 0242), and the invoice's description stays
// empty for an estimate.
describe.skipIf(noDb)('Task 8.6 — the doctor’s note on an estimate stays internal', () => {
  async function plainService(tx: DB, userId: string) {
    const [tt] = await tx
      .insert(treatmentTypes)
      .values({ name: `it-t86-${randomUUID().slice(0, 10)}`, adaGroup: 'Restorative' })
      .returning({ id: treatmentTypes.id })
    const [svc] = await tx
      .insert(services)
      .values({
        category: 'clinic',
        name: `IT T86 ${randomUUID().slice(0, 6)}`,
        amount: 20000,
        treatmentTypeId: tt.id,
        status: 'active',
        createdById: userId,
      })
      .returning({ id: services.id })
    return svc.id
  }

  it("note 'secret' gives description null and internal_note 'secret'", async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const serviceId = await plainService(tx, userId)
      const patientId = await makePatient(tx)

      const { invoice } = await createEstimateDraft(
        tx,
        { patientId, lines: [{ serviceId }], note: 'secret' },
        userId
      )

      expect(invoice.description).toBeNull()
      expect(invoice.internalNote).toBe('secret')

      // And in the table itself, under the column's own name.
      const stored = await tx.execute<{ description: string | null; internal_note: string | null }>(
        sql`SELECT description, internal_note FROM invoices WHERE id = ${invoice.id}`
      )
      expect(stored.rows[0]).toEqual({ description: null, internal_note: 'secret' })
    })
  })

  it('trims the note, and spaces or no note at all is no note', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const serviceId = await plainService(tx, userId)
      const patientId = await makePatient(tx)

      const padded = await createEstimateDraft(
        tx,
        { patientId, lines: [{ serviceId }], note: '  offer sedation  ' },
        userId
      )
      const blank = await createEstimateDraft(
        tx,
        { patientId, lines: [{ serviceId }], note: '   ' },
        userId
      )
      const none = await createEstimateDraft(tx, { patientId, lines: [{ serviceId }] }, userId)

      expect(padded.invoice.internalNote).toBe('offer sedation')
      expect(blank.invoice.internalNote).toBeNull()
      expect(none.invoice.internalNote).toBeNull()
      for (const made of [padded, blank, none]) expect(made.invoice.description).toBeNull()
    })
  })

  it('the note stays on the invoice when reception issues the estimate', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const serviceId = await plainService(tx, userId)
      const patientId = await makePatient(tx)
      const { invoice } = await createEstimateDraft(
        tx,
        { patientId, lines: [{ serviceId }], note: 'anxious patient' },
        userId
      )

      const { invoice: issued } = await issueInvoice(tx, invoice.id, userId)

      expect(issued.status).toBe('issued')
      expect(issued.internalNote).toBe('anxious patient')
      expect(issued.description).toBeNull()
    })
  })
})
