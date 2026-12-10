/**
 * Integrations hub: which tiles the page shows, and what the e-mail tile says (walk problem P1-05).
 *
 * The hub used to list 17 tiles, most of them integrations the clinic does not use, and its e-mail
 * tile said "Needs Config" whatever the truth. The page now shows the six the clinic uses; the
 * others stay defined and come back by adding their id to HUB_TILE_IDS. The e-mail tile asks the
 * server whether the key is there — and a call that FAILED is "couldn't check", never "not set up":
 * a page must not claim a problem it did not see.
 */
import { describe, expect, it } from 'vitest'
import {
  emailTileNote,
  emailTileStatus,
  HUB_TILE_IDS,
  providerNames,
  STATUS_LABEL,
  storageWarning,
  visibleTiles,
} from '@/features/integrations/lib/hub-tiles'

/** Every tile id the page defines, in the order the page lists them. */
const ALL_IN_PAGE_ORDER = [
  'google-calendar',
  'hubtel-sms',
  'resend-email',
  'cloudflare-r2',
  'neon-storage',
  'do-spaces',
  'cloudinary',
  'db-backup',
  'upstash',
  'cron-engine',
  'storage-routing',
  'hubtel-pay',
  'paystack',
  'google-contacts',
  'website-booking',
  'whatsapp-business',
  'anviz',
  'data-sync',
].map((id) => ({ id }))

describe('visibleTiles', () => {
  it('keeps exactly the seven, in page order', () => {
    expect(visibleTiles(ALL_IN_PAGE_ORDER).map((t) => t.id)).toEqual([
      'hubtel-sms',
      'resend-email',
      'cloudflare-r2',
      'neon-storage',
      'db-backup',
      'cron-engine',
      'storage-routing',
    ])
  })

  it('the seven are the ones the owner chose', () => {
    expect([...HUB_TILE_IDS].sort()).toEqual(
      [
        'hubtel-sms',
        'resend-email',
        'cloudflare-r2',
        'neon-storage',
        'storage-routing',
        'db-backup',
        'cron-engine',
      ].sort()
    )
  })

  it('hides the integrations the clinic does not use', () => {
    const shown = visibleTiles(ALL_IN_PAGE_ORDER).map((t) => t.id)

    for (const hidden of ['anviz', 'website-booking', 'data-sync', 'google-calendar', 'paystack']) {
      expect(shown).not.toContain(hidden)
    }
  })

  it('returns the very tile objects it was given, untouched', () => {
    const tiles = [
      { id: 'hubtel-sms', name: 'Hubtel SMS' },
      { id: 'anviz', name: 'Anviz' },
    ]

    expect(visibleTiles(tiles)).toEqual([{ id: 'hubtel-sms', name: 'Hubtel SMS' }])
    expect(visibleTiles(tiles)[0]).toBe(tiles[0])
  })
})

describe('emailTileStatus', () => {
  it('configured true → connected, false → not_set_up, failed call → unknown', () => {
    expect(emailTileStatus({ success: true, data: { configured: true } })).toBe('connected')
    expect(emailTileStatus({ success: true, data: { configured: false } })).toBe('not_set_up')
    expect(emailTileStatus({ success: false })).toBe('unknown')
    expect(emailTileStatus(null)).toBe('unknown')
  })

  it('a failed call is never "not set up", even if it carried data', () => {
    expect(emailTileStatus({ success: false, data: { configured: false } })).toBe('unknown')
  })

  it('an answer without the yes-or-no is not read as a no', () => {
    expect(emailTileStatus({ success: true })).toBe('unknown')
    expect(emailTileStatus({ success: true, data: {} as unknown as { configured: boolean } })).toBe(
      'unknown'
    )
  })
})

// Fix batch F2b, UX-24: one status vocabulary, in one way of writing it; a next step for the e-mail
// tile; provider names people can read in the storage warning.
describe('the status words', () => {
  it('are "Connected", "Needs setup" and "Off", with the two honest states', () => {
    expect(STATUS_LABEL).toEqual({
      connected: 'Connected',
      disconnected: 'Off',
      needs_config: 'Needs setup',
      not_set_up: 'Needs setup',
      unknown: "Couldn't check",
      checking: 'Checking…',
    })
  })

  it('one idea has one label: "not set up" and "needs config" read the same', () => {
    expect(STATUS_LABEL.not_set_up).toBe(STATUS_LABEL.needs_config)
  })
})

describe('the e-mail tile’s next step', () => {
  it('names what to do and who to ask when the key is missing', () => {
    expect(emailTileNote('not_set_up')).toBe('Ask your technical contact to add the Resend key.')
  })

  it('says there is nothing to do here when it works, and what to try when it could not be checked', () => {
    expect(emailTileNote('connected')).toBe('Set on the server. Nothing to do on this page.')
    expect(emailTileNote('unknown')).toBe(
      'Could not check. If emails are not arriving, ask your technical contact to look at the Resend key.'
    )
    expect(emailTileNote('checking')).toBe('Checking…')
  })
})

describe('naming storage providers for people', () => {
  const providers = [
    { id: 'r2', label: 'Cloudflare R2', configured: true },
    { id: 'do-spaces', label: 'DigitalOcean Spaces', configured: false },
    { id: 'cloudinary', label: 'Cloudinary', configured: false },
  ]

  it('uses the display names, not the ids, and keeps the order given', () => {
    expect(providerNames(['do-spaces', 'cloudinary'], providers)).toEqual([
      'DigitalOcean Spaces',
      'Cloudinary',
    ])
  })

  it('falls back to the id for a provider the answer does not list', () => {
    expect(providerNames(['mystery'], providers)).toEqual(['mystery'])
  })

  it('the warning says which providers are not set up, in a sentence, and what happens', () => {
    expect(storageWarning(['DigitalOcean Spaces'])).toBe(
      'Some files are set to be kept in DigitalOcean Spaces, which is not set up yet. Uploading those files will fail until it is set up.'
    )
    expect(storageWarning(['DigitalOcean Spaces', 'Cloudinary'])).toBe(
      'Some files are set to be kept in DigitalOcean Spaces and Cloudinary, which are not set up yet. Uploading those files will fail until they are set up.'
    )
    expect(storageWarning(['A', 'B', 'C'])).toContain('A, B and C')
  })
})
