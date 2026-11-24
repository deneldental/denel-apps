/**
 * Task 8.21-B, fix round 1, item 1 — two confirms of ONE estimate at the same moment charge the patient ONCE.
 *
 * `issueInvoice` is idempotent: asked to issue an invoice that is already issued it hands back the entry it
 * posted instead of refusing. So when two confirms of one estimate raced (a double click that got through the
 * browser's submit guard, or two receptionists), the loser waited for the row lock, found the invoice issued and
 * went on regardless: it ran its payments loop, so the patient was charged a second time (the invoice was
 * paid, so the second payment had nothing to settle and became patient credit), and a split confirm moved
 * the lines a second time.
 *
 * Now `POST /api/worklist/:id/confirm` locks the estimate's row FIRST, before anything is written, and reads
 * its status under the lock: an estimate that is not a draft any more is answered 409
 * `{ error: 'This estimate was already confirmed.', code: 'ESTIMATE_ALREADY_CONFIRMED' }` from inside the
 * transaction, so nothing of the loser is kept.
 *
 * The two requests are held at the invoice's row until both are provably waiting (`_invoice-race.ts`), so the
 * overlap is real and not hoped for.
 *
 * Real stack: the real app, real signed-in roles, a real database. Only SMS and Google Calendar are stubbed.
 *
 * ── Safety ── commits fixtures; local Postgres only. Patients are named `IT …`, so `sweepLeakedFixtures`
 * removes them (their invoices, payments, plans and the ledger entries go with them); the services and the
 * logins are deleted in `afterAll`.
 *
 *   cd backend && node ../.superpowers/sdd/production-walkthrough-plan/db-serial.cjs -- node scripts/dev-local.mjs vitest run tests/integration/worklist-confirm-twice.test.ts
 */
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
  getHubtelCredentials: vi.fn(async () => null),
}))
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn(async () => null),
  syncAppointmentCreated: vi.fn(async () => null),
  syncAppointmentDeleted: vi.fn(async () => null),
  syncAppointmentUpdated: vi.fn(async () => null),
}))

import type { DB } from '../../src/db'
import {
  invoiceLines,
  invoices,
  patients,
  patientWallets,
  payments,
  treatmentPlans,
} from '../../src/db/schema'
import { createEstimateDraft } from '../../src/lib/estimate-service'
import { getOrCreatePeriodFor } from '../../src/lib/period-service'
import {
  type CatalogService,
  deleteCatalogServices,
  makeCatalogService,
  sweepLeakedCatalogServices,
  sweepLeakedFixtures,
} from './_fixtures'
import { twoAtOnce } from './_invoice-race'
import {
  callAs,
  createLoginUser,
  deleteLoginUsers,
  hasBackendSecrets,
  isLocalDb,
  localDb,
  signInAs,
  type TestApp,
} from './_session'

const skip = !(isLocalDb && hasBackendSecrets)
const db = localDb() as DB
const TAG = `confirm2-${Date.now()}`

const CONSULTATION = 10000
const SCALING = 15000

type Role = 'receptionist' | 'admin'

let app: TestApp
const userIds: string[] = []
const userOf = {} as Record<Role, string>
const cookies = {} as Record<Role, string>
let consultation: CatalogService
let scaling: CatalogService
let count = 0

const ALREADY_CONFIRMED = {
  error: 'This estimate was already confirmed.',
  code: 'ESTIMATE_ALREADY_CONFIRMED',
}

async function newPatient(label: string): Promise<string> {
  const [p] = await db
    .insert(patients)
    .values({
      name: `IT Confirm2 ${TAG} ${label} ${++count}`,
      dob: new Date('1990-01-01'),
      gender: 'other',
      phone: '0240000094',
    })
    .returning({ id: patients.id })
  return p.id
}

/** A standalone draft estimate for the patient (what reception confirms from the day's list). */
async function draftEstimate(patientId: string, services: CatalogService[]): Promise<string> {
  const { invoice } = await createEstimateDraft(
    db,
    { patientId, lines: services.map((s) => ({ serviceId: s.serviceId })) },
    userOf.admin
  )
  return invoice.id
}

const confirm = (invoiceId: string, body: unknown) =>
  callAs(app, 'portal', cookies.receptionist, 'POST', `/api/worklist/${invoiceId}/confirm`, body)

const paymentsOf = (patientId: string) =>
  db.select().from(payments).where(eq(payments.patientId, patientId))
const invoiceRow = async (id: string) =>
  (await db.select().from(invoices).where(eq(invoices.id, id)))[0]
const drafts = (patientId: string) =>
  db
    .select()
    .from(invoices)
    .where(and(eq(invoices.patientId, patientId), eq(invoices.status, 'draft')))

