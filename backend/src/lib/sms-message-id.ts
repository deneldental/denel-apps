/**
 * The provider's id for a text it accepted, read out of Hubtel's answer to a single send. Hubtel has answered
 * with the id in several places (`messageId`, `data.messageId`, `id`, `message_id`), and `sendSMS` has always
 * taken the first it finds. It files the id as the SMS log row's `messageId`; the payment reminder, which
 * keeps its own log row (`skipLog`), stores it there too: the SMS history's "Check" button asks Hubtel about
 * `batchId || messageId`. A simulated or stubbed send has none.
 */
export function hubtelMessageId(answer: unknown): string | null {
  if (!answer || typeof answer !== 'object') return null
  const a = answer as {
    messageId?: unknown
    data?: { messageId?: unknown }
    id?: unknown
    message_id?: unknown
  }
  const id = a.messageId || a.data?.messageId || a.id || a.message_id
  if (typeof id === 'string') return id || null
  return typeof id === 'number' ? String(id) : null
}
