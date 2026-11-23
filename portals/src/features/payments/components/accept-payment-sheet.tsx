import { useEffect, useState } from 'react'
import {
  AcceptPaymentCardGrid,
  type AcceptPaymentType,
  type PayableInvoice,
} from '@/features/payments/components/accept-payment-card-grid'
import { InsuranceClaimSheet } from '@/features/payments/components/insurance-claim-sheet'
import { OneTimePaymentSheet } from '@/features/payments/components/one-time-payment-sheet'
import { PlanPaymentSheet } from '@/features/payments/components/plan-payment-sheet'
import { ReceivePaymentDialog } from '@/features/payments/components/receive-payment-dialog'
import { Button } from '@/shared/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/shared/components/ui/sheet'

interface AcceptPaymentSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /**
   * Fires when a payment form finishes. `checkedIn` is true when the payment was
   * taken by a check-in request (a one-time payment at check-in), which already
   * checked the patient in; otherwise the caller still has the check-in to do.
   */
  onSuccess?: (info?: { checkedIn?: boolean }) => void
  /**
   * The visit this payment is for, at check-in. Passed to the payment forms so any
   * payment taken names its visit.
   */
  appointmentId?: string
  /**
   * A visit that is already checked in (a walk-in). Any payment taken NAMES it, but no
   * check-in is attempted: the check-in request would refuse a visit that is already
   * checked in and take no money (F33). Do not combine with `appointmentId`.
   */
  linkAppointmentId?: string
  /**
   * The invoice that visit already has (a walk-in is recorded with its own, issued and linked to
   * it), and what is owed on it. The first card is then "Pay invoice INV-… (GH₵X due)" in place of
   * "One-time payment", which would raise a second invoice for the same services and leave this one
   * open. It opens Receive Payment on that invoice, starting at what is owed.
   */
  invoice?: PayableInvoice
  /** When provided, the patient is locked to this id — the payment form renders
   *  a read-only patient readout instead of its picker. Used from the Today-tab
   *  check-in flow, where the patient is already known. */
  presetPatientId?: string
  /** Show the "No payment" card. Used by the appointment check-in flow so
   *  staff can complete the check-in without taking any money (with a
   *  reason captured). Handled outside this sheet — when the user picks
   *  "no-payment" we fire `onNoPayment` and close. */
  showNoPaymentOption?: boolean
  /** Fires when the user picks the "No payment" card. Caller is responsible
   *  for collecting the reason + finalising the check-in. */
  onNoPayment?: () => void
}

type Stage = 'select-type' | 'open-form'

/**
 * Accept Payment sheet (M5.3 — Phase B).
 *
 * Two-stage flow, both stages rendered as a slide-in side sheet:
 *   1. Card grid: pick payment type (one-time / plan / insurance).
 *   2. The matching payment form, which owns its own patient selector.
 *
 * There used to be a third stage — a standalone patient picker between the two.
 * It was redundant: both payment forms already render a `<PatientPicker>`, and
 * feeding them the selection as `presetPatientId` only switched them into the
 * locked read-only readout meant for check-in. The picker now lives in the form
 * where the rest of the payment is entered, and `presetPatientId` is back to
 * meaning what its name says — a caller-supplied lock.
 *
 * Insurance is NOT a payment form. No money is taken at the desk: the clinic
 * raises a claim against the insurer, priced from that insurer's own list, and
 * the Claims page runs it from there. So the Insurance card routes to
 * `<InsuranceClaimSheet>`, and "Insurance" is no longer a method in the
 * one-time / plan dropdowns.
 *
 * A visit that already has an invoice (a walk-in's own) passes it as `invoice`: the first card is then
 * "Pay invoice INV-…" and opens Receive Payment on that invoice, never the One-time form (it would
 * raise a second invoice for the same services).
 */
export function AcceptPaymentSheet({
  open,
  onOpenChange,
  onSuccess,
  appointmentId,
  linkAppointmentId,
  invoice,
  presetPatientId,
  showNoPaymentOption = false,
  onNoPayment,
}: AcceptPaymentSheetProps) {
  const [stage, setStage] = useState<Stage>('select-type')
  const [paymentType, setPaymentType] = useState<AcceptPaymentType | null>(null)

  useEffect(() => {
    if (!open) {
      // Reset the flow when the sheet closes so reopening always starts clean
      // at the card grid.
      setStage('select-type')
      setPaymentType(null)
    }
  }, [open])

  const handleSelectType = (type: AcceptPaymentType) => {
    // "No payment" is a check-in escape hatch — close this sheet and let the
    // caller open its own reason-capture surface. No payment form routing.
    if (type === 'no-payment') {
      onOpenChange(false)
      onNoPayment?.()
      return
    }
    setPaymentType(type)
    setStage('open-form')
  }

  const handleBackToTypes = () => {
    setStage('select-type')
    setPaymentType(null)
  }

  const handleChildSuccess = (info?: { checkedIn?: boolean }) => {
    setStage('select-type')
    setPaymentType(null)
    onSuccess?.(info)
  }

  // Stage 2 — delegate to the payment forms. Each is a sheet of its own, so the
  // surface stays a side panel the whole way through; `onBack` returns to the
  // card grid rather than dropping the user out of the flow.
  if (stage === 'open-form' && paymentType === 'invoice' && invoice && presetPatientId) {
    // Receive Payment on the visit's own invoice. Closing it closes the whole flow, as for a plan
    // payment. The visit is named with `linkAppointmentId` (not `appointmentId`, which would make the
    // dialog treat this as a check-in and skip the receipt): the payment still names its visit.
    return (
      <ReceivePaymentDialog
        open={open}
        onOpenChange={onOpenChange}
        patientId={presetPatientId}
        invoiceId={invoice.id}
        initialAmount={invoice.balance}
        linkAppointmentId={linkAppointmentId}
        onPosted={() => handleChildSuccess()}
      />
    )
  }
  // (The invoice card only exists with an invoice and a patient to pay for; without them it is the
  // cards again, never the One-time form, which would raise a second invoice.)
  if (stage === 'open-form' && paymentType && paymentType !== 'invoice') {
    if (paymentType === 'plan') {
      return (
        <PlanPaymentSheet
          open={open}
          onOpenChange={onOpenChange}
          onSuccess={() => handleChildSuccess()}
          onBack={handleBackToTypes}
          presetPatientId={presetPatientId}
          // The plan form only ever names the visit on its payments; it never checks in.
          appointmentId={appointmentId ?? linkAppointmentId}
        />
      )
    }
    if (paymentType === 'insurance') {
      return (
        <InsuranceClaimSheet
          open={open}
          onOpenChange={onOpenChange}
          onSuccess={() => handleChildSuccess()}
          onBack={handleBackToTypes}
          presetPatientId={presetPatientId}
        />
      )
    }
    return (
      <OneTimePaymentSheet
        open={open}
        onOpenChange={onOpenChange}
        onSuccess={handleChildSuccess}
        onBack={handleBackToTypes}
        presetPatientId={presetPatientId}
        appointmentId={appointmentId}
        linkAppointmentId={linkAppointmentId}
      />
    )
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="!w-full !max-w-[760px] overflow-y-auto">
        <SheetHeader className="mb-6">
          <SheetTitle>Accept Payment</SheetTitle>
          <SheetDescription>Select the type of payment you want to accept.</SheetDescription>
        </SheetHeader>

        <AcceptPaymentCardGrid
          onSelect={handleSelectType}
          includeNoPayment={showNoPaymentOption}
          invoice={invoice}
        />

        <SheetFooter className="mt-6">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
