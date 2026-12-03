/**
 * Task 8.22-A fix round 2 (re-review I-A) — every way the kiosk hands this browser tab to another person
 * forgets the bell alerts the last one reviewed.
 *
 * The reviewed alerts are kept in the tab's sessionStorage so a page reload does not ring them again. A kiosk
 * hand-over reaches the portal without passing the sign-in page, so the next operator would inherit them and
 * the bell would stay quiet for visits the previous person had already heard. Round 1 cleared them in the name
 * menu's "Lock Station / Switch Doctor", but the same handler was written a second time in the dashboard
 * header, the always-visible "Lock Station" button, and that copy did not clear them; and the kiosk page's own
 * unlock, which every next operator passes, did not either. Now there is ONE `lockStation()` helper that both
 * buttons call, and the kiosk page's unlock clears them itself.
 *
 * The real header, name menu and kiosk page run; only the kiosk's network calls, the toasts and the page's
 * address are stubbed. What the tab holds is read at the moment the page is handed over (the assignment to
 * `location.href`): that is what the next page, and the next operator, inherit.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/branding-context', () => ({
  useBranding: () => ({
    name: 'Denel Dental Clinic',
    portalLoginImageUrls: [],
    portalLoginImagePosition: 'center center',
    logoHorizontalUrl: null,
    logoHorizontalDarkUrl: null,
    logoIconUrl: null,
  }),
}))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn(async () => ({ success: false })) } }))
vi.mock('@/lib/auth-client', () => ({ authClient: { signOut: vi.fn() } }))
vi.mock('@/app/modules/registry', () => ({ getAllNavItems: () => [] }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), loading: vi.fn() } }))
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

import {
  clearAlertedAppointments,
  hasAlerted,
  markReviewed,
} from '@/features/appointments/alerted-appointments'
import { Header } from '@/features/dashboard/components/header'
import KioskApp from '@/features/kiosk/pages/index'
import { getKioskMe, lockKiosk, openKioskSession } from '@/lib/actions/kiosk'
import { UserMenu } from '@/shared/components/user-menu'
import { renderWithRouter } from './_test-utils'

// A visit half an hour from now: a key for a visit more than a day gone is dropped when one is written.
const RUNG = `visit-1@${new Date(Date.now() + 30 * 60_000).toISOString()}`
const ama = { id: 'u1', name: 'Ama Owusu', email: 'ama@clinic.test', roleId: 'receptionist' }

/** Where the page was sent, and what the tab held at that moment; null until it is sent anywhere. */
let handOver: { to: string; held: string[] } | null

beforeEach(() => {
  sessionStorage.clear()
  clearAlertedAppointments()
  handOver = null
  // The hand-over is the assignment to `location.href`; jsdom cannot navigate.
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      get href() {
        return '/dashboard'
      },
      set href(to: string) {
        handOver = { to, held: Object.keys(sessionStorage).sort() }
      },
    },
  })
})
afterEach(() => {
  vi.resetAllMocks()
  sessionStorage.clear()
  clearAlertedAppointments()
})

async function pressInTheNameMenu() {
  renderWithRouter(<UserMenu user={ama} />)
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: /toggle user menu/i }))
  await user.click(await screen.findByRole('menuitem', { name: /lock station/i }))
}

async function pressInTheHeader() {
  renderWithRouter(<Header user={ama} toggleSidebar={vi.fn()} />)
  const user = userEvent.setup()
  // The header's own button: the name menu's item of the same name is inside its closed dropdown.
  await user.click(screen.getByRole('button', { name: /^lock station$/i }))
}

