import type { WorklistVisit } from '@/lib/actions/worklist'
import { Badge } from '@/shared/components/ui/badge'
import { formatCurrency } from '@/shared/utils/currency'

/** Integer CENTS in — every money value in this feature is a cent count. */
export const ghs = (cents: number) => formatCurrency(cents)

export function fmtTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

// `rescheduled` and the two legacy pre-arrival statuses are on the day's list since Task 8.8 (the old
// list named four statuses and missed them).
const STATUS_LABEL: Record<string, string> = {
  scheduled: 'Scheduled',
  confirmed: 'Confirmed',
  rescheduled: 'Rescheduled',
  booked: 'Booked',
  unconfirmed: 'Unconfirmed',
  checked_in: 'Checked in',
  in_chair: 'In chair',
  completed: 'Completed',
}

/** A visit's status as the day's list words it ("In chair"); one it does not know is shown as it is. */
export function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status
}

export function StatusBadge({ status }: { status: string }) {
  return (
    <Badge variant="outline" className="text-[10px] font-medium">
      {statusLabel(status)}
    </Badge>
  )
}

// A Map, not an object: `constructor` and `toString` are properties of every object, and not frequencies.
const VISIT_FREQUENCY_LABEL = new Map([
  ['single', 'Single visit'],
  ['multiple', 'Multiple visits'],
])

/**
 * What the doctor answered to "Visit frequency" on the estimate (`invoices.visit_frequency`), read-only
 * ("Visits: Multiple visits"), so reception sees it when choosing between paying now and a plan. Nothing is
 * drawn for a payload that carries none or a word the form never sends.
 */
export function VisitFrequencyLine({
  frequency,
  className,
}: {
  frequency: string | null | undefined
  className?: string
}) {
  const label = frequency ? VISIT_FREQUENCY_LABEL.get(frequency) : undefined
  if (!label) return null
  return <p className={className ?? 'text-xs text-muted-foreground'}>{`Visits: ${label}`}</p>
}

/**
 * An invoice that is no longer anyone's to collect on: the server never chooses one as a visit's
 * invoice (the day's list ranks them out), and a screen must not offer to collect on one if it ever
 * arrives.
 */
export const isClosedInvoiceStatus = (status: string | null | undefined) =>
  status === 'void' || status === 'written_off'

/** The estimate-routing state of a visit (only for requires-estimate visits). */
export function EstimateBadge({ visit }: { visit: WorklistVisit }) {
  if (visit.estimateInvoiceStatus === 'paid') {
    return (
      <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100 text-[10px]">
        Paid
      </Badge>
    )
  }
  // The server's word for a part-paid invoice is `partially_paid`; `partial` is the shorter spelling
  // this badge used to test for alone, which no invoice ever carried.
  if (
    visit.estimateInvoiceStatus === 'partially_paid' ||
    visit.estimateInvoiceStatus === 'partial'
  ) {
    return (
      <Badge className="bg-teal-100 text-teal-800 hover:bg-teal-100 text-[10px]">
        Partially Paid
      </Badge>
    )
  }
  if (!visit.requiresEstimate) return null
  const s = visit.estimateStatus
  if (s === 'awaiting_estimate') {
    return (
      <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100 text-[10px]">
        Needs estimate
      </Badge>
    )
  }
  if (s === 'estimate_ready') {
    return (
      <Badge className="bg-blue-100 text-blue-800 hover:bg-blue-100 text-[10px]">
        Estimate ready
      </Badge>
    )
  }
  if (s === 'invoiced') {
    return (
      <Badge className="bg-green-100 text-green-800 hover:bg-green-100 text-[10px]">Invoiced</Badge>
    )
  }
  return (
    <Badge variant="secondary" className="text-[10px]">
      Requires estimate
    </Badge>
  )
}
