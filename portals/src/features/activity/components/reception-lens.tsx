import { CircleDollarSign, FilePlus, Loader2, RefreshCw, Stethoscope, X } from 'lucide-react'
import { Fragment, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { PaymentPlanSheet } from '@/features/payment-plans/components/payment-plan-sheet'
import { InvoiceViewSheet } from '@/features/payments/components/invoice-view-sheet'
import { OneTimePaymentSheet } from '@/features/payments/components/one-time-payment-sheet'
import { ReceivePaymentDialog } from '@/features/payments/components/receive-payment-dialog'
import { updateAppointment } from '@/lib/actions/appointments'
import {
  cancelEstimate,
  getReceptionWorklist,
  routeVisit,
  type WorklistVisit,
} from '@/lib/actions/worklist'
import { useApiQuery } from '@/lib/query'
import { Badge } from '@/shared/components/ui/badge'
import { Button } from '@/shared/components/ui/button'
import { useAppointmentTypeLabel } from '@/shared/utils/appointment-type-label'
import { CancelVisitDialog } from './cancel-visit-dialog'
import { ConfirmEstimateSheet } from './confirm-estimate-sheet'
import { EstimateBadge, fmtTime, ghs, isClosedInvoiceStatus, StatusBadge } from './shared'

/**
 * Reception billing lens — the same day's visits, seen for billing. Visits with
 * a ready estimate can be Confirmed & paid; checked-in direct-bill visits can be
 * charged. The Confirm/Cancel actions are wired in P4.
 *
 * Each visit shows the ONE invoice the server chose for it (`estimateInvoiceId`, by what can still be
 * done with it: the newest issued or part-paid, else a draft, else the newest paid), and the buttons
 * follow THAT invoice's own status:
 *   - a draft (the doctor's estimate, or the remainder a split confirm left behind) → View estimate and
 *     Confirm & pay; a draft has nothing to collect on, so it never reaches Collect Payment;
 *   - an issued or part-paid invoice → View invoice and Collect Payment (Receive Payment on it);
 *   - none, for a patient who has arrived and is not waiting for the doctor → Create invoice (Task 8.1).
 *
 * A completed visit stays on the list, in a Done section after the visits still to do (Task 8.8, P2-24).
 * A Done row is for the bill only: it keeps View Ledger and the billing buttons above (a bill that was
 * forgotten can still be raised), and has no Cancel Visit, no Cancel Estimate and no "Send to doctor". It
 * is listed whether or not its invoice is paid; an ACTIVE visit whose invoice is paid is off this lens.
 */
const receptionWorklistKey = (date: string) => ['activity', 'reception-worklist', date] as const

export function ReceptionLens({ date }: { date: string }) {
  const [confirmFor, setConfirmFor] = useState<WorklistVisit | null>(null)
  const [planFor, setPlanFor] = useState<WorklistVisit | null>(null)
  const [viewInvoiceFor, setViewInvoiceFor] = useState<WorklistVisit | null>(null)
  const [collectFor, setCollectFor] = useState<WorklistVisit | null>(null)
  const [createInvoiceFor, setCreateInvoiceFor] = useState<WorklistVisit | null>(null)
  const [cancelVisitFor, setCancelVisitFor] = useState<WorklistVisit | null>(null)
  const [cancelling, setCancelling] = useState<string | null>(null)

  const worklistQuery = useApiQuery(receptionWorklistKey(date), () => getReceptionWorklist(date))
  const visits = worklistQuery.data?.visits ?? []
  // What is LISTED, in two parts: the visits still to do (an active visit whose invoice is paid is off
  // the billing lens, as before) and the finished ones, whatever their invoice says. The header counts
  // exactly these rows.
  const active = visits.filter(
    (v) => v.status !== 'completed' && v.estimateInvoiceStatus !== 'paid'
  )
  const done = visits.filter((v) => v.status === 'completed')
  const listed = [...active, ...done]
  const loading = worklistQuery.isLoading
  // A visit's type as the clinic wrote it ("Check-up"), not the stored name (P2-07).
  const typeLabel = useAppointmentTypeLabel()

  // Removed handleCancelVisit to use CancelVisitDialog directly
  async function handleCancel(v: WorklistVisit) {
    setCancelling(v.appointmentId)
    const res = await cancelEstimate(v.appointmentId)
    setCancelling(null)
    if (!res.success) {
      toast.error(res.error || 'Failed to cancel')
      return
    }
    toast.success('Estimate cancelled — back to the doctor.')
    void worklistQuery.refetch()
  }

  async function sendToDoctor(v: WorklistVisit) {
    const res = await routeVisit(v.appointmentId, true)
    if (!res.success) {
      toast.error(res.error || 'Failed to route')
      // The visit turned out to have an invoice (Task 8.21-B, P2-163), so the list on screen was out of date:
      // read it again, and the row shows what is true now.
      if (res.code === 'VISIT_ALREADY_INVOICED') void worklistQuery.refetch()
      return
    }
    toast.success('Sent to the doctor for an estimate.')
    void worklistQuery.refetch()
  }

  const ready = active.filter((v) => v.estimateStatus === 'estimate_ready').length

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          {loading
            ? 'Loading…'
            : `${active.length} visit${active.length === 1 ? '' : 's'}${done.length > 0 ? ` · ${done.length} done` : ''}`}
          {ready > 0 && (
            <span className="ml-2 rounded bg-blue-100 px-1.5 py-0.5 text-xs font-medium text-blue-800">
              {ready} estimate{ready === 1 ? '' : 's'} ready
            </span>
          )}
        </p>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void worklistQuery.refetch()}
          disabled={loading}
        >
          <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {loading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : listed.length === 0 ? (
        <div className="rounded-lg border border-dashed py-12 text-center text-sm text-muted-foreground">
          No visits for this day.
        </div>
      ) : (
        <div className="space-y-2">
          {listed.map((v) => {
            // A finished visit: the patient was here and the visit is over (Done).
            const isDone = v.status === 'completed'
            const awaitingEstimate = v.estimateStatus === 'awaiting_estimate'
            const estimateReady = v.estimateStatus === 'estimate_ready'
            // Server-decided (see WorklistVisit.treatmentBlocked). A client-side
            // approximation would badge plan-covered and insured visits wrongly.
            const treatmentBlocked = v.treatmentBlocked === true
            // The visit's invoice, by ITS status. A void or written-off one is no invoice (the server
            // never chooses one; if it ever arrived, nothing may be collected on it). An active visit's
            // paid one is filtered out above.
            const hasInvoice =
              !!v.estimateInvoiceId && !isClosedInvoiceStatus(v.estimateInvoiceStatus)
            const isDraft = hasInvoice && v.estimateInvoiceStatus === 'draft'
            // Paid: only a Done row can be here (an active visit with a paid invoice is not listed). It
            // is looked at, never collected on.
            const isPaidInvoice = hasInvoice && v.estimateInvoiceStatus === 'paid'
            const isOpenInvoice = hasInvoice && !isDraft && !isPaidInvoice
            const arrived = v.status === 'checked_in' || v.status === 'in_chair'
            // The patient was here: arrived, or the visit is done.
            const wasHere = arrived || isDone
            // A visit that came without an estimate: no invoice yet, the patient is here (or was), and
            // nobody is waiting for the doctor to price it. (A standalone estimate is not a visit.) A
            // finished visit keeps it: a bill that was forgotten can still be raised.
            const canCreateInvoice =
              v.type !== 'estimate' && !hasInvoice && wasHere && !awaitingEstimate
            // What was received for the visit (pesewas), said only while the visit has no invoice of
            // its own, and never for a viewer who may not read payments (null) or when it is nothing.
            const paidAtCheckIn =
              !hasInvoice && typeof v.visitPaidTotal === 'number' && v.visitPaidTotal > 0
                ? v.visitPaidTotal
                : null
            return (
              <Fragment key={v.appointmentId}>
                {isDone && v === done[0] && (
                  <p className="px-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Done ({done.length})
                  </p>
                )}
                <div
                  className={`flex flex-col gap-3 rounded-lg border bg-card p-3 shadow-sm sm:flex-row sm:items-center sm:justify-between${isDone ? ' opacity-80' : ''}`}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        to={`/patients/${v.patientId}`}
                        className="truncate font-medium hover:underline"
                      >
                        {v.patientName}
                      </Link>
                      {/* A standalone estimate is not a visit: its status is the word "none" (P2-166). */}
                      {v.type !== 'estimate' && <StatusBadge status={v.status} />}
                      <EstimateBadge visit={v} />
                      {treatmentBlocked && !isDone && (
                        // "Unpaid estimate", not "Treatment blocked": the treatment gate only logs by
                        // default (`treatment_gate.mode`) and never blocks, so the old wording was untrue.
                        // The server still flags a visit whose estimate is not funded.
                        <Badge
                          variant="outline"
                          className="border-amber-300 bg-amber-50 text-amber-800"
                          title={
                            v.treatmentBlockedReason ??
                            'Treatment cannot start until a payment or payment plan is recorded'
                          }
                        >
                          Unpaid estimate
                        </Badge>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {fmtTime(v.date)} · {typeLabel(v.type)}
                      {v.doctorName ? ` · Dr. ${v.doctorName.replace(/^Dr\.?\s*/i, '')}` : ''}
                      {v.estimateTotal != null ? ` · ${ghs(v.estimateTotal)}` : ''}
                      {paidAtCheckIn !== null && (
                        <span className="text-emerald-700 dark:text-emerald-400">
                          {' · '}
                          {ghs(paidAtCheckIn)} paid at check-in
                        </span>
                      )}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {v.type !== 'estimate' && !isDone && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setCancelVisitFor(v)}
                        className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/30"
                      >
                        <X className="mr-1.5 h-3.5 w-3.5" />
                        Cancel Visit
                      </Button>
                    )}
                    {/* Needs estimate - Removed Cancel estimate button to avoid duplicate cancel buttons */}

                    {/* A draft estimate: the doctor's, or the remainder a split confirm left behind.
                        Viewed and confirmed, never collected on (a draft has nothing to collect). */}
                    {(estimateReady || (isDraft && !awaitingEstimate)) && (
                      <>
                        {v.estimateInvoiceId && (
                          <Button variant="outline" size="sm" onClick={() => setViewInvoiceFor(v)}>
                            <CircleDollarSign className="mr-1.5 h-3.5 w-3.5" />
                            View estimate
                          </Button>
                        )}
                        <Button size="sm" onClick={() => setConfirmFor(v)}>
                          <CircleDollarSign className="mr-1.5 h-3.5 w-3.5" />
                          Confirm &amp; pay
                        </Button>
                        {/* Only for an estimate the doctor is still owed: cancelling puts the visit back
                            to "awaiting estimate", which a visit already invoiced must not go to. */}
                        {estimateReady && !isDone && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-destructive"
                            disabled={cancelling === v.appointmentId}
                            onClick={() => handleCancel(v)}
                          >
                            {cancelling === v.appointmentId ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <>
                                <X className="mr-1.5 h-3.5 w-3.5" />
                                Cancel Estimate
                              </>
                            )}
                          </Button>
                        )}
                      </>
                    )}

                    {/* Direct bill or invoiced visits. A Done row always keeps this block (View Ledger at
                        least), even if its estimate was never made or never confirmed. */}
                    {(isDone || (!awaitingEstimate && !estimateReady)) && (
                      <>
                        {isOpenInvoice && (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setViewInvoiceFor(v)}
                            >
                              <CircleDollarSign className="mr-1.5 h-3.5 w-3.5" />
                              View invoice
                            </Button>
                            <Button size="sm" onClick={() => setCollectFor(v)}>
                              <CircleDollarSign className="mr-1.5 h-3.5 w-3.5" />
                              Collect Payment
                            </Button>
                          </>
                        )}
                        {isPaidInvoice && (
                          <Button variant="outline" size="sm" onClick={() => setViewInvoiceFor(v)}>
                            <CircleDollarSign className="mr-1.5 h-3.5 w-3.5" />
                            View invoice
                          </Button>
                        )}
                        {canCreateInvoice && (
                          <Button size="sm" onClick={() => setCreateInvoiceFor(v)}>
                            <FilePlus className="mr-1.5 h-3.5 w-3.5" />
                            Create invoice
                          </Button>
                        )}
                        {wasHere && (
                          <>
                            <Button asChild variant="outline" size="sm">
                              <Link to={`/patients/${v.patientId}?tab=ledger`}>
                                <CircleDollarSign className="mr-1.5 h-3.5 w-3.5" />
                                View Ledger
                              </Link>
                            </Button>
                            {/* Only for a visit with no invoice: one that has an invoice must not go back to
                                "awaiting estimate" (it would lose View invoice and Collect Payment, and the doctor
                                could bill it again). A void or written-off invoice is no invoice. */}
                            {!v.requiresEstimate && !isDone && !hasInvoice && (
                              <Button
                                variant="ghost"
                                size="sm"
                                title="Send to doctor for an estimate"
                                onClick={() => sendToDoctor(v)}
                              >
                                <Stethoscope className="h-3.5 w-3.5" />
                              </Button>
                            )}
                          </>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </Fragment>
            )
          })}
        </div>
      )}

      {planFor && (
        <PaymentPlanSheet
          patientId={planFor.patientId}
          sourceInvoiceId={planFor.estimateInvoiceId}
          open={!!planFor}
          onOpenChange={(o) => !o && setPlanFor(null)}
          onSuccess={() => {
            setPlanFor(null)
            void worklistQuery.refetch()
          }}
        />
      )}

      {viewInvoiceFor && (
        <InvoiceViewSheet
          open={!!viewInvoiceFor}
          onOpenChange={(o) => !o && setViewInvoiceFor(null)}
          invoiceId={viewInvoiceFor.estimateInvoiceId}
          patientName={viewInvoiceFor.patientName}
        />
      )}

      {confirmFor && (
        <ConfirmEstimateSheet
          appointmentId={confirmFor.appointmentId}
          patientId={confirmFor.patientId}
          patientName={confirmFor.patientName}
          estimateTotal={confirmFor.estimateTotal ?? 0}
          estimateInvoiceId={confirmFor.estimateInvoiceId}
          open={!!confirmFor}
          onOpenChange={(o) => !o && setConfirmFor(null)}
          onConfirmed={() => {
            setConfirmFor(null)
            void worklistQuery.refetch()
          }}
          onCreatePlan={() => {
            const currentVisit = confirmFor
            setConfirmFor(null)
            setPlanFor(currentVisit)
          }}
        />
      )}

      {/* Collect Payment: Receive Payment on the visit's own invoice. It is told the visit by
          `linkAppointmentId`, not `appointmentId`: the payment names the visit (what the visit was
          paid adds up), but the dialog is not treating this as a check-in, so the receipt still shows. */}
      {collectFor?.estimateInvoiceId && (
        <ReceivePaymentDialog
          open
          onOpenChange={(o) => !o && setCollectFor(null)}
          patientId={collectFor.patientId}
          patientName={collectFor.patientName}
          invoiceId={collectFor.estimateInvoiceId}
          linkAppointmentId={collectFor.appointmentId}
          onPosted={() => {
            setCollectFor(null)
            void worklistQuery.refetch()
          }}
        />
      )}

      {/* Create invoice: the one-time payment sheet, told which visit to invoice. If the server says the
          list on screen is out of date (an invoice is already there, an estimate is pending), the sheet
          has shown its sentence and closed, and the list is reloaded. */}
      {createInvoiceFor && (
        <OneTimePaymentSheet
          open
          onOpenChange={(o) => !o && setCreateInvoiceFor(null)}
          presetPatientId={createInvoiceFor.patientId}
          invoiceForVisitId={createInvoiceFor.appointmentId}
          visitPaidTotal={createInvoiceFor.visitPaidTotal}
          onSuccess={() => {
            setCreateInvoiceFor(null)
            void worklistQuery.refetch()
          }}
          onStale={() => void worklistQuery.refetch()}
        />
      )}

      {cancelVisitFor && (
        <CancelVisitDialog
          open={!!cancelVisitFor}
          onOpenChange={(open) => !open && setCancelVisitFor(null)}
          patientName={cancelVisitFor.patientName}
          // The dialog reads what was paid for the visit, to say that cancelling does not return it.
          // A viewer who may not read payments (null) has nothing to read.
          appointmentId={
            cancelVisitFor.visitPaidTotal === null ? undefined : cancelVisitFor.appointmentId
          }
          onConfirm={async (reason) => {
            const res = await updateAppointment(
              cancelVisitFor.appointmentId,
              { status: 'cancelled' },
              false,
              reason
            )
            if (res.success) {
              toast.success('Visit cancelled')
              void worklistQuery.refetch()
            } else {
              toast.error(res.error || 'Failed to cancel visit')
            }
          }}
        />
      )}
    </div>
  )
}
