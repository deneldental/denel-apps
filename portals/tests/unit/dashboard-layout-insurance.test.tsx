/**
 * Task 8.11 (flow 2.19) — the route guard while Insurance is switched off.
 *
 * Insurance is switched off at the clinic until it is used (Settings → Module Visibility, the
 * `insurance` flag of `settings/kv/module_visibility`). The menu entry, the Accept Payment card and the
 * payment method all follow the switch. The page is closed too, but only to people who are not
 * administrators: a typed or bookmarked `/insurance` gets the guard's usual "You don't have access"
 * toast and goes to the dashboard. An administrator keeps every claim and can still open the page and
 * switch the setting back on.
 *
 * The guard must WAIT for the setting before it refuses. It evaluates the route as soon as the
 * permissions are in, and the setting is a second request: read as "off" while it is still loading, a
 * receptionist who reloads on `/insurance` after the clinic switched Insurance ON would be bounced. So
 * nothing is decided while it loads: the page is simply not drawn yet, and it appears if the setting
 * turns out to be on. (A setting that cannot be read at all leaves the page to the person's permission:
 * a failed request does not lock reception out of a screen she is allowed to use. The card and the
 * method, which only ever fail closed, stay off.)
 *
 * The guard is real; the shell, the session, the permissions and the setting are stubbed.
 */
import { act, screen, waitFor } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('@/lib/auth-client', () => ({
  authClient: { getSession: vi.fn(), signOut: vi.fn() },
}))
// ONE object, returned every time: production's loading context hands out the same functions on every
// render. A mock that built new `startLoading` / `stopLoading` functions each render made `loadSession`'s
// `useCallback` change after every commit, so the guard re-ran its load again and again (hundreds of
// "not wrapped in act" warnings from the first test).
const loadingContext = vi.hoisted(() => ({
  isLoading: false,
  startLoading: () => {},
  stopLoading: () => {},
}))
vi.mock('@/lib/loading-context', () => ({ useLoading: () => loadingContext }))
vi.mock('@/lib/branding-context', () => ({
  SignedInBrandingProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock('@/features/dashboard/components/dashboard-shell', () => ({
  DashboardShell: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="shell">{children}</div>
  ),
}))
vi.mock('@/features/appointments/components/appointment-alert-monitor', () => ({
  AppointmentAlertMonitor: () => null,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { useEffect } from 'react'
import DashboardLayout from '@/features/auth/guards/DashboardLayout'
import { api } from '@/lib/api-client'
import { authClient } from '@/lib/auth-client'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')
const mockApiGet = vi.mocked(api.get)
const getSession = vi.mocked(authClient.getSession)

const VISIBILITY_PATH = '/api/settings/kv/module_visibility'
const DENIED = "You don't have access to that page."

/** Records that the Insurance page was MOUNTED (a page the guard refuses must never be, even for a moment). */
const mounted = vi.fn()
function InsurancePage() {
  useEffect(() => {
    mounted()
  }, [])
  return <div>insurance page</div>
}

const tree = (
  <Routes>
    <Route
      path="/insurance"
      element={
        <DashboardLayout>
          <InsurancePage />
        </DashboardLayout>
      }
    />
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
)

/** A receptionist: the Insurance module is among her claims. */
const RECEPTIONIST = {
  isAdmin: false,
  roleId: 'receptionist',
  scopes: ['portal'],
  accessibleModules: ['dashboard', 'patients', 'appointments', 'payments', 'insurance'],
  permissions: {},
}
const ADMIN = {
  isAdmin: true,
  roleId: 'admin',
  scopes: ['portal'],
  accessibleModules: [],
  permissions: {},
}

/** The permissions the shell asks the API for, answered as `payload`. */
function permissionsAre(payload: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: payload }),
    }))
  )
}

/** The Module Visibility setting, answered as `answer` (or not at all until the test releases it). */
function visibilityIs(answer: unknown) {
  mockApiGet.mockImplementation((async (path: string) =>
    path === VISIBILITY_PATH
      ? answer
      : { success: false, error: `unexpected request ${path}` }) as never)
}

