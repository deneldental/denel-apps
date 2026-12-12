/**
 * The guard draws no dashboard until it knows who is there (first-visit flash, reported 2026-12-11).
 *
 * A brand-new visitor who opened the portal saw the dashboard (the sidebar with the clinic's mark, the
 * header with its search box and the user chip, the loading bar) for as long as the session check took,
 * about two seconds as reported, and only then the sign-in screen. `DashboardLayout` started in
 * its `checking` state by drawing the whole `DashboardShell` and redirected only once
 * `authClient.getSession()` came back empty. Nothing private was in that frame (the main area was empty
 * and the only requests made were the public branding and the session itself), but the signed-in
 * chrome was on screen before anyone was signed in, so a signed-out visitor was shown the app and then
 * taken out of it.
 *
 * While the check is under way the guard now draws a neutral status screen and nothing else. The shell
 * appears only for a visit that is signed in and whose permissions have arrived, and a signed-out visit
 * goes from that status screen straight to the sign-in screen.
 *
 * The guard and the shell are real; the session, the permissions, the API and the registry are stubbed.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}))
vi.mock('@/lib/auth-client', () => ({
  authClient: { getSession: vi.fn(), signOut: vi.fn() },
}))
// ONE object, returned every time, as production's loading context does: a mock that built new
// functions on each render would make the guard's `loadSession` callback change after every commit.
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
import { api } from '@/lib/api-client'
import { authClient } from '@/lib/auth-client'
import { BrandingProvider } from '@/lib/branding-context'
import { renderWithRouter } from './_test-utils'

const mockApiGet = vi.mocked(api.get)
const getSession = vi.mocked(authClient.getSession)

const CHECKING = /checking your session/i

const tree = (
  <BrandingProvider>
    <Routes>
      <Route
        path="/dashboard"
        element={
          <DashboardLayout>
            <div>dashboard content</div>
          </DashboardLayout>
        }
      />
      <Route path="/auth/login" element={<div>login screen</div>} />
    </Routes>
  </BrandingProvider>
)

/** A promise the test settles itself, so it can look at the screen while the session check is out. */
function deferred<T>() {
  let release: (value: T) => void = () => {}
  const promise = new Promise<T>((resolve) => {
    release = resolve
  })
  return { promise, resolve: (value: T) => release(value) }
}

/** What the signed-in chrome is made of: the header with its search box, the menu buttons, the sidebar. */
function dashboardChrome() {
  return {
    header: document.querySelector('header'),
    search: screen.queryByPlaceholderText('Search...'),
    menuButtons: screen.queryAllByRole('button', { name: 'Open menu' }),
    navigation: screen.queryAllByRole('navigation'),
  }
}

function expectNoDashboardChrome() {
  const chrome = dashboardChrome()
  expect(chrome.header).toBeNull()
  expect(chrome.search).toBeNull()
  expect(chrome.menuButtons).toHaveLength(0)
  expect(chrome.navigation).toHaveLength(0)
}

const SESSION = {
  data: { user: { id: 'u1', name: 'Dr Mensah', roleId: 'admin', mustChangePassword: false } },
  error: null,
}

const PERMISSIONS_OK = {
  ok: true,
  status: 200,
  json: async () => ({
    success: true,
    data: {
      isAdmin: true,
      roleId: 'admin',
      scopes: ['portal'],
      accessibleModules: [],
      permissions: {},
      menuItems: [],
    },
  }),
}

