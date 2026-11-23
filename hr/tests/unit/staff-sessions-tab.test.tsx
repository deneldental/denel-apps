// @vitest-environment jsdom
/**
 * The staff page's Sessions tab, in the browser (T1 / 6-6).
 *
 * `staff-sessions-tab-source.test.ts` reads the component's code and `staff-sessions.test.ts` tests
 * the decisions it asks (`session-display.ts`); neither shows what a person at the keyboard meets.
 * This renders the tab and pins what is on screen: which controls are there for which viewer, the
 * refusal written where a control is not offered, the address hidden where the server leaves it
 * out, and what a sign-out asks, does and says.
 */
import { ELEVATED_NO_ROLE, LOGIN_ACTION_REFUSALS } from '@denel/rbac'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/staff', () => ({
  getStaffSessions: vi.fn(),
  revokeStaffSession: vi.fn(),
  revokeAllStaffSessions: vi.fn(),
}))
vi.mock('@/lib/auth', () => ({ useAuth: vi.fn() }))
vi.mock('@/shared/hooks/use-permissions', () => ({ usePermissions: vi.fn() }))

import { StaffSessionsTab } from '@/features/staff/components/staff-sessions-tab'
import {
  describeDevice,
  sessionsIntro,
  signedOutEverywhereMessage,
  signedOutOneMessage,
  signOutEverywhereConfirmation,
  signOutOneConfirmation,
} from '@/features/staff/session-display'
import {
  getStaffSessions,
  revokeAllStaffSessions,
  revokeStaffSession,
  type StaffSession,
} from '@/lib/actions/staff'
import { useAuth } from '@/lib/auth'
import { usePermissions } from '@/shared/hooks/use-permissions'

const getSessions = vi.mocked(getStaffSessions)
const revokeOne = vi.mocked(revokeStaffSession)
const revokeAll = vi.mocked(revokeAllStaffSessions)
const auth = vi.mocked(useAuth)
const permissions = vi.mocked(usePermissions)

const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
const FIREFOX_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:131.0) Gecko/20100101 Firefox/131.0'

const hoursAgo = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString()
const session = (over: Partial<StaffSession> & { id: string }): StaffSession => ({
  app: 'portal',
  userAgent: CHROME_WINDOWS,
  ipAddress: '203.0.113.5',
  createdAt: hoursAgo(72),
  lastActiveAt: hoursAgo(2),
  expiresAt: hoursAgo(-24 * 30),
  isCurrent: false,
  ...over,
})
const PORTAL = session({ id: 's-portal' })
const TEAM_PHONE = session({
  id: 's-team',
  app: 'pwa',
  userAgent: SAFARI_IPHONE,
  ipAddress: '203.0.113.9',
})
const HR_OWN = session({ id: 's-hr', app: 'hr', userAgent: FIREFOX_MAC, isCurrent: true })

const ADMIN = { isAdmin: true, grants: [] as string[] }
const HR_ADMIN = { isAdmin: false, grants: ['staff:update'] }
const READ_ONLY = { isAdmin: false, grants: ['staff:read'] }

function viewAs(
  who: { isAdmin: boolean; grants: string[] },
  options: { userId?: string; loading?: boolean } = {}
) {
  auth.mockReturnValue({ user: { id: options.userId ?? 'viewer-1' } } as never)
  permissions.mockReturnValue({
    isAdmin: who.isAdmin,
    isLoading: options.loading ?? false,
    hasPermission: (module: string, action: string) =>
      who.isAdmin || who.grants.includes(`${module}:${action}`),
  } as never)
}

function renderTab(
  over: Partial<{
    targetRole: string | null
    targetUserId: string | null
    staffName: string
  }> = {}
) {
  return render(
    <StaffSessionsTab
      staffId="staff-1"
      staffName={over.staffName ?? 'Ama Owusu'}
      targetRole={over.targetRole === undefined ? 'receptionist' : over.targetRole}
      targetUserId={over.targetUserId === undefined ? 'user-target' : over.targetUserId}
    />
  )
}

const list = (...rows: StaffSession[]) =>
  getSessions.mockResolvedValue({ success: true, data: rows, error: undefined, code: undefined })

const signOutButton = (device: string, app: string) =>
  screen.queryByRole('button', { name: `Sign out ${device} (${app})` })

beforeEach(() => {
  vi.clearAllMocks()
  viewAs(ADMIN)
})

