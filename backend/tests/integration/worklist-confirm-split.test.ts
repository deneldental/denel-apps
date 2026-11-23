/**
 * Review of Step 10 (§8.16), F88 — confirming an estimate with some lines unticked.
 *
 * The confirm-estimate sheet lets reception untick lines and says "Unchecked items split into a new
 * draft estimate", but it never sent the selection, so every line was invoiced. The sheet now sends
 * it (`acceptedLineItemIds`), which makes this server path live for the first time: the ticked lines
 * are issued and paid, and the unticked ones move to a new draft estimate for the same patient and
 * visit, not invoiced and not paid.
 *
 * Real route, real database.
 *
 * ── Safety ── commits fixtures; local Postgres only; every patient is named `IT …`, so
 * `sweepLeakedFixtures` removes it with its invoices, payments, plans and journal entries.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/worklist-confirm-split.test.ts
 */
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'
import { isLocalDatabaseUrl } from '../_local-db'

const RAW_DB_URL = process.env.DATABASE_URL ?? ''
const IS_LOCAL = isLocalDatabaseUrl(RAW_DB_URL)
const skip = !IS_LOCAL

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://localhost:5433/framada',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
  isSelfHealEnabled: () => false,
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/audit', () => ({
  createAuditLog: vi.fn(),
  recordDiffAudit: vi.fn(),
  computeChangedFields: vi.fn(() => ({})),
  redactForAudit: vi.fn((row: unknown) => row),
  auditMiddleware: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { and, eq, inArray, like, ne, sql } from 'drizzle-orm'
import { type DB, getDb } from '../../src/db'
import {
  doctors,
  invoiceLines,
  invoices,
  journalEntries,
  patients,
  payments,
  services,
  specialistCommissions,
  specialists,
  treatmentPlanItems,
  treatmentPlans,
} from '../../src/db/schema'
import { createAuditLog } from '../../src/lib/audit'
import { createEstimateDraft } from '../../src/lib/estimate-service'
import { issueInvoice } from '../../src/lib/invoice-service'
import { createPlan } from '../../src/lib/payment-plan-service'
import { getOrCreatePeriodFor } from '../../src/lib/period-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { worklistApp } from '../../src/routes/worklist'
import {
  accountIdByCode,
  type CatalogService,
  deleteCatalogServices,
  makeCatalogService,
  makeDraftInvoice,
  sweepLeakedCatalogServices,
  sweepLeakedFixtures,
} from './_fixtures'
import { withRollback } from './_setup'

const TAG = `wls-${Date.now()}`

let db: DB
let app: Hono<HonoEnv>
let adminUserId: string
let patientId: string
let count = 0

// ── Task 8.3 fixtures (committed, so they are deleted again in afterAll) ─────────────────────────
const SPECIALIST_PREFIX = 'IT Task83'
const madeServices: CatalogService[] = []

/** A specialist whose default commission rate is `rate`. */
async function newSpecialist(rate: number): Promise<string> {
  const [row] = await db
    .insert(specialists)
    .values({ name: `${SPECIALIST_PREFIX} ${TAG}-${++count}`, defaultCommissionRate: rate })
    .returning({ id: specialists.id })
  return row.id
}

/** A catalogue service (`amount` in pesewas); `earnsCommission` is on unless said otherwise. */
async function newService(over: { amount: number; earnsCommission?: boolean }) {
  const made = await makeCatalogService(db, {
    userId: adminUserId,
    adaGroup: 'Restorative',
    nameSuffix: `T83 ${TAG}-${++count}`,
    ...over,
  })
  madeServices.push(made)
  return made
}

/** The specialists, and the doctor rows of them, that a run of this file made (also a killed one's). */
async function removeTask83Specialists() {
  const rows = await db
    .select({ id: specialists.id })
    .from(specialists)
    .where(like(specialists.name, `${SPECIALIST_PREFIX} %`))
  if (rows.length === 0) return
  const ids = rows.map((r) => r.id)
  await db.delete(doctors).where(inArray(doctors.specialistId, ids))
  await db.delete(specialists).where(inArray(specialists.id, ids))
}

type EntryLine = { accountId: string; debit: number | null; credit: number | null }

