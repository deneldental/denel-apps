/**
 * What a refused sign-in says (UX-9): one mapping from Better Auth's error to a sentence a person
 * can act on, so every app built on `createAuth` tells the same story.
 *
 * The HR app used to show `error.message || 'Invalid credentials'`: a server outage with an empty
 * body read "Invalid credentials", and a person was told their password was wrong while the service
 * was down. Only a real refusal says the email or password is wrong now. The portal keeps its own
 * copy of these rules next to its sign-in (portals/.../login/actions.ts), which also checks portal
 * access; the three sentences are the same.
 */

export const SIGN_IN_REFUSED_MESSAGE = 'Invalid email or password.'
export const SIGN_IN_SERVICE_ERROR_MESSAGE =
  'Authentication service error. Please try again shortly.'
export const SIGN_IN_RATE_LIMITED_MESSAGE =
  'Too many sign-in attempts. Please wait a few minutes before trying again.'

/**
 * Said when a deactivated account is refused and the server sent no words of its own. It is the
 * sentence `SUSPENDED_SIGN_IN_MESSAGE` in `@denel/rbac` holds (this package has no dependency on it;
 * hr/tests/unit/sign-in-errors.test.ts keeps the two equal).
 */
const DEACTIVATED_FALLBACK = 'Your account has been deactivated. Please contact your administrator.'

/** The parts of Better Auth's error this reads. */
export interface SignInFailure {
  status?: number
  code?: string
  message?: string
}

/**
 * The sentence for a refused sign-in.
 *  - 429: too many attempts, wait;
 *  - 5xx: the service failed, whatever the body held — never "wrong password";
 *  - 403 BANNED_USER: the server's own sentence for a deactivated account (the backend gives
 *    Better Auth that sentence, `bannedUserMessage`, and it is sent only after the password was
 *    checked, so it tells nothing to someone guessing). Any other 403 (an origin or CSRF refusal)
 *    stays generic: nothing of the server's text is shown;
 *  - anything else: the email or password is wrong.
 */
export function signInErrorMessage(error: SignInFailure | null | undefined): string {
  const status = typeof error?.status === 'number' ? error.status : undefined
  if (status === 429) return SIGN_IN_RATE_LIMITED_MESSAGE
  if (status !== undefined && status >= 500) return SIGN_IN_SERVICE_ERROR_MESSAGE
  if (status === 403 && error?.code === 'BANNED_USER') {
    return error.message?.trim() || DEACTIVATED_FALLBACK
  }
  return SIGN_IN_REFUSED_MESSAGE
}
