import { api } from '@/lib/api-client'

/** One row of the Activity worklist — a visit enriched with billing + clinical state. */
export interface WorklistVisit {
  appointmentId: string
  patientId: string
  patientName: string
  patientPhone: string | null
  doctorId: string
  doctorName: string | null
  date: string
  status: string
  type: string
  requiresEstimate: boolean
  /** null | 'awaiting_estimate' | 'estimate_ready' | 'invoiced' */
  estimateStatus: string | null
  checkedInAt: string | null
  hasPendingNote: boolean
  /**
   * Payment gate — decided server-side by the same rule the backend enforces.
   * Do not re-derive on the client: it cannot see payment plans or insurance
   * cover, and would report a plan-covered visit as blocked.
   */
  treatmentBlocked?: boolean
  treatmentBlockedReason?: string | null
  /**
   * The invoice this visit shows, chosen by the server by what can still be done with it: the newest
   * issued or part-paid one (View invoice / Collect Payment), else a draft (the doctor's estimate, or
   * what a split confirm left behind: View estimate / Confirm & pay), else the newest paid one. A void
   * or written-off invoice is never chosen. `estimateInvoiceStatus` is that invoice's own status.
   */
  estimateInvoiceId: string | null
  estimateTotal: number | null
  estimateInvoiceStatus: string | null
  treatmentPlanId: string | null
  /**
   * What was RECEIVED for the visit, in pesewas (its posted, incoming, non-wallet payments). `null`
   * means the signed-in person may not read payments (a doctor): "not yours to know", never "nothing
   * was paid". A screen shows no paid notice for it and never treats it as 0.
   */
  visitPaidTotal: number | null
}

export interface WorklistResponse {
  date: string
  visits: WorklistVisit[]
  /**
   * Doctor lens only: true when no `doctors` row is linked to the signed-in
   * user, so the empty list is a misconfiguration rather than a quiet day.
   */
  unlinked?: boolean
}

/** Doctor's day-sheet queue. Admins may pass doctorId; omit → all doctors. */
export const getDoctorWorklist = (date?: string, doctorId?: string) => {
  const q = new URLSearchParams()
  if (date) q.set('date', date)
  if (doctorId) q.set('doctorId', doctorId)
  const qs = q.toString()
  return api.get<WorklistResponse>(`/api/worklist/doctor${qs ? `?${qs}` : ''}`)
}

/** Reception's billing lens over the day's visits. */
export const getReceptionWorklist = (date?: string) =>
  api.get<WorklistResponse>(`/api/worklist/reception${date ? `?date=${date}` : ''}`)

// ── Estimate lifecycle (P3/P4) ───────────────────────────────────────────────

export interface EstimateLineInput {
  serviceId: string
  quantity?: number
  variantName?: string | null
  toothClassId?: string | null
  specialistId?: string | null
  // No reason/eligibility gate, unlike discount — see invoice-lines.ts (0215).
  surcharge?: { type: 'percent' | 'amount'; value: number } | null
  discount?: { type: 'percent' | 'amount'; value: number; reason?: string | null } | null
}

/** P3 — doctor builds (or replaces) the estimate draft for a visit. */
export const createEstimate = (
  appointmentId: string,
  lines: EstimateLineInput[],
  note?: string | null,
  visitFrequency: 'single' | 'multiple' = 'single'
) =>
  api.post<{ invoiceId: string; total: number; lineCount: number }>(
    `/api/worklist/${appointmentId}/estimate`,
    { lines, note, visitFrequency }
  )

/** Estimates Tab — doctor builds a standalone estimate for a patient. */
export const createStandaloneEstimate = (
  patientId: string,
  lines: EstimateLineInput[],
  note?: string | null,
  visitFrequency: 'single' | 'multiple' = 'single',
  planId?: string
) =>
  api.post<{ invoiceId: string; total: number; lineCount: number }>(`/api/invoices/estimate`, {
    patientId,
    lines,
    note,
    visitFrequency,
    planId,
  })

