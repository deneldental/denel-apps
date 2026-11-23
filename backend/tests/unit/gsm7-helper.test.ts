/**
 * The GSM-7 helper the text-wording tests rely on (tests/unit/_gsm7.ts). If it were wrong, "this
 * text is one GSM-7 message" would pass for the wrong reason.
 */
import { describe, expect, it } from 'vitest'
import { firstNonGsm7, isGsm7, smsSegments } from './_gsm7'

describe('isGsm7 / firstNonGsm7', () => {
  it('plain English with a hyphen, an apostrophe and digits is GSM-7', () => {
    expect(isGsm7("Hello Ama, we'll text you a one-time code: 123456. Thank you!")).toBe(true)
  })

  it.each([
    ['an em dash', 'Open the app — then sign in', '—'],
    ['a cedi sign', 'You owe GH₵450.00', '₵'],
    ['a curly apostrophe', 'we’ll text you', '’'],
    ['Ɛ in a name', 'Hello KƐfi', 'Ɛ'],
  ])('%s is not', (_label, text, offender) => {
    expect(isGsm7(text)).toBe(false)
    expect(firstNonGsm7(text)).toBe(offender)
  })

  it('a newline is GSM-7 (it is the paragraph break that costs, not the character set)', () => {
    expect(isGsm7('one\n\ntwo')).toBe(true)
  })
})

describe('smsSegments', () => {
  it('counts 160 / 153 for GSM-7', () => {
    expect(smsSegments('a'.repeat(160))).toBe(1)
    expect(smsSegments('a'.repeat(161))).toBe(2)
    expect(smsSegments('a'.repeat(306))).toBe(2)
    expect(smsSegments('a'.repeat(307))).toBe(3)
  })

  it('counts 70 / 67 once one character is outside the alphabet', () => {
    expect(smsSegments(`${'a'.repeat(69)}—`)).toBe(1)
    expect(smsSegments(`${'a'.repeat(70)}—`)).toBe(2)
    expect(smsSegments(`${'a'.repeat(140)}—`)).toBe(3)
  })

  it('an extension character takes two places', () => {
    expect(smsSegments(`${'a'.repeat(159)}{`)).toBe(2)
    expect(smsSegments(`${'a'.repeat(158)}{`)).toBe(1)
  })
})
