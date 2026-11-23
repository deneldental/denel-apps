// Patient-case helpers shared by every path that creates a treatment plan.
//
// A treatment plan is always the clinical content of a *case*: the case number
// (CASE-00001) is the identifier staff quote to each other and to the patient,
// while the plan's free-typed title is internal shorthand. So every plan gets a
// case, created alongside it — no plan is left without a case id.

import { CLINIC_TIME_ZONE, zonedStartOfDay } from '@denel/utils'
import { and, desc, eq, gte, isNull, lt, or, sql } from 'drizzle-orm'
import type { DB } from '../db'
import { appointments, caseStages, patientCases } from '../db/schema'
import { isUniqueViolation } from './pg-errors'

const CASE_PREFIX = 'CASE-'
const CASE_DIGITS = 5
/**
 * Numbers to try before giving up. Writers that picked the same number race for it and one wins per
 * round, so N writers at the same moment need up to N rounds; a clinic has a handful of people
 * opening cases at once, so twelve leaves room to spare.
 */
const CASE_NUMBER_ATTEMPTS = 12

/**
 * Next free case number.
 *
 * Derived from the highest numeric suffix already in the table rather than a
 * row count: counting breaks the moment a case is deleted (the next insert
 * reuses a taken number and trips the unique index).
 */
export async function nextCaseNumber(db: DB): Promise<string> {
  const [row] = await db
    .select({
      max: sql<number>`COALESCE(MAX(NULLIF(REGEXP_REPLACE("caseNumber", '[^0-9]', '', 'g'), '')::bigint), 0)::int`,
    })
    .from(patientCases)
  return `${CASE_PREFIX}${String((row?.max ?? 0) + 1).padStart(CASE_DIGITS, '0')}`
}

export type EnsuredCase = { id: string; caseNumber: string }

/** How the next number is chosen. A test passes its own to manufacture a collision. */
export type NextCaseNumber = (db: DB) => Promise<string>

/**
 * Insert a case under the next free number, trying again with a fresh number when another writer
 * takes it first.
 *
 * Two things have to be right for that retry to work at all, and the first version had neither:
 *
 *   1. Detecting the collision. Drizzle wraps the driver's error, so the SQLSTATE is on
 *      `err.cause`, not `err.code` (see lib/pg-errors.ts).
 *   2. Surviving it. A failed INSERT aborts the surrounding Postgres transaction, so every
 *      statement after it would fail with "current transaction is aborted". Each attempt therefore
 *      runs in its own SAVEPOINT (a transaction of its own when `db` is the pool); a collision rolls
 *      back to it and leaves the caller's transaction intact. The number is read inside the attempt,
 *      so the next one sees whatever the winner committed.
 *
 * Only a unique violation is retried; any other failure surfaces at once.
 */
export async function insertCase(
  db: DB,
  values: Omit<typeof patientCases.$inferInsert, 'caseNumber'>,
  nextNumber: NextCaseNumber = nextCaseNumber
): Promise<typeof patientCases.$inferSelect> {
  let lastError: unknown
  for (let attempt = 0; attempt < CASE_NUMBER_ATTEMPTS; attempt++) {
    try {
      return await db.transaction(async (savepoint) => {
        const caseNumber = await nextNumber(savepoint as unknown as DB)
        const [created] = await savepoint
          .insert(patientCases)
          .values({ ...values, caseNumber })
          .returning()
        return created
      })
    } catch (err) {
      if (!isUniqueViolation(err)) throw err
      lastError = err
    }
  }
  throw lastError
}

/**
 * The case for a treatment plan — reused if one already points at the plan,
 * created otherwise.
 *
 * `caseNumber` is unique, so a concurrent insert can lose the race; `insertCase` retries
 * with a fresh number instead of failing the plan write.
 */
