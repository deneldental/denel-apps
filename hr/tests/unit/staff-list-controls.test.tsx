// @vitest-environment jsdom
/**
 * The staff list's Deactivate / Reactivate and Delete, in the browser (T1 / 6-6).
 *
 * `staff-record-actions-source.test.ts` reads the page's code and `role-access.test.ts` tests the
 * decisions; this renders the list and uses the row menu the way an HR administrator does. Pinned:
 * a control the viewer may not use is disabled with the refusal written beside it, and clicking it
 * does nothing; what a confirmation says is what will happen; nothing is sent until it is
 * confirmed; Delete needs a reason, offboards someone with a login and archives someone without
 * one; the result is announced in the polite line; and a failure is said inside the dialog, which
 * stays open.
 */
import { LOGIN_ACTION_REFUSALS, OWN_ACCOUNT_REFUSALS } from '@denel/rbac'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/staff', () => ({
  getStaff: vi.fn(),
  setStaffActive: vi.fn(),
  deleteStaff: vi.fn(),
  createStaff: vi.fn(),
}))
vi.mock('@/lib/actions/access-management', () => ({ offboardStaff: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() }, API_BASE_URL: '' }))
vi.mock('@/lib/auth', () => ({ useAuth: vi.fn() }))
vi.mock('@/shared/hooks/use-permissions', () => ({ usePermissions: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
// Not what is under test: the add sheet and the registrations panel.
vi.mock('@/features/staff/components/team-member-sheet', () => ({ TeamMemberSheet: () => null }))
vi.mock('@/features/staff/components/registrations-panel', () => ({
  GenerateInviteDialog: () => null,
  PendingRegistrationsCard: () => null,
}))

import StaffPage from '@/features/staff/pages/staff'
import {
  DELETE_NEEDS_ADMINISTRATOR,
  deleteConfirmation,
  deletedMessage,
  statusChangeConfirmation,
  statusChangedMessage,
} from '@/features/staff/role-access'
import { offboardStaff } from '@/lib/actions/access-management'
import { deleteStaff, getStaff, setStaffActive } from '@/lib/actions/staff'
import { useAuth } from '@/lib/auth'
import { usePermissions } from '@/shared/hooks/use-permissions'

const list = vi.mocked(getStaff)
const setActive = vi.mocked(setStaffActive)
const archive = vi.mocked(deleteStaff)
const offboard = vi.mocked(offboardStaff)
const auth = vi.mocked(useAuth)
const permissions = vi.mocked(usePermissions)

const VIEWER_ID = 'user-viewer'

const record = (over: Record<string, unknown>) => ({
  id: 'staff-x',
  staffId: 'FDM-S0001',
  userId: null,
  fullName: 'Someone',
  email: 'someone@clinic.test',
  phone: '0240000000',
  role: null,
  loginRole: null,
  staffType: 'internal',
  status: 'active',
  profileImage: null,
  isExternalTrainer: false,
  employmentType: 'full_time',
  deviceUserId: null,
  createdAt: '2026-01-05T08:00:00.000Z',
  position: 'Receptionist',
  positionTag: 'staff',
  isClinicalPractitioner: false,
  ...over,
})

const RECEPTIONIST = record({
  id: 'staff-a',
  staffId: 'FDM-S0001',
  fullName: 'Ama Owusu',
  userId: 'user-a',
  role: 'receptionist',
  loginRole: 'receptionist',
})
const ADMINISTRATOR = record({
  id: 'staff-b',
  staffId: 'FDM-S0002',
  fullName: 'Kwame Mensah',
  userId: 'user-b',
  role: 'admin',
  loginRole: 'admin',
})
const NO_LOGIN = record({ id: 'staff-c', staffId: 'FDM-S0003', fullName: 'Yaw Darko' })
const OWN = record({
  id: 'staff-d',
  staffId: 'FDM-S0004',
  fullName: 'Esi Quaye',
  userId: VIEWER_ID,
  role: 'hr_admin',
  loginRole: 'hr_admin',
})
const INACTIVE = record({
  id: 'staff-e',
  staffId: 'FDM-S0005',
  fullName: 'Abena Sarpong',
  userId: 'user-e',
  role: 'receptionist',
  loginRole: 'receptionist',
  status: 'inactive',
})

type Viewer = { isAdmin: boolean; grants: string[] }
const ADMIN: Viewer = { isAdmin: true, grants: [] }
/** HR administrators hold staff:update but not access_management:update. */
const HR_ADMIN: Viewer = { isAdmin: false, grants: ['staff:read', 'staff:update'] }

function viewAs(who: Viewer, options: { loading?: boolean } = {}) {
  auth.mockReturnValue({ user: { id: VIEWER_ID } } as never)
  permissions.mockReturnValue({
    isAdmin: who.isAdmin,
    isLoading: options.loading ?? false,
    hasPermission: (module: string, action: string) =>
      who.isAdmin || who.grants.includes(`${module}:${action}`),
  } as never)
}

function renderList(...rows: Array<ReturnType<typeof record>>) {
  list.mockResolvedValue({ success: true, data: rows as never, error: undefined })
  return render(
    <MemoryRouter>
      <StaffPage />
    </MemoryRouter>
  )
}

/** Opens the row menu of the person with this name. */
async function openMenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  const row = (await screen.findByText(name)).closest('tr') as HTMLElement
  await user.click(within(row).getByRole('button', { name: 'Open menu' }))
  return screen.findByRole('menu')
}
const item = (menu: HTMLElement, name: RegExp) => within(menu).getByRole('menuitem', { name })
const politeLine = () => screen.getByRole('status')

/**
 * A disabled menu item: marked disabled for assistive technology, and one the browser cannot click
 * (the shared menu item gives a disabled one `pointer-events: none`; jsdom loads no stylesheet, so
 * a click made here would reach it, which no person's can) — and Radix never focuses it, so the
 * keyboard cannot reach it either.
 */
function expectDisabled(menuItem: HTMLElement) {
  expect(menuItem).toHaveAttribute('aria-disabled', 'true')
  expect(menuItem).toHaveAttribute('data-disabled')
  expect(menuItem.className).toContain('data-[disabled]:pointer-events-none')
}

beforeAll(() => {
  // Radix menus lean on pointer-capture, scrolling and ResizeObserver, which jsdom lacks.
  const proto = Element.prototype as unknown as Record<string, unknown>
  proto.hasPointerCapture ??= () => false
  proto.setPointerCapture ??= () => {}
  proto.releasePointerCapture ??= () => {}
  proto.scrollIntoView ??= () => {}
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => {
  vi.resetAllMocks()
  viewAs(ADMIN)
})

describe('Deactivate and Reactivate', () => {
  it('an Administrator deactivates after being told what will happen, and is told what happened', async () => {
    setActive.mockResolvedValue({ success: true, login: { state: 'suspended' } } as never)
    renderList(RECEPTIONIST)
    const user = userEvent.setup()

    await user.click(item(await openMenu(user, 'Ama Owusu'), /^Deactivate/))

    const ask = statusChangeConfirmation({ name: 'Ama Owusu', activating: false, hasLogin: true })
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(ask.title)).toBeInTheDocument()
    expect(within(dialog).getByText(ask.description)).toBeInTheDocument()
    // Nothing has been sent yet.
    expect(setActive).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: ask.confirmLabel }))

    await waitFor(() => expect(setActive).toHaveBeenCalledWith('staff-a', false))
    const said = statusChangedMessage({
      name: 'Ama Owusu',
      activating: false,
      login: { state: 'suspended' } as never,
    })
    await waitFor(() => expect(politeLine()).toHaveTextContent(said))
    // The row now offers the other way round.
    const menu = await openMenu(user, 'Ama Owusu')
    expect(item(menu, /^Reactivate/)).toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: /^Deactivate/ })).not.toBeInTheDocument()
  })

  it('Cancel sends nothing and leaves the row as it was', async () => {
    renderList(RECEPTIONIST)
    const user = userEvent.setup()

    await user.click(item(await openMenu(user, 'Ama Owusu'), /^Deactivate/))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' })
    )

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(setActive).not.toHaveBeenCalled()
    expect(politeLine()).toHaveTextContent('')
  })

  it('an inactive record is reactivated, with the words for reactivating', async () => {
    setActive.mockResolvedValue({ success: true, login: { state: 'open' } } as never)
    renderList(INACTIVE)
    const user = userEvent.setup()

    await user.click(item(await openMenu(user, 'Abena Sarpong'), /^Reactivate/))

    const ask = statusChangeConfirmation({
      name: 'Abena Sarpong',
      activating: true,
      hasLogin: true,
    })
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(ask.title)).toBeInTheDocument()
    expect(within(dialog).getByText(ask.description)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: ask.confirmLabel }))

    await waitFor(() => expect(setActive).toHaveBeenCalledWith('staff-e', true))
    await waitFor(() =>
      expect(politeLine()).toHaveTextContent('Abena Sarpong is active again and can sign in.')
    )
  })

  it('a refusal from the server is announced as an error, in the polite line', async () => {
    setActive.mockResolvedValue({
      success: false,
      error: 'Only an Administrator can do that.',
    } as never)
    renderList(RECEPTIONIST)
    const user = userEvent.setup()

    await user.click(item(await openMenu(user, 'Ama Owusu'), /^Deactivate/))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Deactivate' })
    )

    await waitFor(() =>
      expect(politeLine()).toHaveTextContent('Only an Administrator can do that.')
    )
    // The row did not change.
    expect(item(await openMenu(user, 'Ama Owusu'), /^Deactivate/)).toBeInTheDocument()
  })

  it('an HR administrator may deactivate a receptionist, but not an Administrator: disabled, with the refusal beside it', async () => {
    viewAs(HR_ADMIN)
    renderList(RECEPTIONIST, ADMINISTRATOR)
    const user = userEvent.setup()

    const own = await openMenu(user, 'Ama Owusu')
    expect(item(own, /^Deactivate/)).not.toHaveAttribute('aria-disabled', 'true')
    await user.keyboard('{Escape}')

    const menu = await openMenu(user, 'Kwame Mensah')
    const deactivate = item(menu, /^Deactivate/)
    expectDisabled(deactivate)
    expect(deactivate).toHaveTextContent(LOGIN_ACTION_REFUSALS.changeStatus)
    // Enter on the menu reaches the first ENABLED item (View), never the disabled one.
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{Enter}')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(setActive).not.toHaveBeenCalled()
  })

  it('nobody deactivates their own account, not even an Administrator: the sentence is beside the control', async () => {
    renderList(OWN)
    const user = userEvent.setup()

    const deactivate = item(await openMenu(user, 'Esi Quaye'), /^Deactivate/)

    expectDisabled(deactivate)
    expect(deactivate).toHaveTextContent(OWN_ACCOUNT_REFUSALS.changeStatus)
  })

  it('until the viewer is known nothing is refused here (the server still decides)', async () => {
    viewAs(HR_ADMIN, { loading: true })
    renderList(ADMINISTRATOR)
    const user = userEvent.setup()

    const deactivate = item(await openMenu(user, 'Kwame Mensah'), /^Deactivate/)

    expect(deactivate).not.toHaveAttribute('aria-disabled', 'true')
    expect(deactivate).not.toHaveTextContent('Only an Administrator')
  })
})

