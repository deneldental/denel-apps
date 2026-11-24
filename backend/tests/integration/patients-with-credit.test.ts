/**
 * Patient credit is ONE figure: the wallet (`patient_wallets.creditBalance`, with its
 * `wallet_transactions`). Task 8.2 / P2-41.
 *
 * Regression test for getPatientsWithCredit — backs `GET /api/payments/patients-with-credit`.
 *
 * Bug 1: the route was never added to payments.ts (the H19 remediation shipped
 * the frontend caller but not the backend route). `GET /patients-with-credit`
 * fell through to the `/:id` catch-all, which queried the UUID `payments.id`
 * column with the literal string "patients-with-credit" → Postgres error → the
 * handler swallowed it and returned 500. The /refunds page showed
 * "Failed to fetch payment".
 *
 * Bug 2 (P2-41): once the route existed it read `patient_balances.deposit_balance`, a column no
 * caller of `applyDelta` has ever written. Every deposit therefore showed an empty refund list, and
 * `GET /api/payments/patient/:id/credit` answered GH₵0 for the same patient. The wallet is what the
 * ledger's Wallet card, Receive Payment, `postRefund`'s own check and `lib/reconciliation.ts` (GL
 * 2200 against SUM(wallets)) already use, so it is the figure the list, the credit read and the
 * apply-credit paths use too. Nothing reads `deposit_balance` any more.
 *
 * Everything here runs inside `withRollback`. The HTTP-level scenario (the list, GET /credit and the
 * ledger agreeing step by step; the FIFO route; the ledger's refund rows) is in
 * `payments-credit-routes.test.ts`.
 *
 * Money is in PESEWAS (cents): 25050 = GHS 250.50.
 */