beforeEach(() => {
  mockApiGet.mockImplementation((async (path: string) => {
    if (path === '/api/integrations/branding/public')
      return { success: true, data: { name: 'Public Clinic' } }
    if (path === '/api/integrations/branding')
      return { success: true, data: { name: 'Full Clinic', shortName: 'Smile' } }
    if (path === '/api/settings/kv/module_visibility') return { success: true, data: {} }
    return { success: false, error: `unexpected request ${path}` }
  }) as never)
})

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('DashboardLayout — while the session is being checked', () => {
  it('draws a neutral status screen and none of the dashboard', async () => {
    const session = deferred<unknown>()
    getSession.mockReturnValue(session.promise as never)

    renderWithRouter(tree, { initialRoute: '/dashboard' })

    // The check is out and has not answered: this is the whole of what the visitor sees.
    expect(screen.getByRole('status')).toHaveTextContent(CHECKING)
    expectNoDashboardChrome()
    expect(screen.queryByText('dashboard content')).not.toBeInTheDocument()
    await waitFor(() => expect(getSession).toHaveBeenCalled())
    // Asking is not drawing: still nothing of the dashboard once the request has been made.
    expectNoDashboardChrome()
  })

  it('a signed-out visit goes from the status screen to sign-in without ever drawing the dashboard', async () => {
    const session = deferred<unknown>()
    getSession.mockReturnValue(session.promise as never)
    // Every moment at which the signed-in chrome is in the page, from now until the sign-in screen is.
    let sawChrome = false
    const watcher = new MutationObserver(() => {
      if (document.querySelector('header') || screen.queryByPlaceholderText('Search...')) {
        sawChrome = true
      }
    })
    watcher.observe(document.body, { childList: true, subtree: true })

    try {
      renderWithRouter(tree, { initialRoute: '/dashboard' })
      expect(screen.getByRole('status')).toHaveTextContent(CHECKING)

      session.resolve({ data: null, error: null })

      expect(await screen.findByText('login screen')).toBeInTheDocument()
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      expect(sawChrome).toBe(false)
      expectNoDashboardChrome()
    } finally {
      watcher.disconnect()
    }
  })

  it('a session check that fails outright also goes to sign-in without drawing the dashboard', async () => {
    const session = deferred<unknown>()
    getSession.mockReturnValue(session.promise as never)

    renderWithRouter(tree, { initialRoute: '/dashboard' })
    expectNoDashboardChrome()

    session.resolve({ data: null, error: { status: 401, message: 'Unauthorized' } })

    expect(await screen.findByText('login screen')).toBeInTheDocument()
    expectNoDashboardChrome()
  })
})

describe('DashboardLayout — a signed-in visit', () => {
  it('still gets the whole dashboard once the session and the permissions are known', async () => {
    const session = deferred<unknown>()
    getSession.mockReturnValue(session.promise as never)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => PERMISSIONS_OK)
    )

    renderWithRouter(tree, { initialRoute: '/dashboard' })
    expectNoDashboardChrome()

    session.resolve(SESSION)

    expect(await screen.findByText('dashboard content')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Search...')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Open menu' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('keeps the status screen up while the permissions are still on their way', async () => {
    getSession.mockResolvedValue(SESSION as never)
    // The session is known, the permissions have not come back: the person is still not let in.
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {}))
    )

    renderWithRouter(tree, { initialRoute: '/dashboard' })

    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    expect(screen.getByRole('status')).toHaveTextContent(CHECKING)
    expectNoDashboardChrome()
    expect(screen.queryByText('dashboard content')).not.toBeInTheDocument()
  })

  it('shows the status screen again, not the dashboard, while "Try again" re-checks', async () => {
    getSession.mockResolvedValue(SESSION as never)
    const user = userEvent.setup()
    // First attempt: the permissions cannot be loaded.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) })
    vi.stubGlobal('fetch', fetchMock)

    renderWithRouter(tree, { initialRoute: '/dashboard' })
    await screen.findByText("Couldn't load your access")

    // Second attempt: the session check is held open, so the screen can be looked at while it runs.
    const again = deferred<unknown>()
    getSession.mockReturnValue(again.promise as never)
    fetchMock.mockResolvedValue(PERMISSIONS_OK)

    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(screen.getByRole('status')).toHaveTextContent(CHECKING)
    expectNoDashboardChrome()

    again.resolve(SESSION)
    expect(await screen.findByText('dashboard content')).toBeInTheDocument()
  })
})
