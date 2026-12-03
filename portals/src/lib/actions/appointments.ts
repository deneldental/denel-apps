import type { EstimateLineInput } from '@/lib/actions/worklist'
import { api } from '@/lib/api-client'
import type { appointments } from '@/lib/db/schema'

export type AppointmentListParams = {
  from?: Date | string
  to?: Date | string
  patientId?: string
  doctorId?: string
  limit?: number
  offset?: number
}

export type AppointmentListPage<T = any> = {
  success: boolean
  data: T[]
  total: number
  error?: string
}

export async function getAppointments(params: AppointmentListParams = {}) {
  const search = new URLSearchParams()
  if (params.from) {
    const d = typeof params.from === 'string' ? params.from : params.from.toISOString()
    search.set('from', d)
  }
  if (params.to) {
    const d = typeof params.to === 'string' ? params.to : params.to.toISOString()
    search.set('to', d)
  }
  if (params.patientId) search.set('patientId', params.patientId)
  if (params.doctorId) search.set('doctorId', params.doctorId)
  if (params.limit !== undefined) search.set('limit', String(params.limit))
  if (params.offset !== undefined) search.set('offset', String(params.offset))
  const qs = search.toString()
  return api.get<any[]>(`/api/appointments${qs ? `?${qs}` : ''}`)
}

/** Paginated variant. Returns total + data shape suitable for server-driven tables. */
export async function getAppointmentsPage<T = any>(
  params: AppointmentListParams & { limit: number; offset?: number }
): Promise<AppointmentListPage<T>> {
  const res = await getAppointments(params)
  const raw = res as any
  return {
    success: res.success,
    data: (res.data as T[]) || [],
    total: typeof raw.total === 'number' ? raw.total : 0,
    error: res.error,
  }
}

export async function createAppointment(
  data: typeof appointments.$inferInsert,
  sendSMS: boolean = false,
  dateStr?: string,
  timeStr?: string
) {
  const res = await api.post<any>('/api/appointments', {
    data,
    sendSMS,
    dateStr,
    timeStr,
  })
  return res
}

/**
 * A one-time payment taken as part of the check-in request. Amounts are integer cents.
 *
 * The check-in raises an invoice for the services this payment is for and pays it (all in the
 * check-in's own transaction), so `lines` is required: the server refuses a payment that names none
 * (400 `CHECKIN_PAYMENT_NEEDS_SERVICES`), which is also what an old browser tab sending the old body
 * gets until it is reloaded.
 */
export type CheckInPaymentPayload = {
  /**
   * A check value, not the price: it must equal what the server works the services out to (tax
   * included), or the check-in is refused with both figures named and nothing is kept.
   */
  amount: number
  method: string
  /** The services the payment is for, in the shape an estimate takes (`toEstimateLineInput`). */
  lines: EstimateLineInput[]
  /** Receipt and text wording. The invoice's own lines carry the plain service names. */
  description?: string
  /** Ignored by the server (the invoice's lines are the record); kept for the screen's own wording. */
  treatments?: unknown[]
  sendNotification?: boolean
}

/**
 * Exactly one of the three: take a one-time payment, check in without payment
 * (with a reason), or check in because the payment was recorded separately (plan
 * or insurance). `overrideReason` is an admin's reason for a past visit.
 */
export type CheckInRequest = (
  | { payment: CheckInPaymentPayload }
  | { noPaymentReason: string }
  | { paymentRecordedElsewhere: true }
) & { overrideReason?: string }

export type CheckInData = {
  appointment: Record<string, unknown>
  payment: { id: string } | null
  /** The paid invoice the check-in raised; null for the no-payment modes and for an already checked-in visit. */
  invoice?: {
    id: string
    invoiceNumber: string
    status: string
    total: number
    balance: number
  } | null
  /** True when the visit was already checked in: nothing was changed or charged. */
  alreadyCheckedIn: boolean
}

/**
 * Check a patient in. One server request: the payment (if any), the status change
 * and the doctor's note either all happen or none do, and repeating it can never
 * take a second payment.
 */
export async function checkInAppointment(id: string, body: CheckInRequest) {
  return api.post<CheckInData>(`/api/appointment-workflow/${id}/check-in`, body)
}

/**
 * Mark a visit completed: the workflow's `complete` transition, the request Appointment Details sends for its
 * "Mark completed" (Task 8.22-C-2). A completed visit cannot be reopened. `overrideReason` is an
 * administrator's reason (3+ characters) for changing a visit from a previous day; the server refuses the
 * change without it.
 */
export async function completeAppointment(id: string, overrideReason?: string) {
  return api.patch<Record<string, unknown>>(`/api/appointment-workflow/${id}/transition`, {
    action: 'complete',
    ...(overrideReason ? { overrideReason } : {}),
  })
}

export async function updateAppointment(
  id: string,
  data: Partial<typeof appointments.$inferInsert>,
  sendSMS: boolean = false,
  overrideReason?: string
) {
  const body: Record<string, unknown> = { data, sendSMS }
  if (overrideReason) body.overrideReason = overrideReason
  const res = await api.patch<any>(`/api/appointments/${id}`, body)
  return res
}

export async function deleteAppointment(id: string, overrideReason?: string) {
  const qs = overrideReason ? `?reason=${encodeURIComponent(overrideReason)}` : ''
  const res = await api.delete<any>(`/api/appointments/${id}${qs}`)
  return res
}