describe.skipIf(skip)('two confirms of one estimate at the same moment (local Postgres)', () => {
  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const { validateBackendEnv } = await import('../../src/config/env')
    validateBackendEnv()
    app = (await import('../../src/app')).app as unknown as TestApp
    await sweepLeakedFixtures()
    await sweepLeakedCatalogServices(db)
    await getOrCreatePeriodFor(db, new Date())

    for (const role of ['receptionist', 'admin'] as const) {
      const email = `${role}-${TAG}@confirm2.test`
      const id = await createLoginUser(db, {
        email,
        name: `Confirm2 ${role} ${TAG}`,
        roleId: role,
        baRole: role === 'admin' ? 'admin' : undefined,
      })
      userIds.push(id)
      userOf[role] = id
      cookies[role] = await signInAs(app, email, 'portal')
    }

    consultation = await makeCatalogService(db, {
      userId: userOf.admin,
      amount: CONSULTATION,
      nameSuffix: `consultation-${TAG}`,
    })
    scaling = await makeCatalogService(db, {
      userId: userOf.admin,
      amount: SCALING,
      nameSuffix: `scaling-${TAG}`,
    })
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (skip || !db) return
    // The patients go first: their invoices, payments, plans and ledger entries go with them.
    await sweepLeakedFixtures()
    if (consultation && scaling) await deleteCatalogServices(db, [consultation, scaling])
    await deleteLoginUsers(db, userIds)
  })

  it('both carry a payment: the patient is charged ONCE and the other request is refused 409', async () => {
    const patientId = await newPatient('payment')
    const invoiceId = await draftEstimate(patientId, [consultation])

    const answers = await twoAtOnce(db, invoiceId, () =>
      confirm(invoiceId, { payments: [{ method: 'cash', amount: CONSULTATION }] })
    )

    // The money first: ONE payment of the estimate's price, none of it left over as patient credit.
    const paid = await paymentsOf(patientId)
    expect(paid.map((p) => [p.status, p.amount, p.unallocatedAmount])).toEqual([
      ['posted', CONSULTATION, 0],
    ])
    const wallet = await db
      .select()
      .from(patientWallets)
      .where(eq(patientWallets.patientId, patientId))
    expect(wallet.reduce((sum, w) => sum + Number(w.creditBalance), 0)).toBe(0)
    const issued = await invoiceRow(invoiceId)
    expect(issued.status).toBe('paid')
    expect(issued.paidAmount).toBe(CONSULTATION)
    // Then the answers: one confirm won, the other was told so.
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
    const loser = answers.find((a) => a.status === 409)
    expect(loser?.json).toEqual(ALREADY_CONFIRMED)
  })

  it('a split confirm: the lines are split off ONCE, into one draft, and the other request is refused', async () => {
    const patientId = await newPatient('split')
    const invoiceId = await draftEstimate(patientId, [consultation, scaling])
    const lines = await db
      .select()
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, invoiceId))
      .orderBy(invoiceLines.lineNumber)
    expect(lines).toHaveLength(2)

    const answers = await twoAtOnce(db, invoiceId, () =>
      confirm(invoiceId, { acceptedLineItemIds: [lines[0].id], payments: [] })
    )

    // ONE draft holds the line that was left out; the estimate that was issued holds the accepted line only.
    const remainders = await drafts(patientId)
    expect(remainders).toHaveLength(1)
    const [left] = await db
      .select()
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, remainders[0].id))
    expect(left.id).toBe(lines[1].id)
    expect(
      (await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId))).map(
        (l) => l.id
      )
    ).toEqual([lines[0].id])
    expect((await invoiceRow(invoiceId)).status).toBe('issued')
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
  })

  it('the request that is refused builds nothing: one plan, from the estimate that was confirmed', async () => {
    const patientId = await newPatient('plan')
    const invoiceId = await draftEstimate(patientId, [consultation])

    const answers = await twoAtOnce(db, invoiceId, () => confirm(invoiceId, { payments: [] }))

    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
    const plans = await db
      .select()
      .from(treatmentPlans)
      .where(eq(treatmentPlans.patientId, patientId))
    expect(plans.map((p) => p.sourceInvoiceId)).toEqual([invoiceId])
  })

  it('a confirm that is alone still works exactly as before: issued, paid, one payment', async () => {
    const patientId = await newPatient('alone')
    const invoiceId = await draftEstimate(patientId, [consultation])

    const res = await confirm(invoiceId, { payments: [{ method: 'cash', amount: CONSULTATION }] })

    expect(res.status, JSON.stringify(res.json)).toBe(200)
    expect((await invoiceRow(invoiceId)).status).toBe('paid')
    expect(await paymentsOf(patientId)).toHaveLength(1)
  })
})
