/**
 * Task 8.2 (P2-41) — patient credit is ONE figure, the wallet, on every route that reads or spends it.
 * See project-docs/production-walkthrough/register.md (P2-41) and patients-with-credit.test.ts.
 *
 * The walk found a deposit that could never be refunded: the refund list and `GET /credit` read
 * `patient_balances.deposit_balance`, which only the legacy backfill (`recomputeFromLedger`) ever writes
 * and the application never maintains, while the ledger's Wallet card, Receive
 * Payment, `postRefund` and the books (GL 2200 against SUM(wallets)) all use the wallet. These tests drive
 * the real routes against a real database and hold the readers to one number at every step of a deposit's
 * life: paid in, partly spent through a wallet-method payment, refunded.
 *
 * Also here: the invoice composer's FIFO "Apply credit" (`POST /api/invoices/:id/apply-credit`), which
 * must not apply more than the wallet holds nor draw "credit" from a refund row (a posted refund carries
 * `unallocated_amount = amount`), and the patient ledger's transaction list, which must show an outgoing
 * payment as a refund.
 *
 * Money is in PESEWAS: 15000 = GHS 150.00.
 *
 * ── Safety ── commits fixtures; local Postgres only. The patients are named `IT …`, so
 * `sweepLeakedFixtures` removes them with their payments and journal entries. An apply-credit entry
 * carries no source document (`applyCreditToInvoice`), so the sweep cannot find it: `purgeApplyCreditEntries`
 * deletes those through the ledger lines that name the patient.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/payments-credit-routes.test.ts
 */
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'
import { isLocalDatabaseUrl } from '../_local-db'

const RAW_DB_URL = process.env.DATABASE_URL ?? ''
const IS_LOCAL = isLocalDatabaseUrl(RAW_DB_URL)
/** Never run against Neon/production — this suite commits rows. */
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

import { and, eq, inArray, isNull, like, sql } from 'drizzle-orm'
import { type DB, getDb } from '../../src/db'
import {
  invoices,
  journalEntries,
  journalLines,
  patients,
  patientWallets,
  payments,
} from '../../src/db/schema'
import { issueInvoice } from '../../src/lib/invoice-service'
import { creditWallet } from '../../src/lib/ledger-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { invoicesApp } from '../../src/routes/invoices'
import { patientsApp } from '../../src/routes/patients'
import { paymentsApp } from '../../src/routes/payments'
import { accountIdByCode, makeDraftInvoice, sweepLeakedFixtures } from './_fixtures'

const TAG = `credit-${Date.now()}`
const PHONE = '0240000071'

interface Body {
  success?: boolean
  error?: string
  data?: Record<string, unknown> & { id?: string }
}

let db: DB
let app: Hono<HonoEnv>
let adminUserId: string
let patientCount = 0

/** A fresh patient, so every test counts its own money and nobody else's. */
async function newPatient(): Promise<string> {
  const [p] = await db
    .insert(patients)
    .values({
      name: `IT Credit ${TAG}-${++patientCount}`,
      dob: new Date('1990-01-01'),
      gender: 'other',
      phone: PHONE,
    })
    .returning({ id: patients.id })
  return p.id
}

async function send(method: 'GET' | 'POST', path: string, payload?: Record<string, unknown>) {
  const res = await app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: payload ? JSON.stringify(payload) : undefined,
  })
  let body: Body | null = null
  try {
    body = await res.json()
  } catch {
    /* empty */
  }
  return { status: res.status, body: body as Body }
}

/** A cash deposit: no invoice to pay, so the whole amount is patient credit (wallet). */
async function deposit(patientId: string, amount: number) {
  const res = await send('POST', '/api/payments', {
    patientId,
    amount,
    method: 'cash',
    description: 'IT deposit',
  })
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return res.body.data?.id as string
}

async function refund(patientId: string, amount: number, description = 'IT refund') {
  const res = await send('POST', '/api/payments/refund', {
    patientId,
    amount,
    method: 'cash',
    description,
  })
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return res.body
}

/** An issued invoice of `amount` pesewas for the patient. */
async function issuedInvoiceOf(patientId: string, amount: number) {
  const revenueAccountId = await accountIdByCode(db, '4100')
  const { invoiceId } = await makeDraftInvoice(db, {
    patientId,
    userId: adminUserId,
    amount,
    revenueAccountId,
  })
  await issueInvoice(db, invoiceId, adminUserId)
  return invoiceId
}

async function invoiceRow(invoiceId: string) {
  const [row] = await db.select().from(invoices).where(eq(invoices.id, invoiceId))
  return row
}

async function paymentRow(paymentId: string) {
  const [row] = await db.select().from(payments).where(eq(payments.id, paymentId))
  return row
}

