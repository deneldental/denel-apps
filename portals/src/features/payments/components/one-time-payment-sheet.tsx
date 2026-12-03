import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Loader2, Plus, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { invalidatePatientMoney } from '@/features/patients/lib/patient-money-keys'
import { OutstandingInvoicesNotice } from '@/features/payments/components/outstanding-invoices-notice'
import {
  type PaymentSourceRow,
  paymentSourcesBalance,
  paymentSourcesBalanceLabel,
  paymentSourcesTotalCents,
} from '@/features/payments/payment-sources'
import { checkInAppointment } from '@/lib/actions/appointments'
import { getPatient } from '@/lib/actions/patients'
import { createPayment } from '@/lib/actions/payments'
import { listSpecialistDirectory, type SpecialistDirectoryEntry } from '@/lib/actions/specialists'
import { createVisitInvoice, type VisitInvoiceResult } from '@/lib/actions/worklist'
import type { ApiResponse } from '@/lib/api-client'
import { useApiQuery } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'
import { cn } from '@/lib/utils'
import { ConfirmDiscardDialog } from '@/shared/components/confirm-discard-dialog'
import type { LineDoctorOption } from '@/shared/components/line-doctor-select'
import { PatientPicker } from '@/shared/components/patient-picker'
import {
  computeServiceLinesTax,
  computeServiceLinesTotal,
  previewServiceLine,
  type ServiceLine,
  ServiceLinesEditor,
  serviceLinesNeedSurchargeConfirm,
  toEstimateLineInput,
  useServiceCatalog,
} from '@/shared/components/service-lines-editor'
import { Button } from '@/shared/components/ui/button'
import { Checkbox } from '@/shared/components/ui/checkbox'
import { DeleteConfirmationDialog } from '@/shared/components/ui/delete-confirmation-dialog'
import { Input } from '@/shared/components/ui/input'
import { Label } from '@/shared/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/shared/components/ui/sheet'
import { useFormDirtyGuard } from '@/shared/hooks/use-form-dirty-guard'
import { usePaymentMethods } from '@/shared/hooks/use-payment-methods'
import { useSubmitGuard } from '@/shared/hooks/use-submit-guard'
import { surfaceApiError } from '@/shared/lib/api-error'
import { centsToInput, formatCurrency, inputToCents } from '@/shared/utils/currency'
import { generatePaymentReceipt } from '@/shared/utils/receipt'

/**
 * Methods this sheet never offers. Insurance: no money is collected at the desk for an insured
 * visit; those go through the Insurance card → <InsuranceClaimSheet>, which raises a claim priced
 * from the insurer's own list. The wallet: paying from stored credit is done on Receive Payment,
 * which shows the credit available and checks the payment against it; this sheet takes new money
 * at the desk.
 */
const NOT_A_ONE_TIME_METHOD = ['insurance', 'wallet']

/**
 * What the server answers (409) to Create invoice when the day's list on screen is out of date: the
 * visit already has an invoice, has an estimate that is not confirmed yet, or has not arrived. The
 * sentence it comes with is the server's own.
 */
const STALE_VISIT_CODES = ['ESTIMATE_PENDING', 'VISIT_ALREADY_INVOICED', 'VISIT_NOT_BILLABLE']

/**
 * An amount in pesewas the server sent, or null when it is missing or not a finite number. Never made
 * up and never read as 0: `formatCurrency` turns a number it cannot read into "GH₵0.00", which would say
 * an invoice with an unreadable total has nothing left to pay.
 */
function pesewasOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * "Invoice N created" and, when the server priced the services at another amount than the sheet
 * showed, what the invoice came to beside what the screen said. A check-in and an ordinary payment are
 * refused when their methods differ from the server's price, but Create invoice takes a part payment,
 * so a price the screen got wrong (a catalogue price cached before a change, a line it could only price
 * at the catalogue rate) would otherwise end in "… is still due" with no word that the invoice came to
 * a different amount. A total that cannot be read adds nothing.
 */
function invoiceHeadline(invoice: VisitInvoiceResult, shownTotal: number): string {
  const total = pesewasOrNull(invoice.total)
  return total !== null && total !== shownTotal
    ? `Invoice ${invoice.invoiceNumber} created for ${formatCurrency(total)} (the screen showed ${formatCurrency(shownTotal)})`
    : `Invoice ${invoice.invoiceNumber} created`
}

