/**
 * Task 8.22-A (P2-201) — a sign-in starts the bell afresh.
 *
 * The bell alerts that have rung are kept in the tab's sessionStorage, so a page reload does not ring them
 * again. A new sign-in is a new session: whoever signs in on this tab (the next person at the desk, or the same
 * person after the session expired) hears the alerts of the visits inside their window, once. `LoginPage`
 * forgets them right after a successful sign-in, before it navigates, where it already empties today's sales
 * draft and the query cache. A refused sign-in, or an answer with no place to go, changes nothing: the person
 * who is still signed in keeps what rang for them.
 *
 * The real page runs; only the `login` action and the router's `navigate` are stubbed.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const navigateMock = vi.hoisted(() => vi.fn())
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => navigateMock,
}))
vi.mock('@/features/auth/pages/login/actions', () => ({ login: vi.fn() }))

import {
  clearAlertedAppointments,
  hasAlerted,
  markReviewed,
} from '@/features/appointments/alerted-appointments'
import { login } from '@/features/auth/pages/login/actions'
import LoginPage from '@/features/auth/pages/login/index'
import { renderWithRouter } from './_test-utils'

// A visit half an hour from now: a key for a visit more than a day gone is dropped when one is written.
const RUNG = `visit-1@${new Date(Date.now() + 30 * 60_000).toISOString()}`

beforeEach(() => {
  vi.resetAllMocks()
  sessionStorage.clear()
  clearAlertedAppointments()
  // The last person on this tab heard an alert.
  markReviewed(RUNG)
})

async function submitCredentials() {
  const user = userEvent.setup()
  await user.type(screen.getByLabelText('Email'), 'ama@clinic.test')
  await user.type(screen.getByLabelText('Password'), 'Correct-Horse-Battery-93')
  await user.click(screen.getByRole('button', { name: 'Sign in' }))
}

describe('a successful sign-in', () => {
  it.each([
    ['to the dashboard', '/dashboard'],
    ['to the change-password page', '/auth/change-password'],
  ])('forgets the rung alerts, before it goes %s', async (_where, redirectPath) => {
    vi.mocked(login).mockResolvedValue({ redirectPath })
    // What the tab held when the page navigated: the next screen must start from nothing.
    let heldWhenNavigated: number | 'never navigated' = 'never navigated'
    navigateMock.mockImplementation(() => {
      heldWhenNavigated = sessionStorage.length
    })
    renderWithRouter(<LoginPage />, { initialRoute: '/auth/login' })
    expect(hasAlerted(RUNG)).toBe(true)

    await submitCredentials()

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith(redirectPath))
    expect(heldWhenNavigated).toBe(0)
    expect(hasAlerted(RUNG)).toBe(false)
  })
})

describe('a sign-in that did not succeed', () => {
  it('a refused one leaves them alone', async () => {
    vi.mocked(login).mockResolvedValue({ error: 'Invalid email or password.' })
    renderWithRouter(<LoginPage />, { initialRoute: '/auth/login' })

    await submitCredentials()

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password.')
    expect(hasAlerted(RUNG)).toBe(true)
    expect(sessionStorage.length).toBe(1)
  })

  it('an answer with neither an error nor a place to go leaves them alone too', async () => {
    vi.mocked(login).mockResolvedValue({})
    renderWithRouter(<LoginPage />, { initialRoute: '/auth/login' })

    await submitCredentials()

    expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in failed. Please try again.')
    expect(hasAlerted(RUNG)).toBe(true)
  })
})
