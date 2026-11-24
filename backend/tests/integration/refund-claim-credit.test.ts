/**
 * Task 8.18 (P2-81a) — credit from an insurance claim the insurer has not paid yet is not refundable.
 *
 * `POST /api/insurance/reconciliation` credits the patient's wallet by what the clinic CHARGED the insurer
 * (a wallet row of source `insurance`, and the entry pointing at that row through `walletTransactionId`)
 * before the insurer has paid anything. The wallet is the one figure `postRefund` pays out in cash, so a
 * receptionist who may raise claims could mint refundable credit. The owner's rule (2026-11-14):
 *
 *   refundable = the wallet less the claim credit not yet backed by the insurer's payment, never below 0,
 *   where "not yet backed" = the patient's entries with `walletTransactionId` set and `reconciledAt` empty.
 *
 * The Administrator's PATCH sets `reconciledAt` (the claim's credit is then refundable); a deleted claim
 * reverses its wallet credit and goes. `lib/refundable-credit.ts` is the one place that does the sum, and
 * both `postRefund` (the door that pays) and `getPatientsWithCredit` (the refund list) ask it.
 *
 * Known conservative limit, accepted: a patient who SPENT the claim credit on an invoice while the claim is
 * still unreconciled has their own deposit held back by the same amount until it is reconciled (there is no
 * per-lot tracking). The "spent" test below pins it.
 *
 * Everything runs inside `withRollback`: nothing is committed. Money is in PESEWAS (5000 = GHS 50.00).
 *
 *   cd backend && node ../.superpowers/sdd/production-walkthrough-plan/db-serial.cjs -- node scripts/dev-local.mjs vitest run tests/integration/refund-claim-credit.test.ts
 */

