// @vitest-environment jsdom
/**
 * The HR app's My profile: "Where you're signed in" and "Sign out my other devices", in the browser
 * (T1 / 6-6).
 *
 * The section is the shared `SignedInDevices` block, which the portal's test
 * (portals/tests/unit/profile-signed-in-devices.test.tsx) walks through in full. The HR page wires
 * the block with its own copy of the fetch (`useOwnSessions`) and its own permissions, so this pins
 * what only the HR page can get wrong: the list is read from the right place, the button's reasons
 * are written beside it, it asks before it sends and sends once, a Team-app role hears about
 * phones, and the recovery administrator is told their password does not last.
 */
import { RECOVERY_ACCOUNT_NOTE } from '@denel/utils'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth', () => ({ useAuth: vi.fn() }))
vi.mock('@/shared/hooks/use-auth-permissions', () => ({ useAuthPermissions: vi.fn() }))
vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), delete: vi.fn() },
  API_BASE_URL: '',
}))

import ProfilePage from '@/features/profile/pages/index'
import { api } from '@/lib/api-client'
import { useAuth } from '@/lib/auth'
import { useAuthPermissions } from '@/shared/hooks/use-auth-permissions'

const get = vi.mocked(api.get)
const remove = vi.mocked(api.delete)

const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
const EDGE_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0'
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'

const TITLE = "Where you're signed in"
const BUTTON = 'Sign out my other devices'
const PHONES =
  'A phone will ask for a new text code the next time it signs in. If a phone was lost, ask your administrator to block its SIM too, because it can still receive your text codes.'

const row = (over: Record<string, unknown>) => ({
  id: 'sess-x',
  app: 'hr',
  userAgent: CHROME_WINDOWS,
  ipAddress: '41.66.10.20',
  createdAt: '2026-10-29T08:00:00.000Z',
  lastActiveAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  isCurrent: false,
  ...over,
})
const THIS_ONE = row({ id: 'sess-this-hr', isCurrent: true })
const PORTAL_EDGE = row({ id: 'sess-portal-edge', app: 'portal', userAgent: EDGE_WINDOWS })
const TEAM_IPHONE = row({ id: 'sess-team-iphone', app: 'pwa', userAgent: SAFARI_IPHONE })

const answer = (sessions: unknown[], currentKnown = true) => ({
  success: true,
  data: { sessions, currentKnown },
})

function renderProfile(permissions: Record<string, unknown> = { scopes: ['hr'] }) {
  vi.mocked(useAuth).mockReturnValue({
    user: {
      id: 'u1',
      name: 'Esi Mensah',
      email: 'esi.mensah@clinic.test',
      phone: null,
      roleId: 'hr_admin',
    },
    changePassword: vi.fn(),
  } as never)
  vi.mocked(useAuthPermissions).mockReturnValue({
    data: { roleName: 'HR Administrator', ...permissions },
  } as never)
  return render(<ProfilePage />)
}

const section = () => screen.findByRole('region', { name: TITLE })
const signOutButton = () => screen.getByRole('button', { name: BUTTON })
const politeLine = (region: HTMLElement) =>
  region.querySelector('[aria-live="polite"]') as HTMLElement

beforeEach(() => {
  vi.resetAllMocks()
})

