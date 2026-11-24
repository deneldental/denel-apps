/**
 * Task 8.20-B3, fix round 1 (review M-4a) — a sign-in empties the query cache.
 *
 * The cache (`app/providers.tsx`: one client for the whole app, `gcTime` 5 minutes) outlives a hand-over in
 * the same tab, because the sign-in page navigates instead of reloading. An archived record that an
 * administrator had open could then be shown from it to the next person who signs in on that tab, before the
 * server's 404 replaced it. `LoginPage` now empties the cache right after a successful sign-in, before it
 * navigates; a refused sign-in changes nothing (the person who is still signed in, or nobody, keeps what was
 * cached), and neither does an answer with no place to go.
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

import { login } from '@/features/auth/pages/login/actions'
import LoginPage from '@/features/auth/pages/login/index'
import { renderWithRouter } from './_test-utils'

/** What the last person read: an archived patient's record, in the cache under its real key. */
const CACHED_KEY = ['patients', 'p-archived'] as const
const CACHED = { id: 'p-archived', name: 'Kofi Boateng' }

beforeEach(() => {
  vi.resetAllMocks()
})

/** The page, with something in the cache and `clear` watched (it still does its work). */
function renderLoginPage() {
  const rendered = renderWithRouter(<LoginPage />, { initialRoute: '/auth/login' })
  // The tests' client collects a query nobody observes at once (`gcTime: 0`), so this one is kept alive:
  // otherwise "gone" would prove nothing. The check below fails loudly if it is not there to begin with.
  rendered.queryClient.setQueryDefaults(CACHED_KEY, { gcTime: Number.POSITIVE_INFINITY })
  rendered.queryClient.setQueryData(CACHED_KEY, CACHED)
  expect(rendered.queryClient.getQueryData(CACHED_KEY)).toEqual(CACHED)
  const clear = vi.spyOn(rendered.queryClient, 'clear')
  return { ...rendered, clear }
}

async function submitCredentials() {
  const user = userEvent.setup()
  await user.type(screen.getByLabelText('Email'), 'ama@clinic.test')
  await user.type(screen.getByLabelText('Password'), 'Correct-Horse-Battery-93')
  await user.click(screen.getByRole('button', { name: 'Sign in' }))
}

describe('a successful sign-in', () => {
  it.each([
    ['to the dashboard', '/dashboard'],
    ['to the change-password page (an administrator set the password)', '/auth/change-password'],
  ])('empties the cache once, before it goes %s', async (_where, redirectPath) => {
    vi.mocked(login).mockResolvedValue({ redirectPath })
    const { queryClient, clear } = renderLoginPage()

    await submitCredentials()

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith(redirectPath))
    expect(clear).toHaveBeenCalledTimes(1)
    // Emptied for real: what the last person read is gone…
    expect(queryClient.getQueryData(CACHED_KEY)).toBeUndefined()
    // …and before the page navigates, so the next screen starts from nothing.
    expect(clear.mock.invocationCallOrder[0]).toBeLessThan(
      navigateMock.mock.invocationCallOrder[0] as number
    )
  })
})

describe('a sign-in that did not succeed', () => {
  it('a refused one leaves the cache alone and says why', async () => {
    vi.mocked(login).mockResolvedValue({ error: 'Invalid email or password.' })
    const { queryClient, clear } = renderLoginPage()

    await submitCredentials()

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password.')
    expect(clear).not.toHaveBeenCalled()
    expect(queryClient.getQueryData(CACHED_KEY)).toEqual(CACHED)
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('an answer with neither an error nor a place to go leaves it alone too', async () => {
    vi.mocked(login).mockResolvedValue({})
    const { queryClient, clear } = renderLoginPage()

    await submitCredentials()

    expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in failed. Please try again.')
    expect(clear).not.toHaveBeenCalled()
    expect(queryClient.getQueryData(CACHED_KEY)).toEqual(CACHED)
    expect(navigateMock).not.toHaveBeenCalled()
  })
})
