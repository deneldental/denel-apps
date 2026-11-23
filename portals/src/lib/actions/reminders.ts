import { api } from '@/lib/api-client'

interface SendPaymentReminderParams {
  /**
   * The patient to remind. The server reads the name, the number to text (a child's guardian) and
   * what is overdue itself, and refuses a second reminder inside the cooldown (batch B2, 3-10).
   */
  patientId: string
}

export async function sendPaymentReminder(params: SendPaymentReminderParams) {
  return api.post<any>('/api/reminders/payment', params)
}
