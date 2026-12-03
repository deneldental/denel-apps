import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { invalidatePatientMoney } from '@/features/patients/lib/patient-money-keys'
import { postRefund, type RefundInput } from '@/lib/actions/credit-notes'
import { getPatientCredit, type PatientCredit } from '@/lib/actions/payments-v2'
import { useApiQuery } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'
import { ConfirmDiscardDialog } from '@/shared/components/confirm-discard-dialog'
import { PaymentMethodSelect } from '@/shared/components/payment-method-select'
import { Badge } from '@/shared/components/ui/badge'
import { Button } from '@/shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/components/ui/dialog'
import { Input } from '@/shared/components/ui/input'
import { Label } from '@/shared/components/ui/label'
import { Textarea } from '@/shared/components/ui/textarea'
import { useFormDirtyGuard } from '@/shared/hooks/use-form-dirty-guard'
import { useSubmitGuard } from '@/shared/hooks/use-submit-guard'
import { surfaceApiError } from '@/shared/lib/api-error'
import { localDateISO } from '@/shared/lib/dates'
import { formatCurrency, inputToCents } from '@/shared/utils/currency'

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  patientId: string
  patientName?: string
  onPosted?: () => void
}

// NOTE: switched to the shared, configurable <PaymentMethodSelect>. The refund
// API does NOT constrain `method` to a closed enum — `POST /api/payments/refund`
// validates it as `z.string().min(1)`, and `resolveChannelAccountId` falls back
// to the default cash channel for any slug it doesn't recognise — so submitting
// a lookup `name` verbatim is safe. `method` state is widened to `string` and
// re-narrowed to `RefundInput['method']` only at the `postRefund` call boundary.
//
// A refund is money going OUT of the clinic, so the picker leaves out the two methods that move
// none: Wallet credit is what is being refunded (the backend refuses it too), and Insurance would
// credit an insurer's receivable.