describe('the HR My profile page', () => {
  it('reads the list from /api/profile/sessions and shows each device with its app, "This device" first', async () => {
    get.mockResolvedValue(answer([PORTAL_EDGE, THIS_ONE, TEAM_IPHONE]))
    renderProfile()
    const region = await section()

    const rows = await within(region).findAllByRole('listitem')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent('Chrome on Windows')
    expect(within(rows[0]).getByText('HR app')).toBeInTheDocument()
    expect(within(rows[0]).getByText('This device')).toBeInTheDocument()
    expect(rows[1]).toHaveTextContent('Edge on Windows')
    expect(within(rows[1]).getByText('Portal')).toBeInTheDocument()
    expect(rows[2]).toHaveTextContent('Safari on iPhone')
    expect(within(rows[2]).getByText('Team app')).toBeInTheDocument()
    // Never an address or a session's id.
    expect(region.textContent).not.toMatch(/41\.66|sess-/)
    expect(get).toHaveBeenCalledWith('/api/profile/sessions')
  })

  it('the page is the person’s own: their name, e-mail and role, and the section after the password', async () => {
    get.mockResolvedValue(answer([THIS_ONE]))
    renderProfile()
    await section()

    expect(screen.getByRole('heading', { name: 'My profile' })).toBeInTheDocument()
    expect(screen.getByText('esi.mensah@clinic.test')).toBeInTheDocument()
    const password = screen.getByRole('heading', { name: 'Change your password' })
    const devices = screen.getByRole('heading', { name: TITLE })
    expect(
      password.compareDocumentPosition(devices) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })
})

describe('the button says why it cannot be pressed, beside it and tied to it', () => {
  it('only this device', async () => {
    get.mockResolvedValue(answer([THIS_ONE]))
    renderProfile()
    const region = await section()

    expect(
      await within(region).findByText('You are only signed in on this device.')
    ).toBeInTheDocument()
    expect(signOutButton()).toBeDisabled()
    expect(signOutButton()).toHaveAccessibleDescription('You are only signed in on this device.')
  })

  it('while the list loads', async () => {
    get.mockReturnValue(new Promise(() => {}) as never)
    renderProfile()
    const region = await section()

    expect(within(region).getByText('The list is still loading.')).toBeInTheDocument()
    expect(signOutButton()).toBeDisabled()
    expect(signOutButton()).toHaveAccessibleDescription('The list is still loading.')
  })

  it('a list that did not load: a plain sentence, Try again, and the button waits until it loads', async () => {
    get.mockResolvedValueOnce({ success: false, error: 'Request failed (500)' })
    renderProfile()
    const user = userEvent.setup()
    const region = await section()

    expect(
      await within(region).findByText('We could not load the list of your devices.')
    ).toBeInTheDocument()
    expect(region).not.toHaveTextContent('Request failed (500)')
    expect(signOutButton()).toBeDisabled()

    get.mockResolvedValueOnce(answer([THIS_ONE, PORTAL_EDGE]))
    await user.click(within(region).getByRole('button', { name: 'Try again' }))

    expect(await within(region).findByText('Edge on Windows')).toBeInTheDocument()
    expect(signOutButton()).toBeEnabled()
  })

  it('this device could not be told: nothing can be signed out, and it says to reload', async () => {
    get.mockResolvedValue(answer([PORTAL_EDGE, TEAM_IPHONE], false))
    renderProfile()
    const region = await section()

    const reason =
      'We could not tell which one is this device, so nothing can be signed out. Reload the page.'
    expect(await within(region).findByText(reason)).toBeInTheDocument()
    expect(signOutButton()).toBeDisabled()
  })
})

describe('signing the other devices out', () => {
  it('asks first, naming the devices; with a Team-app session among them it speaks of phones; Cancel sends nothing', async () => {
    get.mockResolvedValue(answer([THIS_ONE, PORTAL_EDGE, TEAM_IPHONE]))
    renderProfile()
    const user = userEvent.setup()
    await within(await section()).findByText('Edge on Windows')

    await user.click(signOutButton())
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Sign out your other devices?')).toBeInTheDocument()
    expect(dialog).toHaveTextContent(
      `This signs you out on 2 other devices: Edge on Windows (Portal) and Safari on iPhone (Team app). You stay signed in here. ${PHONES}`
    )

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(remove).not.toHaveBeenCalled()
    expect(signOutButton()).toBeEnabled()
  })

  it('a role that does not use the Team app hears nothing about phones', async () => {
    get.mockResolvedValue(answer([THIS_ONE, PORTAL_EDGE]))
    renderProfile({ scopes: ['hr'] })
    const user = userEvent.setup()
    await within(await section()).findByText('Edge on Windows')

    await user.click(signOutButton())

    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).not.toMatch(/phone|text code|SIM/)
  })

  it('a role that uses the Team app hears about phones even with no Team-app session listed', async () => {
    get.mockResolvedValue(answer([THIS_ONE, PORTAL_EDGE]))
    renderProfile({ scopes: ['hr', 'pwa'] })
    const user = userEvent.setup()
    await within(await section()).findByText('Edge on Windows')

    await user.click(signOutButton())

    expect(await screen.findByRole('dialog')).toHaveTextContent(PHONES)
  })

  it('on yes: one request to /api/profile/sessions/others, one polite announcement, and the list reads again', async () => {
    get
      .mockResolvedValueOnce(answer([THIS_ONE, PORTAL_EDGE, TEAM_IPHONE]))
      .mockResolvedValue(answer([THIS_ONE]))
    remove.mockResolvedValue({ success: true, data: { sessionsEnded: 2 } })
    renderProfile()
    const user = userEvent.setup()
    const region = await section()
    await within(region).findByText('Edge on Windows')

    await user.click(signOutButton())
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Sign out other devices',
      })
    )

    await waitFor(() =>
      expect(politeLine(region)).toHaveTextContent('Signed out of 2 other devices.')
    )
    expect(remove).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledWith('/api/profile/sessions/others')
    await waitFor(() => expect(within(region).getAllByRole('listitem')).toHaveLength(1))
    expect(within(region).queryByText('Edge on Windows')).toBeNull()
    expect(signOutButton()).toBeDisabled()
  })

  it('a failure is a plain sentence, never what the server said, and the button stays usable', async () => {
    get.mockResolvedValue(answer([THIS_ONE, PORTAL_EDGE]))
    remove.mockResolvedValue({ success: false, error: 'Request failed (500)' })
    renderProfile()
    const user = userEvent.setup()
    const region = await section()
    await within(region).findByText('Edge on Windows')

    await user.click(signOutButton())
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Sign out other devices',
      })
    )

    await waitFor(() =>
      expect(politeLine(region)).toHaveTextContent(
        'Your other devices could not be signed out. Check your connection and try again.'
      )
    )
    expect(region).not.toHaveTextContent('Request failed (500)')
    await waitFor(() => expect(signOutButton()).toBeEnabled())
  })
})

describe('the recovery administrator', () => {
  it('is told their password does not last, above the password form, and only they are', async () => {
    get.mockResolvedValue(answer([THIS_ONE]))
    const { unmount } = renderProfile({ scopes: ['hr'], recoveryAccount: true })
    await section()

    const note = screen.getByRole('note')
    expect(note).toHaveTextContent(RECOVERY_ACCOUNT_NOTE)
    // Above the form: the first box of the form comes after the note.
    const firstBox = screen.getByLabelText('Current password')
    expect(note.compareDocumentPosition(firstBox) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    unmount()

    get.mockResolvedValue(answer([THIS_ONE]))
    renderProfile({ scopes: ['hr'] })
    await section()
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })
})