/** Let whatever is still on its way arrive, inside `act` so the updates it causes are not reported as stray. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100))
  })

beforeEach(() => {
  getSession.mockResolvedValue({
    data: { user: { id: 'u1', name: 'Ama', mustChangePassword: false } },
    error: null,
  } as never)
})

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('DashboardLayout — Insurance switched off', () => {
  it('a non-admin who types /insurance while the switch is off is refused; an admin is not', async () => {
    visibilityIs({ success: true, data: { insurance: false } })

    // The receptionist is told, once, and lands on the dashboard; the page was never drawn.
    permissionsAre(RECEPTIONIST)
    const first = renderWithRouter(tree, { initialRoute: '/insurance' })
    expect(await screen.findByText('dashboard content')).toBeInTheDocument()
    expect(toast.error).toHaveBeenCalledWith(DENIED, { id: 'portal-route-denied' })
    expect(screen.queryByText('insurance page')).not.toBeInTheDocument()
    expect(mounted).not.toHaveBeenCalled()
    first.unmount()

    // The administrator keeps every claim: the page opens, nothing is said, and she can switch it back on.
    vi.clearAllMocks()
    visibilityIs({ success: true, data: { insurance: false } })
    permissionsAre(ADMIN)
    renderWithRouter(tree, { initialRoute: '/insurance' })
    expect(await screen.findByText('insurance page')).toBeInTheDocument()
    await settle()
    expect(toast.error).not.toHaveBeenCalled()
    expect(screen.queryByText('dashboard content')).not.toBeInTheDocument()
  })

  it('a non-admin who opens /insurance while the setting is still loading is not bounced when it turns out to be on', async () => {
    // The permissions come back at once; the setting stays on its way until the test lets it through.
    let release: (answer: unknown) => void = () => {}
    visibilityIs(new Promise((resolve) => (release = resolve)))
    permissionsAre(RECEPTIONIST)

    renderWithRouter(tree, { initialRoute: '/insurance' })
    await waitFor(() => expect(mockApiGet).toHaveBeenCalledWith(VISIBILITY_PATH))
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled())
    await settle()

    // Nothing is decided: no refusal, and the page waits (it is not drawn for a moment and then taken away).
    expect(toast.error).not.toHaveBeenCalled()
    expect(screen.queryByText('dashboard content')).not.toBeInTheDocument()
    expect(mounted).not.toHaveBeenCalled()

    // The clinic had switched Insurance on: the page appears, and she was never told she may not see it.
    release({ success: true, data: { insurance: true, labs: false } })
    expect(await screen.findByText('insurance page')).toBeInTheDocument()
    expect(toast.error).not.toHaveBeenCalled()
    expect(screen.queryByText('dashboard content')).not.toBeInTheDocument()
  })

  it('a non-admin is refused once the setting has loaded and says off, however long it took', async () => {
    let release: (answer: unknown) => void = () => {}
    visibilityIs(new Promise((resolve) => (release = resolve)))
    permissionsAre(RECEPTIONIST)

    renderWithRouter(tree, { initialRoute: '/insurance' })
    await waitFor(() => expect(mockApiGet).toHaveBeenCalledWith(VISIBILITY_PATH))
    await settle()
    expect(toast.error).not.toHaveBeenCalled()

    release({ success: true, data: { insurance: false } })

    expect(await screen.findByText('dashboard content')).toBeInTheDocument()
    expect(toast.error).toHaveBeenCalledWith(DENIED, { id: 'portal-route-denied' })
    expect(mounted).not.toHaveBeenCalled()
  })

  it('a non-admin is not locked out of /insurance when the setting cannot be read: the permission decides', async () => {
    visibilityIs({ success: false, error: 'Network error' })
    permissionsAre(RECEPTIONIST)

    renderWithRouter(tree, { initialRoute: '/insurance' })

    expect(await screen.findByText('insurance page')).toBeInTheDocument()
    await settle()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('only the Insurance page waits for the setting: every other page is drawn as soon as the permissions are in', async () => {
    visibilityIs(new Promise(() => {}))
    permissionsAre(RECEPTIONIST)

    renderWithRouter(tree, { initialRoute: '/dashboard' })

    expect(await screen.findByText('dashboard content')).toBeInTheDocument()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a role that never had the Insurance module is refused as before, with the switch on', async () => {
    visibilityIs({ success: true, data: { insurance: true } })
    permissionsAre({
      ...RECEPTIONIST,
      roleId: 'doctor',
      accessibleModules: ['dashboard', 'patients'],
    })

    renderWithRouter(tree, { initialRoute: '/insurance' })

    expect(await screen.findByText('dashboard content')).toBeInTheDocument()
    expect(toast.error).toHaveBeenCalledWith(DENIED, { id: 'portal-route-denied' })
    expect(mounted).not.toHaveBeenCalled()
  })
})