/** What is left on an invoice that is not paid, as a clause; null when its total could not be read. */
function invoiceDueClause(invoice: VisitInvoiceResult, paidNow: number): string | null {
  const total = pesewasOrNull(invoice.total)
  if (total === null) return null
  const due = formatCurrency(Math.max(0, total - paidNow))
  return paidNow > 0 ? `${due} is still due` : `${due} is due`
}

/**
 * What Create invoice did, in a sentence: the invoice's number (and its own total when that is not the
 * one the sheet showed) and, unless it is paid, what is due. `shownTotal` is the sheet's total, tax
 * included, in pesewas; `paidNow` is what this request paid.
 */
function visitInvoiceMessage(
  invoice: VisitInvoiceResult,
  paidNow: number,
  shownTotal: number
): string {
  const headline = invoiceHeadline(invoice, shownTotal)
  if (invoice.status === 'paid') return `${headline} and paid`
  const due = invoiceDueClause(invoice, paidNow)
  return due ? `${headline}. ${due}.` : `${headline}.`
}

/**
 * The warning for a Create invoice whose invoice was raised (and paid, as far as the cashier typed) but
 * whose text could not be sent: the success wording plus that the text failed and why, so the cashier
 * still hears which invoice it was and what is still due.
 */
function visitInvoiceSmsWarning(
  invoice: VisitInvoiceResult,
  paidNow: number,
  shownTotal: number,
  smsError: string
): string {
  const headline = invoiceHeadline(invoice, shownTotal)
  const state = invoice.status === 'paid' ? 'paid' : invoiceDueClause(invoice, paidNow)
  return `${headline}${state ? ` and ${state}` : ''}, but SMS failed: ${smsError}`
}

/**
 * Whether the methods' total is wrong for the services, from `paymentSourcesBalance` (the services less the
 * methods, in pesewas). ONE rule for the red words, the greyed button and the refusal in `handleSubmit`: a
 * payment for services is recorded only when the methods add up to the total exactly, so any difference is
 * wrong; Create invoice also takes a part payment (the rest stays due on the invoice), so there only going
 * over is.
 */
function methodsDoNotAddUp(createMode: boolean, balance: number): boolean {
  return createMode ? balance < 0 : balance !== 0
}

interface OneTimePaymentSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** `checkedIn` is true when the payment was taken by a check-in request, which also checked the patient in. */
  onSuccess?: (info?: { checkedIn?: boolean }) => void
  /**
   * The visit this payment is for, at check-in. When set, the payment is taken BY
   * the check-in request (payment, status and the doctor's note are all or
   * nothing, and the payment names its visit) instead of as a separate payment.
   * The check-in request takes one payment with one method, so the sheet offers
   * no second method then.
   */
  appointmentId?: string
  /**
   * A visit that is already checked in (a walk-in): the payment is an ordinary one that
   * NAMES this visit, and nothing is checked in (F33). Ignored when `appointmentId` is set.
   */
  linkAppointmentId?: string
  /**
   * Locks the payment to this patient — the picker is replaced by a read-only
   * readout. Only pass this when the caller genuinely knows the patient (e.g.
   * appointment check-in); leave it unset to let staff choose in the form.
   */
  presetPatientId?: string
  /**
   * When set, the footer's Back button returns to the previous step of a
   * multi-step flow instead of closing the sheet outright. Guarded by the same
   * discard prompt as closing.
   */
  onBack?: () => void
  /**
   * "Create invoice" mode: the visit to invoice (the day's list offers it for a visit that came
   * without an estimate). The services are priced on the server, raised as an invoice for THIS visit
   * and, when "Take payment now" is ticked (it is by default), paid, all in one request
   * (`createVisitInvoice`). Unlike a one-time payment, the payment may be less than the total (the rest
   * stays due on the invoice) and may be left out altogether. Pass `presetPatientId` with it. Do not
   * combine with `appointmentId` or `linkAppointmentId`.
   */
  invoiceForVisitId?: string
  /**
   * What was already received for the Create invoice visit, in pesewas (the visit's `visitPaidTotal`),
   * so the sheet can warn before the same services are invoiced twice. `null` means the viewer may not
   * read payments, and `undefined` that it is not known: neither says anything, and neither is read as 0.
   */
  visitPaidTotal?: number | null
  /**
   * Create invoice only: the server answered that the day's list is out of date (the visit already has
   * an invoice, an estimate is pending, or it has not arrived). The sheet has shown the server's
   * sentence and closed itself; the caller reloads the list.
   */
  onStale?: () => void
}