import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import * as schema from '../../src/db/schema'
import { creditWallet, debitWallet } from '../../src/lib/ledger-service'
import {
  getPatientsWithCredit,
  postRefund,
  recordLegacyPayment,
} from '../../src/lib/payment-service'
import { PaymentInputError } from '../../src/lib/payment-sources'
import { claimCreditHeldBack } from '../../src/lib/refundable-credit'
import { anyUserId, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

/**
 * These tests are about the service's own rules, not the archived-patient rule (archived-patient-lists.test.ts
 * proves that one): they read as the Administrator, who sees every patient. The option is required (Fix round 1,
 * M-2), so every call says which view it is.
 */
const ADMIN_VIEW = { hideArchivedPatients: false } as const

const SENTENCE = (heldBack: string, refundable: string) =>
  `GHS ${heldBack} of this patient's credit is held back while an insurance claim of theirs is unpaid, so only GHS ${refundable} can be refunded now. The rest can be refunded once the insurer's payment is recorded.`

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

/** What a refund writes on the books: a debit to 2200 Patient Deposits for this patient. */
async function depositDebits(tx: DB, patientId: string): Promise<number> {
  const r = await tx.execute<{ n: string }>(sql`
    SELECT count(*)::text AS n
    FROM journal_lines jl
    JOIN accounts a ON a.id = jl.account_id
    WHERE a.code = '2200' AND jl.party_type = 'patient' AND jl.party_id = ${patientId} AND jl.debit > 0`)
  return Number(r.rows[0].n)
}

async function outgoingPayments(tx: DB, patientId: string) {
  return tx
    .select()
    .from(schema.payments)
    .where(and(eq(schema.payments.patientId, patientId), eq(schema.payments.direction, 'outgoing')))
}

/**
 * A reconciliation entry the way `POST /api/insurance/reconciliation` writes it: the wallet is credited
 * (a wallet row of source `insurance`) and the entry points at that row. `credited: false` is an entry
 * that credited nothing; `reconciled: true` is one the Administrator has recorded the insurer's payment on.
 */
async function makeClaim(
  tx: DB,
  patientId: string,
  userId: string,
  charged: number,
  opts: { credited?: boolean; reconciled?: boolean } = {}
) {
  const [company] = await tx
    .insert(schema.insuranceCompanies)
    .values({ name: `IT Insurer ${randomUUID().slice(0, 8)}` })
    .returning()
  let walletTransactionId: string | null = null
  if (opts.credited !== false) {
    const { transaction } = await creditWallet(
      tx,
      patientId,
      charged,
      'insurance',
      null,
      `Insurance: ${company.name} — Card IT-1`,
      userId
    )
    walletTransactionId = transaction.id
  }
  const [entry] = await tx
    .insert(schema.insuranceReconciliation)
    .values({
      companyId: company.id,
      patientId,
      cardNumber: 'IT-1',
      treatmentSourceType: 'invoice',
      treatmentSourceId: randomUUID(),
      chargedAmount: charged,
      walletTransactionId,
      recordedById: userId,
      ...(opts.reconciled ? { insurerPaidAmount: charged, reconciledAt: new Date() } : {}),
    })
    .returning()
  return entry
}

/** What the Administrator's PATCH writes when it records the insurer's payment. */
async function reconcile(tx: DB, entryId: string, paid: number) {
  await tx
    .update(schema.insuranceReconciliation)
    .set({ insurerPaidAmount: paid, reconciledAt: new Date() })
    .where(eq(schema.insuranceReconciliation.id, entryId))
}

/** A patient with a GHS 50.00 cash deposit and an unreconciled GHS 30.00 claim: a wallet of GHS 80.00. */
async function patientWithDepositAndClaim(tx: DB, name: string) {
  const userId = await anyUserId(tx)
  const patientId = await makePatient(tx, name)
  await recordLegacyPayment(tx, { patientId, amount: 5000, method: 'cash' }, userId)
  const claim = await makeClaim(tx, patientId, userId, 3000)
  expect(await walletOf(tx, patientId)).toBe(8000)
  return { userId, patientId, claim }
}

const listed = async (tx: DB, patientId: string) =>
  (await getPatientsWithCredit(tx, ADMIN_VIEW)).find((p) => p.patientId === patientId)

describe.skipIf(noDb)('the refund list — what can be refunded [P2-81a]', () => {
  it('lists the deposit as refundable and the unreconciled claim as held back', async () => {
    await withRollback(async (tx) => {
      const { patientId } = await patientWithDepositAndClaim(tx, 'IT Claim List')

      const row = await listed(tx, patientId)

      // `depositBalance` is the key the screen has always read: it now carries the REFUNDABLE figure.
      expect(row).toMatchObject({ depositBalance: 5000, heldBack: 3000, name: 'IT Claim List' })
      expect(typeof row?.depositBalance).toBe('number')
      expect(typeof row?.heldBack).toBe('number')
    })
  })

  it('leaves out a patient whose whole credit is an unreconciled claim', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx, 'IT Claim Only')
      await makeClaim(tx, patientId, userId, 3000)
      expect(await walletOf(tx, patientId)).toBe(3000)

      expect(await listed(tx, patientId)).toBeUndefined()
    })
  })

  it('a patient with no claim is listed as before, with nothing held back', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx, 'IT No Claim')
      await recordLegacyPayment(tx, { patientId, amount: 25050, method: 'cash' }, userId)

      expect(await listed(tx, patientId)).toMatchObject({ depositBalance: 25050, heldBack: 0 })
    })
  })

  it('lists the biggest REFUNDABLE credit first', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      // A big wallet that is mostly a claim, and a smaller wallet with none: the second refunds more.
      const mostlyClaim = await makePatient(tx, 'IT Mostly Claim')
      await recordLegacyPayment(
        tx,
        { patientId: mostlyClaim, amount: 1000, method: 'cash' },
        userId
      )
      await makeClaim(tx, mostlyClaim, userId, 90_000_000)
      const plain = await makePatient(tx, 'IT Plain Wallet')
      await recordLegacyPayment(tx, { patientId: plain, amount: 5000, method: 'cash' }, userId)

      const ids = (await getPatientsWithCredit(tx, ADMIN_VIEW)).map((p) => p.patientId)

      expect(ids.indexOf(plain)).toBeGreaterThanOrEqual(0)
      expect(ids.indexOf(mostlyClaim)).toBeGreaterThanOrEqual(0)
      expect(ids.indexOf(plain)).toBeLessThan(ids.indexOf(mostlyClaim))
    })
  })

  it('counts the claim once it is reconciled: the whole wallet is refundable and nothing is held back', async () => {
    await withRollback(async (tx) => {
      const { patientId, claim } = await patientWithDepositAndClaim(tx, 'IT Claim Reconciled')

      await reconcile(tx, claim.id, 3000)

      expect(await listed(tx, patientId)).toMatchObject({ depositBalance: 8000, heldBack: 0 })
    })
  })

  it('does not hold back a claim that credited nothing (no wallet row behind it)', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx, 'IT Claim No Credit')
      await recordLegacyPayment(tx, { patientId, amount: 5000, method: 'cash' }, userId)
      await makeClaim(tx, patientId, userId, 3000, { credited: false })

      expect(await listed(tx, patientId)).toMatchObject({ depositBalance: 5000, heldBack: 0 })
      expect(await claimCreditHeldBack(tx, patientId)).toBe(0)
    })
  })

  it('holds back only the unreconciled claims, and only this patient’s', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx, 'IT Claim Mixed')
      await recordLegacyPayment(tx, { patientId, amount: 5000, method: 'cash' }, userId)
      await makeClaim(tx, patientId, userId, 3000)
      await makeClaim(tx, patientId, userId, 2000, { reconciled: true })
      // Another patient's open claim must not hold this one's credit back.
      const other = await makePatient(tx, 'IT Claim Other Patient')
      await makeClaim(tx, other, userId, 7000)

      expect(await claimCreditHeldBack(tx, patientId)).toBe(3000)
      expect(await claimCreditHeldBack(tx, other)).toBe(7000)
      // Wallet 5000 + 3000 + 2000 = 10000, of which 3000 is held back.
      expect(await listed(tx, patientId)).toMatchObject({ depositBalance: 7000, heldBack: 3000 })
    })
  })

  it('a deleted claim no longer holds anything back', async () => {
    await withRollback(async (tx) => {
      const { userId, patientId, claim } = await patientWithDepositAndClaim(tx, 'IT Claim Deleted')

      // What DELETE /reconciliation/:id does: the wallet credit is reversed and the entry goes.
      await tx
        .delete(schema.insuranceReconciliation)
        .where(eq(schema.insuranceReconciliation.id, claim.id))
      await debitWallet(tx, patientId, 3000, 'insurance', null, 'Reversal', userId)

      expect(await claimCreditHeldBack(tx, patientId)).toBe(0)
      expect(await listed(tx, patientId)).toMatchObject({ depositBalance: 5000, heldBack: 0 })
    })
  })
})

