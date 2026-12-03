import { formatDateTime } from '@/lib/utils'

/**
 * The decisions a payment receipt makes, shared by the on-screen slip
 * (`receipt-view-dialog.tsx`) and the printed one (`receipt.ts`), which draw from the same data.
 */

/**
 * A date on a money document, written the one way the project writes them (`formatDateTime`:
 * `10 Nov 2026, 18:05`, 24-hour, in the clinic's zone), whatever the browser's language is.
 *
 * `value` is what the server sent: ISO-8601 text (`generatedAt` is the payment's own moment,
 * `appointmentDate` the visit's). It used to be locale text read back with `new Date(text)`, which
 * takes a day-first "10/11/2026" for October and fails from the 13th. Nothing or an empty text is
 * now. Text that is no date is returned as it came, so markup stays text for whoever escapes it.
 */
export function formatReceiptDate(value: string | null | undefined): string {
  if (value == null || value === '') return formatDateTime(new Date())
  return formatDateTime(value) || value
}

/** The fields of an allocation that exist only when there is a real invoice behind it. */
interface InvoiceBacked {
  invoiceTotal?: number | null
  invoiceSubtotal?: number | null
  invoiceTaxTotal?: number | null
  /**
   * The invoice's own header discount and surcharge, for a caller that has them: the invoice slip reads them
   * off the invoice. A receipt's allocation does not carry them, so a receipt nets each invoice instead.
   */
  invoiceDiscountTotal?: number | null
  invoiceSurchargeTotal?: number | null
}

/**
 * True when at least one allocation is a real invoice, so Subtotal / Taxes / Total mean something.
 * A one-time payment that pays no invoice is itemised from what it recorded (G04) and carries no
 * invoice figures; summing those nulls would print an invoice of GHS 0.00 above a payment that
 * was not for an invoice.
 */
export function hasInvoiceTotals(allocations: InvoiceBacked[] | undefined): boolean {
  return (allocations ?? []).some((a) => a.invoiceSubtotal != null || a.invoiceTotal != null)
}

/** The rows above PAID on a receipt of an invoice, in pesewas. They always read as a sum. */
export interface ReceiptTotals {
  /** What the invoices' lines come to before any discount or surcharge, tax left out. */
  subtotal: number
  taxes: number
  /** What the invoices took off (0 for none). */
  discount: number
  /**
   * What the invoices added on top (0 for none). Each invoice is netted to a discount or a surcharge (unless
   * its own header figures say both), so one invoice shows one of the two; a receipt of several can show both.
   */
  surcharge: number
  total: number
  /**
   * True when every allocation carried figures of its own, so the rows above are the invoices'. False is the
   * older sum (`subtotal + taxes`, no discount or surcharge), used when any allocation's figures are not known.
   */
  ownTotals: boolean
}

/** The figures an allocation is worked from (every one of them is known). */
interface OwnFigures {
  subtotal: number
  taxes: number
  total: number
}

/**
 * An allocation's own figures, or null when they are not known: a missing subtotal or total, or a subtotal of
 * 0 or less beside a total above zero. The server sends `Number(inv.subtotal ?? 0)`, so an invoice that never
 * stored a subtotal arrives as 0 and not as a null; read as figures it would be a surcharge as large as its
 * whole total.
 */
function ownFiguresOf(a: InvoiceBacked): OwnFigures | null {
  if (a.invoiceSubtotal == null || a.invoiceTotal == null) return null
  if (a.invoiceSubtotal <= 0 && a.invoiceTotal > 0) return null
  return { subtotal: a.invoiceSubtotal, taxes: a.invoiceTaxTotal || 0, total: a.invoiceTotal }
}

/**
 * One invoice's discount and surcharge. The invoice maths is `total = subtotal + surcharge - discount + tax`
 * (a database rule), so when the caller has the header's own two figures and they make the total they are
 * exact, and an invoice with both shows both. Otherwise the invoice is netted: what lies between
 * `subtotal + taxes` and its total is a discount when the total is the lower, a surcharge when it is the higher.
 */
function discountAndSurchargeOf(
  a: InvoiceBacked,
  f: OwnFigures
): { discount: number; surcharge: number } {
  const discount = a.invoiceDiscountTotal
  const surcharge = a.invoiceSurchargeTotal
  if (
    discount != null &&
    surcharge != null &&
    discount >= 0 &&
    surcharge >= 0 &&
    f.subtotal - discount + surcharge + f.taxes === f.total
  ) {
    return { discount, surcharge }
  }
  const difference = f.subtotal + f.taxes - f.total
  return { discount: Math.max(0, difference), surcharge: Math.max(0, -difference) }
}

