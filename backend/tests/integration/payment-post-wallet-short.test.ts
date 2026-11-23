/**
 * Final review R1 / F1 — `postPayment` used to ignore a failed wallet debit.
 *
 * A wallet-method payment draws its whole amount from the patient's wallet when it is posted
 * (`debitWallet`), and `debitWallet` does not throw when the wallet holds less: it answers
 * `{ success: false }`. `postPayment` threw that answer away, so a payment was posted (journal entry
 * DR 2200 / CR 1200, invoice marked paid) with no credit consumed, and its unallocated part was even
 * credited back to a wallet that had never been debited. The only guard was the unlocked read in
 * `createDraftPayment`: two drafts can both pass it, and then both post. Task 8.2 closed the same
 * hole in `applyCreditToInvoice`; this is the door that carries almost all wallet money.
 *
 * A post the wallet cannot fund is now refused, in the words of the draft-time check, as a
 * `PaymentInputError` (so every route that maps one answers a 400 with the sentence), and the
 * transaction rolls back: the payment stays a draft, the invoice is untouched, no journal entry is
 * written and the wallet does not move.
 *
 * Every test runs in `withRollback`: nothing is committed. Money is in PESEWAS (10000 = GHS 100.00).
 *
 *   cd backend && node ../.superpowers/sdd/production-walkthrough-plan/db-serial.cjs -- node scripts/dev-local.mjs vitest run tests/integration/payment-post-wallet-short.test.ts
 */

