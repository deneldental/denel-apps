/**
 * An SMS sent without a sender must leave the choice to the server, which uses
 * the Sender ID configured in Integrations. The action used to default it to
 * the clinic's full name — not an approved Hubtel Sender ID (max 11 chars) — so
 * Hubtel would refuse every message sent from the CRM composer.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn() },
}))

import { sendSMS } from '@/lib/actions/sms'
import { api } from '@/lib/api-client'

const mockApiPost = vi.mocked(api.post)
const recipients = [{ phone: '0240000001', message: 'Hello' }]

describe('sendSMS action', () => {
  afterEach(() => vi.clearAllMocks())

  it('leaves the sender to the server when the caller names none', async () => {
    mockApiPost.mockResolvedValue({ success: true })

    await sendSMS(recipients, undefined, 'bulk')

    expect(mockApiPost).toHaveBeenCalledTimes(1)
    const [path, body] = mockApiPost.mock.calls[0]
    expect(path).toBe('/api/sms/send')
    expect((body as { from?: string }).from).toBeUndefined()
  })

  // Final review R2-1 / R3a-05: the screens say what the server did, so the action hands back its
  // counts — how many it queued, how many it left out — and its "skipped" status and message.
  it('hands back what the server answered: accepted, skippedDoNotContact, and a skipped status', async () => {
    mockApiPost.mockResolvedValue({
      success: true,
      status: 'accepted',
      accepted: 2,
      skippedDoNotContact: 1,
    } as never)
    const accepted = await sendSMS(recipients, undefined, 'bulk')
    expect(accepted.accepted).toBe(2)
    expect(accepted.skippedDoNotContact).toBe(1)

    mockApiPost.mockResolvedValue({
      success: true,
      status: 'skipped',
      accepted: 0,
      skippedDoNotContact: 1,
      message: 'Nothing was sent: every patient in this batch has opted out of messages',
    } as never)
    const skipped = await sendSMS(recipients, undefined, 'bulk')
    expect(skipped.status).toBe('skipped')
    expect(skipped.message).toMatch(/^Nothing was sent/)
  })

  it('sends the patient’s name along, for the details the server fills', async () => {
    mockApiPost.mockResolvedValue({ success: true })
    const named = [{ phone: '0240000001', message: 'Hi {firstName}', patientName: 'Ama Mensah' }]

    await sendSMS(named, undefined, 'bulk')

    expect(mockApiPost).toHaveBeenCalledWith('/api/sms/send', {
      recipients: named,
      from: undefined,
      type: 'bulk',
    })
  })

  it('passes on the sender an admin chose', async () => {
    mockApiPost.mockResolvedValue({ success: true })

    await sendSMS(recipients, 'Denel', 'birthday')

    expect(mockApiPost).toHaveBeenCalledWith('/api/sms/send', {
      recipients,
      from: 'Denel',
      type: 'birthday',
    })
  })
})
