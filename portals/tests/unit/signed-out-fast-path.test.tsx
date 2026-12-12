/**
 * A visitor nobody has signed in as goes to the sign-in page at once (the first-visit wait, 2026-12-11).
 *
 * `DashboardLayout` is the authority on who may see the portal, and to be sure it asks the server, which
 * for a brand-new visitor takes about two seconds just to answer "no session". `SignedOutFastPath` sits in
 * front of it and answers from the browser's own memory of whether anyone has signed in here
 * (`signed-in-hint.ts`): if nobody has, it sends the visitor to the sign-in page without a request and
 * without drawing anything of the portal. The sign-in page then finishes the check the guard skipped
 * (`login-page-resumes-session.test.tsx`), so a session the browser did not know about is not lost.
 *
 * It must be invisible to everyone else: a browser that has signed in before, and a browser that cannot
 * remember either way, reach the guard exactly as before.
 */
import { screen } from '@testing-library/react'
import { useEffect } from 'react'
import { Route, Routes, useLocation, useNavigationType } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SignedOutFastPath from '@/features/auth/guards/signed-out-fast-path'
import { rememberSignedIn, SKIPPED_SESSION_CHECK } from '@/features/auth/signed-in-hint'
import { renderWithRouter } from './_test-utils'

/** Records that the protected page was MOUNTED: a visitor who is sent away must never cause one, even for a moment. */
const mounted = vi.fn()
function ProtectedPage() {
  useEffect(() => {
    mounted()
  }, [])
  return <div>protected page</div>
}

/** What the sign-in page is handed: how the visitor arrived and what the router carried with them. */
let arrival: { type: string; state: unknown } | null = null
function SignInScreen() {
  const type = useNavigationType()
  const { state } = useLocation()
  arrival = { type, state }
  return <div>sign-in screen</div>
}

const tree = (
  <Routes>
    <Route
      path="/dashboard"
      element={
        <SignedOutFastPath>
          <ProtectedPage />
        </SignedOutFastPath>
      }
    />
    <Route
      path="/patients"
      element={
        <SignedOutFastPath>
          <ProtectedPage />
        </SignedOutFastPath>
      }
    />
    <Route path="/auth/login" element={<SignInScreen />} />
  </Routes>
)

beforeEach(() => {
  window.localStorage.clear()
  arrival = null
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe('SignedOutFastPath — nobody has signed in on this browser', () => {
  it('sends the visitor to sign-in, replacing the address, and never draws the protected page', async () => {
    renderWithRouter(tree, { initialRoute: '/dashboard' })

    expect(await screen.findByText('sign-in screen')).toBeInTheDocument()
    expect(screen.queryByText('protected page')).not.toBeInTheDocument()
    expect(mounted).not.toHaveBeenCalled()
    // REPLACE: the protected address is not left behind in the history, so Back does not return to it
    // (which would only send the visitor round again).
    expect(arrival?.type).toBe('REPLACE')
  })

  it('makes no request at all: that is the wait it exists to remove', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    renderWithRouter(tree, { initialRoute: '/dashboard' })

    expect(await screen.findByText('sign-in screen')).toBeInTheDocument()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('tells the sign-in page the session was not checked, and where the visitor was headed', async () => {
    renderWithRouter(tree, { initialRoute: '/patients?tab=active' })

    expect(await screen.findByText('sign-in screen')).toBeInTheDocument()
    expect(arrival?.state).toEqual({
      [SKIPPED_SESSION_CHECK]: true,
      from: '/patients?tab=active',
    })
  })
})

describe('SignedOutFastPath — everyone else reaches the guard as before', () => {
  it('a browser where someone has signed in is let through to be checked with the server', async () => {
    rememberSignedIn()

    renderWithRouter(tree, { initialRoute: '/dashboard' })

    expect(await screen.findByText('protected page')).toBeInTheDocument()
    expect(screen.queryByText('sign-in screen')).not.toBeInTheDocument()
    expect(arrival).toBeNull()
  })

  it('a browser that cannot remember either way is let through too: it asks the server, as it always did', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })

    renderWithRouter(tree, { initialRoute: '/dashboard' })

    expect(await screen.findByText('protected page')).toBeInTheDocument()
    expect(arrival).toBeNull()
  })

  it('decides when the address is opened and not again: a visit already let in is not thrown out later', async () => {
    rememberSignedIn()
    const { rerender } = renderWithRouter(tree, { initialRoute: '/dashboard' })
    expect(await screen.findByText('protected page')).toBeInTheDocument()

    // Another tab signs out, which clears the hint; this page is still on screen and is the guard's to look after.
    window.localStorage.clear()
    rerender(tree)

    expect(screen.getByText('protected page')).toBeInTheDocument()
    expect(arrival).toBeNull()
  })
})
