/**
 * My profile — "Where you're signed in" and "Sign out my other devices" (Task 4.7, the owner's own
 * request), in the browser.
 *
 * Any signed-in person sees the devices and apps signed in as them — the app, the device, when it
 * was last active, "This device" on the one in use — and can end every other one. Pinned here, as
 * the person at the keyboard meets it:
 *   - the button is disabled with its reason WRITTEN beside it (and tied to it) when there is
 *     nothing to sign out, while the list loads, when it failed, and when this device cannot be told;
 *   - it asks first, naming the devices, and speaks of phones and SIMs only to someone who has a
 *     Team-app session or whose role uses the Team app;
 *   - afterwards: ONE announcement (the polite line; a toast saying it again made it two), the list
 *     refreshed, and focus moved on (the heading when the button is spent, the button when it can be
 *     pressed again); a failure is a plain sentence and the button stays usable; a double press
 *     asks once and sends once;
 *   - a long list (kiosk unlocks pile up) stays short until asked, and says when it is the server's
 *     200 most recent sign-ins; the count words are "sign-ins" for rows and "devices" for devices;
 *   - while it loads, a screen reader is told so.
 *
 * The section is the shared `SignedInDevices` block wired by the page (the HR app wires the same
 * block with byte-identical code: profile-signed-in-devices-source.test.ts). The words and
 * decisions are pinned once in packages/utils/src/session-display.test.ts; the server side in
 * backend/tests/routes/profile-sessions.test.ts.
 */
import { SignedInDevices } from '@denel/ui/blocks'
import { LAST_ACTIVE_NOTE, type OwnSession, type SignOutOthersOutcome } from '@denel/utils'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/auth-client', () => ({
  authClient: { getSession: vi.fn(), changePassword: vi.fn() },
}))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn(), delete: vi.fn() }, API_BASE_URL: '' }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import ProfilePage from '@/features/profile/pages/index'
import { api } from '@/lib/api-client'
import { authClient } from '@/lib/auth-client'
import { type PermissionsPayload, PermissionsProvider } from '@/lib/permissions-context'

const getSession = vi.mocked(authClient.getSession)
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

const person = {
  id: 'u1',
  name: 'Ama Owusu',
  email: 'ama.owusu@clinic.test',
  phone: null,
  roleId: 'doctor',
}

const doctor: PermissionsPayload = {
  roleId: 'doctor',
  roleName: 'Doctor',
  isAdmin: false,
  scopes: ['portal'],
  accessibleModules: ['dashboard'],
}
/** A receptionist signs in to the Team app too. */
const receptionist: PermissionsPayload = {
  ...doctor,
  roleId: 'receptionist',
  roleName: 'Receptionist',
  scopes: ['portal', 'pwa'],
}

/** A session as GET /api/profile/sessions sends it. */
const row = (over: Record<string, unknown>) => ({
  id: 'sess-x',
  app: 'portal',
  userAgent: CHROME_WINDOWS,
  ipAddress: '41.66.10.20',
  createdAt: '2026-10-29T08:00:00.000Z',
  lastActiveAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  isCurrent: false,
  ...over,
})
const THIS_ONE = row({ id: 'sess-this-portal', isCurrent: true })
const HR_EDGE = row({ id: 'sess-hr-edge', app: 'hr', userAgent: EDGE_WINDOWS })
const TEAM_IPHONE = row({ id: 'sess-team-iphone', app: 'pwa', userAgent: SAFARI_IPHONE })
const OLD = row({ id: 'sess-old-unknown', app: null, userAgent: null })

const answer = (sessions: unknown[], currentKnown = true) => ({
  success: true,
  data: { sessions, currentKnown },
})

function renderProfile(permissions: PermissionsPayload = doctor) {
  return renderWithRouter(
    <PermissionsProvider value={permissions}>
      <Routes>
        <Route path="/profile" element={<ProfilePage />} />
      </Routes>
    </PermissionsProvider>,
    { initialRoute: '/profile' }
  )
}

const section = () => screen.findByRole('region', { name: TITLE })
const signOutButton = () => screen.getByRole('button', { name: BUTTON })
/** The polite line under the button. */
const politeLine = (region: HTMLElement) =>
  region.querySelector('[aria-live="polite"]') as HTMLElement

