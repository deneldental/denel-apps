/**
 * `BrandLogoOnDark` — the clinic's wide logo on a DARK surface (walk problem P1-07).
 *
 * The sign-in panel and the kiosk card are navy. The wide logo uploaded for the (light) sidebar has
 * navy lettering and vanishes there, so a dark surface reads only the logo uploaded FOR dark
 * backgrounds and otherwise shows the built-in gold one. It must never fall back to the light
 * logo or the icon, and a dark logo that fails to load must not leave a broken image.
 */
import logoGold from '@denel/assets/logo-gold.png'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ branding: {} as Record<string, unknown> }))

vi.mock('@/lib/branding-context', () => ({ useBranding: () => state.branding }))

import { BrandLogoOnDark } from '@/shared/components/brand-logo-on-dark'

const LIGHT = 'https://pub-test.r2.dev/SYS/branding/logo-horizontal.png'
const ICON = 'https://pub-test.r2.dev/SYS/branding/logo-icon.png'
const DARK = 'https://pub-test.r2.dev/SYS/branding/logo-horizontal-dark.png'

function setBranding(overrides: Record<string, unknown>) {
  state.branding = {
    name: 'Denel Dental Clinic',
    logoHorizontalUrl: null,
    logoHorizontalDarkUrl: null,
    logoIconUrl: null,
    ...overrides,
  }
}

const logo = () => screen.getByAltText('Denel Dental Clinic') as HTMLImageElement

describe('BrandLogoOnDark', () => {
  it('shows the dark logo when one is uploaded', () => {
    setBranding({ logoHorizontalDarkUrl: DARK, logoHorizontalUrl: LIGHT, logoIconUrl: ICON })
    render(<BrandLogoOnDark className="w-72" />)

    expect(logo().getAttribute('src')).toBe(DARK)
    expect(logo()).toHaveClass('w-72')
  })

  it('shows the built-in gold logo when the slot is empty — even if a light logo is uploaded', () => {
    setBranding({ logoHorizontalDarkUrl: null, logoHorizontalUrl: LIGHT, logoIconUrl: ICON })
    render(<BrandLogoOnDark />)

    expect(logo().getAttribute('src')).toBe(logoGold)
    expect(document.querySelector(`img[src="${LIGHT}"]`)).toBeNull()
    expect(document.querySelector(`img[src="${ICON}"]`)).toBeNull()
  })

  it('treats an empty address like an empty slot', () => {
    setBranding({ logoHorizontalDarkUrl: '', logoHorizontalUrl: LIGHT })
    render(<BrandLogoOnDark />)

    expect(logo().getAttribute('src')).toBe(logoGold)
  })

  it('falls back to the built-in gold logo when the uploaded image fails to load', () => {
    setBranding({ logoHorizontalDarkUrl: DARK, logoHorizontalUrl: LIGHT })
    render(<BrandLogoOnDark />)
    expect(logo().getAttribute('src')).toBe(DARK)

    fireEvent.error(logo())

    // Gold — not the light logo, which would be navy on navy.
    expect(logo().getAttribute('src')).toBe(logoGold)
  })

  it('tries a newly uploaded logo again after an earlier one failed', () => {
    setBranding({ logoHorizontalDarkUrl: DARK })
    const { rerender } = render(<BrandLogoOnDark />)
    fireEvent.error(logo())
    expect(logo().getAttribute('src')).toBe(logoGold)

    setBranding({ logoHorizontalDarkUrl: `${DARK}?v=2` })
    rerender(<BrandLogoOnDark />)

    expect(logo().getAttribute('src')).toBe(`${DARK}?v=2`)
  })

  it('a failure of the built-in logo itself does not loop', () => {
    setBranding({})
    render(<BrandLogoOnDark />)

    fireEvent.error(logo())

    expect(logo().getAttribute('src')).toBe(logoGold)
  })
})
