/**
 * The sign-in page finishes the session check the route guard skipped (the first-visit wait, 2026-12-11).
 *
 * When nobody has signed in on a browser, `SignedOutFastPath` sends a visitor to the sign-in page without
 * asking the server whether a session exists. That is right for a brand-new visitor, and it must never cost
 * a person their session when the browser's memory is merely incomplete: someone who was signed in before
 * the hint existed, or whose session a door other than the sign-in page made. So when the page is reached
 * that way (the router state says the check was skipped), it asks the server now, in the background, with
 * the form already on screen, and if a session exists it forwards the person to where they were going.
 *
 * A direct visit to the sign-in page is not that case and behaves exactly as before: no request, no
 * forwarding (somebody may be here on purpose, to sign in as another person).
 *
 * The real page and the real `findExistingSession` action run; only the auth client is stubbed.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import { type InitialEntry, MemoryRouter, Route, Routes, useNavigationType } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth-client', () => ({
  authClient: { getSession: vi.fn(), signIn: { email: vi.fn() }, signOut: vi.fn() },
}))
vi.mock('@/features/auth/portal-access', () => ({
  checkPortalAccess: vi.fn(),
  NO_PORTAL_ACCESS_MESSAGE: 'No portal access.',
}))

import LoginPage from '@/features/auth/pages/login/index'
import { hasSignedInHere, SKIPPED_SESSION_CHECK } from '@/features/auth/signed-in-hint'
import { authClient } from '@/lib/auth-client'

const getSession = vi.mocked(authClient.getSession) as unknown as ReturnType<typeof vi.fn>

/** Where a forwarded person landed, and how (REPLACE keeps the sign-in page out of the history). */
let landed: { path: string; type: string } | null = null
function Destination({ name }: { name: string }) {
  landed = { path: name, type: useNavigationType() }
  return <div>{`arrived at ${name}`}</div>
}

const SKIPPED = (from?: unknown) => ({
  [SKIPPED_SESSION_CHECK]: true,
  ...(from === undefined ? {} : { from }),
})

function renderAt(entry: InitialEntry) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/auth/login" element={<LoginPage />} />
          <Route path="/dashboard" element={<Destination name="/dashboard" />} />
          <Route path="/patients" element={<Destination name="/patients" />} />
          <Route
            path="/auth/change-password"
            element={<Destination name="/auth/change-password" />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

const SIGNED_IN = { data: { user: { id: 'u1', mustChangePassword: false } }, error: null }

beforeEach(() => {
  vi.resetAllMocks()
  window.localStorage.clear()
  landed = null
})

afterEach(() => {
  window.localStorage.clear()
})

describe('a visit the guard sent here without checking', () => {
  it('shows the form at once, before the server has answered', () => {
    // The check is out and has not answered: a brand-new visitor must be able to start typing.
    getSession.mockReturnValue(new Promise(() => {}))

    renderAt({ pathname: '/auth/login', state: SKIPPED('/dashboard') })

    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument()
    expect(screen.getByLabelText('Email')).toBeInTheDocument()
  })

  it('stays put, with the form usable, when there is no session (the brand-new visitor)', async () => {
    getSession.mockResolvedValue({ data: null, error: null })

    renderAt({ pathname: '/auth/login', state: SKIPPED('/patients') })

    await waitFor(() => expect(getSession).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument()
    expect(landed).toBeNull()
    // Nothing is remembered about someone who is not signed in.
    expect(hasSignedInHere()).toBe(false)
  })

  it('forwards a person whose session the browser did not know about, to where they were going', async () => {
    getSession.mockResolvedValue(SIGNED_IN)

    renderAt({ pathname: '/auth/login', state: SKIPPED('/patients') })

    expect(await screen.findByText('arrived at /patients')).toBeInTheDocument()
    expect(landed?.type).toBe('REPLACE')
    // And the browser now knows, so the next visit goes through the guard as a signed-in one.
    expect(hasSignedInHere()).toBe(true)
  })

  it('forwards to the dashboard when no destination was kept', async () => {
    getSession.mockResolvedValue(SIGNED_IN)

    renderAt({ pathname: '/auth/login', state: SKIPPED() })

    expect(await screen.findByText('arrived at /dashboard')).toBeInTheDocument()
  })

  it('never forwards to an address that is not a path of this app', async () => {
    getSession.mockResolvedValue(SIGNED_IN)

    renderAt({ pathname: '/auth/login', state: SKIPPED('https://evil.example/steal') })

    expect(await screen.findByText('arrived at /dashboard')).toBeInTheDocument()
  })

  it('sends a person whose password an administrator set to choose their own first, whatever they were after', async () => {
    getSession.mockResolvedValue({
      data: { user: { id: 'u1', mustChangePassword: true } },
      error: null,
    })

    renderAt({ pathname: '/auth/login', state: SKIPPED('/patients') })

    expect(await screen.findByText('arrived at /auth/change-password')).toBeInTheDocument()
  })

  it('leaves the form alone when the server cannot say (an error answer)', async () => {
    getSession.mockResolvedValue({ data: null, error: { status: 500, message: 'down' } })

    renderAt({ pathname: '/auth/login', state: SKIPPED('/patients') })

    await waitFor(() => expect(getSession).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument()
    expect(landed).toBeNull()
  })

  it('leaves the form alone when the request itself fails', async () => {
    getSession.mockRejectedValue(new TypeError('Failed to fetch'))

    renderAt({ pathname: '/auth/login', state: SKIPPED('/patients') })

    await waitFor(() => expect(getSession).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument()
    expect(landed).toBeNull()
  })
})

describe('a direct visit to the sign-in page', () => {
  it('asks nothing and forwards no one: somebody may be here to sign in as another person', async () => {
    getSession.mockResolvedValue(SIGNED_IN)

    renderAt({ pathname: '/auth/login' })

    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument()
    // Give a stray request every chance to happen before saying it did not.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(getSession).not.toHaveBeenCalled()
    expect(landed).toBeNull()
  })

  it('does not treat state that is not the fast path’s as a skipped check', async () => {
    getSession.mockResolvedValue(SIGNED_IN)

    renderAt({ pathname: '/auth/login', state: { from: '/patients' } })

    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(getSession).not.toHaveBeenCalled()
    expect(landed).toBeNull()
  })
})
