import { createContext, useContext, useEffect, useState } from 'react'
import { authClient } from '@/lib/auth-client'

/** The signed-in person as the session names them. Only what a screen shows is declared. */
export type SessionUser = {
  id?: string
  name?: string | null
  email?: string | null
  roleId?: string | null
  image?: string | null
}

const SessionUserContext = createContext<SessionUser | null>(null)

/** The first word of the person's name, for "Welcome back, Ama"; nothing while nobody is known or there is no name. */
export function greetingNameOf(user: SessionUser | null): string {
  return user?.name?.split(' ')[0] ?? ''
}

/** Who a daily report is "submitted by": the name, else the e-mail, else "Unknown User". */
export function reportAuthorOf(user: SessionUser | null): string {
  return user?.name || user?.email || 'Unknown User'
}

/**
 * `DashboardLayout` reads the session before it lets anyone in and hands the person down here, so a screen
 * under it that only needs to know WHO is signed in (the Overview's "Welcome back, Ama") does not read the
 * session again: that was one more `get-session` on every landing, and a greeting that arrived a round trip
 * late.
 */
export const SessionUserProvider = SessionUserContext.Provider

/**
 * Who is signed in. Under the signed-in layout it is the person the layout read, on the very first render,
 * and nothing is asked. With no layout above (a test, a screen outside it) it asks the session once, as the
 * screens it replaces always did, and is `null` until the answer arrives (and if there is none).
 *
 * For a screen that only shows the person's name or e-mail. A screen that edits the person's own details
 * (My profile) wants a fresh read and keeps its own.
 */
export function useSessionUser(): SessionUser | null {
  const held = useContext(SessionUserContext)
  const [asked, setAsked] = useState<SessionUser | null>(null)

  useEffect(() => {
    if (held) return
    let cancelled = false
    authClient
      .getSession()
      .then(({ data }) => {
        if (!cancelled) setAsked((data?.user as SessionUser | undefined) ?? null)
      })
      .catch(() => {
        // Nothing to greet by: the screen draws without a name, as it did while the answer was on its way.
      })
    return () => {
      cancelled = true
    }
  }, [held])

  return held ?? asked
}
