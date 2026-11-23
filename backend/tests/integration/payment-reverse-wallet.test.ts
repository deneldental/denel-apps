/**
 * Final review R1 / F2 — reversing a wallet-method payment must give the credit back.
 *
 * Posting a wallet-method payment draws its WHOLE amount from the wallet and puts the unallocated part
 * back, so the wallet moves by exactly `-allocated` (and GL 2200 by DR allocated). The reversal used to
 * debit the wallet again by the unallocated part (clamped) and never returned what the post took: a fully
 * allocated wallet payment's reversal left the invoice owing and the wallet at nothing (the patient had
 * lost the credit, GL 2200 was credited again and stood above the sum of the wallets), and a partly
 * allocated one lost its credit-back a second time. The portal offers "Reverse payment…" on those rows.
 *
 * `reversePayment` now credits the wallet by the allocated part for a wallet-method payment (a
 * `payment_reversal` row, which no reader of the wallet's rows takes for a payment, a refund or an
 * adjustment) and does NOT run the debit of the unallocated part for it. Every other method keeps what
 * it did: an overpayment's credit is taken away again.
 *
 * Every test runs in `withRollback`: nothing is committed. Money is in PESEWAS (10000 = GHS 100.00).
 *
 *   cd backend && node ../.superpowers/sdd/production-walkthrough-plan/db-serial.cjs -- node scripts/dev-local.mjs vitest run tests/integration/payment-reverse-wallet.test.ts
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
  reversePayment,
} from '../../src/lib/payment-service'
import { buildLedgerEntries } from '../../src/routes/patient-statements'
import { accountIdByCode, anyUserId, makeDraftInvoice, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

const DAY = 86_400_000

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

/**
 * The wallet rows a payment left behind as `[type, sourceType, amount]`, in a fixed order. A sandbox is ONE
 * transaction, so `now()` gives every row the same `createdAt`: the rows cannot be told apart by time.
 */
