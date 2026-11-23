/**
 * What a screen says after the server accepted (or skipped) a batch of texts (final review R2-1 and
 * R3a-05). `POST /api/sms/send` drops patients who asked not to be contacted and answers how many
 * it queued and how many it left out; when nobody is left it answers `status: 'skipped'`. The
 * screens used to say "queued" from the number they had sent.
 */
import { describe, expect, it } from 'vitest'
import { noPhoneSentence } from '@/features/messaging/lib/send-confirmation'
import { leftOutSentence, sendOutcome } from '@/features/messaging/lib/send-outcome'

const ALL = (n: number) => `Text queued for ${n} patients.`

describe('sendOutcome', () => {
  it('everyone queued: the screen’s own sentence, from the number the server accepted', () => {
    expect(sendOutcome({ accepted: 3, skippedDoNotContact: 0 }, 3, ALL)).toEqual({
      kind: 'queued',
      text: 'Text queued for 3 patients.',
      leftOut: 0,
    })
  })

  it('an answer that carries no counts falls back to what the screen sent', () => {
    expect(sendOutcome({}, 4, ALL)).toEqual({
      kind: 'queued',
      text: 'Text queued for 4 patients.',
      leftOut: 0,
    })
  })

  it('some left out: says how many were queued and how many were left out, and why', () => {
    expect(sendOutcome({ accepted: 37, skippedDoNotContact: 3 }, 40, ALL)).toEqual({
      kind: 'queued',
      text: 'Queued for 37 patients; 3 left out because they asked not to be contacted or are archived.',
      leftOut: 3,
    })
  })

  it('one queued, one left out: singular where it should be', () => {
    expect(sendOutcome({ accepted: 1, skippedDoNotContact: 1 }, 2, ALL).text).toBe(
      'Queued for 1 patient; 1 left out because they asked not to be contacted or are archived.'
    )
  })

  // Task 8.12 (P2-32): the server leaves out an archived patient exactly as one who asked not to be
  // contacted (its one counter is still `skippedDoNotContact`), so the sentence names both reasons,
  // whether the screen words it or the server's answer carried none.
  it('the outcome sentence names archived patients', () => {
    expect(sendOutcome({ accepted: 2, skippedDoNotContact: 3 }, 5, ALL).text).toBe(
      'Queued for 2 patients; 3 left out because they asked not to be contacted or are archived.'
    )
    expect(sendOutcome({ status: 'skipped', accepted: 0, skippedDoNotContact: 2 }, 2, ALL)).toEqual(
      {
        kind: 'nothing',
        text: 'Nothing was sent: every patient in this batch has asked not to be contacted or is archived.',
      }
    )
  })

  // Task 8.12 fix round 1: the e-mail composer says the same reason in the same words, from this one place.
  it('leftOutSentence is the one reason, whichever door left them out', () => {
    expect(leftOutSentence(3)).toBe(
      '3 left out because they asked not to be contacted or are archived.'
    )
    expect(sendOutcome({ accepted: 2, skippedDoNotContact: 3 }, 5, ALL).text).toBe(
      `Queued for 2 patients; ${leftOutSentence(3)}`
    )
  })

  it('status skipped: nothing was sent, in the server’s words', () => {
    expect(
      sendOutcome(
        {
          status: 'skipped',
          accepted: 0,
          skippedDoNotContact: 1,
          message:
            'Nothing was sent: every patient in this batch has asked not to be contacted or is archived.',
        },
        1,
        ALL
      )
    ).toEqual({
      kind: 'nothing',
      text: 'Nothing was sent: every patient in this batch has asked not to be contacted or is archived.',
    })
  })

  it('skipped with no message still says nothing was sent', () => {
    const outcome = sendOutcome({ status: 'skipped' }, 2, ALL)

    expect(outcome.kind).toBe('nothing')
    expect(outcome.text).toMatch(/^Nothing was sent/)
  })

  it('accepted 0 is nothing sent, even without the status', () => {
    expect(sendOutcome({ accepted: 0 }, 2, ALL).kind).toBe('nothing')
  })
})

describe('noPhoneSentence', () => {
  it.each([
    [0, ''],
    [1, '1 patient has no phone number and is left out.'],
    [2, '2 patients have no phone number and are left out.'],
    [40, '40 patients have no phone number and are left out.'],
  ])('%i -> "%s"', (n, sentence) => {
    expect(noPhoneSentence(n)).toBe(sentence)
  })
})