export function OneTimePaymentSheet({
  open,
  onOpenChange,
  onSuccess,
  appointmentId,
  linkAppointmentId,
  presetPatientId,
  onBack,
  invoiceForVisitId,
  visitPaidTotal,
  onStale,
}: OneTimePaymentSheetProps) {
  const { isSubmitting, submit } = useSubmitGuard()
  const queryClient = useQueryClient()
  // Only used for the locked/preset readout below — the interactive
  // <PatientPicker> searches the server itself and never needs this.
  const presetPatientQuery = useApiQuery(
    queryKeys.patients.detail(presetPatientId ?? ''),
    async () =>
      presetPatientId ? getPatient(presetPatientId) : { success: true as const, data: null },
    { enabled: open && !!presetPatientId }
  )
  const { methods: paymentMethods } = usePaymentMethods()
  const [formData, setFormData] = useState({
    patientId: '',
    description: '',
    sendNotification: true,
  })
  const services = useServiceCatalog(open)
  const [lines, setLines] = useState<ServiceLine[]>([])
  // Create invoice only: the server gives every line the visit's doctor, and reception can give a line to
  // another doctor, or to none. The other ways of naming services (check-in, an ordinary payment) offer
  // no such choice. Same key literal the other readers of the directory use.
  const specialistDirectory = useApiQuery<SpecialistDirectoryEntry[]>(
    ['specialists', 'directory'] as const,
    () => listSpecialistDirectory(),
    { enabled: open && !!invoiceForVisitId }
  )
  const lineDoctors = useMemo<LineDoctorOption[]>(
    () =>
      (Array.isArray(specialistDirectory.data) ? specialistDirectory.data : []).map((d) => ({
        specialistId: d.id,
        name: d.name,
      })),
    [specialistDirectory.data]
  )
  const [paymentSources, setPaymentSources] = useState<PaymentSourceRow[]>([])
  const [confirmSurchargeOpen, setConfirmSurchargeOpen] = useState(false)
  // Create invoice: bill the visit now and take the payment now (the default), or leave the invoice open.
  const [takePaymentNow, setTakePaymentNow] = useState(true)
  // Create invoice: the cashier has typed an amount of their own in the only method row, so it no
  // longer follows the total (a part payment). An ordinary payment never sets it: its only row cannot
  // be typed over.
  const [amountEdited, setAmountEdited] = useState(false)

  const createMode = !!invoiceForVisitId
  // Whether a payment is part of this request: always, except for a Create invoice left to collect later.
  const payingNow = !createMode || takePaymentNow
  // A payment with no visit behind it cannot tell a new service from one the patient already owes for.
  const noVisit = !appointmentId && !linkAppointmentId && !createMode

  // The services' total, TAX INCLUDED: what the server's invoice comes to, which a payment for services
  // has to equal (see `previewServiceLine`). The tax inside it is shown apart.
  const serviceTotal = computeServiceLinesTotal(lines)
  const taxTotal = computeServiceLinesTax(lines)

  // Dirty-guard: the form is considered dirty once the cashier has chosen a patient, added any service
  // or typed a note (the notes box starts empty and nothing fills it in). The patient the payment is
  // LOCKED to (`presetPatientId`, from check-in, a walk-in or Create invoice) fills `formData.patientId`
  // the moment the sheet opens: that is where the form starts, not work, so on its own it is not
  // "changed" (P2-26).
  const isDirty =
    (!presetPatientId && !!formData.patientId) || lines.length > 0 || formData.description !== ''
  // The discard guard takes a single `onClose`, but this sheet has two exits:
  // closing (X / ESC / outside click) and stepping Back to the previous stage.
  // Record which one was requested so the confirm prompt resolves to the right
  // one after the user confirms.
  const exitIntent = useRef<'close' | 'back'>('close')
  const { guardedOnOpenChange, confirmOpen, confirmDiscard, cancelDiscard } = useFormDirtyGuard({
    open,
    isDirty,
    onClose: () => {
      if (exitIntent.current === 'back' && onBack) {
        exitIntent.current = 'close'
        onBack()
        return
      }
      onOpenChange(false)
    },
  })

  const requestClose = (nextOpen: boolean) => {
    if (!nextOpen) exitIntent.current = 'close'
    guardedOnOpenChange(nextOpen)
  }

  const requestBack = () => {
    exitIntent.current = onBack ? 'back' : 'close'
    guardedOnOpenChange(false)
  }

  // Apply the preset whenever it changes while the sheet is open (e.g. the
  // Accept Payment flow opens this with the check-in patient already known).
  useEffect(() => {
    if (!open) return
    if (presetPatientId) {
      setFormData((prev) => ({ ...prev, patientId: presetPatientId }))
    }
  }, [open, presetPatientId])

  // Seed a single default payment method once the lookup loads — only when the
  // cashier has not added any yet, so a re-fetch never clobbers an in-progress
  // split. This is the zero-extra-clicks path: one row, cash, taking the whole
  // total (the effect below keeps it in step with the total).
  useEffect(() => {
    if (!open || paymentMethods.length === 0) return
    setPaymentSources((prev) => {
      if (prev.length > 0) return prev
      // Insurance and the wallet are never methods of this payment (see availableMethodsFor), so
      // neither is the default: it could not even be shown in the row's own dropdown.
      const selectable = paymentMethods.filter((m) => !NOT_A_ONE_TIME_METHOD.includes(m.name))
      const cashMethod = selectable.find((m) => m.name === 'cash')
      const method = cashMethod ? 'cash' : (selectable[0]?.name ?? '')
      if (!method) return prev
      return [{ key: `${method}-${Date.now()}`, method, amount: centsToInput(serviceTotal) }]
    })
    // `serviceTotal` is read only when there is no row yet, so this seeds once per open.
  }, [open, paymentMethods, serviceTotal])

  // While there is exactly one method, its amount IS the total: it follows the services as they
  // change. The moment a second method exists the cashier is deliberately splitting, so the
  // amounts stop following (rewriting what they typed would fight them) and only the SUM is
  // checked against the total when the payment is recorded. In Create invoice the only row can be
  // typed over (a part payment), and it stops following from then on.
  useEffect(() => {
    if (paymentSources.length !== 1 || amountEdited) return
    setPaymentSources((prev) => {
      if (prev.length !== 1) return prev
      return prev[0].amount === centsToInput(serviceTotal)
        ? prev
        : [{ ...prev[0], amount: centsToInput(serviceTotal) }]
    })
  }, [serviceTotal, paymentSources.length, amountEdited])

  useEffect(() => {
    if (!open) {
      // Reset all form state on close so reopening always starts clean.
      setFormData({
        patientId: '',
        description: '',
        sendNotification: true,
      })
      setLines([])
      setPaymentSources([])
      setTakePaymentNow(true)
      setAmountEdited(false)
    }
  }, [open])

  const resetForm = () => {
    setFormData({
      patientId: '',
      description: '',
      sendNotification: true,
    })
    setLines([])
    setPaymentSources([])
    setTakePaymentNow(true)
    setAmountEdited(false)
  }

  /** Human-readable line label for the payment description/receipt — the
   *  catalog name plus any picked variant / tooth class, so a matrix-priced
   *  service isn't recorded as just its bare name. */
  const describeLine = (line: ServiceLine): string => {
    const toothClass = line.toothClassId
      ? line.matrix?.toothClasses.find((tc) => tc.id === line.toothClassId)?.displayName
      : null
    const bits = [line.variantName, toothClass].filter(Boolean)
    return bits.length ? `${line.name} (${bits.join(', ')})` : line.name
  }

  /** A method's display name, falling back to its slug when the lookup has no row for it. */
  const methodDisplayName = (name: string) =>
    paymentMethods.find((m) => m.name === name)?.displayName || name.replace('_', ' ')

  const availableMethodsFor = (currentMethod: string) => {
    const used = new Set(paymentSources.map((s) => s.method).filter((m) => m !== currentMethod))
    return paymentMethods.filter(
      (m) => !NOT_A_ONE_TIME_METHOD.includes(m.name) && !used.has(m.name)
    )
  }
  // The check-in request takes one payment with one method, so no second method then.
  const canAddSource = !appointmentId && availableMethodsFor('').length > 0

  const addPaymentSource = () => {
    const next = availableMethodsFor('')[0]
    if (!next) return
    setPaymentSources((prev) => [
      ...prev,
      { key: `${next.name}-${Date.now()}`, method: next.name, amount: '' },
    ])
  }

  const removePaymentSource = (key: string) => {
    // Back to a single method: it follows the total again, as it does in an ordinary payment.
    if (paymentSources.length === 2) setAmountEdited(false)
    setPaymentSources((prev) => prev.filter((s) => s.key !== key))
  }

  const setPaymentSource = (key: string, patch: Partial<PaymentSourceRow>) =>
    setPaymentSources((prev) => prev.map((s) => (s.key === key ? { ...s, ...patch } : s)))

  // `submit` is the protection against a double submit, on EVERY path below: a second request while the
  // first is in flight is dropped. It matters most for a payment for services: the server's check-in and
  // Create invoice routes are safe against a repeat, but `POST /api/payments` with `lines` is not (two
  // requests would raise two invoices and take two payments).
  const doSubmit = async () => {
    await submit(async () => {
      // The services, in the shape an estimate takes. The server prices them again (variant, tooth
      // class, quantity, surcharge, discount, tax), raises an invoice for them and pays it.
      const lineInputs = lines.map(toEstimateLineInput)

      // Each line with what it came to (tax included), for the receipt's wording. The server keeps its
      // own record: the invoice's lines carry the plain service names and every amount.
      const treatments = lines.map((l) => ({
        treatmentId: l.serviceId,
        name: describeLine(l),
        amount: previewServiceLine(l).total,
      }))

      // What the services come to, tax included: the figure the server's invoice will have.
      const totalAmount = computeServiceLinesTotal(lines)
      // What this request pays now, in pesewas. Create invoice may pay less than the total, or nothing.
      const paidNow = payingNow ? paymentSourcesTotalCents(paymentSources) : 0
      // "Cash + Card" for a split payment; just the one name for the common case.
      const paymentMethodLabel = paymentSources.map((s) => methodDisplayName(s.method)).join(' + ')

      // Generate description
      const treatmentNames = treatments.map((t) => t.name).join(', ')
      let description = treatmentNames

      // Append additional notes if provided
      if (formData.description.trim()) {
        description = `${description} - ${formData.description.trim()}`
      }

      let paymentId: string | undefined
      let alreadyCheckedIn = false
      let successMessage = 'Payment recorded successfully'
      // Create invoice: the invoice the server raised, so a failed text can still say which one it was.
      let createdInvoice: VisitInvoiceResult | null = null
      let result: ApiResponse<unknown>
      if (invoiceForVisitId) {
        // Create invoice: the services are billed to the VISIT in one request that raises the invoice,
        // links it to the visit and (with `sources`) takes the payment, all or nothing. Without
        // `sources` the invoice is issued and left to collect later; the wording and the text are
        // only a payment's.
        const created = await createVisitInvoice(invoiceForVisitId, {
          lines: lineInputs,
          ...(payingNow
            ? {
                sources: paymentSources.map((s) => ({
                  method: s.method,
                  amount: inputToCents(s.amount),
                })),
                description,
                sendSms: formData.sendNotification ?? false,
              }
            : {}),
        })
        result = created
        paymentId = created.data?.paymentIds?.[0]
        if (created.success && created.data) {
          createdInvoice = created.data
          successMessage = visitInvoiceMessage(created.data, paidNow, totalAmount)
        }
      } else if (appointmentId) {
        // At check-in the payment travels INSIDE the check-in request, so it is
        // recorded against the visit and checks the patient in as one step: it
        // either all happens or none of it does. The request names no patient; the
        // server uses the visit's own. It also raises the invoice for `lines` and pays
        // it, and holds `amount` against the price it works out, tax included.
        const checkIn = await checkInAppointment(appointmentId, {
          payment: {
            amount: totalAmount,
            method: paymentSources[0].method,
            lines: lineInputs,
            description,
            treatments,
            sendNotification: formData.sendNotification ?? false,
          },
        })
        result = checkIn
        paymentId = checkIn.data?.payment?.id
        alreadyCheckedIn = checkIn.data?.alreadyCheckedIn === true
        successMessage = 'Payment recorded and patient checked in'
      } else {
        // NOTE: `status` is intentionally omitted — the backend lifecycle owns
        // the status transition (draft → posted); sending a client-supplied
        // 'completed' value would land in the audit log as dead payload.
        //
        // Insurance used to be smuggled in here as `isInsurance` /
        // `insuranceCompanyId` / `insuranceAmount`, cast through `unknown` to get
        // past the payload type. The backend never read them, so those payments
        // were stored as ordinary cash. Insurance now raises a claim instead —
        // see `<InsuranceClaimSheet>`.
        //
        // `sources` carries each method in pesewas and the server adds them up itself. With `lines` it
        // also prices the services (tax included), raises an invoice for them and pays it, and
        // refuses a payment whose methods do not add up to that invoice total exactly, so the sheet
        // sends only one that does (checked in `handleSubmit`).
        const data = {
          patientId: formData.patientId,
          sources: paymentSources.map((s) => ({
            method: s.method,
            amount: inputToCents(s.amount),
          })),
          lines: lineInputs,
          description: description,
          sendNotification: formData.sendNotification ?? false,
          treatments: treatments, // wording for the receipt; the server rebuilds its own from `lines`
          // A walk-in's visit, named on the payment (it is already checked in).
          ...(linkAppointmentId ? { appointmentId: linkAppointmentId } : {}),
        } as unknown as Parameters<typeof createPayment>[0]
        const created = await createPayment(data)
        result = created
        paymentId = created.data?.id
      }

      if (!result.success) {
        if (invoiceForVisitId && result.code && STALE_VISIT_CODES.includes(result.code)) {
          // The day's list on screen is out of date (the visit already has an invoice, an estimate is
          // pending, or the patient has not arrived): say what the server said, close, and have the
          // caller reload the list. Retrying from here could only get the same answer.
          surfaceApiError(result, 'The list is out of date')
          onOpenChange(false)
          resetForm()
          onStale?.()
          return
        }
        surfaceApiError(
          result,
          invoiceForVisitId
            ? 'Failed to create the invoice'
            : appointmentId
              ? 'Failed to check in'
              : 'Failed to record payment'
        )
        return
      }

      if (alreadyCheckedIn) {
        // A colleague (or an earlier attempt) already checked this patient in;
        // the server took no payment, so there is nothing to print.
        toast.warning('This patient was already checked in — no payment was taken.')
        onOpenChange(false)
        resetForm()
        onSuccess?.({ checkedIn: true })
        return
      }
      // Money moved, or an invoice was raised, so what the patient's money screens show is out of date:
      // the Ledger tab and the "already has unpaid invoices" notice, the side pin's Outstanding Balance and
      // the plan lists (the same set Receive Payment refreshes when it posts). A refusal and the "already
      // checked in" answer returned above: they changed nothing. The patient is read here, before
      // `resetForm()` clears the form.
      invalidatePatientMoney(queryClient, formData.patientId)
      if (result.smsError) {
        toast.warning(
          createdInvoice
            ? visitInvoiceSmsWarning(createdInvoice, paidNow, totalAmount, result.smsError)
            : `Payment recorded, but SMS failed: ${result.smsError}`
        )
      } else {
        toast.success(successMessage)
      }

      // Generate receipt: of the payment that was taken (a Create invoice left to collect later took none).
      if (!invoiceForVisitId || paymentId) {
        try {
          const patientResult = await getPatient(formData.patientId)
          if (patientResult.success && patientResult.data) {
            generatePaymentReceipt({
              paymentId,
              patientName: patientResult.data.name,
              amountPaid: invoiceForVisitId ? paidNow : totalAmount,
              paymentMethod: paymentMethodLabel,
              description: description, // Pass full description with treatment types
              paymentType: 'one-time',
            })
          }
        } catch {
          console.error('Failed to generate receipt')
          // Don't fail the payment if receipt generation fails
        }
      }

      onOpenChange(false)
      resetForm()
      onSuccess?.(appointmentId ? { checkedIn: true } : undefined)
    })
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!formData.patientId) {
      toast.error('Please select a patient')
      return
    }

    if (lines.length === 0) {
      toast.error('Please add at least one service')
      return
    }

    // Check for zero amounts
    if (lines.some((l) => previewServiceLine(l).total <= 0)) {
      toast.error('All services must have a valid amount greater than 0')
      return
    }

    // A Create invoice left to collect later takes no payment, so the methods are not in play.
    if (payingNow) {
      if (paymentSources.length === 0 || paymentSources.some((s) => !s.method)) {
        toast.error('Please select a payment method')
        return
      }

      // A method with nothing against it would be refused by the server, and means nothing here.
      if (paymentSources.some((s) => inputToCents(s.amount) <= 0)) {
        toast.error('Each payment method needs an amount above 0')
        return
      }

      // A payment for services is recorded only when the methods add up to what the services come to
      // (tax included): the server refuses any other total (`methodsDoNotAddUp`).
      if (methodsDoNotAddUp(createMode, paymentSourcesBalance(paymentSources, serviceTotal))) {
        toast.error(
          `Payment methods total ${formatCurrency(paymentSourcesTotalCents(paymentSources))} but services total ${formatCurrency(serviceTotal)}`
        )
        return
      }
    }

    // A surcharge that more than doubles a line is probably a mistyped value: ask first.
    if (serviceLinesNeedSurchargeConfirm(lines)) {
      setConfirmSurchargeOpen(true)
      return
    }

    await doSubmit()
  }

  const balance = paymentSourcesBalance(paymentSources, serviceTotal)
  // What is said under the methods. In Create invoice a method short of the total is a part payment
  // (the rest stays due), not a mistake; going over is a mistake there as everywhere.
  const balanceLabel =
    createMode && balance > 0
      ? `${formatCurrency(balance)} will stay due on the invoice`
      : paymentSourcesBalanceLabel(balance)
  const balanceIsProblem = methodsDoNotAddUp(createMode, balance)
  const showBalance = paymentSources.length > 1 || (createMode && balance !== 0)

  return (
    <>
      <ConfirmDiscardDialog
        open={confirmOpen}
        onConfirm={confirmDiscard}
        onCancel={cancelDiscard}
      />
      <Sheet open={open} onOpenChange={requestClose}>
        <SheetContent className="!w-full !max-w-[560px] !p-0 flex flex-col">
          <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
            <SheetHeader className="shrink-0 space-y-1 border-b px-6 pt-6 pb-4 text-left">
              <SheetTitle>{createMode ? 'Create invoice' : 'One-time Payment'}</SheetTitle>
              <SheetDescription>
                {createMode
                  ? 'Bill this visit’s services. Take the payment now, or leave the invoice open to collect later.'
                  : 'Record a one-time payment for a patient.'}
              </SheetDescription>
            </SheetHeader>

            <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
              {presetPatientId ? (
                // Preset → patient is locked to the appointment's patient.
                // Render a non-interactive readout so it's clear who the
                // payment is being recorded for; no picker to second-guess.
                <div className="space-y-2">
                  <Label>Patient</Label>
                  <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm">
                    {(() => {
                      const patient = presetPatientQuery.data
                      if (!patient) return 'Loading patient…'
                      return (
                        <>
                          <span className="font-medium">{patient.name}</span>
                          {patient.patientId ? (
                            <span className="ml-2 text-xs text-muted-foreground">
                              {patient.patientId}
                            </span>
                          ) : null}
                        </>
                      )
                    })()}
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <Label htmlFor="one-time-patient">Select Patient *</Label>
                  <PatientPicker
                    id="one-time-patient"
                    value={formData.patientId}
                    onChange={(id) => setFormData({ ...formData, patientId: id })}
                    placeholder="Select a patient"
                    popoverWidthClass="w-[400px]"
                  />
                </div>
              )}

              {/* Before invoicing the same services twice: what the visit already received at check-in
                  (the word the day list uses: a plan installment is taken there too, and nothing is
                  "paid" for until an invoice exists). A figure that is not the viewer's to know (null)
                  or not given says nothing, and is never shown as zero. */}
              {createMode && typeof visitPaidTotal === 'number' && visitPaidTotal > 0 && (
                <div
                  role="note"
                  className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200"
                >
                  {formatCurrency(visitPaidTotal)} was already received for this visit at check-in.
                  Add only the services that payment did not cover; otherwise the patient is charged
                  for them twice.
                </div>
              )}

              {/* With no visit the server cannot tell a new service from one the patient already owes for. */}
              {noVisit && formData.patientId && (
                <OutstandingInvoicesNotice patientId={formData.patientId} />
              )}

              <ServiceLinesEditor
                services={services}
                lines={lines}
                setLines={setLines}
                doctors={createMode ? lineDoctors : undefined}
              />

              {createMode && (
                <div className="flex items-center space-x-2">
                  <Checkbox
                    id="takePaymentNow"
                    checked={takePaymentNow}
                    onCheckedChange={(checked) => setTakePaymentNow(checked === true)}
                  />
                  <Label htmlFor="takePaymentNow" className="cursor-pointer">
                    Take payment now
                  </Label>
                </div>
              )}

              {payingNow && (
                <div className="space-y-2">
                  <Label>Payment Method{paymentSources.length > 1 ? 's' : ''} *</Label>
                  <div className="space-y-2">
                    {paymentSources.map((source, index) => {
                      const isOnlyRow = paymentSources.length === 1
                      return (
                        <div key={source.key} className="flex items-start gap-2">
                          <Select
                            value={source.method}
                            onValueChange={(value) =>
                              setPaymentSource(source.key, { method: value })
                            }
                          >
                            <SelectTrigger aria-label={`Payment method ${index + 1}`}>
                              <SelectValue placeholder="Select payment method" />
                            </SelectTrigger>
                            <SelectContent>
                              {availableMethodsFor(source.method).map((method) => (
                                <SelectItem key={method.id} value={method.name}>
                                  {method.displayName || method.name.replace('_', ' ')}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <div className="relative w-[140px] shrink-0">
                            <span className="absolute left-3 top-2.5 text-xs text-muted-foreground">
                              GHS
                            </span>
                            <Input
                              type="number"
                              min="0"
                              step="0.01"
                              aria-label={`Amount for payment method ${index + 1}`}
                              value={source.amount}
                              onChange={(e) => {
                                if (createMode) setAmountEdited(true)
                                setPaymentSource(source.key, { amount: e.target.value })
                              }}
                              // An ordinary payment's only row IS the total; Create invoice may take less.
                              disabled={isOnlyRow && !createMode}
                              className="pl-11"
                            />
                          </div>
                          {!isOnlyRow && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="shrink-0"
                              onClick={() => removePaymentSource(source.key)}
                              aria-label={`Remove payment method ${index + 1}`}
                            >
                              <X className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                  {!appointmentId && (
                    <div className="flex items-center justify-between">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={addPaymentSource}
                        disabled={!canAddSource}
                      >
                        <Plus className="mr-1.5 h-3.5 w-3.5" />
                        Add payment method
                      </Button>
                      {showBalance && (
                        <span
                          className={cn(
                            'text-xs',
                            balanceIsProblem ? 'text-destructive-text' : 'text-muted-foreground'
                          )}
                        >
                          {balanceLabel}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* The notes are a payment's wording (the receipt and the text): nothing to put them on
                  when an invoice is left to collect later. */}
              {payingNow && (
                <div className="space-y-2">
                  <Label htmlFor="description">Additional Notes (Optional)</Label>
                  <Input
                    id="description"
                    value={formData.description}
                    onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                    placeholder="Additional payment notes"
                    maxLength={200}
                  />
                </div>
              )}
            </div>

            {/* Fixed footer: the total and what each line comes to, the text message choice, and
                the buttons. The body above scrolls; these stay in view. */}
            <div className="shrink-0 space-y-3 border-t bg-background px-6 py-4">
              <div className="space-y-1.5 rounded-lg bg-muted/40 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Total</span>
                  <span className="text-lg font-semibold">{formatCurrency(serviceTotal)}</span>
                </div>
                {taxTotal > 0 && (
                  <p className="text-xs text-muted-foreground">
                    Includes {formatCurrency(taxTotal)} tax
                  </p>
                )}
                {lines.length > 0 && (
                  <div className="max-h-24 space-y-0.5 overflow-y-auto border-t pt-1.5">
                    {lines.map((line) => (
                      <div
                        key={line.key}
                        className="flex items-center justify-between text-xs text-muted-foreground"
                      >
                        <span className="truncate pr-2">{describeLine(line)}</span>
                        <span className="shrink-0">
                          {formatCurrency(previewServiceLine(line).total)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {payingNow && (
                <div className="flex items-center space-x-2">
                  <Checkbox
                    id="sendNotification"
                    checked={formData.sendNotification}
                    onCheckedChange={(checked) =>
                      setFormData({ ...formData, sendNotification: checked === true })
                    }
                  />
                  <Label htmlFor="sendNotification" className="cursor-pointer">
                    Send Payment Notification (SMS)
                  </Label>
                </div>
              )}

              <SheetFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={requestBack}
                  disabled={isSubmitting}
                >
                  {/* Create invoice is opened on its own from the day's list: nothing to go back to. */}
                  {!createMode && <ArrowLeft className="mr-2 h-4 w-4" />}
                  {createMode ? 'Cancel' : 'Back'}
                </Button>
                {/* Greyed while the methods do not add up to the services (`balanceIsProblem`, the rule
                    the red words under the methods already use): the payment would only be refused. The
                    refusal in `handleSubmit` stays as a second line of defence (G-2, P2-238): a browser
                    does not submit a form whose submit button is greyed (Enter does nothing), so only a
                    programmatic submit reaches it. */}
                <Button
                  type="submit"
                  disabled={
                    isSubmitting ||
                    lines.length === 0 ||
                    (payingNow && (paymentSources.length === 0 || balanceIsProblem))
                  }
                >
                  {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {createMode
                    ? payingNow
                      ? 'Create invoice and take payment'
                      : 'Create invoice'
                    : 'Record Payment'}
                </Button>
              </SheetFooter>
            </div>
          </form>
        </SheetContent>
      </Sheet>
      <DeleteConfirmationDialog
        open={confirmSurchargeOpen}
        onOpenChange={setConfirmSurchargeOpen}
        onConfirm={doSubmit}
        tone="default"
        confirmLabel="Add anyway"
        title="Large surcharge"
        description="One or more surcharges more than double a line's standard price. Double-check the entered value before continuing."
      />
    </>
  )
}
