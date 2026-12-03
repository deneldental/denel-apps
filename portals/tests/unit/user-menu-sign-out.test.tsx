/**
 * The name menu says "Sign out" (fix batch F2b, UX-20).
 *
 * Three words were in use for one thing: the menu item read "Logout", its toast "Logged out
 * successfully" and "Logging out...", while My profile and the HR Sessions tab speak of signing out
 * and "signed in". One word now: the item is "Sign out", the toasts "Signing out…" and "Signed out
 * successfully". The portal's menu is rendered here; the HR app has no DOM tests, so its menu is
 * read from source (hr/src/shared/components/user-menu.tsx) against the same words.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PORTAL_SRC, readPortalSource, withoutComments } from './_source-scan'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/auth-client', () => ({ authClient: { signOut: vi.fn() } }))
vi.mock('@/lib/actions/kiosk', () => ({ lockKiosk: vi.fn() }))
vi.mock('sonner', () => ({
  toast: { loading: vi.fn(), success: vi.fn(), error: vi.fn() },
}))

import { toast } from 'sonner'
import { authClient } from '@/lib/auth-client'
import { UserMenu } from '@/shared/components/user-menu'

const signOut = vi.mocked(authClient.signOut)

const ama = { id: 'u1', name: 'Ama Owusu', email: 'ama@clinic.test', roleId: 'receptionist' }

beforeEach(() => {
  vi.resetAllMocks()
  // Signing out reloads the page; jsdom cannot navigate.
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { href: '/dashboard' },
  })
})

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  renderWithRouter(<UserMenu user={ama} />)
  await user.click(screen.getByRole('button', { name: /toggle user menu/i }))
}

describe('the portal name menu', () => {
  it('offers "Sign out" and "My profile", and not "Logout"', async () => {
    const user = userEvent.setup()
    await openMenu(user)

    expect(await screen.findByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'My profile' })).toBeInTheDocument()
    expect(screen.queryByText(/log ?out/i)).not.toBeInTheDocument()
  })

  it('says "Signing out…" while it works and "Signed out successfully" when done', async () => {
    signOut.mockImplementation((async (options: { fetchOptions?: { onSuccess?: () => void } }) => {
      options.fetchOptions?.onSuccess?.()
    }) as never)
    const user = userEvent.setup()
    await openMenu(user)

    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }))

    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
    expect(toast.loading).toHaveBeenCalledWith('Signing out…', { id: 'logout' })
    expect(toast.success).toHaveBeenCalledWith('Signed out successfully', { id: 'logout' })
    expect(window.location.href).toBe('/auth/login')
  })

  it('a failure says so in the same words and offers another try', async () => {
    signOut.mockImplementation((async (options: {
      fetchOptions?: { onError?: (e: unknown) => void }
    }) => {
      options.fetchOptions?.onError?.(new Error('network'))
    }) as never)
    // The menu reports a failed sign-out to the console: the deliberate failure is asserted, not printed.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const user = userEvent.setup()
    await openMenu(user)

    try {
      await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }))

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('Could not sign out. Please try again.', {
          id: 'logout',
        })
      )
      expect(consoleError).toHaveBeenCalledTimes(1)
      expect(consoleError).toHaveBeenCalledWith(
        'Sign-out error:',
        expect.objectContaining({ message: 'network' })
      )
    } finally {
      consoleError.mockRestore()
    }
  })
})

describe('the HR name menu says the same words (no DOM tests there, so its source is read)', () => {
  const hr = withoutComments(
    readFileSync(join(PORTAL_SRC, '../../hr/src/shared/components/user-menu.tsx'), 'utf8')
  )
  const portal = withoutComments(readPortalSource('shared/components/user-menu.tsx'))

  it.each([
    ['portal', portal],
    ['hr', hr],
  ])('the %s menu: "Sign out" while idle, "Signing out…" while it works, never "Logout"', (_app, menu) => {
    expect(menu).toMatch(/Sign out\s*<\/>|>\s*Sign out\s*</)
    expect(menu).toContain('Signing out…')
    expect(menu).not.toMatch(/Logout|Logging out|Logged out/)
  })
})
