/**
 * Shared fixture builders for the finance integration tests.
 *
 * Two flavours:
 *  - The `withRollback`-friendly builders (`makePatient`, `makeDraftInvoice`,
 *    …) just INSERT into the supplied tx handle; the sandbox transaction rolls
 *    everything back, so they never touch the shared dev DB.
 *  - `withCommittedFixtures` is for the few tests that genuinely need two
 *    concurrent transactions to SEE the same rows (the C3 lost-update proof).
 *    It COMMITS its fixtures, runs the test, then deletes exactly what it
 *    created in a `finally` — patient delete cascades invoices/payments/
 *    allocations/wallets; journal entries are tracked and deleted explicitly
 *    because they don't cascade.
 */

import { randomUUID } from 'node:crypto'
import { eq, inArray, or, sql } from 'drizzle-orm'
import type { DB } from '../../src/db'
import {
  appointments,
  clinicChairs,
  doctors,
  invoiceLines,
  invoices,
  journalEntries,
  journalLines,
  patients,
  services,
  specialists,
  treatmentTypes,
} from '../../src/db/schema'
import { INVOICE_NUMBER_LOCK_KEY } from '../../src/lib/ledger-service'
import { getTestDb } from './_setup'

/** Any existing staff user id — needed for the many `created_by` FKs. */
export async function anyUserId(tx: DB): Promise<string> {
  const r = await tx.execute<{ id: string }>(sql`SELECT id FROM "user" LIMIT 1`)
  const id = r.rows[0]?.id
  if (!id) throw new Error('integration fixtures need at least one row in "user"')
  return id
}

/** Look up a seeded Chart-of-Accounts account id by code. */
export async function accountIdByCode(tx: DB, code: string): Promise<string> {
  const r = await tx.execute<{ id: string }>(
    sql`SELECT id FROM accounts WHERE code = ${code} LIMIT 1`
  )
  const id = r.rows[0]?.id
  if (!id) throw new Error(`account ${code} is not seeded in the dev DB`)
  return id
}

/** A unique-enough invoice number so parallel test workers never collide. */
export function uniqueDocNumber(prefix: string): string {
  return `${prefix}-IT-${randomUUID().slice(0, 12)}`
}

export async function makePatient(tx: DB, name = 'IT Patient'): Promise<string> {
  const [p] = await tx
    .insert(patients)
    .values({ name, dob: new Date('1990-01-01'), gender: 'other' })
    .returning()
  return p.id
}

export async function makeSpecialist(
  tx: DB,
  opts: { commissionRate?: number; whtRate?: number } = {}
): Promise<string> {
  const [s] = await tx
    .insert(specialists)
    .values({
      name: 'IT Specialist',
      defaultCommissionRate: opts.commissionRate ?? 10,
      withholdingTaxRate: opts.whtRate ?? 0,
    })
    .returning()
  return s.id
}

/** A `doctors` row (linked via a fresh specialist) — needed for appointments.doctorId. */
export async function makeDoctor(tx: DB): Promise<string> {
  const specialistId = await makeSpecialist(tx)
  const [d] = await tx.insert(doctors).values({ specialistId, specialty: 'General' }).returning()
  return d.id
}

export async function makeAppointment(
  tx: DB,
  opts: {
    patientId: string
    doctorId: string
    status?: string
    date?: Date
    durationMinutes?: number
    chairId?: string | null
  }
): Promise<string> {
  const [a] = await tx
    .insert(appointments)
    .values({
      patientId: opts.patientId,
      doctorId: opts.doctorId,
      date: opts.date ?? new Date(),
      durationMinutes: opts.durationMinutes ?? 30,
      status: opts.status ?? 'scheduled',
      type: 'consultation',
      chairId: opts.chairId ?? null,
    })
    .returning()
  return a.id
}

/** A `clinic_chairs` row. */
export async function makeChair(tx: DB, name = 'IT Chair'): Promise<string> {
  const [c] = await tx.insert(clinicChairs).values({ name }).returning()
  return c.id
}