/**
 * The rows of an invoice receipt, worked out once for the printed receipt, the on-screen slip and the invoice
 * slip: `subtotal - discount + surcharge + taxes = total`, whatever the figures.
 *
 * Subtotal is the invoices' lines before any discount, so it and the taxes alone never made the
 * total (a 10 % discount was in none of the rows: Subtotal GHS 550.00, Total GHS 550.00, PAID GHS
 * 525.00). The total is the invoices' own (`invoiceTotal`: what the server worked out, discount,
 * surcharge and tax in), and each invoice's discount and surcharge are worked out on its own
 * (`discountAndSurchargeOf`) and summed: netted across the invoices, a discount on one and a surcharge on
 * another would cancel out of the rows (they still add up, so the rows are exact for any receipt whose
 * invoices are each one kind).
 *
 * An allocation whose own figures are not known (`ownFiguresOf`: an older receipt with no subtotal or total,
 * or a subtotal that arrived as 0) is not worked out from the others: the whole receipt falls back to
 * `subtotal + taxes`, with no discount or surcharge row, as it always did (`ownTotals` is false).
 */
export function receiptTotals(allocations: InvoiceBacked[] | undefined): ReceiptTotals {
  const list = allocations ?? []
  const subtotal = list.reduce((sum, a) => sum + (a.invoiceSubtotal || 0), 0)
  const taxes = list.reduce((sum, a) => sum + (a.invoiceTaxTotal || 0), 0)
  const olderSum: ReceiptTotals = {
    subtotal,
    taxes,
    discount: 0,
    surcharge: 0,
    total: subtotal + taxes,
    ownTotals: false,
  }
  if (list.length === 0) return olderSum

  let discount = 0
  let surcharge = 0
  let total = 0
  for (const a of list) {
    const f = ownFiguresOf(a)
    if (f === null) return olderSum
    const split = discountAndSurchargeOf(a, f)
    discount += split.discount
    surcharge += split.surcharge
    total += f.total
  }
  return { subtotal, taxes, discount, surcharge, total, ownTotals: true }
}

/**
 * What a receipt's Service row says (Task 8.22-E-6): the services its invoices were for, else what the
 * payment was for. Decided once for the on-screen slip and the printed one, so they cannot word it apart.
 */
export function receiptService(data: {
  allocations?: Array<{ treatments?: string[] }>
  paymentFor?: string | null
}): string {
  const fromAllocations =
    data.allocations?.flatMap((a) => a.treatments ?? []).filter((s) => s.trim()) ?? []
  if (fromAllocations.length > 0) return [...new Set(fromAllocations)].join(', ')
  return data.paymentFor || 'Service Payment'
}

/**
 * The note a receipt prints under its Service row, or null when there is none to print (Task 8.22-E-2). A note
 * that says what the Service row already says (a wallet top-up is recorded with the description "Wallet
 * top-up", which is also its service) adds nothing: equal after trimming, whatever the capitals, it is left
 * out. A note that only CONTAINS the service has more to say and stays.
 */
export function receiptNote(
  notes: string | null | undefined,
  service: string | null | undefined
): string | null {
  const note = (notes ?? '').trim()
  if (note === '') return null
  if (note.toLowerCase() === (service ?? '').trim().toLowerCase()) return null
  return notes ?? null
}

/**
 * The reference a receipt prints under its amounts (Task 8.22-E-6): the invoice number(s) it settled, else the
 * payment number(s). Null when the payment has neither.
 */
export function receiptReference(data: {
  invoiceNumbers?: string[]
  allocations?: Array<{ invoiceNumber: string }>
  paymentNumbers?: string[]
  paymentNumber?: string | null
}): string | null {
  const invoices = data.invoiceNumbers ?? data.allocations?.map((a) => a.invoiceNumber)
  if (invoices && invoices.length > 0) return invoices.join(', ')
  if (data.paymentNumbers && data.paymentNumbers.length > 0) return data.paymentNumbers.join(', ')
  return data.paymentNumber ?? null
}

/**
 * The balance a receipt prints after PAID (Task 8.22-E-6): the server's own figure, else what the invoices it
 * settled still owe added up. Null when neither is known: a balance is never made up.
 */
export function receiptBalance(data: {
  balance?: number | null
  allocations?: Array<{ remainingBalance: number | null }>
}): number | null {
  if (data.balance != null) return data.balance
  if (data.allocations && data.allocations.length > 0) {
    const balances = data.allocations
      .map((a) => a.remainingBalance)
      .filter((b): b is number => b != null)
    if (balances.length === 0) return null
    return balances.reduce((sum, b) => sum + b, 0)
  }
  return null
}

/**
 * The words that mark a receipt as no longer the whole truth: every payment on it has been
 * reversed, or only some of the methods of a split have been. Null for a payment in force (and
 * for a server that does not report a status).
 */
export function reversalBanner(status: string | undefined): string | null {
  if (status === 'reversed') return 'REVERSED'
  if (status === 'partly_reversed') return 'PART REVERSED'
  return null
}

/** Marks a single method that has been reversed, wherever its name is printed. */
export function methodStatusSuffix(status: string | undefined): string {
  return status === 'reversed' ? ' (reversed)' : ''
}

/**
 * Makes text safe to put inside an HTML document that is built as a string. The printed receipt
 * is such a document, and it carries text people typed: patient names, notes, the names recorded
 * on a payment's items, a method's reference.
 */
export function escapeHtml(text: string | null | undefined): string {
  return (text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
