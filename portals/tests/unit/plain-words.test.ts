/**
 * Task 8.22-D, D-2 and D-3 (P2-213, P2-214) — the last resort of every label a screen looks up: a stored name
 * in plain words.
 *
 * A stored name is a slug (`bank_wire`, `lab_work`), never something to print. When no display name is
 * configured for it, a screen writes it as a sentence: underscores become spaces and the first letter is a
 * capital, nothing else changes.
 */
import { describe, expect, it } from 'vitest'
import { plainWords } from '@/shared/utils/plain-words'

describe('plainWords', () => {
  it.each([
    ['bank_wire', 'Bank wire'],
    ['mobile_money', 'Mobile money'],
    ['lab_work', 'Lab work'],
    ['partially_paid', 'Partially paid'],
    ['cash', 'Cash'],
  ])('writes %s as "%s"', (slug, words) => {
    expect(plainWords(slug)).toBe(words)
  })

  it('reads the capitals of a legacy value as they were typed, apart from the first letter', () => {
    expect(plainWords('Lab_work')).toBe('Lab work')
    expect(plainWords('SMS_alerts')).toBe('SMS alerts')
  })

  it('leaves a name that is already words as it is', () => {
    expect(plainWords('Communications (SMS / Email)')).toBe('Communications (SMS / Email)')
    expect(plainWords('Follow-up')).toBe('Follow-up')
  })

  it('turns a run of underscores or spaces into one space and trims the ends', () => {
    expect(plainWords('  bank__wire_ ')).toBe('Bank wire')
    expect(plainWords('_cash')).toBe('Cash')
  })

  it('answers an empty text for nothing', () => {
    expect(plainWords('')).toBe('')
    expect(plainWords('   ')).toBe('')
    expect(plainWords(null)).toBe('')
    expect(plainWords(undefined)).toBe('')
  })

  it('never answers a name with an underscore in it', () => {
    expect(plainWords('a_b_c_d')).not.toContain('_')
  })
})
