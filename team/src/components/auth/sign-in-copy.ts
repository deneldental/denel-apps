/**
 * What the Team app says to a number that cannot sign in (UX-34). The backend answers an unknown,
 * deactivated or not-set-up number with this one sentence (`CANNOT_SIGN_IN` in
 * backend/src/routes/staff-auth.ts, `enabled: false`), and the screen shows the server's text; this
 * is the fallback for an answer that carries none, so the two are always the same words
 * (team/tests/unit/login-form-cannot-sign-in.test.tsx keeps them equal).
 */
export const CANNOT_SIGN_IN_WITH_NUMBER =
  "We can't sign you in with this number. Please contact your administrator."