/**
 * Doctor action — turn an estimate into a draft treatment plan. Items copy the
 * estimate's resolved line prices, so the plan total matches what the patient
 * was quoted.
 */
export const createTreatmentPlanFromEstimate = (invoiceId: string, title?: string | null) =>
  api.post<{ id: string; title: string }>('/api/treatment-plans/from-invoice', {
    invoiceId,
    title: title ?? undefined,
  })

export interface ConfirmPaymentInput {
  method: string
  amount: number
  externalReference?: string | null
}

/** P4 — reception issues the estimate (posts AR) + optionally records payment(s). */
/** `acceptedLineItemIds` names the estimate lines reception ticked: only those are issued, and the
 *  rest move to a new draft estimate. `lineDoctors` (line id → specialist id, null = no doctor) holds
 *  the lines whose doctor reception changed — only those, and only when there is one: the server
 *  applies them before the invoice is issued and decides the commission rate itself. `sendSms` asks
 *  the server to text the patient a confirmation of the payment taken (G08); a confirm with no payment
 *  texts nobody, and a failed text comes back as `smsError`. */
export const confirmEstimate = (
  appointmentId: string,
  payments?: ConfirmPaymentInput[],
  opts: {
    sendSms?: boolean
    acceptedLineItemIds?: string[]
    lineDoctors?: Record<string, string | null>
  } = {}
) =>
  api.post<{ invoiceId: string; paymentId: string | null }>(
    `/api/worklist/${appointmentId}/confirm`,
    {
      payments,
      ...(opts.acceptedLineItemIds ? { acceptedLineItemIds: opts.acceptedLineItemIds } : {}),
      ...(opts.lineDoctors && Object.keys(opts.lineDoctors).length > 0
        ? { lineDoctors: opts.lineDoctors }
        : {}),
      ...(opts.sendSms ? { sendSms: true } : {}),
    }
  )

/** P4 — reception cancels the un-issued estimate draft. */
export const cancelEstimate = (appointmentId: string) =>
  api.post<{ cancelled: number }>(`/api/worklist/${appointmentId}/cancel`, {})

/**
 * "Create invoice" for a visit that came without an estimate. The server prices `lines`, issues an
 * invoice for them, links it to the visit and, when `sources` are given, takes the payment: all or
 * nothing in one transaction, a part payment included (an overpayment is refused). No `sources` means
 * bill now, collect later. `description` is only the payment's receipt and text wording.
 */
export interface VisitInvoiceRequest {
  lines: EstimateLineInput[]
  sources?: ConfirmPaymentInput[]
  description?: string | null
  sendSms?: boolean
}

export interface VisitInvoiceResult {
  invoiceId: string
  invoiceNumber: string
  /** The invoice total, tax included, in pesewas. */
  total: number
  /** 'issued' (nothing paid), 'partially_paid' or 'paid'. */
  status: string
  paymentIds: string[]
  paymentGroupId: string | null
}

export const createVisitInvoice = (appointmentId: string, body: VisitInvoiceRequest) =>
  api.post<VisitInvoiceResult>(`/api/worklist/${appointmentId}/invoice`, body)

/**
 * What was received for a visit, in pesewas: the same figure as `WorklistVisit.visitPaidTotal`, read
 * on its own for the two cancel dialogs. Answers 403 for someone who may not read payments (the
 * caller then shows no notice).
 */
export const getVisitPaidTotal = (appointmentId: string) =>
  api.get<{ paidTotal: number }>(`/api/appointment-workflow/${appointmentId}/paid-total`)

/** P5 — escape hatch: re-route a visit between doctor-first and reception-direct. */
export const routeVisit = (appointmentId: string, requiresEstimate: boolean) =>
  api.post<{ requiresEstimate: boolean }>(`/api/worklist/${appointmentId}/route`, {
    requiresEstimate,
  })
