import { describe, expect, it } from 'vitest'
import {
  checkPasswordPolicy,
  DENIED_PASSWORD_WORDS,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  PASSWORD_RULE_HINT,
  RECOVERY_ACCOUNT_NOTE,
  RESET_CODE_NOTE,
  RESET_CODE_RESEND_LABEL,
  RESET_CODE_RESENT,
  validatePasswordChange,
} from './password-policy'

/**
 * One password rule (production walkthrough P1-16): every screen and every route that
 * sets a password asks this module. The policy itself moved here unchanged from the
 * backend's `lib/password-policy.ts` (L9), whose own tests still run through the
 * backend's re-export.
 */
describe('checkPasswordPolicy', () => {
  it('needs at least 12 characters', () => {
    expect(MIN_PASSWORD_LENGTH).toBe(12)
    expect(checkPasswordPolicy('kumasi-mango').ok).toBe(true)
    const short = checkPasswordPolicy('kumasi-mang')
    expect(short.ok).toBe(false)
    expect(short.error).toMatch(/at least 12 characters/)
  })

  it('takes at most 200 characters', () => {
    expect(MAX_PASSWORD_LENGTH).toBe(200)
    expect(checkPasswordPolicy('ab'.repeat(100)).ok).toBe(true)
    const long = checkPasswordPolicy(`${'ab'.repeat(100)}c`)
    expect(long.ok).toBe(false)
    expect(long.error).toMatch(/at most 200 characters/)
  })

  it('accepts a long passphrase with no symbols or digits', () => {
    expect(checkPasswordPolicy('correct horse battery staple')).toEqual({ ok: true })
  })

  it.each([
    'password',
    'passw0rd',
    'qwerty',
    'letmein',
    'welcome',
    'admin',
    'changeme',
    'denel',
    'framada',
    'dental',
    'clinic',
  ])('refuses a password containing "%s", in any case, and names the word', (word) => {
    for (const candidate of [`Blue-${word}-river-77`, `Blue-${word.toUpperCase()}-river-77`]) {
      const result = checkPasswordPolicy(candidate)
      expect(result.ok, candidate).toBe(false)
      // UX-35: the sentence says WHICH word, not only that "a word" was found.
      expect(result.error, candidate).toContain(`The password cannot contain "${word}"`)
      expect(result.error).not.toMatch(/a word that is too easy to guess/)
    }
  })

  // UX-35: the match stays a SUBSTRING match on purpose. A whole-word match would let
  // "Admin2026Admin" through, so the rule is not weakened; the sentence says so ("even inside
  // another word") instead, so "accidental-sunshine-2026" is not a mystery.
  it('still refuses a denied word inside a longer word, and says it is inside one', () => {
    const accidental = checkPasswordPolicy('accidental-sunshine-2026')
    expect(accidental.ok).toBe(false)
    expect(accidental.error).toBe(
      'The password cannot contain "dental", even inside another word. Choose something unrelated to the clinic.'
    )
    const administration = checkPasswordPolicy('a-fine-administration-2026')
    expect(administration.ok).toBe(false)
    expect(administration.error).toContain('"admin"')
    expect(checkPasswordPolicy('Admin2026Admin').ok).toBe(false)
    expect(checkPasswordPolicy('Welcome2026Welcome').ok).toBe(false)
  })

  it('names every denied word it found at once, so the person is not refused again for the next', () => {
    expect(checkPasswordPolicy('denelclinic2026password').error).toBe(
      'The password cannot contain "password", "denel" or "clinic", even inside another word. Choose something unrelated to the clinic.'
    )
    expect(checkPasswordPolicy('qwerty-and-letmein-now').error).toBe(
      'The password cannot contain "qwerty" or "letmein", even inside another word. Choose something harder to guess.'
    )
  })

  it('tells the clinic words to choose something unrelated to the clinic, and the others to choose something harder to guess', () => {
    for (const word of DENIED_PASSWORD_WORDS) {
      const { error } = checkPasswordPolicy(`Blue-${word}-river-77`)
      const clinic = ['denel', 'framada', 'dental', 'clinic'].includes(word)
      expect(error, word).toContain(clinic ? 'unrelated to the clinic' : 'harder to guess')
      expect(error, word).not.toContain(clinic ? 'harder to guess' : 'unrelated to the clinic')
    }
  })

  it('refuses every word on the list (the list the hint draws from)', () => {
    expect([...DENIED_PASSWORD_WORDS]).toEqual([
      'password',
      'passw0rd',
      'qwerty',
      'letmein',
      'welcome',
      'admin',
      'changeme',
      'denel',
      'framada',
      'dental',
      'clinic',
    ])
    for (const word of DENIED_PASSWORD_WORDS) {
      expect(checkPasswordPolicy(`Blue-${word}-river-77`).ok, word).toBe(false)
    }
  })

  it('refuses a single repeated character', () => {
    expect(checkPasswordPolicy('aaaaaaaaaaaaaaaa').error).toMatch(/single repeated character/)
  })

  it('refuses a password made only of digits', () => {
    expect(checkPasswordPolicy('1234567890123456').error).toMatch(/only digits/)
  })

  it("refuses a password containing the email address's local part, or the staff ID, and says which", () => {
    // Said of "the account", not "your": an administrator often sets the password for someone else.
    expect(checkPasswordPolicy('melarc-is-my-phrase', 'melarc@denel.test')).toEqual({
      ok: false,
      error:
        'The password cannot contain "melarc": the part of the account\'s email address before the @, or its staff ID.',
    })
    expect(checkPasswordPolicy('kofi.mensah-blue-river', 'Kofi.Mensah@x.test').error).toContain(
      '"kofi.mensah"'
    )
    expect(checkPasswordPolicy('my-fdm-s0042-phrase', 'FDM-S0042').error).toContain('"fdm-s0042"')
    // A short local part must not make every password fail.
    expect(checkPasswordPolicy('unrelated passphrase here', 'ab@denel.test').ok).toBe(true)
    expect(checkPasswordPolicy('unrelated passphrase here', null).ok).toBe(true)
  })

  it('requires a password at all', () => {
    expect(checkPasswordPolicy('')).toEqual({ ok: false, error: 'Password is required.' })
  })

  it('says every refusal as a full sentence, and never "your"', () => {
    for (const [password, identifier] of [
      ['', null],
      ['kumasi-mang', null],
      [`${'ab'.repeat(100)}c`, null],
      ['Blue-denel-river-77', null],
      ['aaaaaaaaaaaaaaaa', null],
      ['1234567890123456', null],
      ['melarc-is-my-phrase', 'melarc@denel.test'],
    ] as const) {
      const { error } = checkPasswordPolicy(password, identifier)
      expect(error, password).toMatch(/\.$/)
      expect(error, password).not.toMatch(/\byour\b/i)
    }
  })
})

