/**
 * The Access tab on a specialist's page (portal): what the person can do, and Offboard
 * (fix batch F2a, UX-15, UX-21 and UX-23).
 *
 * The portal's Offboard was never brought in line with the HR app's: the button was open to everyone,
 * including your own account and people who are not Administrators; the card said "Unsets the role,
 * revokes portal and Team app access, bans the account, and soft-deletes the staff record"; the
 * dialog never said what would happen or that it cannot be undone; a failure was a toast; and the
 * list of what the person can do printed module ids (`financial_records`). It now uses the same
 * decision as the HR app (`offboardRule`, in `@denel/rbac`), the same plain words, and keeps a
 * failure inside the dialog.
 */
import { ADMINISTRATOR_NOT_CHECKED } from '@denel/rbac'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PermissionsProvider } from '@/lib/permissions-context'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/actions/access-management', () => ({
  getUserPermissions: vi.fn(),
  offboardStaff: vi.fn(),
}))
vi.mock('@/lib/auth-client', () => ({ authClient: { getSession: vi.fn() } }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { PermissionsTab } from '@/features/staff/components/permissions-tab'
import {
  getUserPermissions,
  offboardStaff,
  type UserPermissions,
} from '@/lib/actions/access-management'
import { authClient } from '@/lib/auth-client'

const getSession = vi.mocked(authClient.getSession) as unknown as ReturnType<typeof vi.fn>

const ADMIN = { roleId: 'admin', isAdmin: true, scopes: ['portal'], accessibleModules: [] }
const RECEPTIONIST = {
  roleId: 'receptionist',
  isAdmin: false,
  scopes: ['portal'],
  accessibleModules: ['patients'],
  permissions: { patients: ['read'] },
}

function signedInAs(id: string) {
  getSession.mockResolvedValue({ data: { user: { id } }, error: null })
}

function permissionsOf(over: Partial<UserPermissions> = {}) {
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
      },
      adminBypass: false,
      bundles: [],
      permissions: [],
      scopes: { portal: true, pwa: false },
      ...over,
    },
  })
}

function renderTab(
  viewer: typeof ADMIN | typeof RECEPTIONIST = ADMIN,
  props: { userId?: string; onChanged?: () => void } = {}
) {
  return renderWithRouter(
    <PermissionsProvider value={viewer}>
      <PermissionsTab
        userId={props.userId ?? 'login-ama'}
        staffName="Dr Ama Owusu"
        onChanged={props.onChanged}
      />
    </PermissionsProvider>
  )
}

const offboardButton = () => screen.getByRole('button', { name: /Offboard staff member/ })

afterEach(() => vi.clearAllMocks())

describe('Offboard — who is offered it, and why not', () => {
  it('your own account: the button is disabled and the reason is written beside it', async () => {
    signedInAs('login-ama')
    permissionsOf()
    renderTab(ADMIN, { userId: 'login-ama' })

    expect(await screen.findByText('You cannot offboard yourself.')).toBeVisible()
    expect(offboardButton()).toBeDisabled()
  })

  it('someone who is not an Administrator: disabled, with the reason written', async () => {
    signedInAs('login-reception')
    permissionsOf()
    renderTab(RECEPTIONIST)

    expect(await screen.findByText('Only an Administrator can offboard someone.')).toBeVisible()
    expect(offboardButton()).toBeDisabled()
  })

  it('an Administrator, on somebody else: enabled, and nothing is said against it', async () => {
    signedInAs('login-admin')
    permissionsOf()
    renderTab(ADMIN)

    await waitFor(() => expect(offboardButton()).toBeEnabled())
    expect(
      screen.queryByText(/You cannot offboard yourself|Only an Administrator can offboard/)
    ).toBeNull()
  })

  it('until the viewer is known the button waits, and says nothing it cannot be sure of', async () => {
    getSession.mockReturnValue(new Promise(() => {}))
    permissionsOf()
    renderTab(ADMIN)

    await screen.findByText('No permissions assigned.')
    expect(offboardButton()).toBeDisabled()
    expect(
      screen.queryByText(/You cannot offboard yourself|Only an Administrator can offboard/)
    ).toBeNull()
  })

  it('if the session cannot be read the server still decides: the button is not stuck disabled', async () => {
    getSession.mockRejectedValue(new Error('offline'))
    permissionsOf()
    renderTab(ADMIN)

    await waitFor(() => expect(offboardButton()).toBeEnabled())
  })

  it('an offboarded login has nothing left to offboard', async () => {
    signedInAs('login-admin')
    permissionsOf({
      user: {
        id: 'login-ama',
        name: 'Dr Ama Owusu',
        email: 'ama@clinic.test',
        roleId: null,
        role: null,
        banned: true,
        suspension: 'Already offboarded',
      },
    })
    renderTab(ADMIN)

    const button = await screen.findByRole('button', { name: 'Already offboarded' })
    expect(button).toBeDisabled()
  })
})

