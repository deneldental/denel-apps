/**
 * Receipt line items for a payment that paid no invoice (G04).
 *
 * `GET /api/payments/:id/receipt` normally builds its itemised table from the invoice lines of the
 * invoices a payment was allocated to. Since Task 8.1 a one-time payment that names its services is
 * an invoice, paid, so its receipt is an ordinary one and never comes here. This fallback is for
 * the payments that still pay no invoice: every one-time payment recorded before Task 8.1 (they
 * posted as unapplied patient credit, and stay that way — nothing is rewritten), and a deposit or a
 * request from an old browser tab that names no services. Such a payment has no invoice lines; the
 * only itemisation it carries is `payments.treatments`, the list the old sheet wrote. Its schema
 * comment marks that column deprecated for new code, but nothing else holds an old one-time
 * payment's items, so the receipt reads it here instead of dropping to a single "Service:" line.
 *
 * The result has the shape of an invoice-backed allocation, so the receipt's existing table renders
 * it unchanged, but every invoice-shaped field is empty: there is no invoice, and the receipt must
 * not print an invoice number, subtotal, tax or balance that does not exist.
 */

export interface ReceiptLineItem {
  name: string
  cost: number
}

export interface SyntheticReceiptAllocation {
  invoiceNumber: string
  invoiceTotal: null
  invoiceSubtotal: null
  invoiceTaxTotal: null
  amountApplied: number
  remainingBalance: null
  status: null
  treatments: string[]
  items: ReceiptLineItem[]
}

export function buildTreatmentFallbackAllocation(
  treatments: unknown,
  amountApplied: number
): SyntheticReceiptAllocation | null {
  if (!Array.isArray(treatments)) return null

  const items: ReceiptLineItem[] = []
  for (const raw of treatments) {
    if (!raw || typeof raw !== 'object') continue
    const entry = raw as { name?: unknown; amount?: unknown }
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    const cost = Number(entry.amount)
    if (!name || entry.amount == null || !Number.isFinite(cost)) continue
    items.push({ name, cost })
  }

  if (items.length === 0) return null

  return {
    invoiceNumber: '',
    invoiceTotal: null,
    invoiceSubtotal: null,
    invoiceTaxTotal: null,
    amountApplied,
    remainingBalance: null,
    status: null,
    treatments: items.map((i) => i.name),
    items,
  }
}