async function walletRowsOf(tx: DB, paymentId: string) {
  const rows = await tx
    .select()
    .from(schema.walletTransactions)
    .where(eq(schema.walletTransactions.sourceId, paymentId))
  return rows
    .map((r) => ({
      shape: [r.type, r.sourceType, r.amount] as [string, string, number],
      description: r.description,
    }))
    .sort((a, b) => a.shape.join('|').localeCompare(b.shape.join('|')))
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

/** A wallet-method payment of `amount`, `allocated` of it paying `invoiceId` and the rest left unapplied. */
async function postWalletPayment(
  tx: DB,
  args: { patientId: string; userId: string; invoiceId: string; amount: number; allocated: number }
) {
  const draft = await createDraftPayment(
    tx,
    {
      patientId: args.patientId,
      amount: args.amount,
      method: 'wallet',
      allocations: [{ targetType: 'invoice', targetId: args.invoiceId, amount: args.allocated }],
    },
    args.userId
  )
  const { payment } = await postPayment(tx, draft.payment.id, args.userId)
  return payment
}

describe.skipIf(noDb)(
  'reversePayment — a wallet-method payment gives the credit back [R1 F2]',
  () => {
    it('a fully allocated wallet payment: the wallet holds the credit again, the invoice owes again, the books agree', async () => {
      await withRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        // GHS 100.00 of credit, an invoice of GHS 100.00, paid from that credit.
        await recordLegacyPayment(tx, { patientId, amount: 10000, method: 'cash' }, userId)
        const invoiceId = await issuedInvoice(tx, patientId, userId, 10000)
        const paid = await postWalletPayment(tx, {
          patientId,
          userId,
          invoiceId,
          amount: 10000,
          allocated: 10000,
        })
        expect(await walletOf(tx, patientId)).toBe(0)
        expect((await invoiceOf(tx, invoiceId)).status).toBe('paid')

        const { payment: reversed } = await reversePayment(tx, paid.id, {
          userId,
          reason: 'IT paid the wrong invoice',
        })

        expect(reversed.status).toBe('reversed')
        // The credit the post took is back (it used to stay at 0.00).
        expect(await walletOf(tx, patientId)).toBe(10000)
        const inv = await invoiceOf(tx, invoiceId)
        expect(Number(inv.balance)).toBe(10000)
        expect(Number(inv.paidAmount)).toBe(0)
        expect(inv.status).toBe('issued')
        // The books and the wallet agree (before the fix GL 2200 stood at 100.00 over a wallet of 0.00).
        expect(await glDeposits(tx, patientId)).toBe(10000)
        expect(await glDeposits(tx, patientId)).toBe(await walletOf(tx, patientId))

        // The wallet's own rows: the post's draw, and a credit that says what it is. No refund-style debit.
        const rows = await walletRowsOf(tx, paid.id)
        expect(rows.map((r) => r.shape)).toEqual([
          ['credit', 'payment_reversal', 10000],
          ['debit', 'payment', 10000],
        ])
        expect(rows[0].description).toMatch(/Reversed payment .* credit returned/)

        // The patient's statement reconciles with the wallet again: closing = amount due - credit.
        const statement = await buildLedgerEntries(
          tx,
          patientId,
          new Date(Date.now() - 2 * DAY),
          new Date(Date.now() + 2 * DAY)
        )
        expect(statement.amountDue).toBe(10000)
        expect(statement.creditOnAccount).toBe(10000)
        expect(statement.totals.closing).toBe(statement.amountDue - (await walletOf(tx, patientId)))
      })
    })

    it('a partly allocated wallet payment: the wallet is back to what it held, not debited a second time', async () => {
      await withRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        // GHS 100.00 of credit and an invoice of GHS 60.00: a wallet payment of GHS 100.00 pays it, and the
        // GHS 40.00 left over goes straight back to the wallet.
        await recordLegacyPayment(tx, { patientId, amount: 10000, method: 'cash' }, userId)
        const invoiceId = await issuedInvoice(tx, patientId, userId, 6000)
        const paid = await postWalletPayment(tx, {
          patientId,
          userId,
          invoiceId,
          amount: 10000,
          allocated: 6000,
        })
        expect(Number(paid.unallocatedAmount)).toBe(4000)
        expect(await walletOf(tx, patientId)).toBe(4000)
        expect(await glDeposits(tx, patientId)).toBe(4000)

        await reversePayment(tx, paid.id, { userId, reason: 'IT wrong patient' })

        // 100.00 again. It used to be 0.00: the 40.00 credit-back was debited AGAIN and the 60.00 never returned.
        expect(await walletOf(tx, patientId)).toBe(10000)
        expect(await glDeposits(tx, patientId)).toBe(10000)
        const inv = await invoiceOf(tx, invoiceId)
        expect(Number(inv.balance)).toBe(6000)
        expect(inv.status).toBe('issued')
        expect((await paymentOf(tx, paid.id)).status).toBe('reversed')
      })
    })

    it('a credit-back that was refunded in the meantime is not given back twice', async () => {
      await withRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        await recordLegacyPayment(tx, { patientId, amount: 10000, method: 'cash' }, userId)
        const invoiceId = await issuedInvoice(tx, patientId, userId, 6000)
        const paid = await postWalletPayment(tx, {
          patientId,
          userId,
          invoiceId,
          amount: 10000,
          allocated: 6000,
        })
        // The GHS 40.00 that came back is paid out in cash: the wallet is empty.
        await postRefund(tx, { patientId, amount: 4000, method: 'cash' }, userId)
        expect(await walletOf(tx, patientId)).toBe(0)

        await reversePayment(tx, paid.id, { userId, reason: 'IT wrong patient' })

        // Only what the payment consumed (GHS 60.00) returns; the 40.00 left as cash.
        expect(await walletOf(tx, patientId)).toBe(6000)
        expect(await glDeposits(tx, patientId)).toBe(6000)
      })
    })

    it('a cash payment with an overpayment: the credit it created is taken away again (unchanged)', async () => {
      await withRollback(async (tx) => {
        const userId = await anyUserId(tx)
        const patientId = await makePatient(tx)
        const invoiceId = await issuedInvoice(tx, patientId, userId, 6000)
        // GHS 100.00 in cash against a GHS 60.00 invoice: 60.00 pays it, 40.00 becomes credit.
        const { payments } = await recordLegacyPayment(
          tx,
          { patientId, invoiceId, amount: 10000, method: 'cash' },
          userId
        )
        const cash = payments[0].payment
        expect(await walletOf(tx, patientId)).toBe(4000)

        await reversePayment(tx, cash.id, { userId, reason: 'IT keyed twice' })

        expect(await walletOf(tx, patientId)).toBe(0)
        expect(await glDeposits(tx, patientId)).toBe(0)
        expect(Number((await invoiceOf(tx, invoiceId)).balance)).toBe(6000)
        // The old rule's own row: a debit of the unallocated part, filed as it always was.
        const rows = await walletRowsOf(tx, cash.id)
        expect(rows.map((r) => r.shape)).toEqual([
          ['credit', 'payment', 4000],
          ['debit', 'refund', 4000],
        ])
      })
    })
  }
)