import { and, eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import * as schema from '../../src/db/schema'
import { createEstimateDraft } from '../../src/lib/estimate-service'
import { issueInvoice } from '../../src/lib/invoice-service'
import { getWalletBalance } from '../../src/lib/ledger-service'
import {
  applyCreditToInvoice,
  getPatientsWithCredit,
  postRefund,
  recordLegacyPayment,
} from '../../src/lib/payment-service'
import {
  accountIdByCode,
  anyUserId,
  makeCatalogService,
  makeDraftInvoice,
  makePatient,
} from './_fixtures'
import { noDb, withRollback } from './_setup'

/**
 * These tests are about the service's own rules, not the archived-patient rule (archived-patient-lists.test.ts
 * proves that one): they read as the Administrator, who sees every patient. The option is required (Fix round 1,
 * M-2), so every call says which view it is.
 */
const ADMIN_VIEW = { hideArchivedPatients: false } as const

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
async function walletOf(tx: DB, patientId: string): Promise<number | null> {
  const wallet = await tx.query.patientWallets.findFirst({
    where: eq(schema.patientWallets.patientId, patientId),
  })
  return wallet ? Number(wallet.creditBalance) : null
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

async function allocationsOf(tx: DB, paymentId: string) {
  return tx
    .select()
    .from(schema.paymentAllocations)
    .where(eq(schema.paymentAllocations.paymentId, paymentId))
}

describe.skipIf(noDb)('getPatientsWithCredit', () => {
  it('returns only patients with a positive deposit balance, with a numeric balance', async () => {
    const result = await withRollback(async (tx) => {
      const [withCredit] = await tx
        .insert(schema.patients)
        .values({
          name: 'Credit Holder',
          patientId: '#TEST-CREDIT',
          dob: new Date('1990-01-01'),
          gender: 'other',
        })
        .returning()
      await tx
        .insert(schema.patientWallets)
        .values({ patientId: withCredit.id, creditBalance: 25050 })

      const [noCredit] = await tx
        .insert(schema.patients)
        .values({
          name: 'No Credit',
          patientId: '#TEST-NOCREDIT',
          dob: new Date('1990-01-01'),
          gender: 'other',
        })
        .returning()
      await tx.insert(schema.patientWallets).values({ patientId: noCredit.id, creditBalance: 0 })

      return getPatientsWithCredit(tx, ADMIN_VIEW)
    })

    const holder = result.find((p) => p.name === 'Credit Holder')
    expect(holder).toBeDefined()
    expect(holder?.patientCode).toBe('#TEST-CREDIT')
    // Cents since migration 0209 — 25050 = GHS 250.50.
    expect(holder?.depositBalance).toBe(25050)
    expect(typeof holder?.depositBalance).toBe('number')

    // A zero deposit balance must be excluded.
    expect(result.some((p) => p.name === 'No Credit')).toBe(false)
  })

  it('a wallet of 25050 with no patient_balances row is listed', async () => {
    await withRollback(async (tx) => {
      const patientId = await makePatient(tx, 'IT Wallet Only')
      await tx.insert(schema.patientWallets).values({ patientId, creditBalance: 25050 })
      // The point of the test: nothing ever wrote a patient_balances row for this patient.
      expect(
        await tx.query.patientBalances.findFirst({
          where: eq(schema.patientBalances.patientId, patientId),
        })
      ).toBeUndefined()

      const listed = (await getPatientsWithCredit(tx, ADMIN_VIEW)).find(
        (p) => p.patientId === patientId
      )

      expect(listed?.depositBalance).toBe(25050)
      expect(listed?.name).toBe('IT Wallet Only')
    })
  })

  it('deposit_balance > 0 with a wallet of 0 is not listed', async () => {
    await withRollback(async (tx) => {
      // The old column, set by hand (only `recomputeFromLedger`, the legacy backfill, ever writes it):
      // a wallet of 0 ...
      const emptyWallet = await makePatient(tx, 'IT Old Column And Empty Wallet')
      await tx.insert(schema.patientWallets).values({ patientId: emptyWallet, creditBalance: 0 })
      await tx
        .insert(schema.patientBalances)
        .values({ patientId: emptyWallet, depositBalance: 5000, arBalance: 0 })
      // ... and no wallet at all.
      const noWallet = await makePatient(tx, 'IT Old Column And No Wallet')
      await tx
        .insert(schema.patientBalances)
        .values({ patientId: noWallet, depositBalance: 7000, arBalance: 0 })

      const listed = await getPatientsWithCredit(tx, ADMIN_VIEW)

      expect(listed.some((p) => p.patientId === emptyWallet)).toBe(false)
      expect(listed.some((p) => p.patientId === noWallet)).toBe(false)
    })
  })

  it('lists the biggest wallet first', async () => {
    await withRollback(async (tx) => {
      const small = await makePatient(tx, 'IT Small Wallet')
      const big = await makePatient(tx, 'IT Big Wallet')
      await tx.insert(schema.patientWallets).values({ patientId: small, creditBalance: 1000 })
      await tx.insert(schema.patientWallets).values({ patientId: big, creditBalance: 99000 })

      const ids = (await getPatientsWithCredit(tx, ADMIN_VIEW)).map((p) => p.patientId)

      expect(ids.indexOf(big)).toBeGreaterThanOrEqual(0)
      expect(ids.indexOf(big)).toBeLessThan(ids.indexOf(small))
    })
  })
})

describe.skipIf(noDb)('getWalletBalance', () => {
  it('reads the wallet, answers 0 for a patient with none, and creates no wallet row', async () => {
    await withRollback(async (tx) => {
      const none = await makePatient(tx, 'IT No Wallet Yet')
      expect(await getWalletBalance(tx, none)).toBe(0)
      // A GET must not write: `getOrCreateWallet` would have inserted a row here.
      expect(await walletOf(tx, none)).toBeNull()

      const funded = await makePatient(tx, 'IT Funded Wallet')
      await tx.insert(schema.patientWallets).values({ patientId: funded, creditBalance: 25050 })
      expect(await getWalletBalance(tx, funded)).toBe(25050)
    })
  })
})

describe.skipIf(noDb)('applyCreditToInvoice — the wallet is the credit that is spent', () => {
  it('applyCreditToInvoice on a payment with stale unallocated_amount rejects and leaves GL 2200 unchanged', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx, 'IT Stale Credit')

      // A cash deposit of GHS 150.00: the payment says 15000 unallocated, the wallet and GL 2200 hold 15000.
      const deposit = await recordLegacyPayment(
        tx,
        { patientId, amount: 15000, method: 'cash' },
        userId
      )
      const depositId = deposit.payments[0].payment.id
      // GHS 40.00 of it is spent through a wallet-method payment (Receive Payment's "Wallet credit"
      // source). That only debits the wallet; the deposit payment still says 15000 unallocated.
      const smallInvoice = await issuedInvoice(tx, patientId, userId, 4000)
      await recordLegacyPayment(
        tx,
        { patientId, amount: 4000, method: 'wallet', invoiceId: smallInvoice },
        userId
      )
      expect(await walletOf(tx, patientId)).toBe(11000)
      expect(await glDeposits(tx, patientId)).toBe(11000)
      expect((await paymentOf(tx, depositId)).unallocatedAmount).toBe(15000)

      // Applying all 15000 of the (stale) payment to a new invoice asks the wallet for more than it holds.
      const bigInvoice = await issuedInvoice(tx, patientId, userId, 15000)
      await expect(applyCreditToInvoice(tx, depositId, bigInvoice, 15000, userId)).rejects.toThrow(
        /wallet/i
      )

      // Nothing changed: it used to post DR 2200 / CR 1200 anyway and leave the GL below the wallet.
      expect(await glDeposits(tx, patientId)).toBe(11000)
      expect(await walletOf(tx, patientId)).toBe(11000)
      const invoice = await invoiceOf(tx, bigInvoice)
      expect(invoice.status).toBe('issued')
      expect(invoice.balance).toBe(15000)
      expect(invoice.paidAmount).toBe(0)
      const payment = await paymentOf(tx, depositId)
      expect(payment.allocatedAmount).toBe(0)
      expect(payment.unallocatedAmount).toBe(15000)
      expect(await allocationsOf(tx, depositId)).toHaveLength(0)
    })
  })

  it('applyCreditToInvoice spends the wallet it was asked for, and the GL follows it', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx, 'IT Spend Credit')
      const deposit = await recordLegacyPayment(
        tx,
        { patientId, amount: 15000, method: 'cash' },
        userId
      )
      const depositId = deposit.payments[0].payment.id
      const invoiceId = await issuedInvoice(tx, patientId, userId, 6000)

      await applyCreditToInvoice(tx, depositId, invoiceId, 6000, userId)

      expect(await walletOf(tx, patientId)).toBe(9000)
      expect(await glDeposits(tx, patientId)).toBe(9000)
      const invoice = await invoiceOf(tx, invoiceId)
      expect(invoice.status).toBe('paid')
      expect(invoice.balance).toBe(0)
      expect((await paymentOf(tx, depositId)).unallocatedAmount).toBe(9000)
    })
  })

  it('applyCreditToInvoice refuses a draft invoice and records nothing', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx, 'IT Draft Credit')
      const deposit = await recordLegacyPayment(
        tx,
        { patientId, amount: 20000, method: 'cash' },
        userId
      )
      const depositId = deposit.payments[0].payment.id
      // A doctor's estimate is a DRAFT invoice: no ledger entry, no AR, yet it carries a balance.
      const svc = await makeCatalogService(tx, { userId, amount: 20000 })
      const { invoice: draft } = await createEstimateDraft(
        tx,
        { patientId, lines: [{ serviceId: svc.serviceId }] },
        userId
      )
      expect(draft.status).toBe('draft')
      expect(draft.balance).toBe(20000)

      // Pre-fix this posted DR 2200 / CR 1200 with no AR debit to settle, and flipped the draft to paid.
      await expect(applyCreditToInvoice(tx, depositId, draft.id, 20000, userId)).rejects.toThrow(
        /draft/i
      )

      const invoice = await invoiceOf(tx, draft.id)
      expect(invoice.status).toBe('draft')
      expect(invoice.balance).toBe(20000)
      expect(invoice.paidAmount).toBe(0)
      expect(await allocationsOf(tx, depositId)).toHaveLength(0)
      const payment = await paymentOf(tx, depositId)
      expect(payment.allocatedAmount).toBe(0)
      expect(payment.unallocatedAmount).toBe(20000)
      expect(await walletOf(tx, patientId)).toBe(20000)
      expect(await glDeposits(tx, patientId)).toBe(20000)
    })
  })

  it('applyCreditToInvoice refuses a refund payment and records nothing', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx, 'IT Refund As Credit')
      await recordLegacyPayment(tx, { patientId, amount: 15000, method: 'cash' }, userId)
      const { payment: refund } = await postRefund(
        tx,
        { patientId, amount: 5000, method: 'cash' },
        userId
      )
      // Why it looks like credit: a posted refund row carries unallocated_amount = amount.
      expect(refund.direction).toBe('outgoing')
      expect(refund.unallocatedAmount).toBe(5000)
      const invoiceId = await issuedInvoice(tx, patientId, userId, 5000)

      await expect(applyCreditToInvoice(tx, refund.id, invoiceId, 5000, userId)).rejects.toThrow(
        /refund/i
      )

      expect(await walletOf(tx, patientId)).toBe(10000)
      expect(await glDeposits(tx, patientId)).toBe(10000)
      const invoice = await invoiceOf(tx, invoiceId)
      expect(invoice.status).toBe('issued')
      expect(invoice.balance).toBe(5000)
      expect(await allocationsOf(tx, refund.id)).toHaveLength(0)
      expect((await paymentOf(tx, refund.id)).unallocatedAmount).toBe(5000)
    })
  })
})

