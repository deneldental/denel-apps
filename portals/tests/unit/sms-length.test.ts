/**
 * How many text messages (and so how much SMS credit) a message uses (Fix batch F1, 3-22).
 *
 * The Bulk counter divided the length by 160 whatever the characters. One character outside the GSM
 * alphabet — an em dash, a curly quote, a Twi letter such as Ɛ — turns the whole message into the
 * 70-character kind, so a message the screen called "2 SMS" was billed as 3 or more.
 */
import { describe, expect, it } from 'vitest'
import { smsCounterText, smsLength } from '@/shared/utils/sms-length'

describe('smsCounterText', () => {
  it('says the characters, the limit and about how many texts', () => {
    expect(smsCounterText('a'.repeat(200), 918)).toBe('200 / 918 characters · about 2 SMS')
    expect(smsCounterText('', 765)).toBe('0 / 765 characters · about 1 SMS')
  })

  it('says why when a special character makes each text shorter', () => {
    expect(smsCounterText(`${'a'.repeat(199)}—`, 918)).toBe(
      '200 / 918 characters · about 3 SMS · a special character makes each SMS shorter (70 characters)'
    )
  })
})

describe('smsLength', () => {
  it('an empty or short message is one text', () => {
    expect(smsLength('')).toEqual({ characters: 0, segments: 1, unicode: false })
    expect(smsLength('See you soon')).toEqual({ characters: 12, segments: 1, unicode: false })
  })

  it('plain letters: 160 fit in one text, and every further text holds 153', () => {
    expect(smsLength('a'.repeat(160))).toEqual({ characters: 160, segments: 1, unicode: false })
    expect(smsLength('a'.repeat(161)).segments).toBe(2)
    expect(smsLength('a'.repeat(306)).segments).toBe(2)
    expect(smsLength('a'.repeat(307)).segments).toBe(3)
  })

  it('a character from the GSM extension table, such as € or {, takes the room of two', () => {
    expect(smsLength(`${'a'.repeat(159)}€`)).toMatchObject({ characters: 160, segments: 2 })
    expect(smsLength('{{firstName}}')).toMatchObject({
      characters: 13,
      segments: 1,
      unicode: false,
    })
    expect(smsLength(`${'a'.repeat(156)}{{x}}`)).toMatchObject({ segments: 2 })
  })

  it('one character outside the GSM alphabet makes the whole message the 70-character kind', () => {
    expect(smsLength('Hi — Ama')).toEqual({ characters: 8, segments: 1, unicode: true })
    expect(smsLength(`${'a'.repeat(70)}—`)).toMatchObject({ unicode: true, segments: 2 })
    expect(smsLength(`—${'a'.repeat(69)}`)).toMatchObject({ unicode: true, segments: 1 })
    // Over 70, a text holds 67.
    expect(smsLength(`—${'a'.repeat(133)}`)).toMatchObject({ characters: 134, segments: 2 })
    expect(smsLength(`—${'a'.repeat(134)}`)).toMatchObject({ characters: 135, segments: 3 })
  })

  it('names with letters of other languages are not in the GSM alphabet', () => {
    expect(smsLength('Hello Ɛkua').unicode).toBe(true)
    expect(smsLength('Hello Ɔfori').unicode).toBe(true)
    expect(smsLength('Hello Ŋgo').unicode).toBe(true)
    // But the accented letters the GSM alphabet has are fine.
    expect(smsLength('Café Zoe: ñ ü ö ä à è é ù ì ò')).toMatchObject({ unicode: false })
  })

  it('line breaks are fine; a tab is not in the alphabet', () => {
    expect(smsLength('Line one\nLine two').unicode).toBe(false)
    expect(smsLength('Tab\there').unicode).toBe(true)
  })

  it('an emoji counts as two of the 70', () => {
    expect(smsLength(`${'a'.repeat(68)}😀`)).toMatchObject({ characters: 70, segments: 1 })
    expect(smsLength(`${'a'.repeat(69)}😀`)).toMatchObject({ characters: 71, segments: 2 })
  })
})