describe('an Administrator looking at someone else', () => {
  it('offers Sign out on each device and Sign out everywhere, with the intro, the app and the address', async () => {
    list(PORTAL, TEAM_PHONE)
    renderTab()

    expect(await screen.findByText('Chrome on Windows')).toBeInTheDocument()
    expect(screen.getByText(sessionsIntro('Ama Owusu', false))).toBeInTheDocument()
    expect(signOutButton('Chrome on Windows', 'Portal')).toBeEnabled()
    expect(signOutButton(describeDevice(SAFARI_IPHONE).label, 'Team app')).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Sign out everywhere' })).toBeEnabled()
    expect(screen.getByText('Network address: 203.0.113.5')).toBeInTheDocument()
    expect(getSessions).toHaveBeenCalledWith('staff-1')
  })

  it('asks first, naming the device; Cancel ends nothing', async () => {
    list(PORTAL)
    renderTab()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /^Sign out Chrome on Windows/ }))

    const ask = signOutOneConfirmation({
      personName: 'Ama Owusu',
      device: describeDevice(CHROME_WINDOWS),
      app: 'portal',
      viewingSelf: false,
      usesTeamApp: true,
    })
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(ask.title)).toBeInTheDocument()
    expect(within(dialog).getByText(ask.description)).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    expect(revokeOne).not.toHaveBeenCalled()
    expect(screen.getByText('Chrome on Windows')).toBeInTheDocument()
  })

  it('signs one device out, says so once, and the row is gone while the others stay', async () => {
    list(PORTAL, TEAM_PHONE)
    revokeOne.mockResolvedValue({ success: true, data: { trustedDevicesCleared: false } } as never)
    renderTab()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /^Sign out Chrome on Windows/ }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Sign out' }))

    await waitFor(() => expect(revokeOne).toHaveBeenCalledWith('staff-1', 's-portal'))
    const said = signedOutOneMessage({
      personName: 'Ama Owusu',
      device: describeDevice(CHROME_WINDOWS),
      viewingSelf: false,
      trustedDevicesCleared: false,
    })
    expect(await screen.findByText(said)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(said)
    expect(signOutButton('Chrome on Windows', 'Portal')).not.toBeInTheDocument()
    expect(signOutButton(describeDevice(SAFARI_IPHONE).label, 'Team app')).toBeInTheDocument()
  })

  it('says what the server answered when a sign-out is refused, and reads the list again', async () => {
    list(PORTAL)
    revokeOne.mockResolvedValue({
      success: false,
      error: 'That device is already signed out.',
    } as never)
    renderTab()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /^Sign out Chrome on Windows/ }))
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Sign out' })
    )

    expect(await screen.findByText('That device is already signed out.')).toBeInTheDocument()
    await waitFor(() => expect(getSessions).toHaveBeenCalledTimes(2))
  })

  it('signs everyone out after asking, and says how many devices', async () => {
    list(PORTAL, TEAM_PHONE)
    revokeAll.mockResolvedValue({ success: true, data: { sessionsEnded: 2 } } as never)
    renderTab()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Sign out everywhere' }))
    const ask = signOutEverywhereConfirmation({
      personName: 'Ama Owusu',
      viewingSelf: false,
      usesTeamApp: true,
    })
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(ask.title)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: ask.confirmLabel }))

    await waitFor(() => expect(revokeAll).toHaveBeenCalledWith('staff-1'))
    const said = signedOutEverywhereMessage({
      personName: 'Ama Owusu',
      sessionsEnded: 2,
      devices: 2,
      viewingSelf: false,
      usesTeamApp: true,
    })
    expect(await screen.findByText(said)).toBeInTheDocument()
  })

  it('while one sign-out is working every sign-out control waits', async () => {
    list(PORTAL, TEAM_PHONE)
    let finish: (value: unknown) => void = () => {}
    revokeOne.mockReturnValue(new Promise((resolve) => (finish = resolve)) as never)
    renderTab()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /^Sign out Chrome on Windows/ }))
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Sign out' })
    )

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Sign out everywhere' })).toBeDisabled()
    )
    expect(signOutButton(describeDevice(SAFARI_IPHONE).label, 'Team app')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Refresh list' })).toBeDisabled()

    finish({ success: true, data: { trustedDevicesCleared: false } })
    await waitFor(() =>
      expect(signOutButton(describeDevice(SAFARI_IPHONE).label, 'Team app')).toBeEnabled()
    )
  })
})