export async function ensureCaseForPlan(
  db: DB,
  args: { planId: string; patientId: string; createdById?: string | null },
  nextNumber: NextCaseNumber = nextCaseNumber
): Promise<EnsuredCase> {
  const [existing] = await db
    .select({ id: patientCases.id, caseNumber: patientCases.caseNumber })
    .from(patientCases)
    .where(eq(patientCases.planId, args.planId))
    .limit(1)
  if (existing) return existing

  const created = await insertCase(
    db,
    {
      patientId: args.patientId,
      planId: args.planId,
      status: 'open',
      createdById: args.createdById ?? null,
    },
    nextNumber
  )
  return { id: created.id, caseNumber: created.caseNumber }
}

/**
 * Attach a freshly created plan to an existing (open) case that has no plan
 * yet, so a plan authored from inside a case doesn't spawn a second case
 * number for the same episode of care. Returns the linked case, or null when
 * the case already carries a different plan (caller should create a new case).
 */
export async function linkPlanToCase(
  db: DB,
  args: { caseId: string; planId: string }
): Promise<EnsuredCase | null> {
  const [linked] = await db
    .update(patientCases)
    .set({ planId: args.planId, updatedAt: new Date() })
    .where(and(eq(patientCases.id, args.caseId), isNull(patientCases.planId)))
    .returning({ id: patientCases.id, caseNumber: patientCases.caseNumber })
  return linked ?? null
}

// ── One visit, one case (Task 8.15, P2-17) ──────────────────────────────────────
//
// Nothing ties a case to a visit: `patient_cases` has no appointment column, and a stage only carries
// the day it belongs to (`visitDate`). "The visit's case" is therefore the patient's case of the
// visit's clinic day, and the rules below are the whole definition of it.

const CLINIC_DAY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: CLINIC_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** The clinic's calendar day of an instant as `YYYY-MM-DD` (Africa/Accra), whatever zone the server runs in. */
export function clinicDayOf(value: Date): string {
  return CLINIC_DAY_FMT.format(value)
}

/**
 * The instants a clinic day (`YYYY-MM-DD`) starts and ends, `[start, end)`. Accra has no daylight saving: a day
 * is 24 hours. Built from noon UTC of that day, so neither the server's zone nor the milliseconds of the
 * clock come into it.
 */
export function clinicDayBounds(day: string): { start: Date; end: Date } {
  const start = zonedStartOfDay(new Date(`${day}T12:00:00.000Z`))
  return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000) }
}

/**
 * The clinic day a plan made from an estimate belongs to: the day of the visit the estimate is for, else the
 * day of `fallback` (the estimate has no visit, or its visit is gone). The one place the two callers that join
 * a plan to the visit's case work it out (`POST /api/worklist/:id/confirm`, with today as the fallback, and
 * `POST /api/treatment-plans/from-invoice`, with the day the invoice was issued), so they cannot drift apart.
 */
export async function visitClinicDay(
  db: DB,
  appointmentId: string | null | undefined,
  fallback: Date
): Promise<string> {
  if (!appointmentId) return clinicDayOf(fallback)
  const [visit] = await db
    .select({ date: appointments.date })
    .from(appointments)
    .where(eq(appointments.id, appointmentId))
    .limit(1)
  return clinicDayOf(visit?.date ?? fallback)
}

/** SQL: the case holds a live (not removed) stage, dated `day` when one is given. */
function holdsLiveStage(day?: string) {
  const onDay = day ? sql` AND ${caseStages.visitDate} = ${day}` : sql``
  return sql`EXISTS (SELECT 1 FROM ${caseStages} WHERE ${caseStages.caseId} = ${patientCases.id} AND ${caseStages.deletedAt} IS NULL${onDay})`
}

/** Drizzle's transaction handle can be rolled back; the database itself cannot (how `invoiceAndPay` tells them apart). */
function assertInTransaction(db: DB): void {
  if (typeof (db as unknown as { rollback?: unknown }).rollback !== 'function') {
    throw new Error(
      "A patient's cases must be opened or joined inside a transaction: hand over the transaction handle, not the database (the turn's lock belongs to the transaction)"
    )
  }
}

/**
 * Whoever opens or fills a patient's case of the day takes turns (a transaction-scoped lock on the
 * patient): the doctor's "New case" and a plan joining the visit's case look at the same cases, and
 * without the turn each could decide "there is none" and make one, which is the second case this
 * rule exists to prevent. The lock is the transaction's, gone at its commit; handed the database
 * instead, the lock would be gone at the end of its own statement, so that is refused.
 */
