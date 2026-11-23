import { api } from '@/lib/api-client'

export interface LabExpenseReadyCase {
  id: string
  caseNumber: string
  serviceName: string
  labCost: number | null
  cost: number | null
  /** Not used any more: nothing stamps it (the lab's cost is booked when the case is ordered). */
  expenseReadyAt: string | null
  externalExpenseId: string | null
  patient?: { id: string; name: string } | null
  externalPatientName: string | null
  vendor?: { id: string; name: string; type: 'internal' | 'external' }
}

/**
 * The lab bills still to pay: every case that costs something, is not cancelled and has no payment
 * recorded yet. Their cost is already on the books; the daily report lists them so the receptionist can
 * record paying each lab, and never waits on them.
 */
export async function getLabExpenseReadyCases() {
  const res = await api.get<LabExpenseReadyCase[]>('/api/labs/cases/expense-ready')
  return { success: res.success, data: res.data ?? [], error: res.error }
}

/** Receptionist confirms paying the lab. Records the expense + marks the case cleared. */
export async function clearLabExpense(
  caseId: string,
  body: { amount: number; paymentMethod?: string | null; date?: string }
) {
  return api.post<{ expense: { id: string; amount: number }; caseId: string }>(
    `/api/labs/cases/${caseId}/clear-expense`,
    body
  )
}
