/**
 * The words and ids of the Reset password block in HR → a staff member → Edit access
 * (fix batch F2a, UX-13).
 *
 * Pure, so they can be tested without a browser (tests/unit/reset-password-copy.test.ts), and the
 * sheet reads them from here (tests/unit/reset-password-source.test.ts makes sure it does). What they
 * fix: a password box with no label of its own (a screen reader announced an unnamed field), a button
 * that read "Reset" and turned into a bare spinner while it worked, a rule hint and a problem line
 * that nothing tied to the box, and "this staff" for "this staff member".
 */

/** The ids that tie the box to its label and to the text that describes it. */
export const RESET_PASSWORD_IDS = {
  input: 'edit-reset-password',
  hint: 'edit-reset-password-hint',
  problem: 'edit-reset-password-problem',
  refusal: 'edit-reset-password-refusal',
  noAccount: 'edit-reset-password-no-account',
} as const

/** The label over the box: it names the box, and says whose password it is. */
export function resetPasswordLabel(name: string | null | undefined): string {
  return `New password for ${name?.trim() || 'this staff member'}`
}

/** The button's name. It stays while the request runs; the spinner sits beside it. */
export const RESET_PASSWORD_BUTTON = 'Reset password'

/** Said above the box. */
export const RESET_PASSWORD_INTRO =
  "Set a new sign-in password for this staff member. They'll be asked to change it on next login. Share it privately."

/** Said when the staff record has no login to reset a password for. */
export const NO_SIGN_IN_ACCOUNT = 'This staff member has no linked sign-in account yet.'

/**
 * The ids the box points `aria-describedby` at: the rule hint always, and the problem line, the
 * refusal ("Only an Administrator can reset this person's password.") and the no-account note while
 * each is on screen — the last two are why the box is disabled, which a screen reader should say too.
 */
export function resetPasswordDescribedBy(shown: {
  problem: boolean
  refusal: boolean
  noAccount: boolean
}): string {
  const ids: Array<string | false> = [
    RESET_PASSWORD_IDS.hint,
    shown.problem && RESET_PASSWORD_IDS.problem,
    shown.refusal && RESET_PASSWORD_IDS.refusal,
    shown.noAccount && RESET_PASSWORD_IDS.noAccount,
  ]
  return ids.filter((id): id is string => typeof id === 'string').join(' ')
}
