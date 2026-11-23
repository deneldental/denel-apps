/**
 * The words and the "is there anything unsaved?" test behind Settings → Brand Assets (fix batch F2b,
 * UX-16).
 *
 * An upload on that page only changes what is on screen; nothing is live until "Save brand assets"
 * is pressed, and the toast used to say "logo horizontal dark uploaded" (the file's internal name)
 * as if it were done. Each asset is now called what a person calls it, and the toast says the one
 * thing that is not obvious: press Save.
 */
import { describe, expect, it } from 'vitest'
import {
  ASSET_NAMES,
  assetName,
  isUnsaved,
  photosAddedMessage,
  snapshotOf,
  UNSAVED_LABEL,
  uploadedMessage,
} from '@/features/integrations/lib/brand-assets'
import { readPortalSource } from './_source-scan'

const config = (over: Record<string, unknown> = {}) =>
  ({
    name: 'Denel Dental Clinic',
    shortName: 'Denel',
    logoUrl: null,
    faviconUrl: null,
    logoIconUrl: null,
    logoHorizontalUrl: null,
    logoHorizontalDarkUrl: null,
    portalLoginImageUrl: null,
    portalLoginImageUrls: [],
    portalLoginImagePosition: 'center center',
    pwaLoginImageUrl: null,
    pwaLoginImagePosition: 'center center',
    accentColor: '#B8873A',
    smsSenderId: 'Denel',
    emailFromName: 'Denel Dental',
    emailFromAddress: 'info@deneldental.com',
    phones: ['0302000000'],
    email: null,
    address: null,
    website: null,
    copyrightHolder: 'Denel Dental Clinic',
    themeColor: '#24296a',
    social: {},
    ...over,
  }) as never

describe('what each asset is called', () => {
  it('by the name a person gives it, never by the file’s internal name', () => {
    expect(ASSET_NAMES).toEqual({
      logo: 'General / fallback logo',
      favicon: 'Favicon',
      'logo-icon': 'Logo Icon',
      'logo-horizontal': 'Logo Horizontal — light backgrounds',
      'logo-horizontal-dark': 'Logo Horizontal — dark backgrounds',
      'portal-login-image': 'Sign-in photo',
      'pwa-login-image': 'Patient app picture',
    })
    expect(assetName('logo-horizontal-dark')).toBe('Logo Horizontal — dark backgrounds')
  })

  it('the upload toast says it is not saved yet and what to press', () => {
    expect(uploadedMessage('logo-horizontal-dark', 'Save brand assets')).toBe(
      'Logo Horizontal — dark backgrounds uploaded. Press Save brand assets to use it.'
    )
    expect(uploadedMessage('favicon', 'Save branding')).toBe(
      'Favicon uploaded. Press Save branding to use it.'
    )
  })

  it('photos added are counted, and the save is named', () => {
    expect(photosAddedMessage(1, 'Save brand assets')).toBe(
      'Photo added. Press Save brand assets to use it.'
    )
    expect(photosAddedMessage(3, 'Save brand assets')).toBe(
      '3 photos added. Press Save brand assets to use them.'
    )
  })

  // Final review R3a-08: the comment said "the labels on the card say the same", and they did not:
  // the card has a box called "Logo Horizontal — light backgrounds" and the toast said "Light-background
  // logo uploaded", so a person looked for a box with another name. The toast names an asset by the
  // label of its box, read from the card's own source.
  it('names every logo and the favicon exactly as the card labels its box', () => {
    const card = readPortalSource('features/integrations/components/branding-config-card.tsx')
    const labelled: Array<keyof typeof ASSET_NAMES> = [
      'logo',
      'favicon',
      'logo-icon',
      'logo-horizontal',
      'logo-horizontal-dark',
    ]

    for (const kind of labelled) {
      const name = ASSET_NAMES[kind]
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      expect(card, `the card has no box labelled "${name}" (${kind})`).toMatch(
        new RegExp(`<Label>\\s*${escaped}`)
      )
    }
  })

  it('no toast shows a kind’s internal name', () => {
    for (const kind of Object.keys(ASSET_NAMES) as Array<keyof typeof ASSET_NAMES>) {
      expect(uploadedMessage(kind, 'Save brand assets')).not.toMatch(
        /horizontal|login image|-image|-icon/
      )
    }
  })
})

describe('is there anything unsaved?', () => {
  it('the chip says "Unsaved changes"', () => {
    expect(UNSAVED_LABEL).toBe('Unsaved changes')
  })

  it('nothing is unsaved until something differs from what was last saved or loaded', () => {
    const saved = snapshotOf(config())
    expect(isUnsaved(saved, config())).toBe(false)
    expect(isUnsaved(saved, config({ logoHorizontalDarkUrl: 'https://x.test/a.png' }))).toBe(true)
    expect(isUnsaved(saved, config({ name: 'Another name' }))).toBe(true)
    expect(isUnsaved(saved, config({ portalLoginImageUrls: ['https://x.test/p.jpg'] }))).toBe(true)
  })

  it('an empty phone box that Save would drop is not a change', () => {
    const saved = snapshotOf(config())
    expect(isUnsaved(saved, config({ phones: ['0302000000', ''] }))).toBe(false)
    expect(isUnsaved(saved, config({ phones: ['0302000000', '   '] }))).toBe(false)
    expect(isUnsaved(saved, config({ phones: ['0302000000', '0244000000'] }))).toBe(true)
  })

  it('nothing loaded yet is nothing unsaved', () => {
    expect(isUnsaved(null, config())).toBe(false)
    expect(isUnsaved(snapshotOf(config()), null)).toBe(false)
  })
})
