import { type ApiResponse, api } from '@/lib/api-client'

export async function getUpcomingBirthdays() {
  return api.get<any[]>('/api/sms/upcoming-birthdays')
}

export async function getFollowupAppointments() {
  return api.get<any[]>('/api/sms/followup-appointments')
}

/**
 * What `POST /api/sms/send` answers: how many patients it queued (`accepted`) and how many it left
 * out because they asked not to be contacted or are archived (`skippedDoNotContact`, one counter for
 * both); when nobody was left to text it answers `status: 'skipped'` and a `message`. A screen says
 * these, not the number it sent.
 */
export type SendSmsResult = ApiResponse<unknown> & {
  accepted?: number
  skippedDoNotContact?: number
}

/**
 * `from` is the Hubtel Sender ID. Omit it to use the one configured in
 * Integrations — the server picks it; never default it to the clinic name,
 * which is not an approved Sender ID.
 */
export async function sendSMS(
  recipients: Array<{ phone: string; message: string; patientId?: string; patientName?: string }>,
  from?: string,
  type: 'bulk' | 'birthday' | 'followup' | 'appointment' = 'bulk'
): Promise<SendSmsResult> {
  const res = await api.post<unknown>('/api/sms/send', { recipients, from, type })
  return res as SendSmsResult
}

export async function getFailedSMSMessages() {
  return api.get<any[]>('/api/sms/messages?status=failed')
}

export async function retrySMS(messageId: string) {
  const res = await api.post<any>(`/api/sms/retry/${messageId}`, {})
  return res
}

export async function getSentSMSMessages() {
  return api.get<any[]>('/api/sms/messages')
}

export async function getSMSStatus(messageId: string, isBatch: boolean = false) {
  return api.get<any>(`/api/sms/status/${messageId}?isBatch=${isBatch}`)
}
