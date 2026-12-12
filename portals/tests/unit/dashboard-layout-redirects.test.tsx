/**
 * How the route guard leaves for the sign-in page (found 2026-12-11).
 *
 * 1. It REPLACES the protected address in the history. It used to push, so after a visitor was sent to
 *    sign-in the Back button returned to the protected address, the guard sent them round again, and they
 *    could not get back past the portal (every Back landed on the page it had just left). The change-password
 *    redirect and the sign-out already replaced; these two did not.
 * 2. It forgets the browser's "someone signed in here" hint (`signed-in-hint.ts`) when the server says
 *    there is no session, and when the person signs out, so the next visit goes straight to sign-in
 *    instead of waiting to be told the same thing again.
 * 3. Its redirect is not the fast path's: the guard asked the server and got its answer, so the sign-in
 *    page must not ask it again (`login-page-resumes-session.test.tsx` is only for the skipped check).
 *
 * The guard is real; the session, the permissions, the API and the shell's neighbours are stubbed.
 */
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation, useNavigationType } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('@/lib/auth-client', () => ({
  authClient: { getSession: vi.fn(), signOut: vi.fn() },
}))
// ONE object, returned every time, as production's loading context does.
const loadingContext = vi.hoisted(() => ({
  isLoading: false,
  startLoading: () => {},
  stopLoading: () => {},
}))
vi.mock('@/lib/loading-context', () => ({ useLoading: () => loadingContext }))
vi.mock('@/app/modules/registry', () => ({ getAllNavItems: () => [] }))
vi.mock('@/features/appointments/components/appointment-alert-monitor', () => ({
  AppointmentAlertMonitor: () => null,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import DashboardLayout from '@/features/auth/guards/DashboardLayout'
import { hasSignedInHere, rememberSignedIn } from '@/features/auth/signed-in-hint'
import { api } from '@/lib/api-client'
import { authClient } from '@/lib/auth-client'
import { renderWithRouter } from './_test-utils'

const getSession = vi.mocked(authClient.getSession)
const signOut = vi.mocked(authClient.signOut)

/** How the sign-in screen was reached, and what the router carried with the visitor. */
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
        <DashboardLayout>
          <div>dashboard content</div>
        </DashboardLayout>
      }
    />
    <Route path="/auth/login" element={<SignInScreen />} />
  </Routes>
)

const SESSION = {
  data: { user: { id: 'u1', name: 'Ama', roleId: 'admin', mustChangePassword: false } },
  error: null,
}

const permissionsAre = (payload: Record<string, unknown>) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: payload }),
    }))
  )
const PORTAL_ADMIN = {
  isAdmin: true,
  roleId: 'admin',
  scopes: ['portal'],
  accessibleModules: [],
  permissions: {},
  menuItems: [],
}
const NO_PORTAL_SCOPE = { ...PORTAL_ADMIN, isAdmin: false, scopes: ['hr'] }

beforeEach(() => {
  window.localStorage.clear()
  arrival = null
  // A browser the guard is asked about is one where someone signed in: otherwise the fast path, which
  // sits in front of the guard in the router and not here, would have sent the visitor away already.
  rememberSignedIn()
  vi.mocked(api.get).mockResolvedValue({ success: true, data: {} } as never)
  signOut.mockResolvedValue(undefined as never)
})

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe('DashboardLayout — sending a visitor to sign-in', () => {
  it('replaces the protected address when the server says there is no session', async () => {
    getSession.mockResolvedValue({ data: null, error: null } as never)

    renderWithRouter(tree, { initialRoute: '/dashboard' })

    expect(await screen.findByText('sign-in screen')).toBeInTheDocument()
    expect(arrival?.type).toBe('REPLACE')
  })

  it('replaces it when the session read answers with an error', async () => {
    getSession.mockResolvedValue({
      data: null,
      error: { status: 401, message: 'Unauthorized' },
    } as never)

    renderWithRouter(tree, { initialRoute: '/dashboard' })

    expect(await screen.findByText('sign-in screen')).toBeInTheDocument()
    expect(arrival?.type).toBe('REPLACE')
  })

  it('replaces it when the session turns out to be gone between the two reads (permissions answers 401)', async () => {
    getSession.mockResolvedValue(SESSION as never)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) }))
    )

    renderWithRouter(tree, { initialRoute: '/dashboard' })

    expect(await screen.findByText('sign-in screen')).toBeInTheDocument()
    expect(arrival?.type).toBe('REPLACE')
  })

  it('does not hand the sign-in page the fast path’s state: the server has already been asked', async () => {
    getSession.mockResolvedValue({ data: null, error: null } as never)

    renderWithRouter(tree, { initialRoute: '/dashboard' })

    expect(await screen.findByText('sign-in screen')).toBeInTheDocument()
    expect(arrival?.state).toBeNull()
  })
})