describe('validatePasswordChange', () => {
  // A password someone was given may break today's rule; only the new one is checked.
  const GIVEN = 'Given-By-The-Admin-1'
  const CHOSEN = 'Chosen-By-Me-Alone-2'

  it('accepts a different, confirmed password that passes the rule, in both modes', () => {
    for (const mode of ['forced', 'own'] as const) {
      expect(
        validatePasswordChange({ current: GIVEN, next: CHOSEN, confirm: CHOSEN, mode })
      ).toEqual({ ok: true })
    }
  })

  it.each([
    [
      'no current password',
      { current: '', next: CHOSEN, confirm: CHOSEN },
      'Enter the password you were given.',
      'Enter your current password.',
    ],
    [
      'a confirmation that differs',
      { current: GIVEN, next: CHOSEN, confirm: `${CHOSEN}!` },
      'The two new passwords do not match.',
      'The two new passwords do not match.',
    ],
    [
      'the same password again',
      { current: GIVEN, next: GIVEN, confirm: GIVEN },
      'Choose a password different from the one you were given.',
      'Choose a password different from your current one.',
    ],
  ])('refuses %s, in the words of each mode', (_label, fields, forced, own) => {
    expect(validatePasswordChange({ ...fields, mode: 'forced' })).toEqual({
      ok: false,
      error: forced,
    })
    expect(validatePasswordChange({ ...fields, mode: 'own' })).toEqual({ ok: false, error: own })
  })

  it('then applies the rule, with the same sentence as everywhere else', () => {
    for (const mode of ['forced', 'own'] as const) {
      expect(
        validatePasswordChange({ current: GIVEN, next: 'Short-1', confirm: 'Short-1', mode })
      ).toEqual({ ok: false, error: checkPasswordPolicy('Short-1').error })
      expect(
        validatePasswordChange({
          current: GIVEN,
          next: 'Denel-Dental-2026',
          confirm: 'Denel-Dental-2026',
          mode,
        })
      ).toEqual({ ok: false, error: checkPasswordPolicy('Denel-Dental-2026').error })
    }
  })

  it('checks the new password against the identifier it is given', () => {
    const next = 'ama.owusu-blue-river'
    expect(validatePasswordChange({ current: GIVEN, next, confirm: next, mode: 'own' })).toEqual({
      ok: true,
    })
    expect(
      validatePasswordChange({
        current: GIVEN,
        next,
        confirm: next,
        identifier: 'ama.owusu@x.test',
        mode: 'own',
      })
    ).toEqual({ ok: false, error: checkPasswordPolicy(next, 'ama.owusu@x.test').error })
  })

  it('checks in order: the current password, the confirmation, the difference, then the rule', () => {
    // Every later check would also fail here; the first one speaks.
    expect(validatePasswordChange({ current: '', next: 'x', confirm: 'y', mode: 'own' })).toEqual({
      ok: false,
      error: 'Enter your current password.',
    })
    expect(
      validatePasswordChange({ current: 'x', next: 'x', confirm: 'y', mode: 'own' })
    ).toMatchObject({ error: 'The two new passwords do not match.' })
    expect(
      validatePasswordChange({ current: 'x', next: 'x', confirm: 'x', mode: 'own' })
    ).toMatchObject({ error: 'Choose a password different from your current one.' })
  })

  it('in its own-password wording never speaks of a password "you were given"', () => {
    const inputs = [
      { current: '', next: CHOSEN, confirm: CHOSEN },
      { current: GIVEN, next: CHOSEN, confirm: 'other' },
      { current: GIVEN, next: GIVEN, confirm: GIVEN },
      { current: GIVEN, next: 'Short-1', confirm: 'Short-1' },
      { current: GIVEN, next: 'Clinic-Phrase-Here', confirm: 'Clinic-Phrase-Here' },
    ]
    for (const input of inputs) {
      const result = validatePasswordChange({ ...input, mode: 'own' })
      expect(result.ok).toBe(false)
      expect(JSON.stringify(result)).not.toMatch(/you were given/i)
    }
  })
})

