/**
 * Task 8.21-D2 (P2-179) — the shell names whose draft today's sales draft is, and a sign-out empties it.
 *
 *  - `DashboardLayout` reads the session once and tells the draft who is signed in (`todaySalesCart.setOwner`),
 *    so the draft in storage is shown to that person only: one written for someone else is ignored.
 *  - The layout's own Sign out ("No portal access", "Couldn't load your access") empties the draft before the
 *    person is back at the sign-in page, as it empties the query cache.
 *  - The name menu's Sign out reloads the page, which empties the module's memory but NOT the stored key, so
 *    the key is removed there too, after the sign-out went through and before the reload. A sign-out that
 *    failed leaves the draft (the person is still signed in).
 *
 * The real layout and the real name menu run, in the neighbouring style of
 * dashboard-layout-clears-cache.test.tsx and user-menu-sign-out.test.tsx: the session, the clinic's requests
 * and the loading context are stubbed.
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

import DashboardLayout from '@/features/auth/guards/DashboardLayout'
import { clearTodaySalesCart, todaySalesCart } from '@/features/products/hooks/use-today-sales-cart'
import { api } from '@/lib/api-client'
import { authClient } from '@/lib/auth-client'
import { UserMenu } from '@/shared/components/user-menu'
import { localDateISO } from '@/shared/lib/dates'
import { readPortalSource, withoutComments } from './_source-scan'
import { renderWithRouter } from './_test-utils'

const KEY = 'denel.todaySalesCart.v1'
const floss = { productId: 'p-floss', name: 'Floss', unitPrice: 1000, quantity: 2 }

const getSession = vi.mocked(authClient.getSession)
const signOut = vi.mocked(authClient.signOut)

/** What the stored key held when the sign-in page appeared (the place a person lands after signing out). */
let storedWhenLoginAppeared: string | null | 'the sign-in page never appeared' =
  'the sign-in page never appeared'
function LoginScreen() {
  storedWhenLoginAppeared = localStorage.getItem(KEY)
  return <div>login screen</div>
}

beforeEach(() => {
  localStorage.clear()
  clearTodaySalesCart()
  storedWhenLoginAppeared = 'the sign-in page never appeared'
  vi.mocked(api.get).mockImplementation((async () => ({ success: true, data: {} })) as never)
  getSession.mockResolvedValue({
    data: { user: { id: 'u1', name: 'Ama', mustChangePassword: false } },
    error: null,
  } as never)
  signOut.mockResolvedValue({ data: null, error: null } as never)
  // A signed-in account whose role has no portal scope: the shell shows the "No portal access" screen,
  // whose Sign out button is `DashboardLayout.signOut`. The session was read (and the owner named) before
  // the permissions came back.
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
  localStorage.clear()
  clearTodaySalesCart()
})

function renderLayout() {
  return renderWithRouter(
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
}

describe('DashboardLayout names whose draft it is', () => {
  it('shows the signed-in person the draft they wrote', async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ date: localDateISO(), userId: 'u1', items: [floss] })
    )

    renderLayout()
    await screen.findByText('No portal access')

    expect(todaySalesCart.getSnapshot().items).toEqual([floss])
  })

  it('ignores a draft another person left on this browser', async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ date: localDateISO(), userId: 'someone-else', items: [floss] })
    )

    renderLayout()
    await screen.findByText('No portal access')

    expect(todaySalesCart.getSnapshot().items).toEqual([])
  })

  it('takes the id from the session the layout read, in the one place it reads it', () => {
    const source = withoutComments(readPortalSource('features/auth/guards/DashboardLayout.tsx'))
    const at = source.indexOf('setUserWithRole(sessionData.user)')
    expect(at).toBeGreaterThan(-1)
    expect(source.slice(at, at + 200)).toContain('todaySalesCart.setOwner(sessionData.user.id)')
  })
})

describe('DashboardLayout — Sign out', () => {
  it('empties the draft before the person is back at the sign-in page', async () => {
    renderLayout()
    await screen.findByText('No portal access')
    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })
    expect(localStorage.getItem(KEY)).not.toBeNull()
    const user = userEvent.setup()

    await user.click(screen.getByRole('button', { name: 'Sign out' }))

    expect(await screen.findByText('login screen')).toBeInTheDocument()
    expect(signOut).toHaveBeenCalledTimes(1)
    expect(storedWhenLoginAppeared).toBeNull()
    expect(todaySalesCart.getSnapshot().items).toEqual([])
  })

  it('the handler is written in that order: sign out, empty the draft, navigate', () => {
    const source = withoutComments(readPortalSource('features/auth/guards/DashboardLayout.tsx'))
    const start = source.indexOf('const signOut = async () => {')
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, source.indexOf('\n  }\n', start))

    const signOutCall = body.indexOf('authClient.signOut(')
    const clearCall = body.indexOf('clearTodaySalesCart()')
    const navigateCall = body.indexOf("navigate('/auth/login'")

    expect(signOutCall).toBeGreaterThan(-1)
    expect(clearCall).toBeGreaterThan(signOutCall)
    expect(navigateCall).toBeGreaterThan(clearCall)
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
    todaySalesCart.setOwner('u1')
    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })
  })

  async function pressSignOut() {
    renderWithRouter(<UserMenu user={ama} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /toggle user menu/i }))
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }))
  }

  it('removes the stored draft once the sign-out went through, before the page reloads', async () => {
    let storedWhenReloaded: string | null = 'never reloaded'
    signOut.mockImplementation((async (options: { fetchOptions?: { onSuccess?: () => void } }) => {
      options.fetchOptions?.onSuccess?.()
    }) as never)
    // The reload is the assignment to `location.href`: what is stored at that moment is what survives it.
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        get href() {
          return '/dashboard'
        },
        set href(_to: string) {
          storedWhenReloaded = localStorage.getItem(KEY)
        },
      },
    })
    expect(localStorage.getItem(KEY)).not.toBeNull()

    await pressSignOut()

    await waitFor(() => expect(storedWhenReloaded).toBeNull())
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('leaves the draft alone when the sign-out failed: the person is still signed in', async () => {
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
      expect(localStorage.getItem(KEY)).not.toBeNull()
      expect(todaySalesCart.getSnapshot().items).toHaveLength(1)
    } finally {
      consoleError.mockRestore()
    }
  })
})
