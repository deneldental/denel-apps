/**
 * The Bulk SMS form's "From" box is an optional override (walk problem P1-06). Blank — the default —
 * means "use the clinic's sender name", which the server resolves (Hubtel's Sender ID first). So the
 * form must send NO sender at all when the box is blank or holds only spaces, never an empty string
 * or the clinic's long name: the server treats a missing sender as "use the configured one".
 */
import { describe, expect, it } from 'vitest'
import { senderForSend } from '@/features/messaging/lib/sender'

describe('senderForSend', () => {
  it('a blank box sends no sender', () => {
    expect(senderForSend('')).toBeUndefined()
  })

  it('a box with only spaces sends no sender', () => {
    expect(senderForSend('   ')).toBeUndefined()
    expect(senderForSend('\t \n')).toBeUndefined()
  })

  it('a name is sent as typed', () => {
    expect(senderForSend('DenelClinic')).toBe('DenelClinic')
  })

  it('the spaces around a name are dropped, the ones inside are kept', () => {
    expect(senderForSend('  Denel Care ')).toBe('Denel Care')
  })
})
