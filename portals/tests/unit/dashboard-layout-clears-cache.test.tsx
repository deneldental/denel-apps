/**
 * Task 8.20-B3, fix round 1 (review M-4b) — signing out of the shell empties the query cache.
 *
 * `DashboardLayout.signOut` (the Sign out button of the "No portal access" and "Couldn't load your access"
 * screens) navigates to the sign-in page instead of reloading, so the cache (one client for the whole app,
 * `gcTime` 5 minutes) would carry what the last person read to the next person who signs in on the tab: an
 * archived record an administrator had open, shown before the server's 404 replaces it. The handler now
 * empties the cache after the sign-out call and before it navigates. (The name menu's sign-out reloads the
 * page, which empties it already; a successful sign-in empties it too, see login-page-clears-cache.test.tsx.)
 *
 * The real layout runs, in the neighbouring style of dashboard-layout-signed-out.test.tsx: the session, the
 * clinic's requests and the loading context are stubbed.
 */
import { useQueryClient } from '@tanstack/react-query'
import { screen } from '@testing-library/react'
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
import { api } from '@/lib/api-client'
import { authClient } from '@/lib/auth-client'
import { readPortalSource, withoutComments } from './_source-scan'
import { renderWithRouter } from './_test-utils'

const getSession = vi.mocked(authClient.getSession)
const signOut = vi.mocked(authClient.signOut)

/** What the last person read: an archived patient's record, in the cache under its real key. */
const CACHED_KEY = ['patients', 'p-archived'] as const
const CACHED = { id: 'p-archived', name: 'Kofi Boateng' }

/** What the cache held when the sign-in page appeared (it is where the person lands after signing out). */
let cacheWhenLoginAppeared: unknown = 'the sign-in page never appeared'
function LoginScreen() {
  cacheWhenLoginAppeared = useQueryClient().getQueryData(CACHED_KEY)
  return <div>login screen</div>
}

beforeEach(() => {
  cacheWhenLoginAppeared = 'the sign-in page never appeared'
  vi.mocked(api.get).mockImplementation((async () => ({ success: true, data: {} })) as never)
  getSession.mockResolvedValue({
    data: { user: { id: 'u1', name: 'Ama', mustChangePassword: false } },
    error: null,
  } as never)
  signOut.mockResolvedValue({ data: null, error: null } as never)
  // A signed-in account whose role has no portal scope: the shell shows the "No portal access" screen,
  // whose Sign out button is `DashboardLayout.signOut`.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          isAdmin: false,
          scopes: ['hr'],
          accessibleModules: [],
          permissions: {},
          menuItems: [],
        },
      }),
    }))
  )
})
afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('DashboardLayout — signing out', () => {
  it('empties the cache after the sign-out call, before the person is back at the sign-in page', async () => {
    const { queryClient } = renderWithRouter(
      <Routes>
        <Route
          path="/dashboard"
          element={
            <DashboardLayout>
              <div>dashboard content</div>
            </DashboardLayout>
          }
        />
        <Route path="/auth/login" element={<LoginScreen />} />
      </Routes>,
      { initialRoute: '/dashboard' }
    )
    const user = userEvent.setup()
    await screen.findByText('No portal access')
    // The tests' client collects a query nobody observes at once (`gcTime: 0`), so this one is kept alive:
    // otherwise "gone" would prove nothing. The check fails loudly if it is not there to begin with.
    queryClient.setQueryDefaults(CACHED_KEY, { gcTime: Number.POSITIVE_INFINITY })
    queryClient.setQueryData(CACHED_KEY, CACHED)
    expect(queryClient.getQueryData(CACHED_KEY)).toEqual(CACHED)
    const clear = vi.spyOn(queryClient, 'clear')

    await user.click(screen.getByRole('button', { name: 'Sign out' }))

    expect(await screen.findByText('login screen')).toBeInTheDocument()
    expect(signOut).toHaveBeenCalledTimes(1)
    expect(clear).toHaveBeenCalledTimes(1)
    // After the sign-out call (a failed call is swallowed, the person still leaves).
    expect(signOut.mock.invocationCallOrder[0]).toBeLessThan(
      clear.mock.invocationCallOrder[0] as number
    )
    // Emptied for real, and already empty when the sign-in page appeared.
    expect(queryClient.getQueryData(CACHED_KEY)).toBeUndefined()
    expect(cacheWhenLoginAppeared).toBeUndefined()
  })

  // Whether `clear` runs before `navigate` in the same handler cannot be seen on screen (React renders the
  // new page after the handler returns), so the order the brief asks for is pinned in the source, narrowly:
  // inside `signOut`, the sign-out call, then `queryClient.clear()`, then the navigation.
  it('the handler is written in that order: sign out, clear, navigate', () => {
    const source = withoutComments(readPortalSource('features/auth/guards/DashboardLayout.tsx'))
    const start = source.indexOf('const signOut = async () => {')
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, source.indexOf('\n  }\n', start))

    const signOutCall = body.indexOf('authClient.signOut(')
    const clearCall = body.indexOf('queryClient.clear()')
    const navigateCall = body.indexOf("navigate('/auth/login'")

    expect(signOutCall).toBeGreaterThan(-1)
    expect(clearCall).toBeGreaterThan(signOutCall)
    expect(navigateCall).toBeGreaterThan(clearCall)
  })
})