describe('DashboardLayout — the signed-in-here hint', () => {
  it('is forgotten when the server says there is no session', async () => {
    getSession.mockResolvedValue({ data: null, error: null } as never)
    expect(hasSignedInHere()).toBe(true)

    renderWithRouter(tree, { initialRoute: '/dashboard' })
    await screen.findByText('sign-in screen')

    expect(hasSignedInHere()).toBe(false)
  })

  it('is forgotten when the session read answers 401: that is "not signed in" said plainly', async () => {
    getSession.mockResolvedValue({
      data: null,
      error: { status: 401, message: 'Unauthorized' },
    } as never)

    renderWithRouter(tree, { initialRoute: '/dashboard' })
    await screen.findByText('sign-in screen')

    expect(hasSignedInHere()).toBe(false)
  })

  it.each([
    ['a server error', { status: 503, message: 'The server is restarting' }],
    ['too many requests', { status: 429, message: 'Slow down' }],
  ])('is kept when the session read answers with %s: that says nothing about who is signed in', async (_label, error) => {
    getSession.mockResolvedValue({ data: null, error } as never)

    renderWithRouter(tree, { initialRoute: '/dashboard' })
    // Sent to sign-in as it always was, but nothing says the session is gone: the next visit still asks.
    await screen.findByText('sign-in screen')

    expect(hasSignedInHere()).toBe(true)
  })

  it('is forgotten when the permissions read says the session is gone', async () => {
    getSession.mockResolvedValue(SESSION as never)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) }))
    )

    renderWithRouter(tree, { initialRoute: '/dashboard' })
    await screen.findByText('sign-in screen')

    expect(hasSignedInHere()).toBe(false)
  })

  it('is kept while the person is signed in', async () => {
    getSession.mockResolvedValue(SESSION as never)
    permissionsAre(PORTAL_ADMIN)

    renderWithRouter(tree, { initialRoute: '/dashboard' })
    await screen.findByText('dashboard content')

    expect(hasSignedInHere()).toBe(true)
  })

  it('is kept when the permissions merely could not be loaded: the person is still signed in', async () => {
    getSession.mockResolvedValue(SESSION as never)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }))
    )

    renderWithRouter(tree, { initialRoute: '/dashboard' })
    await screen.findByText("Couldn't load your access")

    expect(hasSignedInHere()).toBe(true)
  })

  it('is forgotten when the person signs out from the guard’s own screen', async () => {
    getSession.mockResolvedValue(SESSION as never)
    permissionsAre(NO_PORTAL_SCOPE)
    const user = userEvent.setup()

    renderWithRouter(tree, { initialRoute: '/dashboard' })
    await user.click(await screen.findByRole('button', { name: 'Sign out' }))

    expect(await screen.findByText('sign-in screen')).toBeInTheDocument()
    expect(signOut).toHaveBeenCalled()
    expect(hasSignedInHere()).toBe(false)
    expect(arrival?.type).toBe('REPLACE')
  })
})
