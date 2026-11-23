/**
 * The words Add specialist, Edit specialist and Grant login share for the fields they have in common
 * (fix batch F2a, UX-12 / UX-28). One place, so the three screens cannot word them differently.
 */

/** Under "Withholding %": what the box is, and that a blank is fine. */
export const WITHHOLDING_HINT =
  'Tax the clinic holds back when it pays commission. Leave blank if unsure.'

/** Under "TIN". */
export const TIN_HINT = 'Taxpayer identification number (optional).'

/** Under "Registration number" (Edit specialist): where it appears, and that an empty box is allowed. */
export const REGISTRATION_NUMBER_HINT =
  "Printed on this doctor's prescriptions. Leave empty if not yet known."

/**
 * Said beside the password an administrator types FOR someone else. The system makes the person
 * choose their own at the first sign-in (`mustChangePassword`), so the screen says that, rather than
 * asking the administrator to remind them.
 */
export const FIRST_SIGN_IN_SENTENCE =
  'They will be asked to choose their own password the first time they sign in.'

/** What the administrator hands over: where to sign in, and with what. */
export function handOverSentence(portalAddress: string): string {
  return `Tell them to sign in at ${portalAddress} with this email and this password.`
}

/** Said under "Confirm password" when it is left empty. */
export const PASSWORD_CONFIRM_MISSING = 'Type the password again to confirm it.'

/** Said under "Confirm password" when it is not the password typed above. */
export const PASSWORD_CONFIRM_MISMATCH = 'The two passwords do not match.'

/**
 * The problem with the confirmation, or null. Compared the way the password is sent (trimmed): the
 * administrator confirms exactly what the server will be given.
 */
export function confirmPasswordProblem(password: string, confirmation: string): string | null {
  if (confirmation.trim() === '') return PASSWORD_CONFIRM_MISSING
  return confirmation.trim() === password.trim() ? null : PASSWORD_CONFIRM_MISMATCH
}

/** The address of the portal the administrator is using, which is where the new person signs in. */
export function portalAddress(): string {
  return typeof window === 'undefined' ? '' : window.location.origin
}
