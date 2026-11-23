import { getPatientLedger } from '@/lib/actions/patients'
import { useApiQuery } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'
import { formatCurrency } from '@/shared/utils/currency'

/**
 * A number the server sent, or null when it is missing or not a number (never made up, never 0). Only a
 * finite number, or a non-empty string that holds one, counts: JavaScript reads `Number('')`,
 * `Number(false)` and `Number([])` as 0 (and `Number(true)` as 1), and a total printed as "GH₵0.00
 * outstanding" beside a real count would be a figure made out of nothing.
 */
function finiteOrNull(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value)
    return Number.isFinite(n) ? n : null
  }
  return null
}

/**
 * What the patient's ledger (`GET /api/patients/:id/ledger`) says they owe: how many unpaid invoices,
 * and what they come to as the SERVER totals them. Null when nothing is owed, and for an answer that
 * cannot be read (not an object, no list): a ledger that could not be read is not "nothing owed", so
 * the caller says nothing rather than something false. The total alone is null when it is missing; the
 * count is still worth saying.
 */
export function outstandingOf(ledger: unknown): { count: number; total: number | null } | null {
  if (!ledger || typeof ledger !== 'object') return null
  const data = ledger as Record<string, unknown>
  const invoices = data.outstandingInvoices
  if (!Array.isArray(invoices) || invoices.length === 0) return null
  return { count: invoices.length, total: finiteOrNull(data.outstandingBalance) }
}

/**
 * A soft notice on the one-time payment sheet for a patient who already has unpaid invoices.
 *
 * A one-time payment for services is an invoice of its own, paid. With no visit behind it the server
 * cannot tell a new service from one the patient already owes for, so a cashier who re-picks the
 * services of an old invoice here would raise a second invoice and leave the first open. The notice
 * says so and says where to pay an existing invoice instead. It never blocks (it is often a new
 * service) and it is silent unless the ledger was read and says the patient owes.
 *
 * Shares the ledger read, and its cache key, with the patient's ledger tab.
 */
export function OutstandingInvoicesNotice({ patientId }: { patientId: string }) {
  const ledger = useApiQuery<unknown>(
    queryKeys.patients.balance(patientId),
    () => getPatientLedger(patientId),
    { retry: false }
  )
  const owed = outstandingOf(ledger.data)
  if (!owed) return null

  return (
    <div
      role="note"
      className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200"
    >
      This patient already has {owed.count} unpaid invoice{owed.count === 1 ? '' : 's'}
      {owed.total !== null ? ` (${formatCurrency(owed.total)} outstanding)` : ''}. This payment
      raises a new invoice for the services below. To pay one of the unpaid invoices instead, open
      the patient’s Ledger and click it.
    </div>
  )
}
