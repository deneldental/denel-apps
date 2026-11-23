/**
 * refundable-credit.ts — how much of a patient's wallet can be paid back in cash (Task 8.18, P2-81a).
 *
 * The wallet (`patient_wallets.creditBalance`) is the one patient-credit figure, and `postRefund` pays it
 * out. A reconciliation entry (`POST /api/insurance/reconciliation`) credits the wallet by what the clinic
 * CHARGED the insurer before the insurer has paid anything, so that credit is not money the clinic holds:
 * a receptionist who may raise claims could otherwise mint refundable credit. The owner's rule
 * (2026-11-14), the same for the refund list, the credit read the refund dialog uses and `postRefund`:
 *
 *   refundable = the wallet less the CLAIM CREDIT NOT YET BACKED, never below 0
 *
 * where the claim credit not yet backed is the sum of `chargedAmount` over the patient's entries that
 * credited the wallet (`walletTransactionId` set) and whose insurer payment nobody has recorded
 * (`reconciledAt` empty). The Administrator's PATCH sets `reconciledAt`, and from then on the claim's
 * credit is refundable; DELETE reverses the wallet credit and removes the entry, so it stops counting.
 * Every other credit (deposits, credit notes, top-ups, reversals) is refundable as before.
 *
 * Known conservative limit, accepted: there is no per-lot tracking, so a patient who SPENT the claim credit
 * on an invoice while the claim is still unreconciled has their own deposit held back by the same amount
 * until it is reconciled. The wallet itself (what Receive Payment may spend, GL 2200 and its
 * reconciliation) is NOT changed by any of this: claim credit pays invoices; it just cannot be paid out.
 *
 * Money is integer pesewas. Both readers only read: they create nothing.
 */

import { formatAmount } from '@denel/utils'
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import type { DB } from '../db'
import { insuranceReconciliation } from '../db/schema'

/** The entries whose wallet credit the insurer has not paid for yet. */
const unbackedClaimCredit = and(
  isNotNull(insuranceReconciliation.walletTransactionId),
  isNull(insuranceReconciliation.reconciledAt)
)

/**
 * The claim credit of ONE patient that is not yet backed by the insurer's payment, in pesewas (0 for a
 * patient with no such claim). Takes the pool or a transaction handle: `postRefund` calls it inside its
 * own transaction, after it has locked the wallet row.
 */
export async function claimCreditHeldBack(db: DB, patientId: string): Promise<number> {
  const [row] = await db
    .select({ held: sql<string>`COALESCE(SUM(${insuranceReconciliation.chargedAmount}), 0)` })
    .from(insuranceReconciliation)
    .where(and(eq(insuranceReconciliation.patientId, patientId), unbackedClaimCredit))
  // SUM of an integer column is a bigint, which the driver hands back as text.
  return Number(row?.held ?? 0)
}

/**
 * The same figure for every patient that has any, in one query (the refund list asks it once, not once
 * per patient). A patient with no unbacked claim is not in the map.
 */
export async function claimCreditHeldBackByPatient(db: DB): Promise<Map<string, number>> {
  const rows = await db
    .select({
      patientId: insuranceReconciliation.patientId,
      held: sql<string>`COALESCE(SUM(${insuranceReconciliation.chargedAmount}), 0)`,
    })
    .from(insuranceReconciliation)
    .where(unbackedClaimCredit)
    .groupBy(insuranceReconciliation.patientId)
  return new Map(rows.map((r) => [r.patientId, Number(r.held)]))
}

/** What can be paid back: the wallet less the claim credit not yet backed, never below 0. */
export function refundableOf(wallet: number, claimCredit: number): number {
  return Math.max(0, wallet - claimCredit)
}

/**
 * The part of the wallet that cannot be refunded yet: the claim credit, but never more than the wallet
 * holds (a claim whose credit was spent on an invoice leaves a wallet smaller than the claim). With
 * `refundableOf` it adds up to the wallet.
 */
export function heldBackOf(wallet: number, claimCredit: number): number {
  return Math.max(0, wallet) - refundableOf(wallet, claimCredit)
}

/**
 * The sentence a refund that reaches into the held-back credit is refused with (a `PaymentInputError`).
 * It says why the money is held, not whose it is: in the accepted "spent claim credit" case the claim's
 * credit has gone on an invoice and what is held back is the patient's own deposit.
 */
export function claimCreditNotRefundable(wallet: number, claimCredit: number): string {
  return `GHS ${formatAmount(heldBackOf(wallet, claimCredit))} of this patient's credit is held back while an insurance claim of theirs is unpaid, so only GHS ${formatAmount(refundableOf(wallet, claimCredit))} can be refunded now. The rest can be refunded once the insurer's payment is recorded.`
}
