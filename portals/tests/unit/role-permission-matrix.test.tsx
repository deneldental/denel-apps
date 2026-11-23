/**
 * The role permission matrix (Access Management → Portal Matrix / Team app Matrix).
 *
 * P1-24: the Team-app matrix showed the portal's grants as if the Team app gave them ("inherited"),
 * so a Doctor looked as if the Team app opened appointments, patients and X-rays. A role that
 * does not use the app now gets a plain explanation and no grid.
 * P1-26: Save was one click and silently moved the role off its bundles. It now explains what it
 * replaces and asks first; a save with nothing ticked is refused (OQ-5b), and Return to bundles
 * is the way back, behind its own question.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { toast } from 'sonner'
import { RolePermissionMatrix } from '@/features/access-management/components/role-permission-matrix'
import { api } from '@/lib/api-client'

const mockGet = vi.mocked(api.get)
const mockPut = vi.mocked(api.put)

const PERMS = [
  { id: 'p1', module: 'dashboard', action: 'read', description: null },
  { id: 'p2', module: 'my_requests', action: 'read', description: null },
  { id: 'p3', module: 'my_requests', action: 'create', description: null },
  { id: 'p4', module: 'my_payslips', action: 'read', description: null },
  { id: 'p5', module: 'appointments', action: 'read', description: null },
  { id: 'p6', module: 'patients', action: 'read', description: null },
  { id: 'p7', module: 'xrays', action: 'read', description: null },
]

function matrix(granted: string[], over: Record<string, unknown> = {}) {
  return {
    success: true,
    data: {
      roleId: 'receptionist',
      scope: 'pwa',
      mode: 'bundle',
      appAccess: true,
      roleScopes: ['portal', 'pwa'],
      bundleCount: 2,
      isSystem: true,
      permissions: PERMS.map((p) => ({
        ...p,
        granted: granted.includes(`${p.module}:${p.action}`),
      })),
      ...over,
    },
  }
}

const ADMIN = { id: 'admin', name: 'Administrator' }
const RECEPTIONIST = { id: 'receptionist', name: 'Receptionist' }
const DOCTOR = { id: 'doctor', name: 'Doctor' }

function renderMatrix(role = RECEPTIONIST) {
  return render(<RolePermissionMatrix roles={[ADMIN, role]} scope="pwa" />)
}

/** The Read box of the Team app's Requests row (named "Requests: Read"). */
const requestsRead = () => screen.findByRole('checkbox', { name: 'Requests: Read' })

beforeEach(() => {
  mockPut.mockResolvedValue({ success: true, data: { permissionCount: 1, scope: 'pwa' } } as never)
})

afterEach(() => vi.clearAllMocks())