describe('PASSWORD_RULE_HINT', () => {
  it('states the minimum length and ends with a full stop', () => {
    expect(PASSWORD_RULE_HINT).toContain(`${MIN_PASSWORD_LENGTH} characters`)
    expect(PASSWORD_RULE_HINT.endsWith('.')).toBe(true)
  })

  // UX-35: the hint lists the denied words in plain language, so nobody finds the rule only by
  // being refused. Two are left out of it: a spelling of "password" and the old template's name.
  it('names every denied word a person would type, and leaves out the two nobody does', () => {
    const LEFT_OUT = ['passw0rd', 'framada']
    for (const word of DENIED_PASSWORD_WORDS) {
      if (LEFT_OUT.includes(word)) expect(PASSWORD_RULE_HINT).not.toContain(`"${word}"`)
      else expect(PASSWORD_RULE_HINT, word).toContain(`"${word}"`)
    }
  })

  it('says "email", not "e-mail": one spelling on every screen', () => {
    expect(PASSWORD_RULE_HINT).toContain('email address')
    expect(PASSWORD_RULE_HINT).not.toContain('e-mail')
  })

  it("speaks of the account, not of 'your' account: an administrator sets passwords for others", () => {
    expect(PASSWORD_RULE_HINT).toBe(
      'Use at least 12 characters, such as a short phrase you can remember. It cannot contain the account\'s email address or these words, even inside a longer word: "password", "qwerty", "letmein", "welcome", "admin" or "changeme", or the clinic\'s name ("denel", "dental" or "clinic").'
    )
    expect(PASSWORD_RULE_HINT).not.toMatch(/\byour\b/i)
  })
})

// UX-34: the text-code reset (portal and HR app) must not promise a text it may not send. A number that
// is not on an active account (unknown, deactivated) gets nothing, and the server cannot say so
// without revealing which numbers are real, so the page says what is true and what to do next.
describe('the reset-code wording', () => {
  it('says what may happen, what to try, and who to ask', () => {
    expect(RESET_CODE_NOTE).toBe(
      'If this number is on an active account, a code arrives within a minute. Nothing yet? Check the number, send the code again, or ask your administrator.'
    )
    expect(RESET_CODE_RESEND_LABEL).toBe('Send the code again')
    expect(RESET_CODE_RESENT).toBe(
      'We asked for a new code. If this number is on an active account, it arrives within a minute.'
    )
  })

  it('never claims a text was sent', () => {
    for (const sentence of [RESET_CODE_NOTE, RESET_CODE_RESENT]) {
      expect(sentence).not.toMatch(/we sent|has been sent|was sent|just sent/i)
    }
  })
})

// Audit 2, L2-13: the seeded administrator's password is reset to the stored value at every deploy
// (backend scripts/seed-admin.ts), so My profile says so, in both apps, beside the password form.
describe('RECOVERY_ACCOUNT_NOTE', () => {
  it('says what the account is, that its password is reset at every update, and what to do instead', () => {
    expect(RECOVERY_ACCOUNT_NOTE).toBe(
      'This is the recovery administrator account. Its password is reset to the stored value every time the system is updated, so a password you set here will not last. Create your own administrator account for daily use.'
    )
  })

  // The words a clinic owner would not use. Whole words only, so "environment" or "seeded" in
  // ordinary prose would not trip "env" or "seed" - and no regular-expression escape is needed.
  const JARGON = ['api', 'database', 'deploy', 'doppler', 'env', 'seed', 'server', 'sql', 'token']
  const jargonIn = (text: string) =>
    (text.toLowerCase().match(/[a-z]+/g) ?? []).filter((word) => JARGON.includes(word))

  it('is plain words: no jargon a clinic owner would not use', () => {
    expect(jargonIn(RECOVERY_ACCOUNT_NOTE)).toEqual([])
  })

  it('the jargon check itself sees env, seed and deploy (so it cannot go blind)', () => {
    expect(jargonIn('The env file is read by the seed script on every deploy.')).toEqual([
      'env',
      'seed',
      'deploy',
    ])
    expect(jargonIn('Create your own administrator account for daily use.')).toEqual([])
  })
})