describe('Offboard — what it says, and what a failure looks like', () => {
  async function openDialog(user: ReturnType<typeof userEvent.setup>) {
    signedInAs('login-admin')
    permissionsOf()
    const onChanged = vi.fn()
    renderTab(ADMIN, { onChanged })
    await waitFor(() => expect(offboardButton()).toBeEnabled())
    await user.click(offboardButton())
    return { dialog: await screen.findByRole('dialog'), onChanged }
  }

  it('the card says what is true in plain words, and no developer words', async () => {
    signedInAs('login-admin')
    permissionsOf()
    renderTab(ADMIN)
    await screen.findByText('No permissions assigned.')

    const text = document.body.textContent ?? ''
    expect(text).toContain('For someone who has left the clinic.')
    expect(text).not.toMatch(/\bbans?\b|banned|suspend|soft-delete|Unsets the role|transaction/i)
  })

  it('the dialog asks a question and says what will happen and that it cannot be undone from the app', async () => {
    const user = userEvent.setup()
    const { dialog } = await openDialog(user)

    expect(within(dialog).getByRole('heading', { name: 'Offboard Dr Ama Owusu?' })).toBeVisible()
    expect(dialog).toHaveTextContent(
      'Their role and app access are removed, they are signed out everywhere and cannot sign in again, and they are taken off the booking list. This cannot be undone from the app.'
    )
    expect(dialog.textContent).not.toMatch(/Captured on the audit log for compliance/)
    expect(within(dialog).getByRole('button', { name: 'Offboard' })).toBeDisabled()
  })

  it('needs a reason of at least three characters, and says where it goes', async () => {
    const user = userEvent.setup()
    const { dialog } = await openDialog(user)
    const reason = within(dialog).getByLabelText('Reason')
    expect(reason).toHaveAccessibleDescription(
      'Required, at least 3 characters. It is kept in the audit log.'
    )

    await user.type(reason, 'ab')
    expect(within(dialog).getByRole('button', { name: 'Offboard' })).toBeDisabled()
    await user.type(reason, 'c')
    expect(within(dialog).getByRole('button', { name: 'Offboard' })).toBeEnabled()
  })

  it('offboards with the reason, tells the administrator, and asks the page to refresh', async () => {
    vi.mocked(offboardStaff).mockResolvedValue({ success: true } as never)
    const user = userEvent.setup()
    const { dialog, onChanged } = await openDialog(user)

    await user.type(within(dialog).getByLabelText('Reason'), '  Resigned; equipment returned.  ')
    await user.click(within(dialog).getByRole('button', { name: 'Offboard' }))

    await waitFor(() =>
      expect(offboardStaff).toHaveBeenCalledWith('login-ama', 'Resigned; equipment returned.')
    )
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(toast.success).toHaveBeenCalledWith('Dr Ama Owusu offboarded.')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('a failure is written inside the dialog, which stays open; nothing is toasted', async () => {
    vi.mocked(offboardStaff).mockResolvedValue({
      success: false,
      error: 'You cannot offboard yourself.',
    } as never)
    const user = userEvent.setup()
    const { dialog, onChanged } = await openDialog(user)

    await user.type(within(dialog).getByLabelText('Reason'), 'Resigned')
    await user.click(within(dialog).getByRole('button', { name: 'Offboard' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'You cannot offboard yourself.'
    )
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(toast.error).not.toHaveBeenCalled()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('a failure with no sentence from the server says what to do next', async () => {
    vi.mocked(offboardStaff).mockResolvedValue({ success: false } as never)
    const user = userEvent.setup()
    const { dialog } = await openDialog(user)

    await user.type(within(dialog).getByLabelText('Reason'), 'Resigned')
    await user.click(within(dialog).getByRole('button', { name: 'Offboard' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not offboard this person. Try again.'
    )
  })

  it('Cancel closes without sending, and the next time it opens it is empty', async () => {
    const user = userEvent.setup()
    const { dialog } = await openDialog(user)
    await user.type(within(dialog).getByLabelText('Reason'), 'Resigned')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(offboardStaff).not.toHaveBeenCalled()

    await user.click(offboardButton())
    expect(within(await screen.findByRole('dialog')).getByLabelText('Reason')).toHaveValue('')
  })
})

describe('What this person can do — in the clinic’s words, not the system’s', () => {
  const loaded = (
    permissions: UserPermissions['permissions'],
    over: Partial<UserPermissions> = {}
  ) => {
    signedInAs('login-admin')
    permissionsOf({
      permissions,
      bundles: [{ id: 'b1', name: 'Doctor Standard', scope: 'portal', isSystem: true }],
      ...over,
    })
    renderTab(ADMIN)
  }

  it('prints module names and plain action words, never ids', async () => {
    loaded([
      { module: 'financial_records', action: 'update' },
      { module: 'financial_records', action: 'read' },
      { module: 'access_management', action: 'read' },
      { module: 'sms', action: 'create' },
      { module: 'xrays', action: 'delete' },
    ])

    expect(await screen.findByText('Financial Records')).toBeInTheDocument()
    // The actions come in the same order every time, whatever order the server listed them in.
    expect(screen.getByText('View · Edit')).toBeInTheDocument()
    expect(screen.getByText('Access Management')).toBeInTheDocument()
    expect(screen.getByText('SMS')).toBeInTheDocument()
    expect(screen.getByText('Add')).toBeInTheDocument()
    expect(screen.getByText('X-rays')).toBeInTheDocument()
    expect(screen.getByText('Delete')).toBeInTheDocument()

    expect(document.body.textContent).not.toMatch(/financial_records|access_management/)
    // No action id is printed on its own either ("read · update").
    expect(screen.queryByText(/^(read|create|update|delete)\b/)).toBeNull()
  })

  it('lists the modules by their names, in alphabetical order', async () => {
    loaded([
      { module: 'staff', action: 'read' },
      { module: 'accounts', action: 'read' },
      { module: 'medical_records', action: 'read' },
    ])
    await screen.findByText('Medical Records')
    const names = screen
      .getAllByText(/^(Accounts|Medical Records|Staff)$/)
      .map((element) => element.textContent)
    expect(names).toEqual(['Accounts', 'Medical Records', 'Staff'])
  })

  it('an Administrator is "not checked", in the words the Who-can-do lookup uses', async () => {
    loaded([], { adminBypass: true })
    expect(await screen.findByText(ADMINISTRATOR_NOT_CHECKED)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/bypass/i)
  })

  it('introduces the list in plain words', async () => {
    loaded([{ module: 'patients', action: 'read' }])
    await screen.findByText('Patients')
    expect(document.body.textContent).not.toMatch(/Effective permission matrix|per-user grants/i)
    expect(document.body.textContent).toContain(
      "Taken from their role's bundles and any extra bundles given to them. It updates when either changes."
    )
  })
})

describe('A login that cannot sign in is "deactivated", never "suspended"', () => {
  it.each([
    ['the staff record was deactivated', 'Cannot sign in: the staff record is deactivated'],
    ['the specialist was deactivated', 'Cannot sign in: this specialist is deactivated'],
    ['something else closed it', 'Cannot sign in: the login is deactivated'],
  ])('%s', async (_why, sentence) => {
    signedInAs('login-admin')
    permissionsOf({
      user: {
        id: 'login-ama',
        name: 'Dr Ama Owusu',
        email: 'ama@clinic.test',
        roleId: 'doctor',
        role: 'doctor',
        banned: true,
        suspension: sentence,
      },
    })
    renderTab(ADMIN)

    expect(await screen.findByText(sentence)).toBeVisible()
    expect(document.body.textContent).not.toMatch(/suspend|\bban/i)
    // Offboarding someone who is deactivated is still possible.
    await waitFor(() => expect(offboardButton()).toBeEnabled())
  })
})
