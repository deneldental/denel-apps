import type { QueryKey } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query-keys'
import { formatCurrency } from '@/shared/utils/currency'
import type { XrayCharge } from '../types'

export interface XrayChargeMessage {
  /** 'success' when a charge was made; 'warning' for everything else, so the person acts on it. */
  tone: 'success' | 'warning'
  text: string
}

/**
 * The sentence a screen shows after saving an X-ray, from the charge the server made for it (`null` when
 * the charge itself failed). `typeChosen` says whether the person picked an X-ray type: an unpriced
 * type is the administrator's to price, while no type at all is the person's own to fix.
 *
 * The text carries no "X-ray saved" of its own; each screen puts its own words in front.
 */
export function xrayChargeMessage(
  charge: XrayCharge | null,
  o: { typeChosen: boolean }
): XrayChargeMessage {
  if (charge === null) {
    return {
      tone: 'warning',
      text: "It could not be charged. Check the patient's invoices and add the charge by hand if it is missing.",
    }
  }

  if (charge.charged) {
    // A money figure the answer did not carry is said to be missing, never shown as zero.
    if (typeof charge.amount !== 'number') {
      return { tone: 'success', text: 'Charged, but the amount was not reported.' }
    }
    const amount = formatCurrency(charge.amount)
    if (charge.kind === 'direct') {
      return { tone: 'success', text: `Charged ${amount} as a counter receipt (no invoice).` }
    }
    return {
      tone: 'success',
      text: charge.invoiceNumber
        ? `Charged ${amount} on invoice ${charge.invoiceNumber}.`
        : `Charged ${amount}.`,
    }
  }

  return { tone: 'warning', text: `Nothing was charged${notChargedBecause(charge, o)}` }
}

/**
 * What a saved X-ray changes on the patient's money screens, beyond the X-ray lists: a charge raises an
 * invoice on the patient's account, so the patient's ledger (one cache entry, read by the ledger tab and by
 * the "already has unpaid invoices" notice) and the invoice lists are out of date and are refetched. A save
 * that charged nothing (skipped, a failed charge, or an answer with no charge at all) changes nothing there.
 */
export function chargeRefreshKeys(
  charge: XrayCharge | null | undefined,
  patientId: string
): QueryKey[] {
  if (charge?.charged !== true) return []
  return [queryKeys.patients.balance(patientId), queryKeys.invoices.all]
}

/** The part after "Nothing was charged": a colon and the reason, or a full stop when there is none. */
function notChargedBecause(charge: XrayCharge, o: { typeChosen: boolean }): string {
  switch (charge.reason) {
    case 'no_price':
      return o.typeChosen
        ? ': this X-ray type has no price yet. An administrator must price it in Services (an X-ray service linked to this type).'
        : ': no X-ray type was chosen, so there is no price to use. Choose the type when you save an X-ray.'
    case 'closed_period':
      return ': the accounting period is closed. Ask an administrator to open it, then add the charge by hand.'
    case 'zero_amount':
      return ': the price for this X-ray is zero.'
    case 'no_revenue_account':
      return ': the income account for X-rays is missing. Tell an administrator.'
    case 'skipped':
      return ': charging was switched off for this X-ray.'
    default:
      return '.'
  }
}
