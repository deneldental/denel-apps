import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { invalidatePatientMoney } from '@/features/patients/lib/patient-money-keys'
import { reversePayment } from '@/lib/actions/payments'
import { usePermissions } from '@/lib/permissions-context'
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
import { useSubmitGuard } from '@/shared/hooks/use-submit-guard'
import { surfaceApiError } from '@/shared/lib/api-error'
import { formatCurrency } from '@/shared/utils/currency'

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  paymentId: string
  /** Shown in the title so the user knows which payment they're reversing. */
  paymentLabel?: string | null
  /** Optional amount, surfaced in the description for an extra sanity check. */
  amount?: number | null
  /**
   * The payment's patient. A reversal puts the invoice it paid back to unpaid and moves the patient's credit,
   * so the dialog tells that patient's money screens (the ledger, the side pin, the plan lists) once it is
   * done. Left out (or null) for a payment whose patient is not known: nothing of a patient is refreshed.
   */
  patientId?: string | null
  /** Fired after a successful reversal so the caller can refresh its view. */
  onReversed?: () => void
}

/**
 * Confirm + reason capture for reversing a *posted* payment
 * (POST /api/payments/:id/reverse). Reversal posts a reversing journal entry,
 * rolls back invoice balances, and flips the payment to `reversed`. Its effect
 * on the patient's wallet depends on the payment: one made from the patient's
 * credit gives that credit back, any other takes back the credit it created
 * (an overpayment's). The backend rejects anything that isn't currently
 * posted, so this dialog should only be opened from a posted/completed payment.
 *
 * For invoices with payments already allocated, prefer a credit note instead —
 * this is the "undo the money movement" path, not the "reduce the bill" path.
 */
export function ReversePaymentDialog({
  open,
  onOpenChange,
  paymentId,
  paymentLabel,
  amount,
  patientId,
  onReversed,
}: Props) {
  const queryClient = useQueryClient()
  // What to do about the invoice differs by role: an administrator can cancel it from Credit notes & voids,
  // reception asks one (a tab she cannot see is never named to her).
  const isAdmin = usePermissions()?.isAdmin ?? false
  const [reason, setReason] = useState('')
  const { isSubmitting, submit } = useSubmitGuard()

  useEffect(() => {
    if (open) setReason('')
  }, [open])

  function handleOpenChange(next: boolean) {
    if (isSubmitting) return
    onOpenChange(next)
  }

  function onSubmit() {
    const trimmed = reason.trim()
    if (!trimmed) {
      toast.error('A reason is required to reverse a payment')
      return
    }
    void submit(async () => {
      const res = await reversePayment(paymentId, trimmed)
      if (!res.success) {
        surfaceApiError(res, 'Failed to reverse payment')
        return
      }
      // No journal-entry number: reception reverses payments, and that number is the accountant's reference
      // (Task 8.22-E fix round 1, M-3).
      toast.success('Payment reversed')
      onOpenChange(false)
      if (patientId) invalidatePatientMoney(queryClient, patientId)
      onReversed?.()
    })
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reverse payment{paymentLabel ? ` — ${paymentLabel}` : ''}</DialogTitle>
          <DialogDescription>
            The payment is cancelled
            {amount != null ? `, undoing ${formatCurrency(amount)}` : ''}. If it paid an invoice,
            the invoice goes back to what the patient still owes. A payment made from the patient’s
            credit gives that credit back; any other payment also takes back the credit it created.
            This cannot be undone.{' '}
            {isAdmin
              ? 'If the invoice itself was a mistake, or you only want to reduce what the patient owes, use Refunds & Reversals → Credit notes & voids.'
              : 'If the invoice itself was a mistake, ask an administrator to cancel it.'}
          </DialogDescription>
        </DialogHeader>

        <div>
          <Label htmlFor="reverse-reason">Reason</Label>
          <Textarea
            id="reverse-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Recorded against the wrong patient"
            maxLength={500}
            disabled={isSubmitting}
          />
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => handleOpenChange(false)} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={onSubmit}
            disabled={isSubmitting || !reason.trim()}
          >
            {isSubmitting ? 'Reversing…' : 'Reverse payment'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