describe.skipIf(noDb)('postRefund — only a method that moves money out of the clinic', () => {
  it('postRefund refuses wallet, insurance and an unknown method with a sentence and records nothing', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx, 'IT Refund Methods')
      await recordLegacyPayment(tx, { patientId, amount: 15000, method: 'cash' }, userId)
      const walletBefore = await walletOf(tx, patientId)
      const glBefore = await glDeposits(tx, patientId)
      expect(walletBefore).toBe(15000)
      expect(glBefore).toBe(15000)

      // A "refund by wallet" would post DR 2200 / CR 2200; one by insurance credits an insurer's
      // receivable; an unknown slug used to be posted to Cash under a name nobody can find.
      const refusals: Array<[string, RegExp]> = [
        ['wallet', /wallet credit/i],
        ['insurance', /insurance/i],
        ['no_such_method', /unknown payment method "no_such_method"/],
      ]
      for (const [method, sentence] of refusals) {
        await expect(
          postRefund(tx, { patientId, amount: 5000, method: method as never }, userId),
          `a refund by ${method}`
        ).rejects.toThrow(sentence)
      }

      const outgoing = await tx
        .select()
        .from(schema.payments)
        .where(
          and(eq(schema.payments.patientId, patientId), eq(schema.payments.direction, 'outgoing'))
        )
      expect(outgoing).toHaveLength(0)
      expect(await walletOf(tx, patientId)).toBe(walletBefore)
      expect(await glDeposits(tx, patientId)).toBe(glBefore)
    })
  })

  it('postRefund still pays a deposit back by cash, and the wallet, GL 2200 and the list agree', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx, 'IT Refundable Deposit')
      await recordLegacyPayment(tx, { patientId, amount: 15000, method: 'cash' }, userId)
      expect(
        (await getPatientsWithCredit(tx, ADMIN_VIEW)).find((p) => p.patientId === patientId)
      ).toMatchObject({ depositBalance: 15000 })

      await postRefund(tx, { patientId, amount: 6000, method: 'cash' }, userId)

      expect(await walletOf(tx, patientId)).toBe(9000)
      expect(await glDeposits(tx, patientId)).toBe(9000)
      expect(
        (await getPatientsWithCredit(tx, ADMIN_VIEW)).find((p) => p.patientId === patientId)
      ).toMatchObject({ depositBalance: 9000 })

      await postRefund(tx, { patientId, amount: 9000, method: 'cash' }, userId)

      expect(await walletOf(tx, patientId)).toBe(0)
      expect(await glDeposits(tx, patientId)).toBe(0)
      expect(
        (await getPatientsWithCredit(tx, ADMIN_VIEW)).some((p) => p.patientId === patientId)
      ).toBe(false)
    })
  })
})
