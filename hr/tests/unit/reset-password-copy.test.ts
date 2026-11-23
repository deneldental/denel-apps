/**
 * The sentences and ids of the Reset password block in HR → a staff member → Edit access
 * (fix batch F2a, UX-13).
 *
 * The block had a password box with no label of its own (only a heading above it, so a screen reader
 * announced an unnamed field), a button that read just "Reset" and turned into a bare spinner while it
 * worked (a button with no name for that moment), and a rule hint and problem line that nothing tied to
 * the box. It also called the person "this staff". The sentences and the ids that tie the pieces
 * together are pure, so they are tested here; tests/unit/reset-password-source.test.ts reads the sheet
 * to make sure it uses them.
 */
import { describe, expect, it } from 'vitest'
import {
  NO_SIGN_IN_ACCOUNT,
  RESET_PASSWORD_BUTTON,
  RESET_PASSWORD_IDS,
  RESET_PASSWORD_INTRO,
  resetPasswordDescribedBy,
  resetPasswordLabel,
} from '@/features/staff/reset-password-copy'

describe('the label over the box names the box and the person', () => {
  it('"New password for {name}"', () => {
    expect(resetPasswordLabel('Ama Owusu')).toBe('New password for Ama Owusu')
  })

  it('a record with no name still has a label, in the same words as the rest of the block', () => {
    expect(resetPasswordLabel(null)).toBe('New password for this staff member')
    expect(resetPasswordLabel(undefined)).toBe('New password for this staff member')
    expect(resetPasswordLabel('   ')).toBe('New password for this staff member')
  })

  it('trims the name', () => {
    expect(resetPasswordLabel('  Ama Owusu ')).toBe('New password for Ama Owusu')
  })
})

describe('the button keeps its name', () => {
  it('is "Reset password" — the text stays while it works, a spinner sits beside it', () => {
    expect(RESET_PASSWORD_BUTTON).toBe('Reset password')
  })
})

describe('"this staff member", never "this staff"', () => {
  it('the introduction and the no-account note', () => {
    expect(RESET_PASSWORD_INTRO).toBe(
      "Set a new sign-in password for this staff member. They'll be asked to change it on next login. Share it privately."
    )
    expect(NO_SIGN_IN_ACCOUNT).toBe('This staff member has no linked sign-in account yet.')
    for (const sentence of [RESET_PASSWORD_INTRO, NO_SIGN_IN_ACCOUNT, resetPasswordLabel(null)]) {
      expect(sentence).not.toMatch(/this staff(?! member)/i)
    }
  })
})

describe('what describes the box', () => {
  it('the ids are the audit’s: the box is "edit-reset-password", and each piece of text has its own', () => {
    expect(RESET_PASSWORD_IDS.input).toBe('edit-reset-password')
    const ids = Object.values(RESET_PASSWORD_IDS)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^edit-reset-password(-[a-z-]+)?$/)
  })

  it('always the rule hint; the problem, the refusal and the no-account note only while they are shown', () => {
    const none = { problem: false, refusal: false, noAccount: false }
    expect(resetPasswordDescribedBy(none)).toBe(RESET_PASSWORD_IDS.hint)
    expect(resetPasswordDescribedBy({ ...none, problem: true })).toBe(
      `${RESET_PASSWORD_IDS.hint} ${RESET_PASSWORD_IDS.problem}`
    )
    expect(resetPasswordDescribedBy({ ...none, refusal: true })).toBe(
      `${RESET_PASSWORD_IDS.hint} ${RESET_PASSWORD_IDS.refusal}`
    )
    expect(resetPasswordDescribedBy({ ...none, noAccount: true })).toBe(
      `${RESET_PASSWORD_IDS.hint} ${RESET_PASSWORD_IDS.noAccount}`
    )
    expect(resetPasswordDescribedBy({ problem: true, refusal: true, noAccount: true })).toBe(
      [
        RESET_PASSWORD_IDS.hint,
        RESET_PASSWORD_IDS.problem,
        RESET_PASSWORD_IDS.refusal,
        RESET_PASSWORD_IDS.noAccount,
      ].join(' ')
    )
  })
})