/** The wallet row itself, not through a route. */
async function walletRow(patientId: string): Promise<number> {
  const [row] = await db
    .select({ creditBalance: patientWallets.creditBalance })
    .from(patientWallets)
    .where(eq(patientWallets.patientId, patientId))
  return Number(row?.creditBalance ?? 0)
}

/** What the books hold for the patient on 2200 Patient Deposits (credit minus debit). */
async function glDeposits(patientId: string): Promise<number> {
  const r = await db.execute<{ balance: string }>(sql`
    SELECT COALESCE(SUM(jl.credit - jl.debit), 0)::text AS balance
    FROM journal_lines jl
    JOIN accounts a ON a.id = jl.account_id
    WHERE a.code = '2200' AND jl.party_type = 'patient' AND jl.party_id = ${patientId}`)
  return Number(r.rows[0].balance)
}

/** How many ledger lines name the patient (an assertion that nothing was posted counts these). */
async function ledgerLinesOf(patientId: string): Promise<number> {
  const r = await db.execute<{ n: string }>(
    sql`SELECT count(*)::text AS n FROM journal_lines WHERE party_id = ${patientId}`
  )
  return Number(r.rows[0].n)
}

/** How many allocations the patient's payments carry. */
async function allocationCountOf(patientId: string): Promise<number> {
  const r = await db.execute<{ n: string }>(sql`
    SELECT count(*)::text AS n
    FROM payment_allocations pa
    JOIN payments p ON p.id = pa.payment_id
    WHERE p."patientId" = ${patientId}`)
  return Number(r.rows[0].n)
}

/** Every place the system states a patient's credit, read through the real routes. */
async function figures(patientId: string) {
  const list = await send('GET', '/api/payments/patients-with-credit')
  expect(list.status, JSON.stringify(list.body)).toBe(200)
  const listed = (
    list.body.data as unknown as Array<{ patientId: string; depositBalance: number }>
  ).find((p) => p.patientId === patientId)
  const credit = await send('GET', `/api/payments/patient/${patientId}/credit`)
  expect(credit.status, JSON.stringify(credit.body)).toBe(200)
  const ledger = await send('GET', `/api/patients/${patientId}/ledger`)
  expect(ledger.status, JSON.stringify(ledger.body)).toBe(200)
  return {
    list: listed?.depositBalance ?? 0,
    credit: Number(credit.body.data?.depositBalance),
    ledger: Number(ledger.body.data?.walletBalance),
    wallet: await walletRow(patientId),
    gl: await glDeposits(patientId),
  }
}

/** The figure all five must show. */
const allShow = (amount: number) => ({
  list: amount,
  credit: amount,
  ledger: amount,
  wallet: amount,
  gl: amount,
})

/**
 * Delete the ledger entries `applyCreditToInvoice` wrote for the `IT …` patients. They have no source
 * document, which is how `sweepLeakedFixtures` finds the rest; the lines name the patient. Only that
 * kind of entry is touched: a payment-type entry without a source document whose description is the
 * one `applyCreditToInvoice` gives ("Apply credit from PMT-… → invoice INV-…").
 */
async function purgeApplyCreditEntries() {
  const itPatients = await db.execute<{ id: string }>(
    sql`SELECT id FROM patients WHERE name LIKE 'IT %'`
  )
  const ids = itPatients.rows.map((r) => r.id)
  if (ids.length === 0) return
  const entries = await db
    .selectDistinct({ id: journalEntries.id })
    .from(journalEntries)
    .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(
        isNull(journalEntries.sourceDocId),
        eq(journalEntries.sourceDocType, 'payment'),
        like(journalEntries.description, 'Apply credit from %'),
        inArray(journalLines.partyId, ids)
      )
    )
  const entryIds = entries.map((e) => e.id)
  if (entryIds.length === 0) return
  await db.delete(journalLines).where(inArray(journalLines.entryId, entryIds))
  await db
    .update(journalEntries)
    .set({ reversesEntryId: null })
    .where(inArray(journalEntries.reversesEntryId, entryIds))
  await db.delete(journalEntries).where(inArray(journalEntries.id, entryIds))
}

