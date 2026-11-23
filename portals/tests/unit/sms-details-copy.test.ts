/**
 * The words a screen uses when a message holds a detail its sender cannot fill (Fix batch F1,
 * UX-19). The first version said the patient would get it "in braces" — in a dental clinic braces are
 * on teeth — and called the same idea tags and placeholders. The screens now say "details", and that
 * the patient would see the detail "typed out as it is".
 */
import { describe, expect, it } from 'vitest'
import { itOrThem, seenAsTyped, typedOutAsItIs } from '@/shared/utils/sms-details-copy'

describe('sms details copy', () => {
  it('speaks of one detail in the singular and of several in the plural', () => {
    expect(itOrThem(['url'])).toBe('it')
    expect(itOrThem(['date', 'time'])).toBe('them')
    expect(typedOutAsItIs(['url'])).toBe('typed out as it is')
    expect(typedOutAsItIs(['date', 'time'])).toBe('typed out as they are')
  })

  it('names the detail, as typed, and says what the patient would see', () => {
    expect(seenAsTyped(['url'])).toBe('{url} typed out as it is')
    expect(seenAsTyped(['doctor', 'url'])).toBe('{doctor} and {url} typed out as they are')
    expect(seenAsTyped(['name', 'doctor', 'url'])).toBe(
      '{name}, {doctor} and {url} typed out as they are'
    )
  })

  it('never says braces', () => {
    for (const names of [['url'], ['a', 'b']]) {
      expect(seenAsTyped(names)).not.toMatch(/brace/i)
      expect(typedOutAsItIs(names)).not.toMatch(/brace/i)
    }
  })
})