/**
 * Insert a DRAFT invoice with a single line. Call `issueInvoice` to commit it
 * to the GL. Returns the invoice id and its line id.
 */
export async function makeDraftInvoice(
  tx: DB,
  opts: {
    patientId: string
    userId: string
    amount: number
    revenueAccountId: string
    specialistId?: string
    commissionRate?: number
    deferRevenue?: boolean
  }
): Promise<{ invoiceId: string; invoiceLineId: string; invoiceNumber: string }> {
  const invoiceNumber = uniqueDocNumber('INV')
  const [inv] = await tx
    .insert(invoices)
    .values({
      invoiceNumber,
      patientId: opts.patientId,
      type: 'one_time',
      status: 'draft',
      amount: 0,
      paidAmount: 0,
      createdBy: opts.userId,
    })
    .returning()
  const [line] = await tx
    .insert(invoiceLines)
    .values({
      invoiceId: inv.id,
      lineNumber: 1,
      description: 'IT line',
      quantity: 1,
      unitPrice: opts.amount,
      lineSubtotal: opts.amount,
      lineAfterDiscount: opts.amount,
      lineTotal: opts.amount,
      revenueAccountId: opts.revenueAccountId,
      specialistId: opts.specialistId ?? null,
      commissionRate: opts.commissionRate ?? null,
      deferRevenue: opts.deferRevenue ?? false,
    })
    .returning()
  return { invoiceId: inv.id, invoiceLineId: line.id, invoiceNumber }
}

/** A catalogue service and the treatment type it bills under. */
export type CatalogService = { serviceId: string; treatmentTypeId: string; name: string }

/**
 * A priced catalogue service under a treatment type of its own (the type carries the ADA group that
 * picks the revenue account: Diagnostic → 4100, Restorative → 4120, …). `amount` is PESEWAS.
 *
 * On a `withRollback` handle it vanishes with the sandbox. On the live `db` it is COMMITTED: delete it
 * with `deleteCatalogServices` once the patient's invoices are gone (an invoice line keeps pointing
 * at the service until the patient is deleted), and sweep `IT Service %` / `it-%` in `beforeAll` for
 * a run that was killed half-way.
 */
export async function makeCatalogService(
  db: DB,
  opts: {
    userId: string
    amount: number
    adaGroup?: string
    /** Appended to `IT Service ` — the prefix `sweepLeakedCatalogServices` looks for. */
    nameSuffix?: string
    taxStatus?: string
    /** Stacked taxes (`tax_configurations` ids): their rates add up, and win over `taxStatus`. */
    taxIds?: string[]
    discountEligible?: boolean
    isActive?: boolean
    /** The application type the service bills against, and the price of each unit after the first. */
    scopeId?: string | null
    additionalUnitPrice?: number | null
    /** Whether a line for it pays the doctor commission (0240); on unless said otherwise. */
    earnsCommission?: boolean
    /** The catalogue it is in ('clinic' unless said otherwise); X-ray and lab earn nothing. */
    category?: string
  }
): Promise<CatalogService> {
  const [tt] = await db
    .insert(treatmentTypes)
    .values({ name: `it-${randomUUID().slice(0, 10)}`, adaGroup: opts.adaGroup ?? 'Diagnostic' })
    .returning()
  const name = `IT Service ${opts.nameSuffix ?? randomUUID().slice(0, 6)}`
  const [svc] = await db
    .insert(services)
    .values({
      category: opts.category ?? 'clinic',
      name,
      amount: opts.amount,
      treatmentTypeId: tt.id,
      taxStatus: opts.taxStatus ?? 'exempt',
      taxIds: opts.taxIds ?? [],
      discountEligible: opts.discountEligible ?? true,
      isActive: opts.isActive ?? true,
      scopeId: opts.scopeId ?? null,
      additionalUnitPrice: opts.additionalUnitPrice ?? null,
      earnsCommission: opts.earnsCommission ?? true,
      status: 'active',
      createdById: opts.userId,
    })
    .returning()
  return { serviceId: svc.id, treatmentTypeId: tt.id, name }
}

