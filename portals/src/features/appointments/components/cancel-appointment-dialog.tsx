// The question that comes before a visit is cancelled, shared by the Today column's card menu and by the
// red cross in Appointment Details (P2-202): "Cancel … appointment? The slot will be freed.", an optional
// Reason, Keep / Cancel Appointment. It cancels with the workflow's own request
// (`PATCH /api/appointment-workflow/:id/transition`, action `cancel`), the one the card always used, so the
// two routes cannot disagree about what a cancel is or what is said when it is done.

import { Loader2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import {
  isPastVisitReason,
  PAST_VISIT_REASON_HINT,
  PAST_VISIT_REASON_MESSAGE,
} from '@/features/appointments/appointment-actions'
import { api } from '@/lib/api-client'
import { Button } from '@/shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/components/ui/dialog'
import { Label } from '@/shared/components/ui/label'
import { Textarea } from '@/shared/components/ui/textarea'
import { VisitPaidNotice } from '@/shared/components/visit-paid-notice'
import { useSubmitGuard } from '@/shared/hooks/use-submit-guard'
import { surfaceApiError } from '@/shared/lib/api-error'

/** The visit being cancelled: whatever shape the caller has, only these are read. */
export interface CancelAppointmentTarget {
  id: string
  patient?: { name?: string | null } | null
}

interface CancelAppointmentDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  appointment: CancelAppointmentTarget | null
  /** Fires once the cancellation is saved, with the visit as the server answered it. */
  onCancelled?: (answer: unknown) => void
  /**
   * The reason an administrator must give to change a visit from a previous day (what is typed in the
   * details' "Reason for changing this past appointment" box). Leave it out everywhere else; given, a cancel
   * without 3 characters of it is not sent, one with it carries it as the override reason, and the question
   * says where that box is (it is behind this window).
   */
  overrideReason?: string
  /**
   * Told when the cancel request starts and when it is over, so the screen behind can show the visit's card as
   * busy while it is on its way (the card's Check In and menu are off, with a spinner).
   */
  onBusyChange?: (busy: boolean) => void
}

export function CancelAppointmentDialog({
  open,
  onOpenChange,
  appointment,
  onCancelled,
  overrideReason,
  onBusyChange,
}: CancelAppointmentDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined}>
        {/* Only mounted while the dialog is open: what is typed, and what was paid for the visit, are read
            afresh every time it opens. */}
        <CancelAppointmentForm
          appointment={appointment}
          onOpenChange={onOpenChange}
          onCancelled={onCancelled}
          overrideReason={overrideReason}
          onBusyChange={onBusyChange}
        />
      </DialogContent>
    </Dialog>
  )
}

function CancelAppointmentForm({
  appointment,
  onOpenChange,
  onCancelled,
  overrideReason,
  onBusyChange,
}: Pick<
  CancelAppointmentDialogProps,
  'appointment' | 'onOpenChange' | 'onCancelled' | 'overrideReason' | 'onBusyChange'
>) {
  const [note, setNote] = useState('')
  const { isSubmitting, submit } = useSubmitGuard()

  async function handleConfirm() {
    if (!appointment) return
    const payload: { action: 'cancel'; notes?: string; overrideReason?: string } = {
      action: 'cancel',
    }
    if (note.trim()) payload.notes = note.trim()
    // An administrator changing a visit from a previous day must say why; the server refuses it otherwise
    // and keeps the reason in the audit trail.
    if (overrideReason !== undefined) {
      if (!isPastVisitReason(overrideReason)) {
        toast.error(PAST_VISIT_REASON_MESSAGE)
        return
      }
      payload.overrideReason = overrideReason.trim()
    }
    await submit(async () => {
      onBusyChange?.(true)
      try {
        const res = await api.patch<unknown>(
          `/api/appointment-workflow/${appointment.id}/transition`,
          payload
        )
        if (res.success) {
          toast.success('Appointment cancelled')
          onOpenChange(false)
          onCancelled?.(res.data)
        } else {
          surfaceApiError(res, 'Failed to cancel')
        }
      } finally {
        onBusyChange?.(false)
      }
    })
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Cancel appointment</DialogTitle>
        <DialogDescription>
          Cancel {appointment?.patient?.name ?? "this patient's"} appointment? The slot will be
          freed.
        </DialogDescription>
      </DialogHeader>
      {/* What was paid for the visit stays paid: said here, read as the dialog opens (the rows carry no
          billing data). Nothing for someone who may not read payments. */}
      {appointment && <VisitPaidNotice appointmentId={appointment.id} />}
      <div className="space-y-2">
        <Label htmlFor="cancel-note">Reason (optional)</Label>
        <Textarea
          id="cancel-note"
          placeholder="e.g. patient called to reschedule…"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={3}
        />
        {/* The required reason of a past visit is not this box: it is on the details behind this window.
            Said only while it is still missing: once it is typed there is nothing left to ask for. */}
        {overrideReason !== undefined && !isPastVisitReason(overrideReason) && (
          <p role="note" className="text-xs text-muted-foreground">
            {PAST_VISIT_REASON_HINT}
          </p>
        )}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          Keep
        </Button>
        <Button variant="destructive" onClick={handleConfirm} disabled={isSubmitting}>
          {isSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          Cancel Appointment
        </Button>
      </DialogFooter>
    </>
  )
}
