/**
 * channel-accounts.ts
 *
 * Maps a payment method (cash, momo, bank_transfer, etc.) to the GL cash /
 * bank / clearing account that the payment hits. Loads codes from the Chart
 * of Accounts at runtime; new clinics can override the mapping in `settings`
 * later without code changes.
 */

import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import type { DB } from '../db'
import { accounts, paymentMethods } from '../db/schema'

export type PaymentMethod =
  | 'cash'
  | 'card'
  | 'insurance'
  | 'transfer'
  | 'momo'
  | 'bank_transfer'
  | 'cheque'
  /** Pays from the patient's existing deposit balance (2200 Patient Deposits).
   *  Functionally equivalent to the old `apply-credit` flow but surfaces in the
   *  transactions list with its own receipt, so the user sees every movement. */
  | 'wallet'

/** Exported for migration 0236's guard test: its SQL map must equal this one. */
export const METHOD_TO_CODE: Record<PaymentMethod, string> = {
  cash: '1000',
  card: '1030',
  momo: '1020',
  bank_transfer: '1010',
  transfer: '1010',
  cheque: '1010',
  insurance: '1210',
  /** Wallet payments hit Patient Deposits directly — DR Deposits / CR AR. */
  wallet: '2200',
}

/**
 * Resolve the GL account ID for a given payment method.
 *
 * Account-CODE precedence:
 *   1. the `glAccountCode` an admin pinned on the `payment_methods` lookup row
 *      whose `name` equals `method` (only when it's non-NULL). This is what lets
 *      admin-created slugs — `mobile_money`, `hubtel_pos`, … — post to the right
 *      channel instead of silently landing on Cash.
 *   2. else `METHOD_TO_CODE[method]` — the closed map of the 8 canonical /
 *      legacy slugs (cash, card, insurance, transfer, momo, bank_transfer,
 *      cheque, wallet), kept so those keep resolving with no lookup row needed.
 *   3. else `'1000'` (Cash on Hand).
 *
 * The resolved CODE is then looked up in the Chart of Accounts. If that code
 * isn't seeded, we fall back to the `'1000'` account; if even that is missing,
 * we throw (the CoA needs seeding).
 *
 * Signature is unchanged — callers pass whatever `method` string they hold
 * (many cast through `PaymentMethod`); an unknown slug just flows to step 2/3.
 */
export async function resolveChannelAccountId(db: DB, method: PaymentMethod): Promise<string> {
  const [configured] = await db
    .select({ glAccountCode: paymentMethods.glAccountCode })
    .from(paymentMethods)
    .where(and(eq(paymentMethods.name, method), isNotNull(paymentMethods.glAccountCode)))
    .limit(1)

  const code = configured?.glAccountCode ?? METHOD_TO_CODE[method] ?? '1000'
  const codes = [code, '1000']
  const rows = await db
    .select({ id: accounts.id, code: accounts.code })
    .from(accounts)
    .where(inArray(accounts.code, codes))

  const exact = rows.find((r) => r.code === code)
  if (exact) return exact.id

  const fallback = rows.find((r) => r.code === '1000')
  if (fallback) return fallback.id

  throw new Error(`No channel account found for method "${method}" — seed the CoA`)
}

/**
 * The methods among `methods` that nothing in the system knows.
 *
 * `resolveChannelAccountId` never refuses a method: an unknown slug posts to Cash, while the
 * payment row keeps the slug as typed, so a typo would be recorded as a cash receipt under a name
 * nobody can find. Callers that take the method from a request use this first.
 *
 * A method is known when an administrator has it ACTIVE in the `payment_methods` lookup
 * (Settings → Finance & Billing → Payment Methods), which is also the only list the portal offers.
 * With no lookup row at all it is known if it is one of the canonical slugs above, which keep
 * resolving with no row needed. A method an administrator has switched off is retired: it is not
 * known, even if it is a canonical slug.
 */
export async function unknownPaymentMethods(db: DB, methods: string[]): Promise<string[]> {
  const distinct = [...new Set(methods)]
  if (distinct.length === 0) return []
  const rows = await db
    .select({ name: paymentMethods.name, isActive: paymentMethods.isActive })
    .from(paymentMethods)
    .where(inArray(paymentMethods.name, distinct))
  const isActiveByName = new Map(rows.map((r) => [r.name, r.isActive]))
  return distinct.filter((method) => {
    const isActive = isActiveByName.get(method)
    if (isActive !== undefined) return !isActive
    return !Object.hasOwn(METHOD_TO_CODE, method)
  })
}

/** `mobile_money` -> `Mobile Money`: how a method with no name of its own is written. */
function titleCaseSlug(slug: string): string {
  return slug
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/**
 * The words a person reads for each payment method: the `payment_methods` lookup row's display name
 * (Settings → Payment Methods), else its slug in title case. Keyed by the slug a payment stores.
 *
 * Used wherever a payment's method is shown on a document or a list that a person did not type (the
 * daily report's payments, a patient statement), so `mobile_money` is never printed as it is stored.
 * A slug with no row at all (a method that was deleted, or an old canonical one) is not in the map:
 * ask `paymentMethodLabel`.
 */
export async function loadPaymentMethodLabels(db: DB): Promise<Map<string, string>> {
  const rows = await db
    .select({ name: paymentMethods.name, displayName: paymentMethods.displayName })
    .from(paymentMethods)
  return new Map(rows.map((row) => [row.name, row.displayName?.trim() || titleCaseSlug(row.name)]))
}

/** The label for a stored method slug, from `loadPaymentMethodLabels`; title case when it has no row. */
export function paymentMethodLabel(labels: Map<string, string>, slug: string): string {
  return labels.get(slug) ?? titleCaseSlug(slug)
}

/**
 * Convenience accessor for finding a control account by code (1200 AR,
 * 2200 Patient Deposits, etc.).
 */
export async function getAccountByCode(db: DB, code: string) {
  const row = await db.query.accounts.findFirst({ where: eq(accounts.code, code) })
  if (!row) throw new Error(`Account ${code} not found — seed the CoA`)
  return row
}
