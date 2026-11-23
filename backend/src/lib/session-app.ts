/**
 * P1-25 — which app a Better Auth session belongs to (production walkthrough, Task 4.5).
 *
 * Better Auth's `session` table has no column for the app: the app exists only as the cookie prefix
 * of the instance that made the session (`resolveCookiePrefix` in auth.ts: portal / hr / reports /
 * patient, and the Team app's legacy `staff-pwa` for everyone else). auth.ts builds one instance per
 * prefix and stamps each new session with this answer (migration 0237's `session.appScope`), and the
 * sign-in audit entry names the app the same way, so the audit and the staff page's Sessions tab
 * agree. Pure: no request, no database.
 */

/** The apps a session can belong to. `pwa` is the Team app. */
export const SESSION_APPS = ['portal', 'hr', 'reports', 'patient', 'pwa'] as const
export type SessionApp = (typeof SESSION_APPS)[number]

/** The app a cookie prefix stands for. Any prefix it does not name is the Team app's, as in auth.ts. */
export function appScopeForCookiePrefix(prefix: string): SessionApp {
  switch (prefix) {
    case 'portal':
    case 'hr':
    case 'reports':
    case 'patient':
      return prefix
    default:
      return 'pwa'
  }
}

/** A stored `appScope` read back: one of the apps, or null (a session made before 0237, or junk). */
export function isSessionApp(value: unknown): value is SessionApp {
  return typeof value === 'string' && (SESSION_APPS as readonly string[]).includes(value)
}
