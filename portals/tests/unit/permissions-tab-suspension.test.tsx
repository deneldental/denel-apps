/**
 * The Access tab's Offboard says why a login is suspended (Task 4.8, fix round 1).
 *
 * The tab (on a specialist's page) read the login's `banned` flag as "Already offboarded" and
 * disabled Offboard. But deactivating a staff record or a specialist suspends the login too, so a
 * deactivated doctor was shown as offboarded — and could not be offboarded when they left. The
 * server now says why, in one sentence (`suspension`, never the stored reason): only an offboarded
 * login reads "Already offboarded" and has nothing left to offboard; any other suspension is said
 * as it is, and Offboard stays available.
 */
import { LOGIN_SUSPENSION_SENTENCES } from '@denel/rbac'
import { screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PermissionsProvider } from '@/lib/permissions-context'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/actions/access-management', () => ({
  getUserPermissions: vi.fn(),
  offboardStaff: vi.fn(),
}))
// The tab asks who is looking (Offboard is never offered on your own account): an Administrator
// who is somebody else than the person whose tab this is.
vi.mock('@/lib/auth-client', () => ({
  authClient: {
    getSession: vi.fn().mockResolvedValue({ data: { user: { id: 'login-admin' } }, error: null }),
  },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { PermissionsTab } from '@/features/staff/components/permissions-tab'
import { getUserPermissions, type UserPermissions } from '@/lib/actions/access-management'

const ADMINISTRATOR = { roleId: 'admin', isAdmin: true, scopes: ['portal'], accessibleModules: [] }

function withLogin(user: Partial<UserPermissions['user']>) {
  vi.mocked(getUserPermissions).mockResolvedValue({
    success: true,
    data: {
      user: {
        id: 'login-ama',
        name: 'Dr Ama Owusu',
        email: 'ama@clinic.test',
        roleId: 'doctor',
        role: 'doctor',
        banned: false,
        suspension: null,
        ...user,
      },
      adminBypass: false,
      bundles: [],
      permissions: [],
      scopes: { portal: true, pwa: false },
    },
  })
  renderWithRouter(
    <PermissionsProvider value={ADMINISTRATOR}>
      <PermissionsTab userId="login-ama" staffName="Dr Ama Owusu" />
    </PermissionsProvider>
  )
}

/** The Offboard button, once the permissions have loaded (before that it is always "Offboard staff member"). */
async function offboard() {
  await screen.findByText('No permissions assigned.')
  return screen.getByRole('button', { name: /Offboard staff member|Already offboarded/ })
}

/** Offboard is offered once the tab knows who is looking: an Administrator, on somebody else. */
async function offered() {
  const button = await offboard()
  await waitFor(() => expect(button).toBeEnabled())
  return button
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('the Offboard danger zone', () => {
  it('a login that is not suspended: Offboard is offered, nothing is said about a suspension', async () => {
    withLogin({})
    expect(await offered()).toHaveTextContent('Offboard staff member')
    expect(screen.queryByText(/Cannot sign in|Already offboarded/)).toBeNull()
  })

  it('an offboarded login: "Already offboarded", and nothing left to offboard', async () => {
    withLogin({ banned: true, suspension: LOGIN_SUSPENSION_SENTENCES.offboarded })
    const button = await offboard()
    expect(button).toHaveTextContent('Already offboarded')
    expect(button).toBeDisabled()
  })

  it.each([
    ['the staff record was deactivated', LOGIN_SUSPENSION_SENTENCES.staffRecord],
    ['the specialist was deactivated', LOGIN_SUSPENSION_SENTENCES.specialist],
    ['someone else suspended it', LOGIN_SUSPENSION_SENTENCES.other],
  ])('a login closed because %s says so — and Offboard stays available', async (_why, sentence) => {
    withLogin({ banned: true, suspension: sentence })
    expect(await screen.findByText(sentence)).toBeInTheDocument()
    const button = await offered()
    expect(button).toHaveTextContent('Offboard staff member')
    expect(screen.queryByText('Already offboarded')).toBeNull()
  })

  it('a server that does not say why yet: a closed login reads "the login is deactivated", never "Already offboarded"', async () => {
    withLogin({ banned: true, suspension: undefined })
    expect(await screen.findByText(LOGIN_SUSPENSION_SENTENCES.other)).toBeInTheDocument()
    expect(await offered()).toBeEnabled()
    expect(screen.queryByText('Already offboarded')).toBeNull()
  })
})
