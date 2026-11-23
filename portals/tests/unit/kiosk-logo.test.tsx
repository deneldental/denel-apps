/**
 * The kiosk's two logo blocks — the pairing card and the lock card (walk problem P1-07).
 *
 * Both sit on dark glass over navy with white text. They used to show the wide logo uploaded for
 * the light sidebar (or the square icon) and fell back to the gold one only when neither existed,
 * so an admin who followed the Brand Assets screen got a navy logo on a navy card. They now show
 * the logo uploaded for dark backgrounds, else the built-in gold one.
 */
import logoGold from '@denel/assets/logo-gold.png'
import { screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ branding: {} as Record<string, unknown> }))

vi.mock('@/lib/branding-context', () => ({ useBranding: () => state.branding }))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn(async () => ({ success: false })) } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/lib/actions/kiosk', () => ({
  captureKioskXray: vi.fn(),
  getKioskConsentTemplates: vi.fn(),
  getKioskMe: vi.fn(),
  getKioskXrayTypes: vi.fn(),
  lockKiosk: vi.fn(),
  openKioskSession: vi.fn(),
  pairKiosk: vi.fn(),
  searchKioskConsentPatients: vi.fn(),
  searchKioskPatients: vi.fn(),
  signKioskConsent: vi.fn(),
  uploadKioskXrayImage: vi.fn(),
}))

import KioskApp from '@/features/kiosk/pages/index'
import { getKioskMe } from '@/lib/actions/kiosk'
import { renderWithRouter } from './_test-utils'

const LIGHT = 'https://pub-test.r2.dev/SYS/branding/logo-horizontal.png'
const ICON = 'https://pub-test.r2.dev/SYS/branding/logo-icon.png'
const DARK = 'https://pub-test.r2.dev/SYS/branding/logo-horizontal-dark.png'

function setBranding(overrides: Record<string, unknown>) {
  state.branding = {
    name: 'Denel Dental Clinic',
    portalLoginImageUrls: [],
    portalLoginImagePosition: 'center center',
    logoHorizontalUrl: null,
    logoHorizontalDarkUrl: null,
    logoIconUrl: null,
    ...overrides,
  }
}

/** The kiosk station is not paired to this browser. */
function unpaired() {
  vi.mocked(getKioskMe).mockResolvedValue({ success: false, error: 'Not paired' })
}

/** The kiosk is paired and waiting for an operator. */
function paired() {
  vi.mocked(getKioskMe).mockResolvedValue({
    success: true,
    data: { device: { id: 'd1', label: 'Front desk', surface: 'consents' }, operators: [] },
  } as never)
}

const logo = () => screen.getByAltText('Denel Dental Clinic') as HTMLImageElement

beforeEach(() => {
  sessionStorage.clear()
})
afterEach(() => vi.clearAllMocks())

describe.each([
  ['pairing card', unpaired, 'Pair this station'],
  ['lock card', paired, 'Front desk'],
])('Kiosk %s', (_name, serve, heading) => {
  it('shows the dark logo when one is uploaded', async () => {
    serve()
    setBranding({ logoHorizontalDarkUrl: DARK, logoHorizontalUrl: LIGHT, logoIconUrl: ICON })
    renderWithRouter(<KioskApp />)

    await screen.findByText(heading)
    expect(logo().getAttribute('src')).toBe(DARK)
  })

  it('shows the built-in gold logo when the slot is empty — even if a light logo and an icon are uploaded', async () => {
    serve()
    setBranding({ logoHorizontalDarkUrl: null, logoHorizontalUrl: LIGHT, logoIconUrl: ICON })
    renderWithRouter(<KioskApp />)

    await screen.findByText(heading)
    await waitFor(() => expect(logo().getAttribute('src')).toBe(logoGold))
    expect(document.querySelector(`img[src="${LIGHT}"]`)).toBeNull()
    expect(document.querySelector(`img[src="${ICON}"]`)).toBeNull()
  })
})
