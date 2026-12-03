/**
 * Task 8.22-A (P2-201, fix round 1 review M-3) — a sign-out forgets which bell alerts were reviewed in this tab.
 *
 * The alerts that were reviewed are kept in the tab's sessionStorage so a page RELOAD does not ring them again.
 * A sign-out must not leave them for the next person on the tab, who would not hear the alerts of visits the
 * last person had already heard. The sign-out paths empty them where they already empty today's sales
 * draft, the other per-person data kept in this browser:
 *
 *  - `DashboardLayout`'s own Sign out ("No portal access", "Couldn't load your access"), which navigates;
 *  - the name menu's Sign out, which reloads the page (a reload keeps sessionStorage), after the sign-out
 *    went through. A sign-out that failed leaves them: the person is still signed in.
 *
 * The kiosk hand-overs (both "Lock Station" buttons and the kiosk page's unlock, review M-3 and re-review I-A)
 * are in `appointment-alerts-cleared-at-kiosk-hand-over.test.tsx`.
 *
 * The real layout and the real name menu run; the session, the clinic's requests and the monitor are stubbed.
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
vi.mock('@/lib/actions/kiosk', () => ({ lockKiosk: vi.fn() }))
vi.mock('@/lib/loading-context', () => ({
  useLoading: () => ({ isLoading: false, startLoading: vi.fn(), stopLoading: vi.fn() }),
}))
vi.mock('@/app/modules/registry', () => ({ getAllNavItems: () => [] }))
vi.mock('@/features/appointments/components/appointment-alert-monitor', () => ({
  AppointmentAlertMonitor: () => null,
}))
vi.mock('sonner', () => ({
  toast: { loading: vi.fn(), success: vi.fn(), error: vi.fn() },
}))

import {
  clearAlertedAppointments,
  hasAlerted,
  markReviewed,
} from '@/features/appointments/alerted-appointments'
import DashboardLayout from '@/features/auth/guards/DashboardLayout'
import { authClient } from '@/lib/auth-client'
import { UserMenu } from '@/shared/components/user-menu'
import { renderWithRouter } from './_test-utils'

// A visit half an hour from now: a key for a visit more than a day gone is dropped when one is written.
const RUNG = `visit-1@${new Date(Date.now() + 30 * 60_000).toISOString()}`

const getSession = vi.mocked(authClient.getSession)
const signOut = vi.mocked(authClient.signOut)

/** What the tab held when the sign-in page appeared (the place a person lands after signing out). */
let heldWhenLoginAppeared: number | 'the sign-in page never appeared' =
  'the sign-in page never appeared'
function LoginScreen() {
  heldWhenLoginAppeared = sessionStorage.length
  return <div>login screen</div>
}

beforeEach(() => {
  sessionStorage.clear()
  clearAlertedAppointments()
  markReviewed(RUNG)
  heldWhenLoginAppeared = 'the sign-in page never appeared'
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
  sessionStorage.clear()
  clearAlertedAppointments()
})

describe('DashboardLayout — Sign out', () => {
  it('forgets the rung alerts before the person is back at the sign-in page', async () => {
    renderWithRouter(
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
    await screen.findByText('No portal access')
    expect(hasAlerted(RUNG)).toBe(true)
    expect(sessionStorage.length).toBe(1)
    const user = userEvent.setup()

    await user.click(screen.getByRole('button', { name: 'Sign out' }))

    expect(await screen.findByText('login screen')).toBeInTheDocument()
    expect(signOut).toHaveBeenCalledTimes(1)
    expect(heldWhenLoginAppeared).toBe(0)
    expect(hasAlerted(RUNG)).toBe(false)
  })
})

describe('the name menu — Sign out', () => {
  const ama = { id: 'u1', name: 'Ama Owusu', email: 'ama@clinic.test', roleId: 'receptionist' }

  beforeEach(() => {
    // Signing out reloads the page; jsdom cannot navigate.
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { href: '/dashboard' },
    })
  })

  async function pressSignOut() {
    renderWithRouter(<UserMenu user={ama} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /toggle user menu/i }))
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }))
  }

  it('forgets them once the sign-out went through, before the page reloads', async () => {
    let heldWhenReloaded: number | 'never reloaded' = 'never reloaded'
    signOut.mockImplementation((async (options: { fetchOptions?: { onSuccess?: () => void } }) => {
      options.fetchOptions?.onSuccess?.()
    }) as never)
    // The reload is the assignment to `location.href`: what the tab holds then is what survives it.
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        get href() {
          return '/dashboard'
        },
        set href(_to: string) {
          heldWhenReloaded = sessionStorage.length
        },
      },
    })

    await pressSignOut()

    await waitFor(() => expect(heldWhenReloaded).toBe(0))
    expect(hasAlerted(RUNG)).toBe(false)
  })

  it('leaves them alone when the sign-out failed: the person is still signed in', async () => {
    signOut.mockImplementation((async (options: {
      fetchOptions?: { onError?: (e: unknown) => void }
    }) => {
      options.fetchOptions?.onError?.(new Error('network'))
    }) as never)
    // The menu reports a failed sign-out to the console: the deliberate failure is asserted, not printed.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      await pressSignOut()

      await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
      expect(consoleError).toHaveBeenCalledTimes(1)
      expect(consoleError).toHaveBeenCalledWith(
        'Sign-out error:',
        expect.objectContaining({ message: 'network' })
      )
      expect(hasAlerted(RUNG)).toBe(true)
      expect(sessionStorage.length).toBe(1)
    } finally {
      consoleError.mockRestore()
    }
  })
})
