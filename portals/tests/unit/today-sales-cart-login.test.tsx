/**
 * Task 8.21-D2 (P2-179) — a sign-in empties today's sales draft.
 *
 * The draft is per browser, and the sign-in page navigates instead of reloading, so the draft the last person
 * left would be the next person's. `LoginPage` empties it (the lines, the stored key, the owner) right after a
 * successful sign-in, before it navigates, next to where it empties the query cache. A refused sign-in, or an
 * answer with no place to go, changes nothing: the person who is still signed in keeps their draft.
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
import { clearTodaySalesCart, todaySalesCart } from '@/features/products/hooks/use-today-sales-cart'
import { renderWithRouter } from './_test-utils'

const KEY = 'denel.todaySalesCart.v1'

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  clearTodaySalesCart()
  // The last person on this browser left a draft behind.
  todaySalesCart.setOwner('last-person')
  todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })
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
  ])('empties the draft, before it goes %s', async (_where, redirectPath) => {
    vi.mocked(login).mockResolvedValue({ redirectPath })
    // What the draft held when the page navigated: the next screen must start from nothing.
    let heldWhenNavigated: string | null = 'never navigated'
    navigateMock.mockImplementation(() => {
      heldWhenNavigated = localStorage.getItem(KEY)
    })
    renderWithRouter(<LoginPage />, { initialRoute: '/auth/login' })
    expect(localStorage.getItem(KEY)).not.toBeNull()

    await submitCredentials()

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith(redirectPath))
    expect(heldWhenNavigated).toBeNull()
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(todaySalesCart.getSnapshot().items).toEqual([])
  })
})

describe('a sign-in that did not succeed', () => {
  it('a refused one leaves the draft alone', async () => {
    vi.mocked(login).mockResolvedValue({ error: 'Invalid email or password.' })
    renderWithRouter(<LoginPage />, { initialRoute: '/auth/login' })

    await submitCredentials()

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password.')
    expect(localStorage.getItem(KEY)).not.toBeNull()
    expect(todaySalesCart.getSnapshot().items).toHaveLength(1)
  })

  it('an answer with neither an error nor a place to go leaves it alone too', async () => {
    vi.mocked(login).mockResolvedValue({})
    renderWithRouter(<LoginPage />, { initialRoute: '/auth/login' })

    await submitCredentials()

    expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in failed. Please try again.')
    expect(localStorage.getItem(KEY)).not.toBeNull()
    expect(todaySalesCart.getSnapshot().items).toHaveLength(1)
  })
})