/** Opens the confirmation and answers the dialog. */
async function pressAndAnswer(user: ReturnType<typeof userEvent.setup>, agree: boolean) {
  await user.click(signOutButton())
  const dialog = await screen.findByRole('dialog')
  await user.click(
    within(dialog).getByRole('button', { name: agree ? 'Sign out other devices' : 'Cancel' })
  )
  return dialog
}

beforeEach(() => {
  vi.resetAllMocks()
  getSession.mockResolvedValue({
    data: { user: person, session: { id: 's1' } },
    error: null,
  } as never)
})

describe('the list', () => {
  it('shows every device: the app, the device, when it was last active, and "This device" on the one in use — first', async () => {
    get.mockResolvedValue(answer([HR_EDGE, THIS_ONE, TEAM_IPHONE, OLD]))
    renderProfile()
    const region = await section()

    expect(
      within(region).getByText(
        'These are the devices and apps signed in as you. Changing your password also signs you out on your other devices.'
      )
    ).toBeInTheDocument()
    const rows = await within(region).findAllByRole('listitem')
    expect(rows).toHaveLength(4)
    expect(rows[0]).toHaveTextContent('Chrome on Windows')
    expect(within(rows[0]).getByText('Portal')).toBeInTheDocument()
    expect(within(rows[0]).getByText('This device')).toBeInTheDocument()
    expect(rows[1]).toHaveTextContent('Edge on Windows')
    expect(within(rows[1]).getByText('HR app')).toBeInTheDocument()
    expect(rows[2]).toHaveTextContent('Safari on iPhone')
    expect(within(rows[2]).getByText('Team app')).toBeInTheDocument()
    expect(rows[3]).toHaveTextContent('Device not recorded')
    expect(within(rows[3]).getByText('App not recorded')).toBeInTheDocument()
    expect(within(region).getAllByText('This device')).toHaveLength(1)
    for (const r of rows) expect(r).toHaveTextContent('Last active today')
    expect(rows[1]).toHaveTextContent('Signed in 29 Oct 2026, 08:00')
    expect(region).toHaveTextContent(LAST_ACTIVE_NOTE)
    // Never an address or a session's id.
    expect(region.textContent).not.toMatch(/41\.66|sess-/)
    expect(get).toHaveBeenCalledWith('/api/profile/sessions')
  })

  it('sits after "Change your password"', async () => {
    get.mockResolvedValue(answer([THIS_ONE]))
    renderProfile()
    await section()
    const password = screen.getByRole('heading', { name: 'Change your password' })
    const devices = screen.getByRole('heading', { name: TITLE })
    expect(
      password.compareDocumentPosition(devices) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it('a long list shows five until asked, then all of it, and says when it is the 200 most recent', async () => {
    const kiosk = Array.from({ length: 199 }, (_, i) => row({ id: `kiosk-${i}` }))
    get.mockResolvedValue(answer([...kiosk.slice(0, 3), THIS_ONE, ...kiosk.slice(3)]))
    const user = userEvent.setup()
    renderProfile()
    const region = await section()

    await waitFor(() => expect(within(region).getAllByRole('listitem')).toHaveLength(5))
    expect(within(within(region).getAllByRole('listitem')[0]).getByText('This device')).toBeTruthy()
    expect(region).toHaveTextContent('Showing the 200 most recent sign-ins.')
    const more = within(region).getByRole('button', { name: 'Show all 200 sign-ins' })
    expect(more).toHaveAttribute('aria-expanded', 'false')

    await user.click(more)
    expect(within(region).getAllByRole('listitem')).toHaveLength(200)
    const fewer = within(region).getByRole('button', { name: 'Show fewer' })
    expect(fewer).toHaveAttribute('aria-expanded', 'true')
    await user.click(fewer)
    expect(within(region).getAllByRole('listitem')).toHaveLength(5)

    // The confirmation cannot know whether there are more than the server listed.
    await user.click(signOutButton())
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'This signs you out on at least 1 other device: Chrome on Windows (Portal, 199 sign-ins). You stay signed in here.'
    )
  })

  it('six rows are all shown: a list is never cut by one', async () => {
    get.mockResolvedValue(
      answer([THIS_ONE, ...Array.from({ length: 5 }, (_, i) => row({ id: `k-${i}` }))])
    )
    renderProfile()
    const region = await section()
    await waitFor(() => expect(within(region).getAllByRole('listitem')).toHaveLength(6))
    expect(within(region).queryByRole('button', { name: /Show all/ })).not.toBeInTheDocument()
    expect(region).not.toHaveTextContent('Showing the 200 most recent')
  })
})

describe('when the button cannot be pressed, it says why', () => {
  it('only this device: disabled, and the sentence is beside it and tied to it', async () => {
    get.mockResolvedValue(answer([THIS_ONE]))
    renderProfile()
    const region = await section()

    expect(
      await within(region).findByText('You are only signed in on this device.')
    ).toBeInTheDocument()
    expect(signOutButton()).toBeDisabled()
    expect(signOutButton()).toHaveAccessibleDescription('You are only signed in on this device.')
  })

  it('an empty list says the same, once, and shows no rows', async () => {
    get.mockResolvedValue(answer([]))
    renderProfile()
    const region = await section()

    expect(
      await within(region).findAllByText('You are only signed in on this device.')
    ).toHaveLength(1)
    expect(within(region).queryAllByRole('listitem')).toHaveLength(0)
    expect(signOutButton()).toBeDisabled()
  })

  it('while the list loads: disabled, "still loading"', async () => {
    get.mockReturnValue(new Promise(() => {}) as never)
    renderProfile()
    const region = await section()

    expect(within(region).getByText('The list is still loading.')).toBeInTheDocument()
    expect(signOutButton()).toBeDisabled()
    expect(signOutButton()).toHaveAccessibleDescription('The list is still loading.')
    expect(within(region).queryAllByRole('listitem')).toHaveLength(0)
  })

  it('a list that did not load: the error with Try again, and the reason; Try again loads it', async () => {
    get.mockResolvedValueOnce({ success: false, error: 'Request failed (500)' })
    const user = userEvent.setup()
    renderProfile()
    const region = await section()

    expect(
      await within(region).findByText('We could not load the list of your devices.')
    ).toBeInTheDocument()
    expect(region).not.toHaveTextContent('Request failed (500)')
    expect(signOutButton()).toBeDisabled()
    expect(signOutButton()).toHaveAccessibleDescription(
      'Nothing can be signed out until the list loads.'
    )

    get.mockResolvedValueOnce(answer([THIS_ONE, HR_EDGE]))
    await user.click(within(region).getByRole('button', { name: 'Try again' }))

    expect(await within(region).findByText('Edge on Windows')).toBeInTheDocument()
    expect(signOutButton()).toBeEnabled()
    expect(within(region).queryByText('We could not load the list of your devices.')).toBeNull()
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('this device could not be told: disabled, and it says to reload', async () => {
    get.mockResolvedValue(answer([HR_EDGE, TEAM_IPHONE], false))
    renderProfile()
    const region = await section()

    const reason =
      'We could not tell which one is this device, so nothing can be signed out. Reload the page.'
    expect(await within(region).findByText(reason)).toBeInTheDocument()
    expect(signOutButton()).toBeDisabled()
    expect(signOutButton()).toHaveAccessibleDescription(reason)
    expect(within(region).queryByText('This device')).toBeNull()
  })

  it('a button that can be pressed has no reason beside it', async () => {
    get.mockResolvedValue(answer([THIS_ONE, HR_EDGE]))
    renderProfile()
    const region = await section()
    await within(region).findByText('Edge on Windows')

    expect(signOutButton()).toBeEnabled()
    expect(signOutButton()).not.toHaveAttribute('aria-describedby')
  })
})

describe('it asks first', () => {
  it('names the other devices; with a Team-app session among them it speaks of phones and SIMs; Cancel sends nothing', async () => {
    get.mockResolvedValue(answer([THIS_ONE, HR_EDGE, TEAM_IPHONE]))
    const user = userEvent.setup()
    renderProfile()
    await within(await section()).findByText('Edge on Windows')

    await user.click(signOutButton())
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Sign out your other devices?')).toBeInTheDocument()
    expect(dialog).toHaveTextContent(
      `This signs you out on 2 other devices: Edge on Windows (HR app) and Safari on iPhone (Team app). You stay signed in here. ${PHONES}`
    )
    expect(within(dialog).getByRole('button', { name: 'Sign out other devices' })).toBeTruthy()

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(remove).not.toHaveBeenCalled()
    expect(signOutButton()).toBeEnabled()
  })

  it('no Team-app session, and a role that does not use the Team app: not a word about phones', async () => {
    get.mockResolvedValue(answer([THIS_ONE, HR_EDGE, OLD]))
    const user = userEvent.setup()
    renderProfile(doctor)
    await within(await section()).findByText('Edge on Windows')

    await user.click(signOutButton())
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent(
      'This signs you out on 2 other devices: Edge on Windows (HR app) and Device not recorded (App not recorded). You stay signed in here.'
    )
    expect(dialog.textContent).not.toMatch(/phone|text code|SIM/)
  })

  it('a role that uses the Team app hears about phones even with no Team-app session listed', async () => {
    get.mockResolvedValue(answer([THIS_ONE, HR_EDGE]))
    const user = userEvent.setup()
    renderProfile(receptionist)
    await within(await section()).findByText('Edge on Windows')

    await user.click(signOutButton())
    expect(await screen.findByRole('dialog')).toHaveTextContent(PHONES)
  })
})

describe('afterwards', () => {
  it('success: the polite line (and no toast saying it again), and the list refreshed to this device alone', async () => {
    get
      .mockResolvedValueOnce(answer([THIS_ONE, HR_EDGE, TEAM_IPHONE]))
      .mockResolvedValue(answer([THIS_ONE]))
    remove.mockResolvedValue({ success: true, data: { sessionsEnded: 2 } })
    const user = userEvent.setup()
    renderProfile()
    const region = await section()
    await within(region).findByText('Edge on Windows')

    await pressAndAnswer(user, true)

    await waitFor(() =>
      expect(politeLine(region)).toHaveTextContent('Signed out of 2 other devices.')
    )
    expect(remove).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledWith('/api/profile/sessions/others')
    // UX-33: the sentence is announced once, by the line under the button.
    expect(toast.success).not.toHaveBeenCalled()
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(within(region).getAllByRole('listitem')).toHaveLength(1))
    expect(within(region).queryByText('Edge on Windows')).toBeNull()
    expect(signOutButton()).toBeDisabled()
    expect(signOutButton()).toHaveAccessibleDescription('You are only signed in on this device.')
  })

  it('one device: singular', async () => {
    get.mockResolvedValueOnce(answer([THIS_ONE, HR_EDGE])).mockResolvedValue(answer([THIS_ONE]))
    remove.mockResolvedValue({ success: true, data: { sessionsEnded: 1 } })
    const user = userEvent.setup()
    renderProfile()
    const region = await section()
    await within(region).findByText('Edge on Windows')

    await pressAndAnswer(user, true)

    await waitFor(() =>
      expect(politeLine(region)).toHaveTextContent('Signed out of 1 other device.')
    )
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('failure: a plain sentence, never what the browser or the server said; no toast; the button stays usable', async () => {
    get.mockResolvedValue(answer([THIS_ONE, HR_EDGE]))
    remove.mockResolvedValue({ success: false, error: 'Request failed (500)' })
    const user = userEvent.setup()
    renderProfile()
    const region = await section()
    await within(region).findByText('Edge on Windows')

    await pressAndAnswer(user, true)

    await waitFor(() =>
      expect(politeLine(region)).toHaveTextContent(
        'Your other devices could not be signed out. Check your connection and try again.'
      )
    )
    expect(region).not.toHaveTextContent('Request failed (500)')
    expect(toast.success).not.toHaveBeenCalled()
    await waitFor(() => expect(signOutButton()).toBeEnabled())
    expect(within(region).getByText('Edge on Windows')).toBeInTheDocument()
  })

  it('when the server cannot tell which one is this device, it says to reload', async () => {
    get.mockResolvedValue(answer([THIS_ONE, HR_EDGE]))
    remove.mockResolvedValue({
      success: false,
      code: 'CURRENT_SESSION_UNKNOWN',
      error: 'Could not tell which session you are using now',
    })
    const user = userEvent.setup()
    renderProfile()
    const region = await section()
    await within(region).findByText('Edge on Windows')

    await pressAndAnswer(user, true)

    await waitFor(() =>
      expect(politeLine(region)).toHaveTextContent(
        'We could not tell which one is this device, so nothing was signed out. Reload the page and try again.'
      )
    )
  })

  it('a double press asks once and sends once; while it is on its way the button waits', async () => {
    get.mockResolvedValueOnce(answer([THIS_ONE, HR_EDGE])).mockResolvedValue(answer([THIS_ONE]))
    let finish!: (value: unknown) => void
    remove.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }) as never
    )
    const user = userEvent.setup()
    renderProfile()
    const region = await section()
    await within(region).findByText('Edge on Windows')

    // Two presses on the button before anything else happens (the open dialog then hides the
    // page from queries, so the same element is pressed twice).
    const button = signOutButton()
    fireEvent.click(button)
    fireEvent.click(button)
    const dialog = await screen.findByRole('dialog')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    await user.click(within(dialog).getByRole('button', { name: 'Sign out other devices' }))

    await waitFor(() => expect(remove).toHaveBeenCalledTimes(1))
    const busy = await screen.findByRole('button', { name: 'Signing out…' })
    expect(busy).toBeDisabled()
    fireEvent.click(busy)
    fireEvent.click(busy)

    await act(async () => {
      finish({ success: true, data: { sessionsEnded: 1 } })
    })
    await waitFor(() =>
      expect(politeLine(region)).toHaveTextContent('Signed out of 1 other device.')
    )
    expect(remove).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

// UX-33 and UX-20: what a screen reader hears while the list loads and after "Sign out my other
// devices", where keyboard focus goes when the button is spent, and what the counts are called.
describe('announcements and focus', () => {
  it('while the list loads, a screen reader is told so, in text that is not shown', async () => {
    get.mockReturnValue(new Promise(() => {}) as never)
    renderProfile()
    const region = await section()

    const note = within(region).getByText('Loading your devices')
    expect(note).toHaveClass('sr-only')
    // Gone once the list is there.
  })

  it('the loading note leaves when the list arrives', async () => {
    get.mockResolvedValue(answer([THIS_ONE]))
    renderProfile()
    const region = await section()
    await within(region).findByText('Chrome on Windows')
    expect(within(region).queryByText('Loading your devices')).toBeNull()
  })

  it('afterwards, focus moves to the section heading when the button has nothing left to do', async () => {
    get.mockResolvedValueOnce(answer([THIS_ONE, HR_EDGE])).mockResolvedValue(answer([THIS_ONE]))
    remove.mockResolvedValue({ success: true, data: { sessionsEnded: 1 } })
    const user = userEvent.setup()
    renderProfile()
    const region = await section()
    await within(region).findByText('Edge on Windows')

    await pressAndAnswer(user, true)

    const heading = within(region).getByRole('heading', { name: TITLE })
    await waitFor(() =>
      expect(politeLine(region)).toHaveTextContent('Signed out of 1 other device.')
    )
    await waitFor(() => expect(heading).toHaveFocus())
    expect(heading).toHaveAttribute('tabindex', '-1')
    // The button is spent (only this device is left), so focus is not left on a dead control.
    expect(signOutButton()).toBeDisabled()
  })

  it('after a failure the button can be pressed again, so focus goes back to it', async () => {
    get.mockResolvedValue(answer([THIS_ONE, HR_EDGE]))
    remove.mockResolvedValue({ success: false, error: 'Request failed (500)' })
    const user = userEvent.setup()
    renderProfile()
    const region = await section()
    await within(region).findByText('Edge on Windows')

    await pressAndAnswer(user, true)

    await waitFor(() => expect(politeLine(region)).toHaveTextContent('could not be signed out'))
    await waitFor(() => expect(signOutButton()).toHaveFocus())
    expect(signOutButton()).toBeEnabled()
  })

  it('counts devices, not sign-ins: three sign-ins on one computer and a phone are two devices', async () => {
    const hrOne = row({ id: 'hr-1', app: 'hr', userAgent: EDGE_WINDOWS })
    const hrTwo = row({ id: 'hr-2', app: 'hr', userAgent: EDGE_WINDOWS })
    const hrThree = row({ id: 'hr-3', app: 'hr', userAgent: EDGE_WINDOWS })
    get
      .mockResolvedValueOnce(answer([THIS_ONE, hrOne, hrTwo, hrThree, TEAM_IPHONE]))
      .mockResolvedValue(answer([THIS_ONE]))
    remove.mockResolvedValue({ success: true, data: { sessionsEnded: 4 } })
    const user = userEvent.setup()
    renderProfile()
    const region = await section()
    await within(region).findByText('Safari on iPhone')

    await user.click(signOutButton())
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'This signs you out on 2 other devices: Edge on Windows (HR app, 3 sign-ins) and Safari on iPhone (Team app).'
    )
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Sign out other devices' })
    )

    await waitFor(() =>
      expect(politeLine(region)).toHaveTextContent('Signed out of 2 other devices.')
    )
  })
})

// The block on its own, with the page's confirmation and sign-out replaced by ones the test answers
// when it chooses: how many times each is asked for is then visible.
describe('the block: presses while it asks, or while it is on its way, do nothing', () => {
  const own = (over: Partial<OwnSession>): OwnSession => ({
    id: 'x',
    app: 'portal',
    userAgent: CHROME_WINDOWS,
    createdAt: '2026-10-29T08:00:00.000Z',
    lastActiveAt: new Date().toISOString(),
    isCurrent: false,
    ...over,
  })

  it('asks once and sends once, however often it is pressed', async () => {
    let agree!: (yes: boolean) => void
    const confirm = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          agree = resolve
        })
    )
    let finish!: (outcome: SignOutOthersOutcome) => void
    const onSignOutOthers = vi.fn(
      () =>
        new Promise<SignOutOthersOutcome>((resolve) => {
          finish = resolve
        })
    )
    render(
      <SignedInDevices
        devices={{
          sessions: [own({ id: 'this', isCurrent: true }), own({ id: 'hr', app: 'hr' })],
          currentKnown: true,
        }}
        error={false}
        onRetry={vi.fn()}
        onSignOutOthers={onSignOutOthers}
        confirm={confirm}
        usesTeamApp={false}
      />
    )
    const button = screen.getByRole('button', { name: BUTTON })

    fireEvent.click(button)
    fireEvent.click(button)
    fireEvent.click(button)
    expect(confirm).toHaveBeenCalledTimes(1)

    await act(async () => {
      agree(true)
    })
    expect(onSignOutOthers).toHaveBeenCalledTimes(1)
    expect(button).toBeDisabled()
    expect(button).toHaveTextContent('Signing out…')
    fireEvent.click(button)
    fireEvent.click(button)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(onSignOutOthers).toHaveBeenCalledTimes(1)

    await act(async () => {
      finish({ ok: true, sessionsEnded: 1 })
    })
    expect(screen.getByText('Signed out of 1 other device.')).toBeInTheDocument()
    expect(onSignOutOthers).toHaveBeenCalledTimes(1)
  })

  it('a "no" sends nothing, and the button can be pressed again', async () => {
    const confirm = vi.fn(async () => false)
    const onSignOutOthers = vi.fn(
      async (): Promise<SignOutOthersOutcome> => ({
        ok: true,
        sessionsEnded: 1,
      })
    )
    render(
      <SignedInDevices
        devices={{
          sessions: [own({ id: 'this', isCurrent: true }), own({ id: 'hr', app: 'hr' })],
          currentKnown: true,
        }}
        error={false}
        onRetry={vi.fn()}
        onSignOutOthers={onSignOutOthers}
        confirm={confirm}
        usesTeamApp={false}
      />
    )
    const button = screen.getByRole('button', { name: BUTTON })

    await act(async () => {
      fireEvent.click(button)
    })
    await act(async () => {
      fireEvent.click(button)
    })
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(onSignOutOthers).not.toHaveBeenCalled()
    expect(button).toBeEnabled()
  })
})
