/**
 * A signed-out visit asks only what a signed-out visitor may read (walk problem P1-01).
 *
 * Entering through a protected address (`/`, `/dashboard`) used to draw the shell while the session
 * was still being checked (it no longer does: `dashboard-layout-checking.test.tsx`). The real
 * Sidebar then asked `/api/settings/kv/module_visibility` before `getSession()` had answered, and
 * the branding provider asked `/api/integrations/branding` on every route: two red 401s in the
 * console of the sign-in page. Neither request may be made until the session is known to belong
 * to someone; a signed-in visit still gets both (the sidebar's short name comes from the full
 * branding, and its hidden modules from the module visibility).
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
vi.mock('@/lib/loading-context', () => ({
  useLoading: () => ({ isLoading: false, startLoading: vi.fn(), stopLoading: vi.fn() }),
}))
vi.mock('@/app/modules/registry', () => ({ getAllNavItems: () => [] }))
vi.mock('@/features/appointments/components/appointment-alert-monitor', () => ({
  AppointmentAlertMonitor: () => null,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import DashboardLayout from '@/features/auth/guards/DashboardLayout'
import { DashboardShell } from '@/features/dashboard/components/dashboard-shell'
import { api } from '@/lib/api-client'
import { authClient } from '@/lib/auth-client'
import { BrandingProvider, useBranding } from '@/lib/branding-context'
import { renderWithRouter } from './_test-utils'

const mockApiGet = vi.mocked(api.get)
const getSession = vi.mocked(authClient.getSession)

const PUBLIC_PATH = '/api/integrations/branding/public'
const FULL_PATH = '/api/integrations/branding'
const VISIBILITY_PATH = '/api/settings/kv/module_visibility'

const asked = () => [...new Set(mockApiGet.mock.calls.map((call) => call[0]))]
const settle = () => new Promise((resolve) => setTimeout(resolve, 100))

function ShortName() {
  return <p data-testid="short-name">{useBranding().shortName}</p>
}

/** The app as the router builds it: the branding provider on every route, the guard on the protected ones. */
const tree = (
  <BrandingProvider>
    <Routes>
      <Route
        path="/dashboard"
        element={
          <DashboardLayout>
            <div>dashboard content</div>
            <ShortName />
          </DashboardLayout>
        }
      />
      <Route path="/auth/login" element={<div>login screen</div>} />
    </Routes>
  </BrandingProvider>
)

beforeEach(() => {
  mockApiGet.mockImplementation((async (path: string) => {
    if (path === PUBLIC_PATH) return { success: true, data: { name: 'Public Clinic' } }
    if (path === FULL_PATH)
      return { success: true, data: { name: 'Full Clinic', shortName: 'Smile' } }
    if (path === VISIBILITY_PATH) return { success: true, data: { labs: false } }
    return { success: false, error: `unexpected request ${path}` }
  }) as never)
})

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('DashboardLayout — a signed-out visit', () => {
  it('a signed-out visit never asks the full branding or module_visibility', async () => {
    getSession.mockResolvedValue({ data: null, error: null } as never)

    renderWithRouter(tree, { initialRoute: '/dashboard' })

    expect(await screen.findByText('login screen')).toBeInTheDocument()
    await settle()
    expect(asked()).not.toContain(FULL_PATH)
    expect(asked()).not.toContain(VISIBILITY_PATH)
    // The sign-in page still gets the clinic's own logo and colours, from the public subset.
    expect(asked()).toContain(PUBLIC_PATH)
  })
})

describe('DashboardLayout — a signed-in visit', () => {
  const permissions = {
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      data: {
        isAdmin: true,
        scopes: ['portal'],
        accessibleModules: [],
        permissions: {},
        menuItems: [],
      },
    }),
  }
  const session = {
    data: { user: { id: 'u1', name: 'Dr', mustChangePassword: false } },
    error: null,
  }

  it('still gets the full branding and the module visibility', async () => {
    getSession.mockResolvedValue(session as never)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => permissions)
    )

    renderWithRouter(tree, { initialRoute: '/dashboard' })

    expect(await screen.findByText('dashboard content')).toBeInTheDocument()
    // The sidebar reads `shortName`, which only the full config carries.
    await waitFor(() => expect(screen.getByTestId('short-name')).toHaveTextContent('Smile'))
    expect(asked()).toContain(FULL_PATH)
    expect(asked()).toContain(VISIBILITY_PATH)
  })

  it('asks for the module visibility as soon as the session is known, not after the permissions', async () => {
    // So the sidebar never has a moment of showing a module the admin has hidden: the answer is
    // on its way while the permissions are still loading.
    getSession.mockResolvedValue(session as never)
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {}))
    )

    renderWithRouter(tree, { initialRoute: '/dashboard' })

    await waitFor(() => expect(asked()).toContain(VISIBILITY_PATH))
    expect(screen.queryByText('dashboard content')).not.toBeInTheDocument()
  })
})

describe('DashboardShell — the mobile drawer', () => {
  // The drawer's nav is mounted only once it is opened, so it needs its own look: a signed-out
  // visitor who opens it while the session is still being checked must not trigger the request.
  const openDrawer = async () => {
    const [trigger] = screen.getAllByRole('button', { name: 'Open menu' })
    await userEvent.setup().click(trigger as HTMLElement)
    await screen.findByText('Denel Dental Clinic')
  }

  it('a drawer opened before anyone is signed in never asks module_visibility', async () => {
    renderWithRouter(
      <DashboardShell user={null}>
        <div />
      </DashboardShell>
    )

    await openDrawer()
    await settle()

    expect(asked()).not.toContain(VISIBILITY_PATH)
  })

  it('a drawer opened by a signed-in user asks for it', async () => {
    const user = { id: 'u1', email: 'dr@clinic.test', name: 'Dr', roleId: 'doctor' }
    renderWithRouter(
      <DashboardShell user={user}>
        <div />
      </DashboardShell>
    )

    await openDrawer()

    await waitFor(() => expect(asked()).toContain(VISIBILITY_PATH))
  })
})