/** Delete committed catalogue services (and their treatment types) made by `makeCatalogService`. */
export async function deleteCatalogServices(
  db: DB,
  rows: Array<{ serviceId: string; treatmentTypeId: string }>
): Promise<void> {
  if (rows.length === 0) return
  await db.delete(services).where(
    inArray(
      services.id,
      rows.map((r) => r.serviceId)
    )
  )
  await db.delete(treatmentTypes).where(
    inArray(
      treatmentTypes.id,
      rows.map((r) => r.treatmentTypeId)
    )
  )
}

/**
 * Hold the invoice-number lock (`generateInvoiceNumber`'s advisory lock, keyed by the very constant it
 * uses) from a connection of its own, and return the function that lets it go. Tests use it through
 * `raceBehindInvoiceNumberLock`.
 */
export async function holdInvoiceNumberLock(): Promise<() => Promise<void>> {
  const db = getTestDb()
  let open!: () => void
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  let held!: () => void
  const isHeld = new Promise<void>((resolve) => {
    held = resolve
  })
  const holder = db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${INVOICE_NUMBER_LOCK_KEY}))`)
    held()
    await opened
  })
  // If the lock could not be taken, do not hang: the test then runs without the gate and says so itself.
  holder.catch(() => held())
  await isHeld
  return async () => {
    open()
    await holder
  }
}

/**
 * Wait until `count` sessions of this database are blocked on a lock (`pg_stat_activity`: `wait_event_type`
 * is 'Lock'), polling every 25 ms. Throws after `timeoutMs`, naming what it saw, so a gate that no longer
 * gates is a loud failure and never a silent pass.
 */
export async function waitForBlockedSessions(count: number, timeoutMs = 10_000): Promise<void> {
  const db = getTestDb()
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const r = await db.execute<{ n: string }>(sql`
      SELECT count(*) AS n FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'`)
    const blocked = Number(r.rows[0]?.n ?? 0)
    if (blocked >= count) return
    if (Date.now() > deadline) {
      throw new Error(
        `Expected ${count} sessions blocked on a lock within ${timeoutMs} ms, saw ${blocked}: ` +
          'the requests never reached the invoice-number lock (is it still the lock generateInvoiceNumber takes?)'
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

/**
 * Send the requests of a double click while the invoice-number lock is held from outside, and let them go
 * only once `blocked` sessions are provably waiting on a lock — then return what they answered.
 *
 * Two requests that start together may or may not overlap, depending on how quickly each gets a
 * connection, so a test of a double click cannot rely on them doing so. While the lock is held, every
 * request that is about to raise an invoice stops at the same point — after it has read the visit — and
 * cannot commit. Without a lock on the visit's row, both requests stand at the invoice-number lock (two
 * sessions waiting); with one, the first stands there and the second waits for the visit's row (also two
 * sessions waiting on a lock, a different one). Either way the gate opens when the second request is
 * stuck, never after a guessed delay; whether the second one then raises a second invoice depends only on
 * whether the visit's row was locked (or its status re-read) before the gate.
 *
 * The gate is released on every path, including a timeout, and the requests are settled before an error
 * is rethrown, so nothing is left waiting or rejecting unobserved.
 */
export async function raceBehindInvoiceNumberLock<T>(
  send: () => Array<Promise<T>>,
  blocked = 2
): Promise<T[]> {
  const openGate = await holdInvoiceNumberLock()
  let requests: Array<Promise<T>> = []
  try {
    requests = send()
    await waitForBlockedSessions(blocked)
  } catch (error) {
    await openGate()
    await Promise.allSettled(requests)
    throw error
  }
  await openGate()
  return Promise.all(requests)
}

/** Defensive sweep for a killed run: committed catalogue fixtures nobody deleted. */
export async function sweepLeakedCatalogServices(db: DB): Promise<void> {
  const stale = await db.execute<{ id: string; tt: string | null }>(
    sql`SELECT id, "treatmentTypeId" AS tt FROM services WHERE name LIKE 'IT Service %'`
  )
  await deleteCatalogServices(
    db,
    stale.rows
      .filter((r) => r.tt)
      .map((r) => ({ serviceId: r.id, treatmentTypeId: r.tt as string }))
  )
}

/**
 * Defensive sweep: delete any `IT %` patient (and the journal entries traceable
 * to its documents) left behind by a previous *aborted* run — a vitest timeout
 * can kill a `withCommittedFixtures` test before its `finally` cleanup runs.
 * Call from `beforeAll` in any committed-fixture test file so each run starts
 * clean. Safe to run repeatedly; only touches `IT %`-named patients.
 */
export async function sweepLeakedFixtures(): Promise<void> {
  const db = getTestDb()
  const leaked = await db.execute<{ id: string }>(
    sql`SELECT id FROM patients WHERE name LIKE 'IT %'`
  )
  for (const { id } of leaked.rows) {
    const docs = await db.execute<{ id: string }>(
      sql`SELECT id FROM invoices WHERE "patientId" = ${id}
          UNION
          SELECT id FROM payments WHERE "patientId" = ${id} OR party_id = ${id}`
    )
    const docIds = docs.rows.map((d) => d.id)
    if (docIds.length > 0) {
      const entries = await db.execute<{ id: string }>(
        sql`SELECT id FROM journal_entries WHERE source_doc_id IN (${sql.join(docIds, sql`, `)})`
      )
      const ids = await withReversals(
        db,
        entries.rows.map((e) => e.id)
      )
      if (ids.length > 0) {
        await db.delete(journalLines).where(inArray(journalLines.entryId, ids))
        await db
          .update(journalEntries)
          .set({ reversesEntryId: null })
          .where(inArray(journalEntries.reversesEntryId, ids))
        await db.delete(journalEntries).where(inArray(journalEntries.id, ids))
      }
    }
    await db.delete(patients).where(eq(patients.id, id))
  }
}

/**
 * `ids` plus the entries that reverse them. A reversal's source document is the entry it reverses,
 * so it is not found through the patient's invoices and payments. Left behind, it outlives the
 * original it undoes (a phantom reversal in the ledger) and keeps its author from ever being
 * deleted: `deleteLoginUsers` then bans the fixture user instead, one per run.
 */
async function withReversals(db: DB, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return ids
  const reversals = await db
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(
      or(inArray(journalEntries.reversesEntryId, ids), inArray(journalEntries.sourceDocId, ids))
    )
  return [...new Set([...ids, ...reversals.map((r) => r.id)])]
}

/**
 * Run `fn` against the shared dev DB with COMMITTED fixtures so that genuinely
 * concurrent transactions can see them. `fn` receives the live `db` plus a
 * `track()` callback — register every journal-entry id created during the test
 * so it can be cleaned up (journal entries don't cascade from the patient).
 *
 * Cleanup always runs, even if `fn` throws.
 */
export async function withCommittedFixtures<T>(
  setup: (db: DB) => Promise<{ patientId: string }>,
  fn: (ctx: { db: DB; patientId: string; trackEntry: (id: string) => void }) => Promise<T>
): Promise<T> {
  const db = getTestDb()
  const entryIds = new Set<string>()
  const { patientId } = await setup(db)
  try {
    return await fn({ db, patientId, trackEntry: (id) => entryIds.add(id) })
  } finally {
    // Journal entries first (no cascade), then the patient (cascades the rest).
    if (entryIds.size > 0) {
      const ids = await withReversals(db, [...entryIds])
      await db.delete(journalLines).where(inArray(journalLines.entryId, ids))
      // A reversal entry references its original via reverses_entry_id — null
      // those refs out before deleting the tracked entries themselves.
      await db
        .update(journalEntries)
        .set({ reversesEntryId: null })
        .where(inArray(journalEntries.reversesEntryId, ids))
      await db.delete(journalEntries).where(inArray(journalEntries.id, ids))
    }
    await db.delete(patients).where(eq(patients.id, patientId))
  }
}