export function RefundDialog({ open, onOpenChange, patientId, patientName, onPosted }: Props) {
  const queryClient = useQueryClient()
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<string>('cash')
  const [externalRef, setExternalRef] = useState('')
  const [notes, setNotes] = useState('')
  const [paymentDate, setPaymentDate] = useState(localDateISO())
  const { isSubmitting, submit } = useSubmitGuard()

  const isDirty = amount !== '' || externalRef !== '' || notes !== ''
  const { guardedOnOpenChange, confirmOpen, confirmDiscard, cancelDiscard } = useFormDirtyGuard({
    open,
    isDirty,
    onClose: () => onOpenChange(false),
  })

  // Shared with invoice-composer.tsx's identical getPatientCredit() read — the same answer for the same
  // patient, in pesewas: `depositBalance` is the whole wallet (the ledger's Wallet card shows it too, and
  // the composer's Apply credit spends it). A refund may pay out only `refundableBalance`: the wallet less
  // credit an insurance claim put there before the insurer paid (`heldBack`, P2-81a). A server that does
  // not send the new figures yet is read as before, with the wallet as the cap.
  const creditQuery = useApiQuery<PatientCredit>(
    queryKeys.patients.credit(patientId),
    () => getPatientCredit(patientId),
    { enabled: open }
  )
  const credit = Number(
    creditQuery.data?.refundableBalance ?? creditQuery.data?.depositBalance ?? 0
  )
  const heldBack = Number(creditQuery.data?.heldBack ?? 0)
  const loading = creditQuery.isLoading
  // A read that failed is "unread", never a wallet of 0: the dialog would tell the receptionist the
  // patient has nothing to refund. A copy read before a later failed read is not trusted either. A
  // read that has not failed but has no figure and is not loading is unread too: offline, TanStack
  // pauses the read (no error, not "loading"), and the dialog would otherwise draw the empty figure.
  const creditUnread = creditQuery.isError || (creditQuery.data === undefined && !loading)

  // Re-fetch the patient's available credit from the backend (source of
  // truth). Used again after a failed submit so the `overCap` guard never
  // acts on a stale client-cached balance (remediation H20).
  async function loadCredit() {
    await creditQuery.refetch()
  }

  useEffect(() => {
    if (!open) return
    setAmount('')
    setMethod('cash')
    setExternalRef('')
    setNotes('')
    setPaymentDate(localDateISO())
  }, [open])

  // The box takes cedis ("40.50"); the credit and the refund API speak pesewas. The typed text is
  // converted once, here (it used to be compared with the credit, and sent, as if it were pesewas:
  // GH₵40.00 would have refunded GH₵0.40, and GH₵40.50 would have been refused).
  const amountCents = inputToCents(amount)
  const overCap = !creditUnread && amountCents > credit
  const negative = amountCents <= 0
  // Whole cedis, or up to two decimals, with or without the leading digit (a number box hands over
  // ".5" for half a cedi). Three decimals, an exponent and the like are refused.
  const badPrecision = amount !== '' && !/^(\d+(\.\d{1,2})?|\.\d{1,2})$/.test(amount.trim())

  function onSubmit() {
    if (negative) return toast.error('Amount must be positive')
    if (badPrecision) return toast.error('Amount must have at most 2 decimal places')
    if (overCap) return toast.error('Refund exceeds available patient credit')

    void submit(async () => {
      const res = await postRefund({
        patientId,
        amount: amountCents,
        method: method as RefundInput['method'],
        paymentDate,
        externalReference: externalRef.trim() || null,
        description: notes.trim() || null,
      })
      if (!res.success) {
        // The backend rejected it — our cached credit may be stale. Re-fetch the
        // authoritative balance before the user retries (fire-and-forget so busy
        // clears immediately via useSubmitGuard's finally block).
        loadCredit()
        surfaceApiError(res, 'Failed to post refund')
        return
      }
      // The payment number is the one reception finds on the Payments page; the journal entry is the
      // accountant's, so it is left out (Task 8.22-E fix round 1, M-3).
      const paymentNumber = res.data?.payment.paymentNumber
      toast.success(paymentNumber ? `Refunded — payment ${paymentNumber}` : 'Refunded')
      queryClient.invalidateQueries({ queryKey: queryKeys.patients.credit(patientId) })
      // The refund lowered the wallet, which the ledger's Wallet card and Transactions tab draw (P2-206).
      invalidatePatientMoney(queryClient, patientId)
      onOpenChange(false)
      onPosted?.()
    })
  }

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => (isSubmitting ? null : guardedOnOpenChange(o))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Refund patient {patientName ? `— ${patientName}` : ''}</DialogTitle>
            <DialogDescription>
              Refunds are paid out of the patient's wallet credit, and the figure below is what can
              be refunded now. Issue a credit note first if the credit you want to refund is still
              tied up in a paid invoice.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="flex items-center justify-between border rounded p-2 bg-muted/30">
              <span className="text-sm">Available patient credit</span>
              {creditUnread ? (
                <span className="flex items-center gap-2">
                  <span role="alert" className="text-sm text-destructive-text">
                    Could not be read
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={creditQuery.isFetching}
                    onClick={() => void loadCredit()}
                  >
                    Try again
                  </Button>
                </span>
              ) : (
                <span className="font-mono">{loading ? '…' : formatCurrency(credit)}</span>
              )}
            </div>
            {heldBack > 0 && !loading && !creditUnread && (
              <p className="text-xs text-muted-foreground">
                {formatCurrency(heldBack)} of this patient's credit is held back: an insurance claim
                the insurer has not paid yet. It can be refunded once the insurer's payment is
                recorded.
              </p>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="rf-amount">Amount</Label>
                <Input
                  id="rf-amount"
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  disabled={loading || creditUnread || credit <= 0}
                />
              </div>
              <div>
                <Label htmlFor="rf-method">Method</Label>
                <PaymentMethodSelect
                  id="rf-method"
                  value={method}
                  onValueChange={setMethod}
                  disabled={loading}
                  purpose="cash_methods"
                  placeholder="Select method"
                />
              </div>
            </div>

            <div>
              <Label htmlFor="rf-date">Payment date</Label>
              <Input
                id="rf-date"
                type="date"
                max={localDateISO()}
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
              />
            </div>

            <div>
              <Label htmlFor="rf-ref">Reference</Label>
              <Input
                id="rf-ref"
                value={externalRef}
                onChange={(e) => setExternalRef(e.target.value)}
                placeholder="Bank ref / MoMo txn id"
                maxLength={100}
              />
            </div>

            <div>
              <Label htmlFor="rf-notes">Notes</Label>
              <Textarea
                id="rf-notes"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                maxLength={500}
              />
            </div>

            {overCap && !loading && (
              <Badge variant="destructive">Refund exceeds available credit</Badge>
            )}
            {badPrecision && (
              <p className="text-sm text-destructive">Amount must have at most 2 decimal places</p>
            )}
            {credit <= 0 && !loading && !creditUnread && (
              <p className="text-sm text-muted-foreground">
                This patient has no wallet credit available to refund.
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="ghost"
              disabled={isSubmitting}
              onClick={() => guardedOnOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              onClick={onSubmit}
              disabled={
                loading ||
                creditUnread ||
                isSubmitting ||
                negative ||
                overCap ||
                badPrecision ||
                credit <= 0
              }
            >
              {isSubmitting ? 'Refunding…' : 'Post refund'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDiscardDialog
        open={confirmOpen}
        onConfirm={confirmDiscard}
        onCancel={cancelDiscard}
        title="Discard unsaved refund?"
        description="You have unsaved changes in this refund form. If you leave now, they will be lost."
      />
    </>
  )
}