import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import * as schema from '../../src/db/schema'
import { issueInvoice } from '../../src/lib/invoice-service'
import {
  createDraftPayment,
  postPayment,
  postRefund,
  recordLegacyPayment,
} from '../../src/lib/payment-service'
import { PaymentInputError } from '../../src/lib/payment-sources'
import { accountIdByCode, anyUserId, makeDraftInvoice, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

/** What the General Ledger holds for one patient on 2200 Patient Deposits (credit minus debit). */
async function glDeposits(tx: DB, patientId: string): Promise<number> {
  const r = await tx.execute<{ balance: string }>(sql`
    SELECT COALESCE(SUM(jl.credit - jl.debit), 0)::text AS balance
    FROM journal_lines jl
    JOIN accounts a ON a.id = jl.account_id
    WHERE a.code = '2200' AND jl.party_type = 'patient' AND jl.party_id = ${patientId}`)
  return Number(r.rows[0].balance)
}

/** The wallet row read directly (not through the function under test). */
async function walletOf(tx: DB, patientId: string): Promise<number> {
  const wallet = await tx.query.patientWallets.findFirst({
    where: eq(schema.patientWallets.patientId, patientId),
  })
  return Number(wallet?.creditBalance ?? 0)
}

async function walletRowCount(tx: DB, patientId: string): Promise<number> {
  const rows = await tx
    .select({ id: schema.walletTransactions.id })
    .from(schema.walletTransactions)
    .where(eq(schema.walletTransactions.patientId, patientId))
  return rows.length
}

/** Journal entries whose source document is this payment (its posting, or its reversal's source). */
async function entriesOf(tx: DB, paymentId: string): Promise<number> {
  const r = await tx.execute<{ n: string }>(
    sql`SELECT count(*)::text AS n FROM journal_entries WHERE source_doc_id = ${paymentId}`
  )
  return Number(r.rows[0].n)
}

/** An issued invoice for `amount` pesewas, ready to be paid. */
async function issuedInvoice(tx: DB, patientId: string, userId: string, amount: number) {
  const revAcct = await accountIdByCode(tx, '4100')
  const { invoiceId } = await makeDraftInvoice(tx, {
    patientId,
    userId,
    amount,
    revenueAccountId: revAcct,
  })
  await issueInvoice(tx, invoiceId, userId)
  return invoiceId
}

async function invoiceOf(tx: DB, invoiceId: string) {
  const inv = await tx.query.invoices.findFirst({ where: eq(schema.invoices.id, invoiceId) })
  if (!inv) throw new Error('fixture invoice vanished')
  return inv
}

async function paymentOf(tx: DB, paymentId: string) {
  const pay = await tx.query.payments.findFirst({ where: eq(schema.payments.id, paymentId) })
  if (!pay) throw new Error('fixture payment vanished')
  return pay
}

/** A wallet-method draft that pays all of one invoice. */
function walletDraft(tx: DB, patientId: string, userId: string, invoiceId: string, amount: number) {
  return createDraftPayment(
    tx,
    {
      patientId,
      amount,
      method: 'wallet',
      allocations: [{ targetType: 'invoice', targetId: invoiceId, amount }],
    },
    userId
  )
}

describe.skipIf(noDb)(
  'postPayment — the wallet must still hold the credit it spends [R1 F1]',
  () => {
    it('two wallet drafts pass the draft check; the first posts, the second is refused and writes nothing', async () => {
      await withRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        // GHS 100.00 of credit (a cash deposit with no invoice) and two invoices of GHS 100.00 each.
        await recordLegacyPayment(tx, { patientId, amount: 10000, method: 'cash' }, userId)
        const invoiceA = await issuedInvoice(tx, patientId, userId, 10000)
        const invoiceB = await issuedInvoice(tx, patientId, userId, 10000)
        expect(await walletOf(tx, patientId)).toBe(10000)

        // Both drafts read a wallet that holds enough, so both are created.
        const draftA = await walletDraft(tx, patientId, userId, invoiceA, 10000)
        const draftB = await walletDraft(tx, patientId, userId, invoiceB, 10000)

        await postPayment(tx, draftA.payment.id, userId)
        expect((await invoiceOf(tx, invoiceA)).status).toBe('paid')
        expect(await walletOf(tx, patientId)).toBe(0)
        const walletRows = await walletRowCount(tx, patientId)
        const glBefore = await glDeposits(tx, patientId)
        expect(glBefore).toBe(0)

        // The credit is gone: the second post is refused, in the draft check's words.
        const refused = await postPayment(tx, draftB.payment.id, userId).then(
          () => null,
          (err: unknown) => err
        )
        expect(refused, 'the second post must be refused').toBeInstanceOf(PaymentInputError)
        expect((refused as Error).message).toBe(
          'wallet payment of 100.00 exceeds available credit 0.00'
        )

        // Nothing was written for it.
        const b = await invoiceOf(tx, invoiceB)
        expect(b.status).toBe('issued')
        expect(Number(b.balance)).toBe(10000)
        expect(Number(b.paidAmount)).toBe(0)
        const payB = await paymentOf(tx, draftB.payment.id)
        expect(payB.status).toBe('draft')
        expect(payB.journalEntryId).toBeNull()
        expect(await entriesOf(tx, draftB.payment.id)).toBe(0)
        expect(await walletOf(tx, patientId)).toBe(0)
        expect(await walletRowCount(tx, patientId)).toBe(walletRows)
        // The books and the wallet still agree (before the fix: GL 2200 sat 100.00 BELOW the wallet).
        expect(await glDeposits(tx, patientId)).toBe(glBefore)
        expect(await glDeposits(tx, patientId)).toBe(await walletOf(tx, patientId))
      })
    })

    it('a wallet reduced by another debit between the draft and the post refuses the post', async () => {
      await withRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        await recordLegacyPayment(tx, { patientId, amount: 10000, method: 'cash' }, userId)
        const invoiceId = await issuedInvoice(tx, patientId, userId, 10000)
        const draft = await walletDraft(tx, patientId, userId, invoiceId, 10000)

        // GHS 60.00 of the credit is refunded in cash: the draft's check is now stale.
        await postRefund(tx, { patientId, amount: 6000, method: 'cash' }, userId)
        expect(await walletOf(tx, patientId)).toBe(4000)
        const walletRows = await walletRowCount(tx, patientId)

        await expect(postPayment(tx, draft.payment.id, userId)).rejects.toThrow(
          'wallet payment of 100.00 exceeds available credit 40.00'
        )

        const inv = await invoiceOf(tx, invoiceId)
        expect(inv.status).toBe('issued')
        expect(Number(inv.balance)).toBe(10000)
        expect((await paymentOf(tx, draft.payment.id)).status).toBe('draft')
        expect(await entriesOf(tx, draft.payment.id)).toBe(0)
        expect(await walletOf(tx, patientId)).toBe(4000)
        expect(await walletRowCount(tx, patientId)).toBe(walletRows)
        expect(await glDeposits(tx, patientId)).toBe(4000)
      })
    })

    it('a wallet that holds exactly the amount still posts, and spends it', async () => {
      await withRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        await recordLegacyPayment(tx, { patientId, amount: 10000, method: 'cash' }, userId)
        const invoiceId = await issuedInvoice(tx, patientId, userId, 10000)
        const draft = await walletDraft(tx, patientId, userId, invoiceId, 10000)

        const { payment } = await postPayment(tx, draft.payment.id, userId)

        expect(payment.status).toBe('posted')
        expect((await invoiceOf(tx, invoiceId)).status).toBe('paid')
        expect(await walletOf(tx, patientId)).toBe(0)
        expect(await glDeposits(tx, patientId)).toBe(0)
      })
    })
  }
)