describe('RolePermissionMatrix', () => {
  it("an app the role does not use shows the explanation, no checkboxes and no Save, and never says 'inherited'", async () => {
    mockGet.mockResolvedValue(
      matrix(['dashboard:read'], {
        roleId: 'doctor',
        appAccess: false,
        roleScopes: ['portal'],
        bundleCount: 1,
      }) as never
    )
    renderMatrix(DOCTOR)

    expect(
      await screen.findByText(
        'Doctor does not use the Team app. It signs in to the portal. Nothing is granted there. Its apps are fixed.'
      )
    ).toBeInTheDocument()
    expect(mockGet).toHaveBeenCalledWith('/api/roles/doctor/permissions?scope=pwa')
    expect(screen.queryAllByRole('checkbox')).toEqual([])
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /return to bundles/i })).toBeNull()
    expect(document.body.textContent).not.toMatch(/inherit/i)
  })

  it('a custom role that does not use the app is told how to turn it on', async () => {
    mockGet.mockResolvedValue(
      matrix([], { roleId: 'cleaner', appAccess: false, roleScopes: [], isSystem: false }) as never
    )
    renderMatrix({ id: 'cleaner', name: 'Cleaner' })
    expect(
      await screen.findByText(
        'Cleaner does not use the Team app. It does not sign in to any app. Nothing is granted there. Turn the app on under Roles to give it access.'
      )
    ).toBeInTheDocument()
  })

  it('names every box by its module and column, and says the role follows its bundles', async () => {
    mockGet.mockResolvedValue(matrix(['dashboard:read', 'my_payslips:read']) as never)
    renderMatrix()
    expect(await screen.findByRole('checkbox', { name: 'Home / Dashboard: Read' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    expect(screen.getByRole('checkbox', { name: 'Requests: Read' })).toHaveAttribute(
      'aria-checked',
      'false'
    )
    expect(screen.getByText('Follows its bundles')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /return to bundles/i })).toBeNull()
    expect(document.body.textContent).not.toMatch(/inherit/i)
  })

  it('Save shows the confirmation and sends nothing until confirmed', async () => {
    mockGet.mockResolvedValue(matrix(['dashboard:read', 'my_payslips:read']) as never)
    renderMatrix()
    fireEvent.click(await requestsRead())
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText('Switch Receptionist from bundles to the matrix?')
    ).toBeInTheDocument()
    expect(dialog.textContent).toContain(
      'Today Receptionist gets its access in the Team app from 2 permission bundles. Saving replaces that with exactly the 3 permissions ticked here (1 added, 0 removed).'
    )
    expect(dialog.textContent).toContain(
      'Receptionist is a built-in role: the next system update puts it back on its bundles and discards this matrix.'
    )
    expect(within(dialog).getByRole('button', { name: 'Use the matrix' })).toBeInTheDocument()
    expect(mockPut).not.toHaveBeenCalled()
  })

  it('Cancel sends nothing', async () => {
    mockGet.mockResolvedValue(matrix(['dashboard:read']) as never)
    renderMatrix()
    fireEvent.click(await requestsRead())
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(mockPut).not.toHaveBeenCalled()
    // The ticks stay as they were left, still unsaved.
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
  })

  it('Confirm sends the ticked pairs', async () => {
    mockGet.mockResolvedValue(matrix(['dashboard:read', 'my_payslips:read']) as never)
    renderMatrix()
    fireEvent.click(await requestsRead())
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use the matrix' }))

    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith('/api/roles/receptionist/permissions?scope=pwa', {
        permissions: ['dashboard:read', 'my_requests:read', 'my_payslips:read'],
        // The mode the page was loaded in: the server refuses the save if it has changed since.
        expectedMode: 'bundle',
      })
    )
    expect(mockPut).toHaveBeenCalledTimes(1)
    // The screen reloads the role to show what was saved.
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
  })

  it('a save with nothing ticked is refused', async () => {
    mockGet.mockResolvedValue(matrix(['dashboard:read'], { mode: 'matrix' }) as never)
    renderMatrix()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Home / Dashboard: Read' }))
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Tick at least one permission, or use Return to bundles.'
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(mockPut).not.toHaveBeenCalled()
  })

  it('Return to bundles sends an empty list after a confirm', async () => {
    mockGet.mockResolvedValue(matrix(['dashboard:read'], { mode: 'matrix' }) as never)
    renderMatrix()
    fireEvent.click(await screen.findByRole('button', { name: 'Return to bundles' }))
    expect(screen.getByText('Follows this matrix')).toBeInTheDocument()

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Return Receptionist to its bundles?')).toBeInTheDocument()
    expect(dialog.textContent).toContain('The permissions ticked here are discarded.')
    expect(mockPut).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Return to bundles' }))
    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith('/api/roles/receptionist/permissions?scope=pwa', {
        permissions: [],
        expectedMode: 'matrix',
      })
    )
  })

  it('a save in matrix mode needs no question', async () => {
    mockGet.mockResolvedValue(matrix(['dashboard:read'], { mode: 'matrix' }) as never)
    renderMatrix()
    fireEvent.click(await requestsRead())
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith('/api/roles/receptionist/permissions?scope=pwa', {
        permissions: ['dashboard:read', 'my_requests:read'],
        expectedMode: 'matrix',
      })
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  // Review M7: the question is decided from the mode the page loaded. If another administrator moved
  // the role on or off the matrix since, the server answers 409 and the page reloads the role.
  it('a save the server refuses because the role changed shows the sentence and reloads the role', async () => {
    const CHANGED =
      'This role was changed since the page was loaded. Reload the page and try again.'
    mockGet.mockResolvedValue(matrix(['dashboard:read'], { mode: 'matrix' }) as never)
    mockPut.mockResolvedValue({ success: false, code: 'ROLE_CHANGED', error: CHANGED } as never)
    renderMatrix()
    fireEvent.click(await requestsRead())
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(CHANGED))
    // Loaded once, then again after the refusal.
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('Return to bundles refused because the role changed also reloads it', async () => {
    const CHANGED =
      'This role was changed since the page was loaded. Reload the page and try again.'
    mockGet.mockResolvedValue(matrix(['dashboard:read'], { mode: 'matrix' }) as never)
    mockPut.mockResolvedValue({ success: false, code: 'ROLE_CHANGED', error: CHANGED } as never)
    renderMatrix()
    fireEvent.click(await screen.findByRole('button', { name: 'Return to bundles' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Return to bundles' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(CHANGED))
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
  })

  // Review M10 c: a disabled box shows no tooltip, so the reason is written beside it.
  it('a Write box that cannot be ticked says why in visible text', async () => {
    mockGet.mockResolvedValue(matrix(['dashboard:read']) as never)
    renderMatrix()
    // Home / Dashboard can only be read; Requests has Read unticked.
    const dashboardRow = (
      await screen.findByRole('checkbox', { name: 'Home / Dashboard: Read' })
    ).closest('[data-matrix-row]') as HTMLElement
    expect(within(dashboardRow).getByText('Read only')).toBeVisible()
    const requestsRow = screen
      .getByRole('checkbox', { name: 'Requests: Read' })
      .closest('[data-matrix-row]') as HTMLElement
    expect(within(requestsRow).getByText('Needs Read')).toBeVisible()
    // Once Read is ticked, Write can be ticked and nothing needs saying.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Requests: Read' }))
    expect(within(requestsRow).queryByText('Needs Read')).toBeNull()
  })

  it('an answer whose mode the screen does not know is read as bundles', async () => {
    mockGet.mockResolvedValue(matrix(['dashboard:read'], { mode: 'something-else' }) as never)
    renderMatrix()
    expect(await screen.findByText('Follows its bundles')).toBeInTheDocument()
    fireEvent.click(await requestsRead())
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(mockPut).not.toHaveBeenCalled()
  })

  // Fix round 1: a module no group names used to be off screen yet still sent by Save and counted
  // in "the K permissions ticked here". It is now listed under "Other".
  it('a module no group names is listed under Other, and Save sends exactly what is ticked', async () => {
    const withServices = [
      ...PERMS,
      { id: 'p8', module: 'services', action: 'read', description: null },
      { id: 'p9', module: 'services', action: 'update', description: null },
    ]
    const granted = ['dashboard:read', 'services:read', 'services:update']
    mockGet.mockResolvedValue(
      matrix([], {
        permissions: withServices.map((p) => ({
          ...p,
          granted: granted.includes(`${p.module}:${p.action}`),
        })),
      }) as never
    )
    renderMatrix()

    expect(await screen.findByText('Other')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Services: Read' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    expect(screen.getByRole('checkbox', { name: 'Services: Write' })).toHaveAttribute(
      'aria-checked',
      'true'
    )

    // Take Services away (Read clears Write too) and give Requests.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Services: Read' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Requests: Read' }))
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))

    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain(
      'exactly the 2 permissions ticked here (1 added, 2 removed)'
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use the matrix' }))
    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith('/api/roles/receptionist/permissions?scope=pwa', {
        permissions: ['dashboard:read', 'my_requests:read'],
        expectedMode: 'bundle',
      })
    )
  })

  // Fix round 2: on the Team app an ungrouped module is listed only while it holds a grant (the
  // Team app has no screen for it); in the portal and HR app every ungrouped module is listed,
  // except the Team app's own self-service modules, which appear only when granted.
  function permsWith(extra: { module: string; action: string }[], granted: string[]) {
    return [...PERMS, ...extra.map((p, i) => ({ id: `x${i}`, description: null, ...p }))].map(
      (p) => ({ ...p, granted: granted.includes(`${p.module}:${p.action}`) })
    )
  }

  it('Team app: an ungrouped module with a grant is listed under Other, one without is not', async () => {
    const extra = [
      { module: 'staff', action: 'read' },
      { module: 'payments', action: 'read' },
    ]
    mockGet.mockResolvedValue(
      matrix([], { permissions: permsWith(extra, ['dashboard:read', 'staff:read']) }) as never
    )
    renderMatrix()
    expect(await screen.findByText('Other')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Staff: Read' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    expect(screen.queryByRole('checkbox', { name: 'Payments: Read' })).toBeNull()
  })

  it('Team app: unticked ungrouped modules show no Other group', async () => {
    const extra = [
      { module: 'services', action: 'read' },
      { module: 'payroll', action: 'read' },
    ]
    mockGet.mockResolvedValue(
      matrix([], { permissions: permsWith(extra, ['dashboard:read']) }) as never
    )
    renderMatrix()
    expect(await screen.findByRole('checkbox', { name: 'Home / Dashboard: Read' })).toBeVisible()
    expect(screen.queryByText('Other')).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'Services: Read' })).toBeNull()
  })

  it("portal: Services and Items are under Other; the Team app's self-service modules only when granted", async () => {
    const extra = [
      { module: 'services', action: 'read' },
      { module: 'items', action: 'read' },
    ]
    mockGet.mockResolvedValue(
      matrix(['patients:read'], {
        scope: 'portal',
        permissions: permsWith(extra, ['patients:read']),
      }) as never
    )
    const { unmount } = render(<RolePermissionMatrix roles={[ADMIN, RECEPTIONIST]} />)
    expect(await screen.findByText('Other')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Services: Read' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Items: Read' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'My Payslips: Read' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'My Requests: Read' })).toBeNull()
    unmount()

    // A stale self-service grant in the portal is shown, so it can be removed.
    mockGet.mockResolvedValue(
      matrix([], {
        scope: 'portal',
        permissions: permsWith(extra, ['patients:read', 'my_payslips:read']),
      }) as never
    )
    render(<RolePermissionMatrix roles={[ADMIN, RECEPTIONIST]} />)
    expect(await screen.findByRole('checkbox', { name: 'My Payslips: Read' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    expect(screen.queryByRole('checkbox', { name: 'My Requests: Read' })).toBeNull()
  })

  it('a set with no ungrouped module shows no Other group', async () => {
    mockGet.mockResolvedValue(matrix(['dashboard:read']) as never)
    renderMatrix()
    expect(await screen.findByRole('checkbox', { name: 'Home / Dashboard: Read' })).toBeVisible()
    expect(screen.queryByText('Other')).toBeNull()
  })

  // UX-32 (F2a): "Other" modules are in Title Case like the labelled ones around them.
  it('an ungrouped module is named in Title Case, like the labelled ones', async () => {
    const extra = [{ module: 'access_management', action: 'read' }]
    mockGet.mockResolvedValue(
      matrix(['dashboard:read', 'access_management:read'], {
        scope: 'portal',
        permissions: permsWith(extra, ['dashboard:read', 'access_management:read']),
      }) as never
    )
    render(<RolePermissionMatrix roles={[ADMIN, RECEPTIONIST]} />)
    expect(
      await screen.findByRole('checkbox', { name: 'Access Management: Read' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Access management: Read' })).toBeNull()
  })
})

// UX-32 (fix batch F2a): the most important fact about a built-in role's matrix — the next system
// update puts the role back on its bundles — was the last of five sentences in the Save question and
// appeared nowhere on the page, so "Follows this matrix" read as permanent.
describe('RolePermissionMatrix — a built-in role’s matrix does not last, and the page says so', () => {
  const WARNING =
    'Receptionist is a built-in role: the next system update puts it back on its bundles and discards this matrix.'

  it('says so under the badges while the role follows a matrix', async () => {
    mockGet.mockResolvedValue(matrix(['dashboard:read'], { mode: 'matrix' }) as never)
    renderMatrix()
    expect(await screen.findByText('Follows this matrix')).toBeInTheDocument()
    expect(document.body.textContent).toContain(WARNING)
  })

  it('and before the first Save, while it still follows its bundles', async () => {
    mockGet.mockResolvedValue(matrix(['dashboard:read']) as never)
    renderMatrix()
    expect(await screen.findByText('Follows its bundles')).toBeInTheDocument()
    expect(document.body.textContent).toContain(WARNING)
  })

  it('a role the clinic made keeps its matrix, so nothing is said', async () => {
    mockGet.mockResolvedValue(
      matrix(['dashboard:read'], { mode: 'matrix', roleId: 'cleaner', isSystem: false }) as never
    )
    renderMatrix({ id: 'cleaner', name: 'Cleaner' })
    expect(await screen.findByText('Follows this matrix')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/built-in role|system update/)
  })
})

// UX-11 (F2a): a click on another role's tab unmounted the editor and threw away the ticks that had
// not been saved, without a word. It asks first, in the discard dialog's words, and the browser asks
// before the page is left while ticks are unsaved.
describe('RolePermissionMatrix — switching to another role with unsaved ticks', () => {
  // `hidden`: while the question is open the dialog hides the page behind it from the accessibility
  // tree, and the tab still has to be read (it must not have moved).
  const tab = (name: string) => screen.getByRole('tab', { name, hidden: true })

  async function renderTwoRoles() {
    mockGet.mockResolvedValue(matrix(['dashboard:read', 'my_payslips:read']) as never)
    const user = userEvent.setup()
    render(<RolePermissionMatrix roles={[ADMIN, RECEPTIONIST, DOCTOR]} scope="pwa" />)
    await requestsRead()
    return user
  }

  const leaving = () => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }

  it('with nothing changed, the other tab opens at once and nothing is asked', async () => {
    const user = await renderTwoRoles()
    await user.click(tab('Doctor'))

    await waitFor(() => expect(tab('Doctor')).toHaveAttribute('aria-selected', 'true'))
    expect(screen.queryByText(/Discard unsaved changes/)).toBeNull()
    expect(mockGet).toHaveBeenCalledWith('/api/roles/doctor/permissions?scope=pwa')
  })

  it('with ticks not saved, it asks first and stays where it is', async () => {
    const user = await renderTwoRoles()
    fireEvent.click(await requestsRead())
    await user.click(tab('Doctor'))

    expect(await screen.findByText('Discard unsaved changes to Receptionist?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Discard changes' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Keep editing' })).toBeInTheDocument()
    expect(tab('Receptionist')).toHaveAttribute('aria-selected', 'true')
    expect(mockGet).not.toHaveBeenCalledWith('/api/roles/doctor/permissions?scope=pwa')
  })

  it('"Keep editing" leaves the ticks and the tab exactly as they were', async () => {
    const user = await renderTwoRoles()
    fireEvent.click(await requestsRead())
    await user.click(tab('Doctor'))
    await user.click(await screen.findByRole('button', { name: 'Keep editing' }))

    await waitFor(() => expect(screen.queryByText(/Discard unsaved changes/)).toBeNull())
    expect(tab('Receptionist')).toHaveAttribute('aria-selected', 'true')
    expect(await requestsRead()).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
  })

  it('"Discard changes" goes to the other role, which loads, and the ticks are gone', async () => {
    const user = await renderTwoRoles()
    fireEvent.click(await requestsRead())
    await user.click(tab('Doctor'))
    await user.click(await screen.findByRole('button', { name: 'Discard changes' }))

    await waitFor(() => expect(tab('Doctor')).toHaveAttribute('aria-selected', 'true'))
    expect(mockGet).toHaveBeenCalledWith('/api/roles/doctor/permissions?scope=pwa')
    // Back on the first role, it is as the server has it: the tick was not kept anywhere.
    await user.click(tab('Receptionist'))
    expect(await requestsRead()).toHaveAttribute('aria-checked', 'false')
    expect(screen.queryByText('Unsaved changes')).toBeNull()
    expect(mockPut).not.toHaveBeenCalled()
  })

  // Found in the browser re-check (2026-11-09): a tick put back was still "unsaved" (a flag that
  // was set by the click and never compared again), so Save stayed on, the badge stayed, and the
  // tab and page asked about a change that no longer existed.
  it('a tick put back is no change: no badge, Save off, nothing asked, no prompt armed', async () => {
    const user = await renderTwoRoles()
    const box = await requestsRead()
    fireEvent.click(box)
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
    expect(leaving()).toBe(true)

    fireEvent.click(box)
    await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull())
    expect(screen.getByRole('button', { name: /save changes/i })).toBeDisabled()
    expect(leaving()).toBe(false)

    await user.click(tab('Doctor'))
    await waitFor(() => expect(tab('Doctor')).toHaveAttribute('aria-selected', 'true'))
    expect(screen.queryByText(/Discard unsaved changes/)).toBeNull()
  })

  it('a change that was saved is not asked about', async () => {
    mockGet.mockResolvedValue(matrix(['dashboard:read'], { mode: 'matrix' }) as never)
    const user = userEvent.setup()
    render(<RolePermissionMatrix roles={[ADMIN, RECEPTIONIST, DOCTOR]} scope="pwa" />)
    fireEvent.click(await requestsRead())
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() => expect(mockPut).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull())

    await user.click(tab('Doctor'))
    await waitFor(() => expect(tab('Doctor')).toHaveAttribute('aria-selected', 'true'))
    expect(screen.queryByText(/Discard unsaved changes/)).toBeNull()
  })

  it('the browser asks before the page is left while ticks are unsaved, and stops when they are not', async () => {
    const user = await renderTwoRoles()
    expect(leaving()).toBe(false)

    fireEvent.click(await requestsRead())
    expect(leaving()).toBe(true)

    // Discarded by switching: nothing is left to lose.
    await user.click(tab('Doctor'))
    await user.click(await screen.findByRole('button', { name: 'Discard changes' }))
    await waitFor(() => expect(tab('Doctor')).toHaveAttribute('aria-selected', 'true'))
    expect(leaving()).toBe(false)
  })

  it('no prompt is left armed when the screen is left behind', async () => {
    mockGet.mockResolvedValue(matrix(['dashboard:read']) as never)
    const { unmount } = render(<RolePermissionMatrix roles={[ADMIN, RECEPTIONIST]} scope="pwa" />)
    fireEvent.click(await requestsRead())
    expect(leaving()).toBe(true)
    unmount()
    expect(leaving()).toBe(false)
  })
})
