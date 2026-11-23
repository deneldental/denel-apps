/**
 * The sign-in panel's logo (walk problem P1-07). The panel is navy; the first screen every person
 * sees must show a logo that reads on it: the one uploaded for dark backgrounds, else the built-in
 * gold one — never the wide logo uploaded for the light sidebar (navy lettering on navy).
 */
import logoGold from '@denel/assets/logo-gold.png'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ branding: {} as Record<string, unknown> }))

vi.mock('@/lib/branding-context', () => ({ useBranding: () => state.branding }))

import { AuthLayout } from '@/features/auth/components/auth-layout'

const LIGHT = 'https://pub-test.r2.dev/SYS/branding/logo-horizontal.png'
const ICON = 'https://pub-test.r2.dev/SYS/branding/logo-icon.png'
const DARK = 'https://pub-test.r2.dev/SYS/branding/logo-horizontal-dark.png'

function setBranding(overrides: Record<string, unknown>) {
  state.branding = {
    name: 'Denel Dental Clinic',
    shortName: 'Denel',
    portalLoginImageUrls: [],
    portalLoginImagePosition: 'center center',
    logoHorizontalUrl: null,
    logoHorizontalDarkUrl: null,
    logoIconUrl: null,
    ...overrides,
  }
}

function renderPanel() {
  render(
    <AuthLayout title="Sign in" description="Welcome back">
      <p>the form</p>
    </AuthLayout>
  )
  return screen.getByAltText('Denel Dental Clinic') as HTMLImageElement
}

describe('AuthLayout — the logo on the navy panel', () => {
  it('shows the dark logo when one is uploaded', () => {
    setBranding({ logoHorizontalDarkUrl: DARK, logoHorizontalUrl: LIGHT, logoIconUrl: ICON })

    expect(renderPanel().getAttribute('src')).toBe(DARK)
  })

  it('shows the built-in gold logo when the slot is empty — even if a light logo is uploaded', () => {
    setBranding({ logoHorizontalDarkUrl: null, logoHorizontalUrl: LIGHT, logoIconUrl: ICON })

    const logo = renderPanel()

    expect(logo.getAttribute('src')).toBe(logoGold)
    expect(document.querySelector(`img[src="${LIGHT}"]`)).toBeNull()
  })

  it('falls back to the built-in gold logo when the uploaded image fails to load', () => {
    setBranding({ logoHorizontalDarkUrl: DARK, logoHorizontalUrl: LIGHT })
    const logo = renderPanel()

    fireEvent.error(logo)

    expect(screen.getByAltText('Denel Dental Clinic').getAttribute('src')).toBe(logoGold)
  })

  it('keeps the logo sizing of the panel', () => {
    setBranding({})

    expect(renderPanel()).toHaveClass('w-44', 'lg:w-72')
  })
})
