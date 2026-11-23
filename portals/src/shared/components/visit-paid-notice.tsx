import { getVisitPaidTotal } from '@/lib/actions/worklist'
import { useApiQuery } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'
import { formatCurrency } from '@/shared/utils/currency'

/**
 * Said in a cancel dialog when the visit was paid for: cancelling changes the visit's status and
 * nothing else, so what the patient paid (the fee taken at check-in, say) stays posted, its invoice
 * stays paid and the income stays booked. Nothing returns the money by itself.
 *
 * It reads what was paid for the visit (`GET /api/appointment-workflow/:id/paid-total`) each time the
 * dialog it sits in opens, and says nothing unless that is more than nothing: not for a figure that is
 * nothing, and not for someone who may not read payments (a doctor: the server answers 403), whose
 * screen must not claim "nothing was paid" either. A read that fails any other way says nothing too:
 * the notice is a help, never a claim. Mount it only while its dialog is open.
 */
export function VisitPaidNotice({ appointmentId }: { appointmentId: string }) {
  const paid = useApiQuery(
    queryKeys.appointments.paidTotal(appointmentId),
    () => getVisitPaidTotal(appointmentId),
    // Fresh every time the dialog opens (a payment may have been taken since the list loaded), and no
    // retry: a 403 is a permission, not a hiccup.
    { staleTime: 0, retry: false }
  )

  const paidTotal = paid.data?.paidTotal
  if (typeof paidTotal !== 'number' || !Number.isFinite(paidTotal) || paidTotal <= 0) return null

  return (
    <p
      role="note"
      className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200"
    >
      {formatCurrency(paidTotal)} was paid for this visit. Cancelling does not return it: reverse
      the payment in Payments &amp; Ledger, or ask an administrator for a refund.
    </p>
  )
}