describe.each([
  ['the name menu’s "Lock Station / Switch Doctor"', pressInTheNameMenu],
  ['the dashboard header’s "Lock Station" button', pressInTheHeader],
])('%s', (_name, press) => {
  beforeEach(() => {
    // A station in kiosk mode, and the last operator's reviewed alert in the tab.
    sessionStorage.setItem('kiosk_mode', 'true')
    sessionStorage.setItem('kiosk_operator', JSON.stringify({ id: 'op-1' }))
    markReviewed(RUNG)
    vi.mocked(lockKiosk).mockResolvedValue({ success: true } as never)
  })

  it('forgets the reviewed alerts with the kiosk keys, before the page goes to the kiosk', async () => {
    expect(hasAlerted(RUNG)).toBe(true)
    expect(Object.keys(sessionStorage)).toHaveLength(3)

    await press()

    await waitFor(() => expect(handOver).not.toBeNull())
    expect(handOver?.to).toBe('/kiosk')
    // Nothing is left in the tab for the next operator: no kiosk keys and no reviewed alerts.
    expect(handOver?.held).toEqual([])
    expect(hasAlerted(RUNG)).toBe(false)
    expect(lockKiosk).toHaveBeenCalledTimes(1)
  })

  // The station is handed over in this browser whatever the server answers: a person who pressed Lock Station
  // on a bad connection must not stay signed in as the last operator, nor leave them their alerts.
  it('the server failing to end the kiosk session does not keep the station: keys and alerts still go', async () => {
    vi.mocked(lockKiosk).mockRejectedValue(new Error('network'))

    await press()

    await waitFor(() => expect(handOver).not.toBeNull())
    expect(handOver?.to).toBe('/kiosk')
    expect(handOver?.held).toEqual([])
    expect(hasAlerted(RUNG)).toBe(false)
  })
})

describe('the kiosk page’s unlock (the door every next operator passes)', () => {
  function aPairedStation() {
    vi.mocked(getKioskMe).mockResolvedValue({
      success: true,
      data: {
        device: { id: 'd1', label: 'Front desk', surface: 'clinical' },
        operators: [
          {
            id: 'op-2',
            name: 'Kofi Mensah',
            displayName: 'Dr. Mensah',
            title: 'Dr.',
            operatorType: 'doctor',
            specialty: null,
          },
        ],
      },
    } as never)
  }

  /** Choose the operator's profile and key in a six-digit PIN on the touch keypad. */
  async function signInAsTheNextOperator() {
    const user = userEvent.setup()
    renderWithRouter(<KioskApp />)
    await user.click((await screen.findByText('Dr. Mensah')).closest('button') as HTMLElement)
    for (const digit of '123456') {
      await user.click(screen.getByRole('button', { name: digit }))
    }
  }

  beforeEach(() => {
    // The last operator reviewed an alert in this tab, and locked the station without going through a button
    // that clears it (the browser's back button, an idle lock, a page reload).
    markReviewed(RUNG)
    aPairedStation()
  })

  it('forgets the reviewed alerts of the last operator, and keeps the new operator’s kiosk keys', async () => {
    vi.mocked(openKioskSession).mockResolvedValue({
      success: true,
      data: {
        surface: 'clinical',
        capabilities: [],
        expiresAt: 0,
        operator: {
          id: 'op-2',
          staffId: 'FDM-S2',
          displayName: 'Dr. Mensah',
          title: 'Dr.',
          operatorType: 'doctor',
        },
      },
    } as never)
    expect(hasAlerted(RUNG)).toBe(true)

    await signInAsTheNextOperator()

    await waitFor(() => expect(handOver).not.toBeNull())
    expect(handOver?.to).toBe('/dashboard')
    // The tab holds the new operator's kiosk keys and none of the last operator's reviewed alerts.
    expect(handOver?.held).toEqual(['kiosk_mode', 'kiosk_operator'])
    expect(hasAlerted(RUNG)).toBe(false)
  })

  it('a refused PIN changes nothing: nobody has unlocked, so the last operator’s alerts stay', async () => {
    vi.mocked(openKioskSession).mockResolvedValue({
      success: false,
      error: 'Invalid operator or PIN',
    } as never)

    await signInAsTheNextOperator()

    await waitFor(() => expect(openKioskSession).toHaveBeenCalledTimes(1))
    expect(handOver).toBeNull()
    expect(hasAlerted(RUNG)).toBe(true)
    expect(Object.keys(sessionStorage)).toHaveLength(1)
  })
})
