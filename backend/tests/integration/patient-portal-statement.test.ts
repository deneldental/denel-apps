/**
 * P2-21 / P2-22 — what the patient app is sent about money (Task 8.6 of the production walk's fix round).
 *
 * `GET /api/patient-portal/statement` is the patient's own copy of the account statement. It is the same
 * ledger and the same page as the clinic's, so it carries the same totals; and its header said
 * "1970-01-01 –" (the window starts at the epoch) and the download was called `framada-statement.pdf`.
 *
 * Nothing staff wrote for the clinic may reach the patient: not the doctor's note on an estimate (it was
 * the invoice's description, and `GET /payments` sent invoice rows whole), not the text reception typed on
 * a payment. The invoice list has an explicit list of columns now, pinned here so a new column has to be
 * added on purpose.
 *
 * Real routes, real database. Only the patient session lookup and the PDF renderer are stubbed (the
 * "PDF" is the page's own HTML, so the test can read it).
 *
 * ── Safety ── commits fixtures; local Postgres only; deletes them afterwards. Rows are made by plain
 * inserts (no journal entries), under an `IT …` patient, so the cascade from the patient removes them.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/patient-portal-statement.test.ts
 */
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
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
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/routes/patient-auth', () => ({ getSessionPatient: vi.fn() }))
// The "PDF" is the page's own HTML, so the test can read what the patient would.
vi.mock('../../src/lib/pdf-render', () => ({
  renderHtmlToPdf: vi.fn(async (html: string) => Buffer.from(html, 'utf8')),
}))

import { eq } from 'drizzle-orm'
import { type DB, getDb } from '../../src/db'
import {
  invoiceLines,
  invoices,
  patients,
  patientWallets,
  paymentAllocations,
  payments,
  walletTransactions,
} from '../../src/db/schema'
import { getSessionPatient } from '../../src/routes/patient-auth'
import { patientPortalApp } from '../../src/routes/patient-portal'
import { accountIdByCode, sweepLeakedFixtures } from './_fixtures'

const TAG = `ptstmt-${Date.now()}`

/** The estimate's note, stored the old way in the invoice's description (the owner's real INV-2026-00003). */
const NOTE_AS_DESCRIPTION = `Filling on tooth 46. Patient paid a consultation deposit at check-in. ${TAG}`
const INTERNAL_NOTE = `anxious patient, offer sedation ${TAG}`
const TYPED_PAYMENT_NOTE = `[Ledger Adjustment by Akua] keep this off her bill ${TAG}`

/** The columns a patient is sent for an invoice. Pinned on purpose. */
const PATIENT_APP_INVOICE_KEYS = [
  'amount',
  'balance',
  'createdAt',
  'currency',
  'discountTotal',
  'dueDate',
  'id',
  'installmentNumber',
  'invoiceNumber',
  'issueDate',
  'issuedAt',
  'paidAmount',
  'status',
  'subtotal',
  'taxTotal',
  'total',
  'type',
].sort()

/** The columns a patient is sent for a row of their wallet. Pinned on purpose. */
const PATIENT_APP_WALLET_ROW_KEYS = ['amount', 'createdAt', 'id', 'sourceType', 'type'].sort()

/** Every key of a JSON value, however deep. */
function keysDeep(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) keysDeep(item, found)
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      found.add(key)
      keysDeep(item, found)
    }
  }
  return found
}

/** Keys that are staff's, whatever else changes: none of them may ever be in a patient's invoice row. */
const NEVER_SENT = [
  'description',
  'internalNote',
  'internal_note',
  'treatments',
  'createdBy',
  'voidReason',
  'voidedBy',
  'archivedBy',
  'journalEntryId',
  'billToSpecialistId',
  'appointmentId',
  'treatmentPlanId',
]

let db: DB
let patientId: string
let depositPaymentId: string
const app = new Hono<HonoEnv>()
app.route('/api/patient-portal', patientPortalApp)

const at = (time: string) => new Date(`2025-11-10T${time}:00.000Z`)

/** The figure beside a label in the statement's totals block. */
function totalsRow(html: string, label: string): string | undefined {
  const match = html.match(new RegExp(`<span>${label}</span><span class="num[^"]*">([^<]*)</span>`))
  return match?.[1].replace('&minus;', '-')
}