describe.skipIf(skip)('Task 8.2 — patient credit is one figure (local Postgres)', () => {
  beforeAll(async () => {
    db = getDb(RAW_DB_URL)
    await purgeApplyCreditEntries()
    await sweepLeakedFixtures()
    const users = await db.execute<{ id: string }>(
      sql`SELECT id FROM "user" ORDER BY "createdAt" LIMIT 1`
    )
    adminUserId = users.rows[0]?.id
    if (!adminUserId) throw new Error('No rows in "user" — run `pnpm --filter backend seed:admin`')
    app = new Hono<HonoEnv>()
    app.route('/api/payments', paymentsApp)
    app.route('/api/invoices', invoicesApp)
    app.route('/api/patients', patientsApp)
  })

  afterAll(async () => {
    if (!skip && db) {
      await purgeApplyCreditEntries()
      await sweepLeakedFixtures()
    }
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getCurrentUser).mockResolvedValue({
      id: adminUserId,
      email: 'admin@deneldental.com',
      name: 'Admin',
      role: 'admin',
      roleId: 'admin',
    } as never)
    vi.mocked(checkPermission).mockResolvedValue(true)
  })

  it('one scenario — cash deposit, a wallet-method payment of 40, a refund of the rest: the list, GET /credit and the ledger walletBalance agree at each step', async () => {
    const patientId = await newPatient()

    // Nothing yet: the patient is not listed and every reader says 0.
    expect(await figures(patientId)).toEqual(allShow(0))

    // A cash deposit of GHS 150.00. The patient has no patient_balances deposit figure (the application
    // never maintains one), yet the refund list, the credit read, the ledger's Wallet card, the wallet
    // and GL 2200 agree.
    const depositId = await deposit(patientId, 15000)
    expect(await figures(patientId)).toEqual(allShow(15000))

    // GHS 40.00 of it pays an invoice as a wallet-method payment (Receive Payment's "Wallet credit"
    // source). That payment only debits the wallet; the deposit payment still says 15000 unallocated
    // (history, not what is left), so the readers must not be built from it.
    const invoiceId = await issuedInvoiceOf(patientId, 4000)
    const spent = await send('POST', '/api/payments', {
      patientId,
      invoiceId,
      sources: [{ method: 'wallet', amount: 4000 }],
    })
    expect(spent.status, JSON.stringify(spent.body)).toBe(200)
    expect((await invoiceRow(invoiceId)).status).toBe('paid')
    expect((await paymentRow(depositId)).unallocatedAmount).toBe(15000)
    expect(await figures(patientId)).toEqual(allShow(11000))

    // The rest goes back by cash: the refund list offered the patient, the credit read allowed the
    // amount, and afterwards nothing is left anywhere.
    const refunded = await refund(patientId, 11000)
    expect(refunded.data).toBeTruthy()
    expect(await figures(patientId)).toEqual(allShow(0))

    // And the old column was never involved: no deposit figure was written for this patient (only
    // `recomputeFromLedger`, the legacy backfill, writes the column; nothing reads it).
    const balances = await db.execute<{ deposit_balance: number }>(
      sql`SELECT deposit_balance FROM patient_balances WHERE patient_id = ${patientId}`
    )
    expect(Number(balances.rows[0]?.deposit_balance ?? 0)).toBe(0)
  })

  it('the FIFO apply-credit route caps at the wallet and ignores outgoing rows', async () => {
    // ── Capped at the wallet ──────────────────────────────────────────────────────────────────────
    // Two deposits of 30.00 say 3000 unallocated each; a refund of 40.00 takes the wallet down to 20.00
    // while both deposits still say 3000. An invoice of 50.00 may be paid only from the 20.00 left.
    const capped = await newPatient()
    await deposit(capped, 3000)
    await deposit(capped, 3000)
    await refund(capped, 4000)
    expect(await walletRow(capped)).toBe(2000)
    const owed = await issuedInvoiceOf(capped, 5000)

    const res = await send('POST', `/api/invoices/${owed}/apply-credit`)

    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data?.totalApplied).toBe(2000)
    expect(res.body.data?.remainingInvoiceBalance).toBe(3000)
    const paidDown = await invoiceRow(owed)
    expect(paidDown.status).toBe('partially_paid')
    expect(paidDown.paidAmount).toBe(2000)
    expect(paidDown.balance).toBe(3000)
    // The books follow the wallet down to nothing; before the cap GL 2200 went below it.
    expect(await walletRow(capped)).toBe(0)
    expect(await glDeposits(capped)).toBe(0)

    // ── Ignores outgoing rows ─────────────────────────────────────────────────────────────────────
    // The deposit's credit is spent through the apply-credit route (the payment now says 0 unallocated),
    // then 30.00 reaches the wallet by a way that leaves no payment row behind (a credit note's credit
    // does), and 10.00 is refunded. The refund row is the ONLY row that says it has credit left: it
    // carries unallocated_amount = amount. It is money that left the clinic, not credit to spend.
    const outgoing = await newPatient()
    const depositId = await deposit(outgoing, 4000)
    const settled = await issuedInvoiceOf(outgoing, 4000)
    const spend = await send('POST', `/api/payments/${depositId}/apply-credit`, {
      invoiceId: settled,
      amount: 4000,
    })
    expect(spend.status, JSON.stringify(spend.body)).toBe(200)
    expect((await paymentRow(depositId)).unallocatedAmount).toBe(0)
    await creditWallet(
      db,
      outgoing,
      3000,
      'adjustment',
      null,
      'IT credit with no payment behind it',
      adminUserId
    )
    const refundBody = await refund(outgoing, 1000)
    const refundPaymentId = (refundBody.data as unknown as { payment: { id: string } }).payment.id
    expect((await paymentRow(refundPaymentId)).unallocatedAmount).toBe(1000)
    expect(await walletRow(outgoing)).toBe(2000)
    const open = await issuedInvoiceOf(outgoing, 5000)

    const none = await send('POST', `/api/invoices/${open}/apply-credit`)

    // Refused, with the reason (the wallet HOLDS 20.00, but no payment the patient made backs it), and
    // the refund row was not drawn on.
    expect(none.status, JSON.stringify(none.body)).toBe(400)
    expect(none.body.error).toMatch(/wallet holds GHS 20\.00/)
    expect((await paymentRow(refundPaymentId)).unallocatedAmount).toBe(1000)
    expect(await walletRow(outgoing)).toBe(2000)
    const untouched = await invoiceRow(open)
    expect(untouched.status).toBe('issued')
    expect(untouched.balance).toBe(5000)
    expect(untouched.paidAmount).toBe(0)
  })

  it("the FIFO apply-credit route says why when the wallet's credit was not paid in as a payment", async () => {
    // Credit that no payment the patient made backs: what a credit note (or a top-up from the wallet
    // route) leaves in the wallet. The composer's button shows it as available; FIFO cannot apply it.
    const patientId = await newPatient()
    await creditWallet(
      db,
      patientId,
      3000,
      'adjustment',
      null,
      'IT credit with no payment behind it',
      adminUserId
    )
    const invoiceId = await issuedInvoiceOf(patientId, 5000)
    const linesBefore = await ledgerLinesOf(patientId)
    expect(await walletRow(patientId)).toBe(3000)

    const res = await send('POST', `/api/invoices/${invoiceId}/apply-credit`)

    // Pre-fix this answered the bare "No patient credit available" to a button that said GH₵30.00.
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(res.body.error).toMatch(/wallet holds GHS 30\.00/)
    expect(res.body.error).toMatch(/none of it was paid in as a payment/)
    expect(res.body.error).toMatch(/Receive payment/)
    expect(res.body.error).toMatch(/Wallet credit/)
    expect(res.body.error).not.toMatch(/^No patient credit available/)
    // Nothing was posted: the ledger, the wallet, the invoice and the allocations are as they were.
    expect(await ledgerLinesOf(patientId)).toBe(linesBefore)
    expect(await walletRow(patientId)).toBe(3000)
    expect(await glDeposits(patientId)).toBe(0)
    const untouched = await invoiceRow(invoiceId)
    expect(untouched.status).toBe('issued')
    expect(untouched.balance).toBe(5000)
    expect(untouched.paidAmount).toBe(0)
    expect(await allocationCountOf(patientId)).toBe(0)
  })

  it('the FIFO apply-credit route still says there is no patient credit when the wallet is empty', async () => {
    // A patient who never had a wallet ...
    const never = await newPatient()
    const neverInvoice = await issuedInvoiceOf(never, 5000)
    // ... and one whose wallet was emptied by a refund (the row exists, at 0; the deposit still says
    // 3000 unallocated, which must not read as credit).
    const emptied = await newPatient()
    await deposit(emptied, 3000)
    await refund(emptied, 3000)
    expect(await walletRow(emptied)).toBe(0)
    const emptiedInvoice = await issuedInvoiceOf(emptied, 5000)

    for (const invoiceId of [neverInvoice, emptiedInvoice]) {
      const res = await send('POST', `/api/invoices/${invoiceId}/apply-credit`)

      expect(res.status, JSON.stringify(res.body)).toBe(400)
      expect(res.body.error).toBe('No patient credit available')
      const untouched = await invoiceRow(invoiceId)
      expect(untouched.status).toBe('issued')
      expect(untouched.paidAmount).toBe(0)
    }
  })

  it('a posted refund appears in the ledger transactions as a refund, not a payment', async () => {
    const patientId = await newPatient()
    await deposit(patientId, 15000)
    await refund(patientId, 6000, 'IT refund to the patient')

    const ledger = await send('GET', `/api/patients/${patientId}/ledger`)

    expect(ledger.status, JSON.stringify(ledger.body)).toBe(200)
    const rows = ledger.body.data?.completedPayments as Array<{
      description: string | null
      amount: number
      method: string
      isRefund: boolean
    }>
    // The refund used to read like a payment: no direction was looked at, so it showed as "+GHS 60.00".
    expect(rows.find((r) => r.description === 'IT refund to the patient')).toMatchObject({
      isRefund: true,
      amount: 6000,
      method: 'cash',
    })
    expect(rows.find((r) => r.description === 'IT deposit')).toMatchObject({
      isRefund: false,
      amount: 15000,
    })
    expect(ledger.body.data?.walletBalance).toBe(9000)
  })
})
