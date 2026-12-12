import { type ReactNode, useState } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { hasSignedInHere, skippedSessionCheckState } from '@/features/auth/signed-in-hint'

/**
 * In front of the route guard: a visitor nobody has signed in as goes to the sign-in page at once.
 *
 * `DashboardLayout` is the authority on who may see the portal, and to be sure it asks the server. For a
 * brand-new visitor that is a wait of about two seconds (a cross-origin preflight, then the session check)
 * just to be told "no session", after which the sign-in page appears: the first-visit wait found 2026-12-11.
 * The browser can answer the question itself: if nobody has signed in on it (or they signed out), there is no
 * session to look for. See `signed-in-hint.ts` for why that hint is safe to act on.
 *
 * It does only the shortcut. For everyone else (someone has signed in here, or the browser cannot tell) it is
 * invisible and the guard behaves exactly as before. For the shortcut it makes no request and draws nothing of
 * the portal, replaces the address in the history (so Back does not return to a page that only sends the visitor
 * round again) and tells the sign-in page the check was skipped, so that page can finish it in the background:
 * a person whose session the browser did not know about is forwarded to where they were going, not lost.
 *
 * The hint is read once, when a protected address is opened. This wrapper stays mounted while the person moves
 * around the portal, and from then on the guard looks after them.
 */
export default function SignedOutFastPath({ children }: { children: ReactNode }) {
  const location = useLocation()
  const [nobodyHasSignedInHere] = useState(() => hasSignedInHere() === false)

  if (nobodyHasSignedInHere) {
    return (
      <Navigate
        to="/auth/login"
        replace
        state={skippedSessionCheckState(location.pathname + location.search)}
      />
    )
  }
  return <>{children}</>
}