describe('Delete', () => {
  it('a record with no login is archived after a reason: the button waits for 3 characters, then deleteStaff is called, not offboarding', async () => {
    viewAs(HR_ADMIN)
    archive.mockResolvedValue({ success: true } as never)
    renderList(NO_LOGIN)
    const user = userEvent.setup()

    await user.click(item(await openMenu(user, 'Yaw Darko'), /^Delete/))

    const ask = deleteConfirmation({ name: 'Yaw Darko', hasLogin: false })
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(ask.title)).toBeInTheDocument()
    expect(within(dialog).getByText(ask.description)).toBeInTheDocument()
    const confirm = within(dialog).getByRole('button', { name: ask.confirmLabel })
    expect(confirm).toBeDisabled()

    await user.type(within(dialog).getByLabelText('Reason'), 'ab')
    expect(confirm).toBeDisabled()
    await user.type(within(dialog).getByLabelText('Reason'), 'c')
    expect(confirm).toBeEnabled()
    await user.click(confirm)

    await waitFor(() => expect(archive).toHaveBeenCalledWith('staff-c', 'abc'))
    expect(offboard).not.toHaveBeenCalled()
    await waitFor(() => expect(politeLine()).toHaveTextContent(deletedMessage('Yaw Darko')))
    // The list was read again.
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
  })

  it('a record with a login is offboarded by an Administrator, with the reason, and the words say its role and access go too', async () => {
    offboard.mockResolvedValue({ success: true } as never)
    renderList(RECEPTIONIST)
    const user = userEvent.setup()

    await user.click(item(await openMenu(user, 'Ama Owusu'), /^Delete/))

    const ask = deleteConfirmation({ name: 'Ama Owusu', hasLogin: true })
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(ask.description)).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Reason'), '  Resigned  ')
    await user.click(within(dialog).getByRole('button', { name: ask.confirmLabel }))

    await waitFor(() => expect(offboard).toHaveBeenCalledWith('user-a', 'Resigned'))
    expect(archive).not.toHaveBeenCalled()
    await waitFor(() => expect(politeLine()).toHaveTextContent(deletedMessage('Ama Owusu')))
  })

  it('an HR administrator cannot delete someone who has a login: disabled, with the sentence beside it', async () => {
    viewAs(HR_ADMIN)
    renderList(RECEPTIONIST)
    const user = userEvent.setup()

    const menu = await openMenu(user, 'Ama Owusu')
    const del = item(menu, /^Delete/)

    expectDisabled(del)
    expect(del).toHaveTextContent(DELETE_NEEDS_ADMINISTRATOR)
  })

  it('an HR administrator is told it is the role that stops them, for an Administrator’s record', async () => {
    viewAs(HR_ADMIN)
    renderList(ADMINISTRATOR)
    const user = userEvent.setup()

    const del = item(await openMenu(user, 'Kwame Mensah'), /^Delete/)

    expectDisabled(del)
    expect(del).toHaveTextContent(LOGIN_ACTION_REFUSALS.delete)
  })

  it('nobody deletes their own account', async () => {
    renderList(OWN)
    const user = userEvent.setup()

    const del = item(await openMenu(user, 'Esi Quaye'), /^Delete/)

    expectDisabled(del)
    expect(del).toHaveTextContent(OWN_ACCOUNT_REFUSALS.delete)
  })

  it('a failure is said inside the dialog, which stays open with the reason kept; nothing is announced as done', async () => {
    offboard.mockResolvedValue({
      success: false,
      error: 'The login could not be suspended.',
    } as never)
    renderList(RECEPTIONIST)
    const user = userEvent.setup()

    await user.click(item(await openMenu(user, 'Ama Owusu'), /^Delete/))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Reason'), 'Resigned')
    await user.click(within(dialog).getByRole('button', { name: 'Delete staff member' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'The login could not be suspended.'
    )
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Reason')).toHaveValue('Resigned')
    expect(politeLine()).toHaveTextContent('')
  })

  it('Cancel closes the dialog and sends nothing', async () => {
    renderList(NO_LOGIN)
    const user = userEvent.setup()

    await user.click(item(await openMenu(user, 'Yaw Darko'), /^Delete/))
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' })
    )

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(archive).not.toHaveBeenCalled()
    expect(offboard).not.toHaveBeenCalled()
  })
})