/** The lines of the invoice's own journal entry (the one that books the sale and the commission). */
async function invoiceEntryLines(invoiceId: string): Promise<EntryLine[]> {
  const entry = await db.query.journalEntries.findFirst({
    where: and(
      eq(journalEntries.sourceDocType, 'invoice' as never),
      eq(journalEntries.sourceDocId, invoiceId),
      eq(journalEntries.isReversal, false)
    ),
    with: { lines: true },
  })
  return (entry as unknown as { lines: EntryLine[] } | undefined)?.lines ?? []
}
const debitOn = (lines: EntryLine[], accountId: string) =>
  lines.filter((l) => l.accountId === accountId).reduce((s, l) => s + Number(l.debit ?? 0), 0)
const creditOn = (lines: EntryLine[], accountId: string) =>
  lines.filter((l) => l.accountId === accountId).reduce((s, l) => s + Number(l.credit ?? 0), 0)

const linesOf = (invoiceId: string) =>
  db
    .select()
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, invoiceId))
    .orderBy(invoiceLines.lineNumber)
const commissionsOf = (invoiceId: string) =>
  db.select().from(specialistCommissions).where(eq(specialistCommissions.invoiceId, invoiceId))

/** A standalone estimate (a draft invoice) of services, each line with the doctor named (or none). */
async function doctorEstimate(
  lines: Array<{ service: CatalogService; specialistId: string | null; discountPct?: number }>,
  forPatientId?: string
) {
  const { invoice } = await createEstimateDraft(
    db,
    {
      patientId: forPatientId ?? patientId,
      lines: lines.map((l) => ({
        serviceId: l.service.serviceId,
        specialistId: l.specialistId,
        ...(l.discountPct ? { discount: { type: 'percent' as const, value: l.discountPct } } : {}),
      })),
    },
    adminUserId
  )
  return { invoiceId: invoice.id, lines: await linesOf(invoice.id) }
}

/** A standalone draft estimate with two lines: Scaling 300.00 and Whitening 200.00. */
async function twoLineEstimate() {
  const revenueAccountId = await accountIdByCode(db, '4110')
  const { invoiceId, invoiceLineId } = await makeDraftInvoice(db, {
    patientId,
    userId: adminUserId,
    amount: 30000,
    revenueAccountId,
  })
  await db
    .update(invoiceLines)
    .set({ description: 'Scaling' })
    .where(eq(invoiceLines.id, invoiceLineId))
  const [second] = await db
    .insert(invoiceLines)
    .values({
      invoiceId,
      lineNumber: 2,
      description: 'Whitening',
      quantity: 1,
      unitPrice: 20000,
      lineSubtotal: 20000,
      lineAfterDiscount: 20000,
      lineTotal: 20000,
      revenueAccountId,
    })
    .returning({ id: invoiceLines.id })
  return { invoiceId, scaling: invoiceLineId, whitening: second.id }
}