describe.skipIf(skip)('P2-21 / P2-22 — the patient app’s statement and invoice payloads', () => {
  beforeAll(async () => {
    db = getDb(RAW_DB_URL)
    await sweepLeakedFixtures()
    const revenue = await accountIdByCode(db, '4100')

    const [p] = await db
      .insert(patients)
      .values({ name: `IT Statement ${TAG}`, dob: new Date('1990-01-01'), gender: 'other' })
      .returning()
    patientId = p.id
    vi.mocked(getSessionPatient).mockResolvedValue({ patient: p } as never)

    const invoice = async (
      number: string,
      amount: number,
      issuedAt: Date,
      lineName: string,
      note: { description: string | null; internalNote: string | null }
    ) => {
      const [row] = await db
        .insert(invoices)
        .values({
          invoiceNumber: `${number}-${TAG}`,
          patientId,
          type: 'one_time',
          status: 'paid',
          amount,
          subtotal: amount, // invoices_total_consistency_check: total = subtotal + surcharge - discount + tax
          total: amount,
          paidAmount: amount,
          balance: 0,
          issuedAt,
          createdAt: issuedAt,
          description: note.description,
          internalNote: note.internalNote,
        })
        .returning()
      await db.insert(invoiceLines).values({
        invoiceId: row.id,
        lineNumber: 1,
        description: lineName,
        quantity: 1,
        unitPrice: amount,
        lineSubtotal: amount,
        lineAfterDiscount: amount,
        lineTotal: amount,
        revenueAccountId: revenue,
      })
      return row
    }

    const filling = await invoice('INV-IT-3', 20000, at('17:50'), 'Filling', {
      description: NOTE_AS_DESCRIPTION,
      internalNote: INTERNAL_NOTE,
    })
    const crown = await invoice('INV-IT-4', 40000, at('18:30'), 'Zirconia crown (Lab case LC-IT)', {
      description: `Lab: Zirconia crown (LC-IT) ${TAG}`,
      internalNote: null,
    })

    const pay = async (
      n: string,
      amount: number,
      createdAt: Date,
      over: Partial<typeof payments.$inferInsert> = {},
      invoiceId?: string
    ) => {
      const [row] = await db
        .insert(payments)
        .values({
          patientId,
          amount,
          method: 'cash',
          status: 'posted',
          paymentNumber: `PMT-IT-${n}-${TAG}`,
          direction: 'incoming',
          partyType: 'patient',
          partyId: patientId,
          allocatedAmount: invoiceId ? amount : 0,
          unallocatedAmount: invoiceId ? 0 : amount,
          description: TYPED_PAYMENT_NOTE,
          createdAt,
          ...over,
        })
        .returning()
      if (invoiceId) {
        await db
          .insert(paymentAllocations)
          .values({ paymentId: row.id, targetType: 'invoice', targetId: invoiceId, amount })
      }
      return row
    }

    // The walk: cash 100.00 kept as credit; INV-3 200.00 with cash 120.00, Mobile Money 80.00 (reversed)
    // and cash 80.00; INV-4 400.00 with cash 300.00 and 100.00 of the patient's own credit.
    const deposit = await pay('1', 10000, at('17:40'))
    depositPaymentId = deposit.id
    await pay('2', 12000, at('18:05'), {}, filling.id)
    await pay(
      '3',
      8000,
      new Date(at('18:05').getTime() + 1000),
      { method: 'mobile_money', status: 'reversed', reversedAt: at('18:15') },
      filling.id
    )
    await pay('4', 8000, at('18:16'), {}, filling.id)
    await pay('5', 30000, at('18:40'), {}, crown.id)
    await pay('6', 10000, new Date(at('18:40').getTime() + 1000), { method: 'wallet' }, crown.id)

    // The wallet's own mirror of the deposit and of the credit spent: they must not be counted again.
    const [wallet] = await db
      .insert(patientWallets)
      .values({ patientId, creditBalance: 0 })
      .returning()
    await db.insert(walletTransactions).values([
      {
        walletId: wallet.id,
        patientId,
        type: 'credit',
        amount: 10000,
        sourceType: 'payment',
        sourceId: deposit.id,
        description: 'Payment — unapplied',
        balanceBefore: 0,
        balanceAfter: 10000,
        createdAt: at('17:40'),
      },
      {
        walletId: wallet.id,
        patientId,
        type: 'debit',
        amount: 10000,
        sourceType: 'payment',
        description: 'Payment — from wallet credit',
        balanceBefore: 10000,
        balanceAfter: 0,
        createdAt: new Date(at('18:40').getTime() + 1000),
      },
    ])
  }, 60_000)

  afterAll(async () => {
    if (skip || !db) return
    // The cascade from the patient takes its invoices, lines, payments, allocations and wallet.
    await db.delete(patients).where(eq(patients.id, patientId))
  })

  it('GET /api/patient-portal/statement answers 200 with the new totals in the HTML and a real period header', async () => {
    const res = await app.request('/api/patient-portal/statement')

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/pdf')
    // The download carries the clinic's name now, not the template's.
    expect(res.headers.get('content-disposition')).toContain('denel-statement.pdf')
    expect(res.headers.get('content-disposition')).not.toContain('framada')

    const html = await res.text()

    // The header said "1970-01-01 -": the patient's copy covers all activity, up to today.
    expect(html).toContain('All activity to ')
    expect(html).not.toContain('1970')

    // The acceptance: charges 600.00, received 680.00, reversed 80.00, closing 0.00 — and "No balance
    // due", credit on account 0.00. The old PDF added every "credit" row up to 980.00.
    expect(totalsRow(html, 'Opening balance')).toBe('GHS 0.00')
    expect(totalsRow(html, 'Charges')).toBe('+GHS 600.00')
    expect(totalsRow(html, 'Payments received')).toBe('-GHS 680.00')
    expect(totalsRow(html, 'Payments reversed')).toBe('+GHS 80.00')
    expect(totalsRow(html, 'Closing balance')).toBe('GHS 0.00')
    expect(html).toContain('No balance due')
    expect(html).toContain('Credit on account')
    expect(html).not.toContain('980.00')

    // Words, from the invoice lines and the lookup: no stored slug, no staff-typed text.
    expect(html).toContain('Filling')
    expect(html).toContain('Zirconia crown (Lab case LC-IT)')
    expect(html).toContain('Payment reversed')
    expect(html).toContain('of your credit applied to INV-IT-4')
    expect(html).not.toContain('mobile_money')
    expect(html).not.toContain(NOTE_AS_DESCRIPTION)
    expect(html).not.toContain(INTERNAL_NOTE)
    expect(html).not.toContain('Ledger Adjustment')
    expect(html).not.toContain(TYPED_PAYMENT_NOTE)
  })

  it('no `internalNote`, `internal_note` or `description` key in `/api/patient-portal/payments` or any other patient-app invoice payload', async () => {
    const res = await app.request('/api/patient-portal/payments')
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      data: {
        invoices: Array<Record<string, unknown>>
        transactions: Array<Record<string, unknown>>
      }
    }

    // The control: the route answers with the patient's two invoices, so the absences below are the
    // route holding something back and not a route that sent nothing.
    expect(body.data.invoices).toHaveLength(2)
    for (const row of body.data.invoices) {
      expect(Object.keys(row).sort()).toEqual(PATIENT_APP_INVOICE_KEYS)
      for (const key of NEVER_SENT)
        expect(row, `invoice row must not carry ${key}`).not.toHaveProperty(key)
    }
    // The wallet's rows are named too: their description is what staff typed for an adjustment, and
    // the row says which staff member made it. The app draws neither.
    expect(body.data.transactions).toHaveLength(2)
    for (const row of body.data.transactions) {
      expect(Object.keys(row).sort()).toEqual(PATIENT_APP_WALLET_ROW_KEYS)
    }
    // And no key of that name anywhere in the answer, however deep.
    const keys = keysDeep(body)
    for (const key of ['description', 'internalNote', 'internal_note']) {
      expect(keys.has(key), `the answer must not carry a "${key}" key`).toBe(false)
    }
    // And the text itself is nowhere in the answer, under any key.
    const everything = JSON.stringify(body)
    expect(everything).not.toContain(NOTE_AS_DESCRIPTION)
    expect(everything).not.toContain(INTERNAL_NOTE)
    expect(everything).not.toContain('consultation deposit')
    expect(everything).not.toContain('Lab: Zirconia crown')

    // The receipt of a payment: what was paid and what it paid for. The text reception typed on the
    // payment is not the patient's to read.
    const receipt = await app.request(
      `/api/patient-portal/payment-history/${depositPaymentId}/receipt`
    )
    expect(receipt.status).toBe(200)
    const receiptBody = (await receipt.json()) as { data: Record<string, unknown> }
    expect(receiptBody.data).toHaveProperty('paymentNumber')
    expect(receiptBody.data).not.toHaveProperty('description')
    expect(JSON.stringify(receiptBody)).not.toContain('Ledger Adjustment')

    // The patient's payment history lists no notes either.
    const history = await app.request('/api/patient-portal/payment-history')
    expect(history.status).toBe(200)
    expect(JSON.stringify(await history.json())).not.toContain('Ledger Adjustment')
  })
})
