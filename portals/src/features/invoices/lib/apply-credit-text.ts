import { formatCurrency } from '@/shared/utils/currency'

/**
 * What the invoice composer's "Apply credit" button can apply to THIS invoice, in pesewas: the lesser
 * of what the invoice still owes and what the patient's wallet holds. An invoice balance that cannot be
 * read leaves the wallet figure (the label promises no more than it always did), never zero.
 */
export function applicableCredit(invoiceBalance: number, walletCredit: number): number {
  const wallet = Math.max(0, walletCredit)
  if (!Number.isFinite(invoiceBalance)) return wallet
  return Math.max(0, Math.min(invoiceBalance, wallet))
}

/**
 * The toast after a successful apply. `totalApplied` is PESEWAS, as the server sends it; it goes
 * through `formatCurrency`, so GH₵50.00 reads "Applied GH₵50.00 from 1 payment", never "Applied 5000".
 */
export function appliedCreditMessage(totalApplied: number, paymentCount: number): string {
  const payments = paymentCount === 1 ? 'payment' : 'payments'
  return `Applied ${formatCurrency(totalApplied)} from ${paymentCount} ${payments}`
}
