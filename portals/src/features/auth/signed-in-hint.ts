/**
 * Has anyone signed in to the portal on this browser, and not signed out since?
 *
 * One answer from the browser's own storage, with no network, so the route guard can send a visitor who has
 * never signed in straight to the sign-in page instead of making them wait for the server to say "no session"
 * (about two seconds on a real network: the first-visit wait found 2026-12-11). See `SignedOutFastPath`.
 *
 * It is a HINT and never a credential: it names no one and opens nothing, and the server still decides every
 * request. So being wrong must never lock anyone out, and in both directions it does not:
 *  - "yes" with no session behind it (the session expired, cookies were cleared): the guard asks the server,
 *    as it always did, learns there is none, and clears the hint (`DashboardLayout`);
 *  - "no" with a session behind it (a person signed in before the hint existed, or a session some door other
 *    than the sign-in page made): the guard sends them to the sign-in page, which asks the server and forwards
 *    them to where they were going (`findExistingSession`, `LoginPage`).
 * And when the browser cannot REMEMBER (storage it may not read, or may read but not write, which would answer
 * "no" after every sign-in) the answer is "cannot tell", and the guard asks the server.
 *
 * Remembered where a session is made (the sign-in action, the kiosk hand-off, the sign-in page's resume) and
 * forgotten where one ends (every sign-out, a session the server no longer knows). A door that forgets to do
 * either costs a detour through the sign-in page or a status screen, never a lockout.
 */

const KEY = 'denel.portal.signedInHere.v1'

/**
 * `true`: someone has signed in here and not signed out, so the session must be checked with the server (it may
 * have expired). `false`: nobody has, so there is no session to look for. `null`: the browser cannot tell.
 */
export function hasSignedInHere(): boolean | null {
  try {
    if (window.localStorage.getItem(KEY) === '1') return true
    // Absent. That means "nobody has signed in here" only for a browser that could have remembered it.
    return canRemember() ? false : null
  } catch {
    return null
  }
}

/**
 * Can this browser keep a value? Written, read back and tidied up, so that a browser which refuses a write, and
 * one which accepts it without keeping it, both show as "cannot tell" instead of as "nobody has signed in here"
 * (the sign-in page would remember a session, the guard would read "no", and the two would send the person
 * round for ever).
 */
function canRemember(): boolean {
  const probe = `${KEY}.probe`
  try {
    window.localStorage.setItem(probe, '1')
    const kept = window.localStorage.getItem(probe) === '1'
    window.localStorage.removeItem(probe)
    return kept
  } catch {
    return false
  }
}

/** A session now exists here (a sign-in, a kiosk hand-off, a session found on the sign-in page). */
export function rememberSignedIn(): void {
  try {
    window.localStorage.setItem(KEY, '1')
  } catch {
    // Nothing to keep it in: the guard asks the server instead.
  }
}

/** The session here has ended (a sign-out, or the server no longer knows it). */
export function forgetSignedIn(): void {
  try {
    window.localStorage.removeItem(KEY)
  } catch {
    // Nothing was kept, or it cannot be taken out: a stale "yes" costs one question to the server.
  }
}

// ── What the fast path tells the sign-in page ────────────────────────────────

/** The router state key the fast path's redirect carries: the server was NOT asked whether a session exists. */
export const SKIPPED_SESSION_CHECK = 'skippedSessionCheck'

/** The state for a redirect to the sign-in page that skipped the check, remembering where the visitor was headed. */
export function skippedSessionCheckState(from: string): Record<string, unknown> {
  return { [SKIPPED_SESSION_CHECK]: true, from }
}

/**
 * Read the state a sign-in page was reached with: `null` when the check was not skipped (a direct visit, or the
 * guard's own redirect, which has already asked the server), otherwise where the visitor was headed, or `null`
 * for that when it is not a path of this app. An address on another site is never somewhere to forward to.
 */
export function skippedSessionCheckOf(state: unknown): { from: string | null } | null {
  if (typeof state !== 'object' || state === null) return null
  const carried = state as Record<string, unknown>
  if (carried[SKIPPED_SESSION_CHECK] !== true) return null
  return { from: appPath(carried.from) }
}

/** '/patients?tab=active' is a path of this app. 'https://x', '//x', '/\\x' and 'patients' are not. */
function appPath(value: unknown): string | null {
  return typeof value === 'string' && /^\/(?![/\\])/.test(value) ? value : null
}
