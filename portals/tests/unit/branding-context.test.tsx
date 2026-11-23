/**
 * Branding: a signed-out page asks only what a signed-out visitor may read (walk problem P1-01).
 *
 * `BrandingProvider` mounts on every route, the sign-in page included, and used to ask the
 * session-guarded `/api/integrations/branding` first — a red 401 in the console before anyone had
 * signed in — falling back to `/branding/public` afterwards. It now asks the public subset only.
 * The signed-in shell wraps its pages in `SignedInBrandingProvider`, which asks for the full config
 * and merges it over the public one (the sidebar's short name, for one, is not in the public subset).
 */
import { screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))

import { api } from '@/lib/api-client'
import { BrandingProvider, SignedInBrandingProvider, useBranding } from '@/lib/branding-context'
import { renderWithRouter } from './_test-utils'

const mockApiGet = vi.mocked(api.get)

const PUBLIC_PATH = '/api/integrations/branding/public'
const FULL_PATH = '/api/integrations/branding'

/** What a signed-out visitor may read. */
const PUBLIC_BRANDING = {
  name: 'Public Clinic Name',
  logoHorizontalUrl: 'https://cdn.test/wide.png',
  portalLoginImageUrls: ['https://cdn.test/login-1.jpg'],
}
/** What a signed-in user may read: the same clinic, with the fields the public subset leaves out. */
const FULL_BRANDING = { name: 'Full Clinic Name', shortName: 'Smile', smsSenderId: 'SmileDental' }

function backend() {
  mockApiGet.mockImplementation((async (path: string) => {
    if (path === PUBLIC_PATH) return { success: true, data: PUBLIC_BRANDING }
    if (path === FULL_PATH) return { success: true, data: FULL_BRANDING }
    return { success: false, error: `unexpected request ${path}` }
  }) as never)
}

const asked = () => [...new Set(mockApiGet.mock.calls.map((call) => call[0]))]

function Probe() {
  const b = useBranding()
  return (
    <p data-testid="branding">
      {b.name} | {b.shortName} | {b.logoHorizontalUrl}
    </p>
  )
}

afterEach(() => vi.clearAllMocks())

describe('BrandingProvider', () => {
  it('a signed-out page asks only the public branding', async () => {
    backend()
    renderWithRouter(
      <BrandingProvider>
        <Probe />
      </BrandingProvider>
    )

    await waitFor(() =>
      expect(screen.getByTestId('branding')).toHaveTextContent('Public Clinic Name')
    )

    expect(asked()).toEqual([PUBLIC_PATH])
    // This public payload has no short name: the built-in one stands in. It is the clinic's name
    // as patient texts say it — "Denel Dental" (owner, Task 4.4 OQ-4b), no longer "Denel".
    expect(screen.getByTestId('branding')).toHaveTextContent('| Denel Dental |')
    expect(screen.getByTestId('branding')).toHaveTextContent('https://cdn.test/wide.png')
  })

  it('a public payload that carries shortName shows it', async () => {
    mockApiGet.mockImplementation((async (path: string) => {
      if (path === PUBLIC_PATH)
        return { success: true, data: { ...PUBLIC_BRANDING, shortName: 'Smile Dental' } }
      return { success: false, error: `unexpected request ${path}` }
    }) as never)
    renderWithRouter(
      <BrandingProvider>
        <Probe />
      </BrandingProvider>
    )

    await waitFor(() =>
      expect(screen.getByTestId('branding')).toHaveTextContent(
        'Public Clinic Name | Smile Dental | https://cdn.test/wide.png'
      )
    )
    expect(asked()).toEqual([PUBLIC_PATH])
  })

  it('the signed-in provider merges the full config over the public one', async () => {
    backend()
    renderWithRouter(
      <BrandingProvider>
        <SignedInBrandingProvider>
          <Probe />
        </SignedInBrandingProvider>
      </BrandingProvider>
    )

    await waitFor(() =>
      expect(screen.getByTestId('branding')).toHaveTextContent(
        'Full Clinic Name | Smile | https://cdn.test/wide.png'
      )
    )
    expect(asked().sort()).toEqual([FULL_PATH, PUBLIC_PATH].sort())
  })

  it('shows the public config until the full one arrives', async () => {
    let release: (value: unknown) => void = () => {}
    mockApiGet.mockImplementation((async (path: string) => {
      if (path === PUBLIC_PATH) return { success: true, data: PUBLIC_BRANDING }
      return new Promise((resolveGet) => (release = resolveGet))
    }) as never)
    renderWithRouter(
      <BrandingProvider>
        <SignedInBrandingProvider>
          <Probe />
        </SignedInBrandingProvider>
      </BrandingProvider>
    )

    await waitFor(() =>
      expect(screen.getByTestId('branding')).toHaveTextContent('Public Clinic Name')
    )

    release({ success: true, data: FULL_BRANDING })
    await waitFor(() =>
      expect(screen.getByTestId('branding')).toHaveTextContent('Full Clinic Name')
    )
  })
})