async function confirm(id: string, body: Record<string, unknown>) {
  const res = await app.request(`/api/worklist/${id}/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return {
    status: res.status,
    body: (await res.json().catch(() => ({}))) as Record<string, unknown>,
  }
}

describe.skipIf(skip)('F88 — confirming an estimate with unticked lines (local Postgres)', () => {
  beforeAll(async () => {
    db = getDb(RAW_DB_URL)
    await sweepLeakedFixtures()
    await removeTask83Specialists()
    await sweepLeakedCatalogServices(db)
    await getOrCreatePeriodFor(db, new Date())
    const users = await db.execute<{ id: string }>(
      sql`SELECT id FROM "user" ORDER BY "createdAt" LIMIT 1`
    )
    adminUserId = users.rows[0]?.id
    if (!adminUserId) throw new Error('No rows in "user" — run `pnpm --filter backend seed:admin`')
    app = new Hono<HonoEnv>()
    app.route('/api/worklist', worklistApp)
  })

  afterAll(async () => {
    if (skip || !db) return
    // The patients first (their invoices and commissions go with them), then what the tests made for them.
    await sweepLeakedFixtures()
    await removeTask83Specialists()
    await deleteCatalogServices(db, madeServices)
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.mocked(getCurrentUser).mockResolvedValue({
      id: adminUserId,
      email: 'admin@deneldental.com',
      name: 'Admin',
      role: 'admin',
      roleId: 'admin',
    } as never)
    vi.mocked(checkPermission).mockResolvedValue(true)
    const [p] = await db
      .insert(patients)
      .values({
        name: `IT Confirm ${TAG}-${++count}`,
        dob: new Date('1990-01-01'),
        gender: 'other',
      })
      .returning({ id: patients.id })
    patientId = p.id
  })

  it('issues and charges the ticked lines only', async () => {
    const { invoiceId, scaling } = await twoLineEstimate()

    const r = await confirm(invoiceId, {
      acceptedLineItemIds: [scaling],
      payments: [{ method: 'cash', amount: 30000 }],
    })

    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const [issued] = await db.select().from(invoices).where(eq(invoices.id, invoiceId))
    expect(issued.status).toBe('paid')
    expect(Number(issued.total)).toBe(30000)
    expect(Number(issued.balance)).toBe(0)
    const lines = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId))
    expect(lines.map((l) => l.description)).toEqual(['Scaling'])
    const [paid] = await db.select().from(payments).where(eq(payments.patientId, patientId))
    expect(Number(paid.amount)).toBe(30000)
    expect(Number(paid.unallocatedAmount)).toBe(0)
  })

  it('moves the unticked lines to a new draft estimate, not invoiced', async () => {
    const { invoiceId, scaling } = await twoLineEstimate()

    await confirm(invoiceId, { acceptedLineItemIds: [scaling], payments: [] })

    const others = await db
      .select()
      .from(invoices)
      .where(and(eq(invoices.patientId, patientId), ne(invoices.id, invoiceId)))
    expect(others).toHaveLength(1)
    expect(others[0].status).toBe('draft')
    expect(others[0].journalEntryId).toBeNull()
    expect(Number(others[0].total)).toBe(20000)
    const moved = await db
      .select()
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, others[0].id))
    expect(moved.map((l) => l.description)).toEqual(['Whitening'])
  })

  it('plans the treatment of the ticked lines only', async () => {
    const { invoiceId, scaling } = await twoLineEstimate()

    await confirm(invoiceId, { acceptedLineItemIds: [scaling], payments: [] })

    const [plan] = await db
      .select()
      .from(treatmentPlans)
      .where(eq(treatmentPlans.sourceInvoiceId, invoiceId))
    const items = await db
      .select()
      .from(treatmentPlanItems)
      .where(eq(treatmentPlanItems.planId, plan.id))
    expect(items.map((i) => i.procedureName)).toEqual(['Scaling'])
  })

  it('issues every line when every line is ticked (no split)', async () => {
    const { invoiceId, scaling, whitening } = await twoLineEstimate()

    const r = await confirm(invoiceId, { acceptedLineItemIds: [scaling, whitening], payments: [] })

    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const [issued] = await db.select().from(invoices).where(eq(invoices.id, invoiceId))
    expect(Number(issued.total)).toBe(50000)
    const others = await db
      .select()
      .from(invoices)
      .where(and(eq(invoices.patientId, patientId), ne(invoices.id, invoiceId)))
    expect(others).toHaveLength(0)
  })

  // ── Task 8.3 (P2-16): reception can change or remove the doctor of a line when confirming ──────────
  // The lines carry the doctor the server gave them (the visit's, or the one named). `lineDoctors` maps a
  // line to the specialist who should have it (null = none) and is applied through the same rule as every
  // other line (`resolveLineCommission`) before the invoice is issued, so the commission accrues at issue
  // for the doctor the line has THEN. It never touches a price.
  describe('lineDoctors — the doctor of a line, changed when the estimate is confirmed', () => {
    it('confirm with lineDoctors changes or removes the doctor before issue and accrues for the new one', async () => {
      const first = await newSpecialist(40)
      const second = await newSpecialist(30)
      const scaling = await newService({ amount: 30000 })
      const whitening = await newService({ amount: 20000 })
      const { invoiceId, lines } = await doctorEstimate([
        { service: scaling, specialistId: first },
        { service: whitening, specialistId: first },
      ])

      const r = await confirm(invoiceId, {
        lineDoctors: { [lines[0].id]: second, [lines[1].id]: null },
        payments: [],
      })

      expect(r.status, JSON.stringify(r.body)).toBe(200)
      const after = await linesOf(invoiceId)
      expect(after.map((l) => l.specialistId)).toEqual([second, null])
      // The new doctor's own default is read when the invoice is issued; it is never copied onto the line.
      expect(after.map((l) => l.commissionRate)).toEqual([null, null])
      // Credited through the specialist alone (revenue by provider adds up both lists).
      expect(after.map((l) => l.providerId)).toEqual([null, null])

      const accrued = await commissionsOf(invoiceId)
      expect(accrued).toHaveLength(1)
      expect(accrued[0]).toMatchObject({
        specialistId: second,
        invoiceLineId: lines[0].id,
        grossAmount: 30000,
        commissionAmount: 9000,
        status: 'accrued',
      })
      expect(Number(accrued[0].commissionRate)).toBe(30)
      // Nothing for the doctor the lines had, and the invoice's own entry carries the new doctor's pair.
      const entry = await invoiceEntryLines(invoiceId)
      expect(debitOn(entry, await accountIdByCode(db, '5110'))).toBe(9000)
      expect(creditOn(entry, await accountIdByCode(db, '2100'))).toBe(9000)
      const debits = entry.reduce((s, l) => s + Number(l.debit ?? 0), 0)
      const credits = entry.reduce((s, l) => s + Number(l.credit ?? 0), 0)
      expect(debits).toBe(credits)
    })

    // Review of Task 8.3, Minor 2. Changing a line's doctor moves a commission from one doctor to another
    // and overwrites the old doctor on the line, so the confirm leaves ONE audit row, after the commit,
    // that names each line whose doctor really changed, who it was and who it is now (ids only). The
    // confirm's own generic row stays; this one is the trace of the change.
    describe('the audit row of a doctor changed at the confirm', () => {
      /** The audit rows about a changed doctor (other code in the confirm may log other things). */
      const doctorRows = () =>
        vi
          .mocked(createAuditLog)
          .mock.calls.map(([, data]) => data)
          .filter((data) => String(data.entityName).includes('doctor changed'))
      /** What each of those rows was written ON: the database handle `createAuditLog` was handed. */
      const doctorRowWriters = () =>
        vi
          .mocked(createAuditLog)
          .mock.calls.filter(([, data]) => String(data.entityName).includes('doctor changed'))
          .map(([writer]) => writer as { rollback?: unknown })

      it('is ONE row, after the commit, naming each changed line with its old and new doctor', async () => {
        const first = await newSpecialist(40)
        const second = await newSpecialist(30)
        const scaling = await newService({ amount: 30000 })
        const whitening = await newService({ amount: 20000 })
        const extraction = await newService({ amount: 10000 })
        const { invoiceId, lines } = await doctorEstimate([
          { service: scaling, specialistId: first },
          { service: whitening, specialistId: first },
          { service: extraction, specialistId: first },
        ])

        const r = await confirm(invoiceId, {
          // One swapped, one taken off, one sent with the doctor it already has.
          lineDoctors: { [lines[0].id]: second, [lines[1].id]: null, [lines[2].id]: first },
          payments: [],
        })

        expect(r.status, JSON.stringify(r.body)).toBe(200)
        const rows = doctorRows()
        expect(rows).toHaveLength(1)
        // After the commit means on the pool, not on the confirm's transaction: `createAuditLog` swallows its
        // own errors, but a failed insert INSIDE the transaction would leave it aborted and fail the payment
        // steps after it. A Drizzle transaction handle has `rollback`; the pool does not.
        const writers = doctorRowWriters()
        expect(writers).toHaveLength(1)
        expect(typeof writers[0].rollback).not.toBe('function')
        const [row] = rows
        const [issued] = await db.select().from(invoices).where(eq(invoices.id, invoiceId))
        expect(row).toMatchObject({
          userId: adminUserId,
          action: 'update',
          module: 'payments',
          entityId: invoiceId,
        })
        expect(row.entityName).toBe(`Invoice ${issued.invoiceNumber}: doctor changed on 2 lines`)
        expect(row.changes).toEqual({
          appointmentId: null,
          invoiceNumber: issued.invoiceNumber,
          lines: [
            { lineId: lines[0].id, serviceId: scaling.serviceId, from: first, to: second },
            { lineId: lines[1].id, serviceId: whitening.serviceId, from: first, to: null },
          ],
        })
        // Ids only: no name of a doctor, a service or a patient.
        expect(JSON.stringify(row)).not.toMatch(/IT Service|IT Task83|IT Confirm/)
        // The confirm's own answer is as it was.
        expect(r.body.data).toEqual({ invoiceId, paymentId: null })
      })

      it('says "line" for one line', async () => {
        const first = await newSpecialist(40)
        const second = await newSpecialist(30)
        const scaling = await newService({ amount: 30000 })
        const { invoiceId, lines } = await doctorEstimate([
          { service: scaling, specialistId: first },
        ])

        await confirm(invoiceId, { lineDoctors: { [lines[0].id]: second }, payments: [] })

        expect(doctorRows().map((row) => row.entityName)).toEqual([
          expect.stringMatching(/: doctor changed on 1 line$/),
        ])
      })

      it('is none when every doctor sent is the one the line already has', async () => {
        const first = await newSpecialist(40)
        const scaling = await newService({ amount: 30000 })
        const { invoiceId, lines } = await doctorEstimate([
          { service: scaling, specialistId: first },
        ])

        const r = await confirm(invoiceId, { lineDoctors: { [lines[0].id]: first }, payments: [] })

        expect(r.status, JSON.stringify(r.body)).toBe(200)
        expect(doctorRows()).toHaveLength(0)
      })

      it('is none when a line with no doctor is sent as no doctor', async () => {
        const scaling = await newService({ amount: 30000 })
        const { invoiceId, lines } = await doctorEstimate([
          { service: scaling, specialistId: null },
        ])

        await confirm(invoiceId, { lineDoctors: { [lines[0].id]: null }, payments: [] })

        expect(doctorRows()).toHaveLength(0)
      })

      it('is none without lineDoctors', async () => {
        const first = await newSpecialist(40)
        const scaling = await newService({ amount: 30000 })
        const { invoiceId } = await doctorEstimate([{ service: scaling, specialistId: first }])

        const r = await confirm(invoiceId, { payments: [] })

        expect(r.status, JSON.stringify(r.body)).toBe(200)
        expect(doctorRows()).toHaveLength(0)
      })

      it('is none for a line left out of the confirm: it is split off with the doctor it had', async () => {
        const first = await newSpecialist(40)
        const second = await newSpecialist(30)
        const scaling = await newService({ amount: 30000 })
        const whitening = await newService({ amount: 20000 })
        const { invoiceId, lines } = await doctorEstimate([
          { service: scaling, specialistId: first },
          { service: whitening, specialistId: first },
        ])

        const r = await confirm(invoiceId, {
          acceptedLineItemIds: [lines[0].id],
          lineDoctors: { [lines[1].id]: second },
          payments: [],
        })

        expect(r.status, JSON.stringify(r.body)).toBe(200)
        expect(doctorRows()).toHaveLength(0)
      })

      it('is none when the confirm is refused part-way, and the line changed before the refusal keeps its doctor', async () => {
        const first = await newSpecialist(40)
        const second = await newSpecialist(30)
        const scaling = await newService({ amount: 30000 })
        const whitening = await newService({ amount: 20000 })
        const { invoiceId, lines } = await doctorEstimate([
          { service: scaling, specialistId: first },
          { service: whitening, specialistId: first },
        ])

        // The first line is a valid change; the second names a doctor that does not exist. The lines are
        // handled in line order, so the first is already updated when the second is refused.
        const r = await confirm(invoiceId, {
          lineDoctors: { [lines[0].id]: second, [lines[1].id]: randomUUID() },
          payments: [],
        })

        expect(r.status).toBe(400)
        expect(doctorRows()).toHaveLength(0)
        const [draft] = await db.select().from(invoices).where(eq(invoices.id, invoiceId))
        expect(draft.status).toBe('draft')
        const after = await db
          .select()
          .from(invoiceLines)
          .where(eq(invoiceLines.invoiceId, invoiceId))
          .orderBy(invoiceLines.lineNumber)
        expect(after.map((line) => line.specialistId)).toEqual([first, first])
      })
    })

    it('lineDoctors naming a line of another visit or no line → 400; naming a line left out of this confirm is ignored', async () => {
      const doctor = await newSpecialist(40)
      const other = await newSpecialist(30)
      const scaling = await newService({ amount: 30000 })
      const whitening = await newService({ amount: 20000 })
      const mine = await doctorEstimate([
        { service: scaling, specialistId: doctor },
        { service: whitening, specialistId: doctor },
      ])
      const [otherPatient] = await db
        .insert(patients)
        .values({
          name: `IT Confirm ${TAG}-${++count}`,
          dob: new Date('1990-01-01'),
          gender: 'other',
        })
        .returning({ id: patients.id })
      const theirs = await doctorEstimate(
        [{ service: scaling, specialistId: doctor }],
        otherPatient.id
      )

      const refused: Array<[string, unknown]> = [
        ['a line of another estimate', { [theirs.lines[0].id]: other }],
        ['a line that does not exist', { [randomUUID()]: other }],
        ['a doctor that does not exist', { [mine.lines[0].id]: randomUUID() }],
        ['a list instead of a map', [mine.lines[0].id]],
        ['a doctor that is not an id', { [mine.lines[0].id]: 7 }],
      ]
      for (const [what, lineDoctors] of refused) {
        const r = await confirm(mine.invoiceId, { lineDoctors, payments: [] })
        expect(r.status, what).toBe(400)
        // A sentence the cashier can read, never the database's words.
        expect(typeof r.body.error, what).toBe('string')
        expect(String(r.body.error), what).not.toMatch(
          /violates|foreign key|constraint|Failed query/i
        )
      }

      // None of that changed anything: still a draft with no entry, every line with its doctor, no commission.
      const [draft] = await db.select().from(invoices).where(eq(invoices.id, mine.invoiceId))
      expect(draft.status).toBe('draft')
      expect(draft.journalEntryId).toBeNull()
      expect((await linesOf(mine.invoiceId)).map((l) => l.specialistId)).toEqual([doctor, doctor])
      expect((await linesOf(theirs.invoiceId))[0].specialistId).toBe(doctor)
      expect(await commissionsOf(mine.invoiceId)).toHaveLength(0)

      // A line the cashier left out of this confirm is not an error: it is split off as it was.
      const r = await confirm(mine.invoiceId, {
        acceptedLineItemIds: [mine.lines[0].id],
        lineDoctors: { [mine.lines[1].id]: other },
        payments: [],
      })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      const [leftOut] = await db
        .select()
        .from(invoiceLines)
        .where(eq(invoiceLines.id, mine.lines[1].id))
      expect(leftOut.invoiceId).not.toBe(mine.invoiceId)
      expect(leftOut.specialistId).toBe(doctor)
    })

    it('split at confirm moves the lines with their doctor', async () => {
      const first = await newSpecialist(40)
      const second = await newSpecialist(30)
      const scaling = await newService({ amount: 30000 })
      const whitening = await newService({ amount: 20000 })
      const est = await doctorEstimate([
        { service: scaling, specialistId: first },
        { service: whitening, specialistId: second },
      ])

      const r = await confirm(est.invoiceId, {
        acceptedLineItemIds: [est.lines[0].id],
        payments: [],
      })

      expect(r.status, JSON.stringify(r.body)).toBe(200)
      const [splitOff] = await db
        .select()
        .from(invoices)
        .where(and(eq(invoices.patientId, patientId), ne(invoices.id, est.invoiceId)))
      const moved = await linesOf(splitOff.id)
      expect(moved).toHaveLength(1)
      expect(moved[0]).toMatchObject({ id: est.lines[1].id, specialistId: second })
      // The confirmed invoice kept its own line and its own doctor, and accrued for that one alone.
      expect((await linesOf(est.invoiceId)).map((l) => l.specialistId)).toEqual([first])
      expect((await commissionsOf(est.invoiceId)).map((c) => c.specialistId)).toEqual([first])
      expect(await commissionsOf(splitOff.id)).toHaveLength(0)

      // Confirmed later, the split-off draft accrues for ITS line's doctor.
      const later = await confirm(splitOff.id, { payments: [] })
      expect(later.status, JSON.stringify(later.body)).toBe(200)
      const accrued = await commissionsOf(splitOff.id)
      expect(accrued).toHaveLength(1)
      expect(accrued[0]).toMatchObject({ specialistId: second, commissionAmount: 6000 })
    })

    it("changing a line's doctor never changes the price or the invoice total", async () => {
      const first = await newSpecialist(40)
      const second = await newSpecialist(30)
      const scaling = await newService({ amount: 30000 })
      const whitening = await newService({ amount: 20000 })
      const est = await doctorEstimate([
        { service: scaling, specialistId: first, discountPct: 10 },
        { service: whitening, specialistId: first },
      ])
      const priceOf = (l: (typeof est.lines)[number]) => ({
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        lineSubtotal: l.lineSubtotal,
        discountAmount: l.discountAmount,
        lineAfterDiscount: l.lineAfterDiscount,
        taxAmount: l.taxAmount,
        lineTotal: l.lineTotal,
      })
      const totalsOf = (inv: typeof invoices.$inferSelect) => ({
        subtotal: inv.subtotal,
        discountTotal: inv.discountTotal,
        taxTotal: inv.taxTotal,
        total: inv.total,
      })
      const [before] = await db.select().from(invoices).where(eq(invoices.id, est.invoiceId))

      const r = await confirm(est.invoiceId, {
        lineDoctors: { [est.lines[0].id]: second, [est.lines[1].id]: null },
        payments: [],
      })

      expect(r.status, JSON.stringify(r.body)).toBe(200)
      const [after] = await db.select().from(invoices).where(eq(invoices.id, est.invoiceId))
      expect(totalsOf(after)).toEqual(totalsOf(before))
      expect(after.total).toBe(before.total)
      expect((await linesOf(est.invoiceId)).map(priceOf)).toEqual(est.lines.map(priceOf))
    })

    it('a doctor given to a Consultation line at confirm still earns nothing from it', async () => {
      const first = await newSpecialist(40)
      const second = await newSpecialist(30)
      const consultation = await newService({ amount: 15000, earnsCommission: false })
      const est = await doctorEstimate([{ service: consultation, specialistId: first }])

      const r = await confirm(est.invoiceId, {
        lineDoctors: { [est.lines[0].id]: second },
        payments: [],
      })

      expect(r.status, JSON.stringify(r.body)).toBe(200)
      const [line] = await linesOf(est.invoiceId)
      expect(line.specialistId).toBe(second)
      expect(line.commissionRate).toBe(0)
      expect(await commissionsOf(est.invoiceId)).toHaveLength(0)
    })

    it('confirming without lineDoctors keeps the doctors the lines have, and accrues for them', async () => {
      const first = await newSpecialist(40)
      const scaling = await newService({ amount: 30000 })
      const est = await doctorEstimate([{ service: scaling, specialistId: first }])

      const r = await confirm(est.invoiceId, { payments: [] })

      expect(r.status, JSON.stringify(r.body)).toBe(200)
      expect((await linesOf(est.invoiceId))[0].specialistId).toBe(first)
      expect((await commissionsOf(est.invoiceId)).map((c) => c.commissionAmount)).toEqual([12000])
    })
  })

  // Review focus: a payment plan made from an estimate reuses the estimate's lines. The commission is
  // recognised when the invoice is issued, once, whichever comes first: the confirm or the plan.
  describe('a payment plan made from an estimate', () => {
    const planFrom = (invoiceId: string) =>
      createPlan(
        db,
        {
          patientId,
          totalAmount: 0,
          scheduleType: 'flexible',
          startDate: new Date(),
          sourceInvoiceId: invoiceId,
        },
        adminUserId
      )

    it('a payment plan made from an estimate accrues once (at issue), not twice', async () => {
      const doctor = await newSpecialist(40)
      const scaling = await newService({ amount: 30000 })

      // The estimate is confirmed (issued, accrued), then the plan is made from it.
      const confirmedFirst = await doctorEstimate([{ service: scaling, specialistId: doctor }])
      const r = await confirm(confirmedFirst.invoiceId, { payments: [] })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      expect(await commissionsOf(confirmedFirst.invoiceId)).toHaveLength(1)
      const afterConfirm = await planFrom(confirmedFirst.invoiceId)
      expect(afterConfirm.invoice.id).toBe(confirmedFirst.invoiceId)
      expect(afterConfirm.invoice.status).toBe('issued')
      expect(await commissionsOf(confirmedFirst.invoiceId)).toHaveLength(1)

      // The plan is made from a draft estimate and issues it: the plan route's own order of events.
      const planFirst = await doctorEstimate([{ service: scaling, specialistId: doctor }])
      const converted = await planFrom(planFirst.invoiceId)
      expect(converted.invoice.id).toBe(planFirst.invoiceId)
      expect(converted.invoice.status).toBe('draft')
      expect(await commissionsOf(planFirst.invoiceId)).toHaveLength(0)
      await issueInvoice(db, converted.invoice.id, adminUserId)
      const accrued = await commissionsOf(planFirst.invoiceId)
      expect(accrued).toHaveLength(1)
      expect(accrued[0]).toMatchObject({ specialistId: doctor, commissionAmount: 12000 })
      // The estimate's line is the plan's line: no second line, no second row.
      expect(await linesOf(planFirst.invoiceId)).toHaveLength(1)
    })
  })
})

// The DB-backed half of the 0240 test (the SQL text is pinned DB-free in tests/unit/commission-columns-
// migration.test.ts): the migration's own UPDATE, run on real rows. It runs in a transaction that is
// always rolled back, so the owner's services are never touched, and it runs only the UPDATE: the
// column already exists.
describe.skipIf(skip)('migration 0240 on rows (rolled back)', () => {
  const FILE = resolve(__dirname, '../../migrations/0240_services_earns_commission.sql')
  const update = readFileSync(FILE, 'utf8')
    .split('--> statement-breakpoint')
    .map((chunk) =>
      chunk
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim()
    )
    .find((statement) => statement.startsWith('UPDATE '))

  const ROWS: Array<{ category: string; name: string; staysOn: boolean }> = [
    { category: 'xray', name: 'IT T83 Bitewing X-ray', staysOn: false },
    { category: 'lab', name: 'IT T83 Crown from the lab', staysOn: false },
    { category: 'clinic', name: 'Consultation', staysOn: false },
    { category: 'clinic', name: 'consultation', staysOn: false },
    { category: 'clinic', name: '  CONSULTATION ', staysOn: false },
    { category: 'insurance', name: 'Consultation', staysOn: false },
    { category: 'clinic', name: 'Initial consultation', staysOn: true },
    { category: 'clinic', name: 'Consultation fee', staysOn: true },
    { category: 'clinic', name: 'Consult', staysOn: true },
    { category: 'clinic', name: 'IT T83 Root canal', staysOn: true },
    { category: 'insurance', name: 'IT T83 Scaling', staysOn: true },
  ]

  it('migration 0240 applied to rows: xray, lab and a service named exactly "Consultation" (any case, spaces around it) go off; every other service stays on', async () => {
    if (!update) throw new Error('0240 has no UPDATE statement')
    await withRollback(async (tx) => {
      const users = await tx.execute<{ id: string }>(sql`SELECT id FROM "user" LIMIT 1`)
      const userId = users.rows[0]?.id
      if (!userId) throw new Error('No rows in "user" — run `pnpm --filter backend seed:admin`')
      const inserted = await tx
        .insert(services)
        .values(
          ROWS.map((r) => ({
            category: r.category,
            name: r.name,
            amount: 10000,
            earnsCommission: true,
            status: 'active',
            createdById: userId,
          }))
        )
        .returning({ id: services.id, name: services.name, category: services.category })

      await tx.execute(sql.raw(update))

      const after = await tx
        .select({ id: services.id, earns: services.earnsCommission })
        .from(services)
        .where(
          inArray(
            services.id,
            inserted.map((s) => s.id)
          )
        )
      const earns = new Map(after.map((s) => [s.id, s.earns]))
      for (const [i, row] of ROWS.entries()) {
        expect(earns.get(inserted[i].id), `${row.category} "${row.name}"`).toBe(row.staysOn)
      }
    })
  })

  it('a second run changes nothing: only services that still earn are touched', async () => {
    if (!update) throw new Error('0240 has no UPDATE statement')
    await withRollback(async (tx) => {
      await tx.execute(sql.raw(update))
      const switchedOff = await tx.execute<{ id: string }>(
        sql`SELECT id FROM services WHERE NOT "earnsCommission"`
      )
      const again = await tx.execute(sql.raw(update))
      expect(again.rowCount).toBe(0)
      const stillOff = await tx.execute<{ id: string }>(
        sql`SELECT id FROM services WHERE NOT "earnsCommission"`
      )
      expect(stillOff.rows.map((r) => r.id).sort()).toEqual(
        switchedOff.rows.map((r) => r.id).sort()
      )
    })
  })
})