export async function takeTurnOnPatientCases(db: DB, patientId: string): Promise<void> {
  assertInTransaction(db)
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`patient-case:${patientId}`}))`)
}

/**
 * The case a plan made from an estimate belongs to. In this order:
 *
 *   1. the case that already points at the plan;
 *   2. the patient's NEWEST case that is open, not deleted, holds no plan yet, and was created on
 *      `visitDay` (the clinic day of the visit) or holds a live stage dated that day, adopted with
 *      `linkPlanToCase` (its `planId IS NULL` guard is what makes a race safe: the loser looks at the
 *      next candidate);
 *   3. otherwise a new case, as `ensureCaseForPlan` always did.
 *
 * A case that holds a plan, a closed or deleted one, and an older one with nothing written on that
 * day are never adopted. `ensureCaseForPlan` itself is unchanged: its callers that have no visit
 * (`POST /api/treatment-plans`, a plan authored inside a case) keep opening a case of their own.
 */
export async function attachPlanToVisitCase(
  db: DB,
  args: { planId: string; patientId: string; createdById?: string | null; visitDay: string },
  nextNumber: NextCaseNumber = nextCaseNumber
): Promise<EnsuredCase> {
  await takeTurnOnPatientCases(db, args.patientId)

  const [existing] = await db
    .select({ id: patientCases.id, caseNumber: patientCases.caseNumber })
    .from(patientCases)
    .where(eq(patientCases.planId, args.planId))
    .limit(1)
  if (existing) return existing

  const { start, end } = clinicDayBounds(args.visitDay)
  const candidates = await db
    .select({ id: patientCases.id })
    .from(patientCases)
    .where(
      and(
        eq(patientCases.patientId, args.patientId),
        eq(patientCases.status, 'open'),
        isNull(patientCases.deletedAt),
        isNull(patientCases.planId),
        or(
          and(gte(patientCases.createdAt, start), lt(patientCases.createdAt, end)),
          holdsLiveStage(args.visitDay)
        )
      )
    )
    .orderBy(desc(patientCases.createdAt), desc(patientCases.caseNumber))

  for (const candidate of candidates) {
    const linked = await linkPlanToCase(db, { caseId: candidate.id, planId: args.planId })
    if (linked) return linked
  }
  return ensureCaseForPlan(
    db,
    { planId: args.planId, patientId: args.patientId, createdById: args.createdById },
    nextNumber
  )
}

/**
 * The doctor's "New case" (Task 8.15, P2-17). When the patient already has an EMPTY open case made today
 * (clinic day) — the shell a plan made when reception confirmed first, or the one a first press made —
 * that case is handed back (`reused: true`) instead of a second one. A case with a live stage is in use:
 * "New case" then opens another on purpose. Newest first when there are several. Run it inside a
 * transaction: the turn it takes on the patient's cases holds until the caller commits.
 */
export async function openCaseOrReuseToday(
  db: DB,
  args: { patientId: string; createdById?: string | null },
  now: Date = new Date()
): Promise<{ case: typeof patientCases.$inferSelect; reused: boolean }> {
  await takeTurnOnPatientCases(db, args.patientId)

  const { start, end } = clinicDayBounds(clinicDayOf(now))
  const [empty] = await db
    .select()
    .from(patientCases)
    .where(
      and(
        eq(patientCases.patientId, args.patientId),
        eq(patientCases.status, 'open'),
        isNull(patientCases.deletedAt),
        gte(patientCases.createdAt, start),
        lt(patientCases.createdAt, end),
        sql`NOT ${holdsLiveStage()}`
      )
    )
    .orderBy(desc(patientCases.createdAt), desc(patientCases.caseNumber))
    .limit(1)
  if (empty) return { case: empty, reused: true }

  const created = await insertCase(db, {
    patientId: args.patientId,
    status: 'open',
    createdById: args.createdById ?? null,
  })
  return { case: created, reused: false }
}
