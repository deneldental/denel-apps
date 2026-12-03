import {
  AlertTriangle,
  ClipboardPlus,
  FileText,
  Loader2,
  Receipt,
  RefreshCw,
  Stethoscope,
} from 'lucide-react'
import { Fragment, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { ClinicalTreatmentPlanSheet } from '@/features/clinical/components/clinical-treatment-plan-sheet'
import { updateAppointment } from '@/lib/actions/appointments'
import { getDoctorWorklist, routeVisit, type WorklistVisit } from '@/lib/actions/worklist'
import { useApiQuery } from '@/lib/query'
import { Button } from '@/shared/components/ui/button'
import { useSubmitGuard } from '@/shared/hooks/use-submit-guard'
import { useAppointmentTypeLabel } from '@/shared/utils/appointment-type-label'
import { CancelVisitDialog } from './cancel-visit-dialog'
import { ConfirmActionDialog } from './confirm-action-dialog'
import { CreateEstimateSheet } from './create-estimate-sheet'
import { CreateTreatmentPlanSheet } from './create-treatment-plan-sheet'
import { EstimateBadge, fmtTime, StatusBadge } from './shared'
import { ViewEstimateSheet } from './view-estimate-sheet'

/**
 * Doctor day-sheet lens — the doctor's queue of today's visits. Each visit is
 * actionable: open the patient/case for records, or (awaiting_estimate) create
 * an estimate. The "Create estimate" action is wired in P3.
 */
const doctorWorklistKey = (date: string) => ['activity', 'doctor-worklist', date] as const

export function DoctorLens({ date }: { date: string }) {
  const [estimateFor, setEstimateFor] = useState<WorklistVisit | null>(null)
  const [viewEstimateFor, setViewEstimateFor] = useState<WorklistVisit | null>(null)
  const [createPlanFor, setCreatePlanFor] = useState<WorklistVisit | null>(null)
  const [cancelVisitFor, setCancelVisitFor] = useState<WorklistVisit | null>(null)
  // "Skip" asks first (P2-227): the visit the question is about.
  const [skipFor, setSkipFor] = useState<WorklistVisit | null>(null)
  const { isSubmitting: isSkipping, submit: submitSkip } = useSubmitGuard()
  // The plan opens in place (decision D4). It used to link to /clinical/treatment-plans/:id,
  // a route nothing registers, which landed outside the app shell on a bare 404.
  const [viewPlanFor, setViewPlanFor] = useState<WorklistVisit | null>(null)

  const worklistQuery = useApiQuery(doctorWorklistKey(date), () => getDoctorWorklist(date))
  const visits = worklistQuery.data?.visits ?? []
  // The visits still to do, then the finished ones (a "Done" section, read-only): a completed visit
  // stays on the day's list (P2-24) but is never counted as work to do.
  const active = visits.filter((v) => v.status !== 'completed')
  const done = visits.filter((v) => v.status === 'completed')
  const unlinked = !!worklistQuery.data?.unlinked
  const loading = worklistQuery.isLoading
  // A visit's type as the clinic wrote it ("Check-up"), not the stored name (P2-07).
  const typeLabel = useAppointmentTypeLabel()

  async function skipEstimate(v: WorklistVisit) {
    const res = await routeVisit(v.appointmentId, false)
    if (!res.success) {
      toast.error(res.error || 'Failed to update')
      return
    }
    toast.success('Estimate skipped — reception will bill directly.')
    void worklistQuery.refetch()
  }

  /** The question's "Skip": the request and the toast are `skipEstimate`'s, as they always were. */
  async function confirmSkip() {
    const v = skipFor
    if (!v) return
    // One request however many times the answer is clicked; the question closes when it has answered.
    await submitSkip(async () => {
      await skipEstimate(v)
      setSkipFor(null)
    })
  }

  const awaiting = active.filter((v) => v.estimateStatus === 'awaiting_estimate').length

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          {loading
            ? 'Loading…'
            : `${active.length} visit${active.length === 1 ? '' : 's'}${done.length > 0 ? ` · ${done.length} done` : ''}`}
          {awaiting > 0 && (
            <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800">
              {awaiting} awaiting estimate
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
      ) : unlinked ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-amber-300 bg-amber-50/50 py-12 text-center dark:bg-amber-950/20">
          <AlertTriangle className="h-6 w-6 text-amber-600" />
          <p className="text-sm font-medium">Your account isn't linked to a doctor profile.</p>
          <p className="max-w-md text-xs text-muted-foreground">
            The day-sheet lists the visits booked with you, which needs that link. Ask an
            administrator to connect your user account to your doctor profile.
          </p>
        </div>
      ) : visits.length === 0 ? (
        <div className="rounded-lg border border-dashed py-12 text-center text-sm text-muted-foreground">
          No visits on the day-sheet.
        </div>
      ) : (
        <div className="space-y-2">
          {[...active, ...done].map((v) => {
            // A finished visit is history: it can be looked at (the estimate, the plan) but nothing on
            // it changes the visit — no Cancel, no Create estimate, no Skip, no "Note pending" (that
            // badge never clears for a finished visit; P2-28).
            const isDone = v.status === 'completed'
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
                    <div className="flex items-center gap-2">
                      <Link
                        to={`/patients/${v.patientId}`}
                        className="truncate font-medium hover:underline"
                      >
                        {v.patientName}
                      </Link>
                      {/* A standalone estimate is not a visit: its status is the word "none" (P2-166). */}
                      {v.type !== 'estimate' && <StatusBadge status={v.status} />}
                      <EstimateBadge visit={v} doctorView />
                      {v.hasPendingNote && !isDone && (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          Note pending
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {fmtTime(v.date)} · {typeLabel(v.type)}
                      {v.patientPhone ? ` · ${v.patientPhone}` : ''}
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
                        <AlertTriangle className="mr-1.5 h-3.5 w-3.5" />
                        Cancel
                      </Button>
                    )}
                    {/* The doctor owns the estimate: build it, review what was sent,
                    and draft the treatment plan from it. Billing (view invoice,
                    payment plan, confirm & pay) is reception's side and lives on
                    the reception lens — not here.

                    Visits still at estimateStatus null (booked, not yet checked
                    in — badged "Requires estimate") get the create action too:
                    that state previously rendered nothing, leaving no way to begin. */}
                    {v.requiresEstimate &&
                      (v.estimateInvoiceId ? (
                        <>
                          <Button variant="outline" size="sm" onClick={() => setViewEstimateFor(v)}>
                            <Receipt className="mr-1.5 h-3.5 w-3.5" />
                            View estimate
                          </Button>
                          {v.treatmentPlanId ? (
                            <Button size="sm" onClick={() => setViewPlanFor(v)}>
                              <ClipboardPlus className="mr-1.5 h-3.5 w-3.5" />
                              View Treatment Plan
                            </Button>
                          ) : (
                            // A plan may only be built once reception has ISSUED the
                            // estimate — until then nobody has committed the charge,
                            // and the backend refuses it with a 409 anyway. Disabled
                            // rather than hidden so the reason is visible. (Not on a
                            // finished visit: Done is read-only.)
                            !isDone && (
                              <Button
                                size="sm"
                                onClick={() => setCreatePlanFor(v)}
                                disabled={v.estimateInvoiceStatus === 'draft'}
                                title={
                                  v.estimateInvoiceStatus === 'draft'
                                    ? 'Reception must confirm the estimate before a treatment plan can be created'
                                    : undefined
                                }
                              >
                                <ClipboardPlus className="mr-1.5 h-3.5 w-3.5" />
                                Create treatment plan
                              </Button>
                            )
                          )}
                        </>
                      ) : (
                        !isDone && (
                          <>
                            <Button size="sm" onClick={() => setEstimateFor(v)}>
                              <Stethoscope className="mr-1.5 h-3.5 w-3.5" />
                              Create estimate
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-muted-foreground"
                              title="Skip the estimate — reception bills directly"
                              onClick={() => setSkipFor(v)}
                            >
                              Skip
                            </Button>
                          </>
                        )
                      ))}
                  </div>
                </div>
              </Fragment>
            )
          })}
        </div>
      )}

      {viewEstimateFor?.estimateInvoiceId && (
        <ViewEstimateSheet
          estimateInvoiceId={viewEstimateFor.estimateInvoiceId}
          patientName={viewEstimateFor.patientName}
          open={!!viewEstimateFor}
          onOpenChange={(o) => !o && setViewEstimateFor(null)}
        />
      )}

      {estimateFor && (
        <CreateEstimateSheet
          appointmentId={estimateFor.appointmentId}
          patientId={estimateFor.patientId}
          patientName={estimateFor.patientName}
          open={!!estimateFor}
          onOpenChange={(o) => !o && setEstimateFor(null)}
          onCreated={() => {
            setEstimateFor(null)
            void worklistQuery.refetch()
          }}
        />
      )}

      {createPlanFor && (
        <CreateTreatmentPlanSheet
          open={!!createPlanFor}
          onOpenChange={(o) => !o && setCreatePlanFor(null)}
          patientId={createPlanFor.patientId}
          patientName={createPlanFor.patientName}
          estimateInvoiceId={createPlanFor.estimateInvoiceId}
          onCreated={() => {
            setCreatePlanFor(null)
            void worklistQuery.refetch()
          }}
        />
      )}

      {viewPlanFor?.treatmentPlanId && (
        <ClinicalTreatmentPlanSheet
          planId={viewPlanFor.treatmentPlanId}
          patient={{
            id: viewPlanFor.patientId,
            name: viewPlanFor.patientName,
            patientId: null,
          }}
          open
          onOpenChange={(o) => !o && setViewPlanFor(null)}
          onPlanUpdated={() => void worklistQuery.refetch()}
        />
      )}

      {/* Skip asks first (P2-227): the visit goes to reception-direct, and only reception can send it back
          ("Send to doctor for an estimate", a button on the row of a patient who has arrived and has no invoice yet:
          Skip is also offered for a booked visit, so the question says "once the patient has arrived, as long as
          nothing has been billed yet", P2-286), so there is no undo on this screen to offer. */}
      <ConfirmActionDialog
        open={!!skipFor}
        onOpenChange={(open) => !open && setSkipFor(null)}
        title="Skip the estimate for this visit?"
        description="Reception will bill this visit directly. If you change your mind, reception can send it back to you once the patient has arrived, as long as nothing has been billed yet."
        keepLabel="Keep"
        confirmLabel="Skip"
        busy={isSkipping}
        onConfirm={() => void confirmSkip()}
      />

      {cancelVisitFor && (
        <CancelVisitDialog
          open={!!cancelVisitFor}
          onOpenChange={(open) => !open && setCancelVisitFor(null)}
          patientName={cancelVisitFor.patientName}
          // The dialog reads what was paid for the visit, to say that cancelling does not return it.
          // A doctor may not read payments (`null`): there is nothing for the dialog to read.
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
