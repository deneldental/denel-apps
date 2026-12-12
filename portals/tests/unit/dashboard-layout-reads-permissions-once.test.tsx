/**
 * The layout and the page under it read the session and the permissions once between them (the repeated
 * session check, found 2026-12-11).
 *
 * Measured against a real build with a slow session check: after the layout's own
 * `get-session` + `permissions`, the Overview made the same two calls again, one after the other, and drew
 * nothing (and asked for none of its figures) until they came back; and once it was drawn it read the session
 * a third time, only to find the person's name for its greeting. Here the real layout runs with a page that
 * uses the real `usePermissions` and `useSessionUser`, as the Overview does, and the calls are counted.
 * The page must also be drawn from its very first render, never behind a loading flag of its own.
 *
 * The layout and the hook are real; the session, the permissions, the API and the layout's neighbours are
 * stubbed.
 */
import { screen } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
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
import { rememberSignedIn } from '@/features/auth/signed-in-hint'
import { api } from '@/lib/api-client'
import { authClient } from '@/lib/auth-client'
import { notePermissionsRead, permissionsReadWithin } from '@/lib/permissions-context'
import { useSessionUser } from '@/lib/session-user-context'
import { usePermissions } from '@/shared/hooks/use-permissions'
import { renderWithRouter } from './_test-utils'

const getSession = vi.mocked(authClient.getSession)
const fetchMock = vi.fn()

/** What `isLoading` was on every render of the page: it must never have been true. */
let pageRenders: boolean[] = []

/** A page the way the Overview is written: it draws nothing while the permissions are loading. */
function Page() {
  const { isLoading, hasPermission, roleId } = usePermissions()
  const user = useSessionUser()
  pageRenders.push(isLoading)
  if (isLoading) return null
  return (
    <div>{`page drawn as ${roleId}, ${hasPermission('patients', 'create') ? 'can' : 'cannot'} register, greeting ${user?.name ?? 'nobody'}`}</div>
  )
}

const tree = (
  <Routes>
    <Route
      path="/dashboard"
      element={
        <DashboardLayout>
          <Page />
        </DashboardLayout>
      }
    />
    <Route path="/auth/login" element={<div>sign-in screen</div>} />
  </Routes>
)

const SESSION = {
  data: { user: { id: 'u1', name: 'Ama', roleId: 'receptionist', mustChangePassword: false } },
  error: null,
}
const RECEPTIONIST = {
  isAdmin: false,
  roleId: 'receptionist',
  roleName: 'Receptionist',
  scopes: ['portal'],
  accessibleModules: ['dashboard', 'patients'],
  permissions: { patients: ['read', 'create'] },
  menuItems: [],
}

beforeEach(() => {
  window.localStorage.clear()
  rememberSignedIn()
  notePermissionsRead(0)
  pageRenders = []
  vi.mocked(api.get).mockResolvedValue({ success: true, data: {} } as never)
  getSession.mockResolvedValue(SESSION as never)
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ success: true, data: RECEPTIONIST }),
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe('the layout and a page that uses usePermissions', () => {
  it('read the session once and the permissions once between them', async () => {
    renderWithRouter(tree, { initialRoute: '/dashboard' })

    expect(
      await screen.findByText('page drawn as receptionist, can register, greeting Ama')
    ).toBeInTheDocument()
    // A late background read would still be on its way: give it every chance to happen.
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(getSession).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/auth/permissions')
  })

  it('draw the page from its first render, with no loading flag of its own at any point', async () => {
    renderWithRouter(tree, { initialRoute: '/dashboard' })
    await screen.findByText('page drawn as receptionist, can register, greeting Ama')

    expect(pageRenders.length).toBeGreaterThan(0)
    expect(pageRenders.every((loading) => loading === false)).toBe(true)
  })

  it('leave the clock noted by the layout, so the next page opened soon after asks nothing either', async () => {
    renderWithRouter(tree, { initialRoute: '/dashboard' })
    await screen.findByText('page drawn as receptionist, can register, greeting Ama')

    expect(permissionsReadWithin(60_000)).toBe(true)
  })
})