describe('an HR administrator, who may sign out Staff, Receptionist, Lab Technician or no role only', () => {
  it.each(['receptionist', 'staff', 'lab_technician', null])('may sign out a %s', async (role) => {
    viewAs(HR_ADMIN)
    list(PORTAL)
    renderTab({ targetRole: role })

    expect(await screen.findByText('Chrome on Windows')).toBeInTheDocument()
    expect(signOutButton('Chrome on Windows', 'Portal')).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Sign out everywhere' })).toBeEnabled()
    expect(screen.queryByText(LOGIN_ACTION_REFUSALS.signOut)).not.toBeInTheDocument()
  })

  it.each([
    'admin',
    'doctor',
    'hr_admin',
    'external_trainer',
  ])('is refused for a %s: no control, the refusal written, the address hidden', async (role) => {
    viewAs(HR_ADMIN)
    list(PORTAL, TEAM_PHONE)
    renderTab({ targetRole: role })

    expect(await screen.findByText('Chrome on Windows')).toBeInTheDocument()
    expect(signOutButton('Chrome on Windows', 'Portal')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Sign out/ })).not.toBeInTheDocument()
    // The refusal under the title, and on each row.
    expect(screen.getAllByText(LOGIN_ACTION_REFUSALS.signOut).length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('Network address: Hidden')).toHaveLength(2)
    expect(screen.queryByText('Network address: 203.0.113.5')).not.toBeInTheDocument()
  })

  it('a login with extras an Administrator gave it is judged as one (the sentinel), so HR is refused', async () => {
    viewAs(HR_ADMIN)
    list(PORTAL)
    renderTab({ targetRole: ELEVATED_NO_ROLE })

    expect(await screen.findByText('Chrome on Windows')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Sign out/ })).not.toBeInTheDocument()
  })
})

describe('someone who may not sign people out', () => {
  it('can look: no controls, and the reason written under the title', async () => {
    viewAs(READ_ONLY)
    list(PORTAL)
    renderTab()

    expect(await screen.findByText('Chrome on Windows')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Sign out/ })).not.toBeInTheDocument()
    expect(screen.getAllByText('You can look, but not sign people out.').length).toBeGreaterThan(0)
  })

  it('is offered nothing while their permissions are still loading (and no refusal is shown yet)', async () => {
    viewAs(HR_ADMIN, { loading: true })
    list(PORTAL)
    renderTab({ targetRole: 'admin' })

    expect(await screen.findByText('Chrome on Windows')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Sign out/ })).not.toBeInTheDocument()
    expect(screen.queryByText(LOGIN_ACTION_REFUSALS.signOut)).not.toBeInTheDocument()
  })
})

describe('on their own record', () => {
  it('the device in use is marked and never ended from here; the other devices can be; the button keeps this session', async () => {
    viewAs(ADMIN, { userId: 'user-target' })
    list(HR_OWN, PORTAL)
    renderTab()

    expect(await screen.findByText('This device')).toBeInTheDocument()
    expect(
      screen.getByText('You are using this device now. To end it, sign out from your menu.')
    ).toBeInTheDocument()
    expect(signOutButton(describeDevice(FIREFOX_MAC).label, 'HR app')).not.toBeInTheDocument()
    expect(signOutButton('Chrome on Windows', 'Portal')).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Sign out my other devices' })).toBeEnabled()
    // Your own address is yours to see.
    expect(screen.queryByText('Network address: Hidden')).not.toBeInTheDocument()
  })

  it('an HR administrator is sent to My profile, and still sees their own addresses', async () => {
    viewAs(HR_ADMIN, { userId: 'user-target' })
    list(HR_OWN, PORTAL)
    renderTab({ targetRole: 'hr_admin' })

    expect(await screen.findByText('This device')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Sign out/ })).not.toBeInTheDocument()
    expect(screen.getAllByText(/use My profile\.$/).length).toBeGreaterThan(0)
    expect(screen.queryByText('Network address: Hidden')).not.toBeInTheDocument()
    expect(screen.getAllByText('Network address: 203.0.113.5').length).toBeGreaterThan(0)
  })
})

describe('when there is nothing to show', () => {
  it('a person with no login has nowhere to be signed in, and nothing to click', async () => {
    list()
    renderTab({ targetUserId: null })

    expect(
      await screen.findByText('Ama Owusu has no login yet, so there is nowhere to be signed in.')
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sign out everywhere' })).not.toBeInTheDocument()
  })

  it('a person signed in nowhere is told so', async () => {
    list()
    renderTab()

    expect(await screen.findByText('Not signed in anywhere right now.')).toBeInTheDocument()
  })

  it('a refusal to list is told in a sentence, with no Try again (it would be refused again)', async () => {
    getSessions.mockResolvedValue({
      success: false,
      data: [],
      error: 'Forbidden',
      code: 'NOT_ALLOWED',
    })
    renderTab()

    expect(
      await screen.findByText("You are not allowed to see this person's devices.")
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })

  it('any other failure can be tried again, and Try again reads the list again', async () => {
    getSessions.mockResolvedValueOnce({ success: false, data: [], error: 'boom', code: undefined })
    renderTab()
    const user = userEvent.setup()

    expect(await screen.findByText('Could not load the signed-in devices.')).toBeInTheDocument()
    list(PORTAL)
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByText('Chrome on Windows')).toBeInTheDocument()
    expect(getSessions).toHaveBeenCalledTimes(2)
  })
})
