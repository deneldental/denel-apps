/**
 * Task 8.21-C fix round 1 (minor 1): `hubtelMessageId` reads the provider's id for a text it accepted out of
 * Hubtel's answer to a single send, in the shapes `sendSMS` has always accepted. `sendSMS` files it as the
 * log row's `messageId`; the payment reminder, which keeps its own log row, stores it there too: the SMS
 * history's "Check" button reads `batchId || messageId`.
 */
import { describe, expect, it } from 'vitest'
import { hubtelMessageId } from '../../src/lib/sms-message-id'

describe('hubtelMessageId', () => {
  it.each([
    ['messageId at the top', { messageId: 'm-1', status: 0 }, 'm-1'],
    ['messageId inside data', { data: { messageId: 'm-2' } }, 'm-2'],
    ['an id', { id: 'm-3' }, 'm-3'],
    ['a message_id', { message_id: 'm-4' }, 'm-4'],
    ['a numeric id, as text', { messageId: 12345 }, '12345'],
    ['the first of several', { messageId: 'first', id: 'second' }, 'first'],
  ])('reads %s', (_what, answer, id) => {
    expect(hubtelMessageId(answer)).toBe(id)
  })

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['text', 'accepted'],
    ['an empty object', {}],
    ['a simulated send', { simulated: true, reason: 'No Hubtel credentials' }],
    ['a stubbed send', { stubbed: true }],
    ['an empty id', { messageId: '' }],
  ])('reads no id from %s', (_what, answer) => {
    expect(hubtelMessageId(answer)).toBeNull()
  })
})
