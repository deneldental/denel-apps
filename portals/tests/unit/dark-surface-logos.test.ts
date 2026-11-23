/**
 * A dark surface never shows a light-background logo (walk problem P1-07).
 *
 * The sign-in panel and the kiosk card are navy. The wide logo the admin uploads for the sidebar is
 * a full-colour mark with navy lettering — on navy it is nearly invisible, and it was the first
 * screen every person saw. Dark surfaces now show `BrandLogoOnDark`, which reads only the logo the
 * admin uploaded FOR dark backgrounds (else the built-in gold one). This reads the source and fails,
 * naming the file, when a dark surface reaches for the light-background logo or the icon again.
 */
import { describe, expect, it } from 'vitest'
import { readPortalSource, withoutComments } from './_source-scan'

/** The light-background marks: the wide logo for the sidebar, and the square icon. */
const LIGHT_MARKS = /\b(?:logoHorizontalUrl|logoIconUrl)\b/

/** Every surface that paints the logo on a dark ground. */
const DARK_SURFACES: Record<string, string> = {
  'features/auth/components/auth-layout.tsx': 'the sign-in panel (navy photo ground)',
  'features/kiosk/pages/index.tsx': 'the kiosk pairing and lock cards (dark glass over navy)',
}

describe('dark surfaces show the dark logo, never a light one', () => {
  it('the scan itself can see a light mark (so it cannot go blind)', () => {
    expect(LIGHT_MARKS.test(withoutComments('src={branding.logoHorizontalUrl || logoGold}'))).toBe(
      true
    )
    expect(LIGHT_MARKS.test(withoutComments('{branding.logoIconUrl ? <img /> : null}'))).toBe(true)
    expect(
      LIGHT_MARKS.test(withoutComments('// not logoHorizontalUrl: that one is for light'))
    ).toBe(false)
    expect(LIGHT_MARKS.test(withoutComments('src={branding.logoHorizontalDarkUrl}'))).toBe(false)
  })

  it('auth-layout.tsx and the kiosk page do not reference logoHorizontalUrl or logoIconUrl', () => {
    const offenders = Object.keys(DARK_SURFACES).filter((file) =>
      LIGHT_MARKS.test(withoutComments(readPortalSource(file)))
    )

    expect(
      offenders,
      `these dark surfaces read a light-background logo (navy on navy):\n${offenders.join('\n')}`
    ).toEqual([])
  })

  it('BrandLogoOnDark itself never reads them either', () => {
    const component = withoutComments(readPortalSource('shared/components/brand-logo-on-dark.tsx'))

    expect(component).not.toMatch(LIGHT_MARKS)
    expect(component).toMatch(/\blogoHorizontalDarkUrl\b/)
  })

  it('both surfaces draw their logo with BrandLogoOnDark', () => {
    const authLayout = withoutComments(readPortalSource('features/auth/components/auth-layout.tsx'))
    const kiosk = withoutComments(readPortalSource('features/kiosk/pages/index.tsx'))

    expect(authLayout.match(/<BrandLogoOnDark\b/g) ?? []).toHaveLength(1)
    // The pairing card and the lock card.
    expect(kiosk.match(/<BrandLogoOnDark\b/g) ?? []).toHaveLength(2)
  })

  it('the sidebar, a light panel, keeps the light-background logo', () => {
    const sidebar = withoutComments(readPortalSource('features/dashboard/components/sidebar.tsx'))

    expect(sidebar).toMatch(/\blogoHorizontalUrl\b/)
    expect(sidebar).not.toMatch(/\blogoHorizontalDarkUrl\b/)
  })
})