describe.skipIf(noDb)('postRefund — never pays out credit an unpaid claim put in [P2-81a]', () => {
  it('refunds the refundable part: GHS 50.00 of a GHS 80.00 wallet', async () => {
    await withRollback(async (tx) => {
      const { userId, patientId } = await patientWithDepositAndClaim(tx, 'IT Refund Refundable')

      const { payment } = await postRefund(tx, { patientId, amount: 5000, method: 'cash' }, userId)

      expect(payment.status).toBe('posted')
      expect(payment.direction).toBe('outgoing')
      expect(payment.amount).toBe(5000)
      expect(await walletOf(tx, patientId)).toBe(3000)
      // What is left is exactly the claim credit: nothing more can be refunded, and nothing of it is listed.
      expect(await listed(tx, patientId)).toBeUndefined()
    })
  })

  it('refuses a refund that reaches into the claim credit, in a sentence, and writes nothing', async () => {
    await withRollback(async (tx) => {
      const { userId, patientId } = await patientWithDepositAndClaim(tx, 'IT Refund Over')
      const walletRows = await walletRowCount(tx, patientId)
      const debits = await depositDebits(tx, patientId)

      const refused = await postRefund(
        tx,
        { patientId, amount: 5100, method: 'cash' },
        userId
      ).then(
        () => null,
        (err: unknown) => err
      )

      // A PaymentInputError, so every route that maps one answers a 400 with the sentence.
      expect(refused, 'the refund must be refused').toBeInstanceOf(PaymentInputError)
      expect((refused as Error).message).toBe(SENTENCE('30.00', '50.00'))
      // Nothing was written: no payment row, no entry on the books, the wallet and its rows as they were.
      expect(await outgoingPayments(tx, patientId)).toHaveLength(0)
      expect(await depositDebits(tx, patientId)).toBe(debits)
      expect(await walletOf(tx, patientId)).toBe(8000)
      expect(await walletRowCount(tx, patientId)).toBe(walletRows)
    })
  })

  it('takes the refundable part to the pesewa and not a pesewa more', async () => {
    await withRollback(async (tx) => {
      const { userId, patientId } = await patientWithDepositAndClaim(tx, 'IT Refund Boundary')

      await expect(
        postRefund(tx, { patientId, amount: 5001, method: 'cash' }, userId)
      ).rejects.toThrow(SENTENCE('30.00', '50.00'))
      await expect(
        postRefund(tx, { patientId, amount: 5000, method: 'cash' }, userId)
      ).resolves.toBeDefined()
      expect(await walletOf(tx, patientId)).toBe(3000)
    })
  })

  it('refuses any refund for a patient whose whole credit is an unreconciled claim', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx, 'IT Refund Claim Only')
      await makeClaim(tx, patientId, userId, 3000)

      await expect(
        postRefund(tx, { patientId, amount: 1, method: 'cash' }, userId)
      ).rejects.toThrow(SENTENCE('30.00', '0.00'))
      await expect(
        postRefund(tx, { patientId, amount: 3000, method: 'cash' }, userId)
      ).rejects.toBeInstanceOf(PaymentInputError)

      expect(await outgoingPayments(tx, patientId)).toHaveLength(0)
      expect(await walletOf(tx, patientId)).toBe(3000)
    })
  })

  it('refunds the rest once the insurer’s payment is recorded', async () => {
    await withRollback(async (tx) => {
      const { userId, patientId, claim } = await patientWithDepositAndClaim(tx, 'IT Refund After')
      await expect(
        postRefund(tx, { patientId, amount: 8000, method: 'cash' }, userId)
      ).rejects.toThrow(SENTENCE('30.00', '50.00'))

      await reconcile(tx, claim.id, 3000)
      await postRefund(tx, { patientId, amount: 8000, method: 'cash' }, userId)

      expect(await walletOf(tx, patientId)).toBe(0)
      expect(await outgoingPayments(tx, patientId)).toHaveLength(1)
    })
  })

  it('a refund above the whole wallet still says what it always said', async () => {
    await withRollback(async (tx) => {
      const { userId, patientId } = await patientWithDepositAndClaim(tx, 'IT Refund Above Wallet')

      const refused = await postRefund(
        tx,
        { patientId, amount: 8100, method: 'cash' },
        userId
      ).then(
        () => null,
        (err: unknown) => err
      )

      expect(refused).toBeInstanceOf(Error)
      // Today's error, word for word: the claim rule is only asked of a refund the wallet could pay.
      expect((refused as Error).message).toBe(
        "refund of 81.00 exceeds the patient's wallet credit 80.00"
      )
      expect(refused).not.toBeInstanceOf(PaymentInputError)
      expect(await walletOf(tx, patientId)).toBe(8000)
    })
  })

  it('does not touch a patient with no claim at all: the whole wallet refunds as before', async () => {
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx, 'IT Refund No Claim')
      await recordLegacyPayment(tx, { patientId, amount: 15000, method: 'cash' }, userId)

      await postRefund(tx, { patientId, amount: 15000, method: 'cash' }, userId)

      expect(await walletOf(tx, patientId)).toBe(0)
    })
  })

  it('holds back a claim the patient already SPENT while it is unreconciled (the accepted, conservative limit)', async () => {
    await withRollback(async (tx) => {
      const { userId, patientId } = await patientWithDepositAndClaim(tx, 'IT Refund Spent Claim')
      // GHS 30.00 of the credit pays an invoice: the wallet falls to GHS 50.00, but the claim is still
      // open, so the patient's own GHS 50.00 deposit is held back by GHS 30.00 until it is reconciled.
      await debitWallet(tx, patientId, 3000, 'invoice_charge', null, 'Credit applied', userId)
      expect(await walletOf(tx, patientId)).toBe(5000)

      expect(await listed(tx, patientId)).toMatchObject({ depositBalance: 2000, heldBack: 3000 })
      await expect(
        postRefund(tx, { patientId, amount: 2001, method: 'cash' }, userId)
      ).rejects.toThrow(SENTENCE('30.00', '20.00'))
      await expect(
        postRefund(tx, { patientId, amount: 2000, method: 'cash' }, userId)
      ).resolves.toBeDefined()
    })
  })
})
