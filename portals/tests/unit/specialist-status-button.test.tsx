/**
 * SpecialistStatusButton — deactivate / reactivate.
 *
 * Deactivating is the delete-side privilege and reactivating an ordinary update,
 * so each side only appears for a caller who holds the matching permission. The
 * confirmation has to be honest about the login: the backend suspends it on
 * deactivation, and a button that said "hides them from booking" while also
 * locking someone out of the system would be a nasty surprise.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SpecialistStatusButton } from '@/features/specialists/components/specialist-status-button'
import type { Specialist } from '@/lib/actions/specialists'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/actions/specialists', () => ({
  deactivateSpecialist: vi.fn(),
  reactivateSpecialist: vi.fn(),
}))
vi.mock('@/lib/permissions-context', () => ({ useCan: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

import { toast } from 'sonner'
import { deactivateSpecialist, reactivateSpecialist } from '@/lib/actions/specialists'
import { useCan } from '@/lib/permissions-context'

const mockDeactivate = vi.mocked(deactivateSpecialist)
const mockReactivate = vi.mocked(reactivateSpecialist)
const mockUseCan = vi.mocked(useCan)

/** Grant exactly these specialists:<action> permissions. */
function allow(...actions: string[]) {
  mockUseCan.mockImplementation((_module, action) => actions.includes(action))
}

const specialist = (over: Partial<Specialist> = {}): Specialist => ({
  id: 'spec-1',
  name: 'Dr Jemima Adabor',
  specialty: null,
  profileImage: null,
  contactEmail: null,
  contactPhone: null,
  tin: null,
  specialistType: 'internal',
  userId: null,
  defaultCommissionRate: 0,
  withholdingTaxRate: 0,
  payoutMethod: null,
  payoutAccountDetails: null,
  gcalCalendarId: null,
  isActive: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
})

function setup(over: Partial<Specialist> = {}) {
  const onChanged = vi.fn()
  renderWithRouter(<SpecialistStatusButton specialist={specialist(over)} onChanged={onChanged} />)
  return { onChanged }
}

afterEach(() => vi.clearAllMocks())

describe('SpecialistStatusButton — who sees what', () => {
  it('offers Deactivate to someone with specialists:delete', () => {
    allow('delete')
    setup()
    expect(screen.getByRole('button', { name: /deactivate/i })).toBeInTheDocument()
  })

  it('offers nothing for an active specialist when the caller can only update', () => {
    allow('update', 'read', 'create')
    setup()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('offers Reactivate to someone with specialists:update', () => {
    allow('update')
    setup({ isActive: false })
    expect(screen.getByRole('button', { name: /reactivate/i })).toBeInTheDocument()
  })

  it('offers nothing for an inactive specialist when the caller can only delete', () => {
    allow('delete')
    setup({ isActive: false })
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('SpecialistStatusButton — deactivating', () => {
  it('asks first, and cancelling sends nothing', async () => {
    const user = userEvent.setup()
    allow('delete')
    const { onChanged } = setup()

    await user.click(screen.getByRole('button', { name: /deactivate/i }))
    expect(await screen.findByText('Deactivate Dr Jemima Adabor?')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(mockDeactivate).not.toHaveBeenCalled()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('deactivates on confirm, tells the admin, and asks the page to refetch', async () => {
    const user = userEvent.setup()
    allow('delete')
    mockDeactivate.mockResolvedValue({ success: true })
    const { onChanged } = setup()

    await user.click(screen.getByRole('button', { name: /^deactivate$/i }))
    await user.click(await screen.findByRole('button', { name: 'Deactivate', hidden: false }))

    await waitFor(() => expect(mockDeactivate).toHaveBeenCalledWith('spec-1'))
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(toast.success).toHaveBeenCalledWith('Dr Jemima Adabor deactivated')
  })

  it('warns that the login stops working — only when there is a login', async () => {
    const user = userEvent.setup()
    allow('delete')
    const { unmount } = (() => {
      const onChanged = vi.fn()
      const utils = renderWithRouter(
        <SpecialistStatusButton specialist={specialist({ userId: 'u-1' })} onChanged={onChanged} />
      )
      return utils
    })()

    await user.click(screen.getByRole('button', { name: /deactivate/i }))
    expect(
      await screen.findByText(/cannot sign in to the portal until you reactivate them/i)
    ).toBeInTheDocument()
    unmount()

    setup({ userId: null })
    await user.click(screen.getByRole('button', { name: /deactivate/i }))
    expect(await screen.findByText(/no longer appear when booking/i)).toBeInTheDocument()
    expect(screen.queryByText(/cannot sign in to the portal/i)).not.toBeInTheDocument()
  })

  // If the request fails the admin has not deactivated anyone. The dialog must
  // say so and stay up, not close as though it had worked.
  it('reports a failure, keeps the dialog open, and does not claim success', async () => {
    const user = userEvent.setup()
    allow('delete')
    mockDeactivate.mockResolvedValue({ success: false, error: 'Unauthorized' })
    const { onChanged } = setup()

    await user.click(screen.getByRole('button', { name: /^deactivate$/i }))
    await user.click(await screen.findByRole('button', { name: 'Deactivate', hidden: false }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Unauthorized'))
    expect(toast.success).not.toHaveBeenCalled()
    expect(onChanged).not.toHaveBeenCalled()
    expect(screen.getByText('Deactivate Dr Jemima Adabor?')).toBeInTheDocument()
  })
})

// sec-2 + A4-2 (fix batch S1) — the server tells this page, for the person looking at it, when a
// status change would be refused: your own account (it suspends your own login), or a login only an
// Administrator may manage. The page then writes the server's sentence beside a disabled button
// instead of offering something that always fails.
describe('SpecialistStatusButton — when the server says this caller may not', () => {
  const OWN = 'You cannot deactivate your own account.'
  const ROLE = 'Only an Administrator can deactivate or reactivate this person.'

  it('shows the sentence beside a disabled Deactivate, and opens no dialog', async () => {
    const user = userEvent.setup()
    allow('delete')
    const { onChanged } = setup({ userId: 'u-1', statusRefusal: OWN })

    const button = screen.getByRole('button', { name: /deactivate/i })
    expect(button).toBeDisabled()
    expect(screen.getByText(OWN)).toBeInTheDocument()

    await user.click(button)
    expect(screen.queryByText('Deactivate Dr Jemima Adabor?')).not.toBeInTheDocument()
    expect(mockDeactivate).not.toHaveBeenCalled()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('does the same for Reactivate, with the role sentence', async () => {
    const user = userEvent.setup()
    allow('update')
    setup({ isActive: false, userId: 'u-1', statusRefusal: ROLE })

    const button = screen.getByRole('button', { name: /reactivate/i })
    expect(button).toBeDisabled()
    expect(screen.getByText(ROLE)).toBeInTheDocument()

    await user.click(button)
    expect(screen.queryByText('Reactivate Dr Jemima Adabor?')).not.toBeInTheDocument()
    expect(mockReactivate).not.toHaveBeenCalled()
  })

  it('says nothing, and keeps the button live, when the server has no refusal', () => {
    allow('delete')
    setup({ userId: 'u-1', statusRefusal: null })

    expect(screen.getByRole('button', { name: /deactivate/i })).toBeEnabled()
    expect(screen.queryByText(OWN)).not.toBeInTheDocument()
    expect(screen.queryByText(ROLE)).not.toBeInTheDocument()
  })

  it('a refusal for someone without the permission still shows nothing at all', () => {
    allow('update')
    setup({ userId: 'u-1', statusRefusal: ROLE })
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByText(ROLE)).not.toBeInTheDocument()
  })

  // A page that was loaded before the account changed hands: the server's refusal is what the
  // dialog shows, in the dialog, and it stays up.
  it('if the server refuses at confirm, the dialog itself says why and stays open', async () => {
    const user = userEvent.setup()
    allow('delete')
    mockDeactivate.mockResolvedValue({
      success: false,
      error: ROLE,
      code: 'ADMINISTRATOR_ONLY',
    })
    const { onChanged } = setup({ userId: 'u-1' })

    await user.click(screen.getByRole('button', { name: /^deactivate$/i }))
    await user.click(await screen.findByRole('button', { name: 'Deactivate', hidden: false }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(ROLE))
    expect(onChanged).not.toHaveBeenCalled()
    expect(screen.getByText('Deactivate Dr Jemima Adabor?')).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toHaveTextContent(ROLE)
  })

  it('a refusal that is not about who may (a plain failure) leaves the dialog’s own words alone', async () => {
    const user = userEvent.setup()
    allow('delete')
    mockDeactivate.mockResolvedValue({ success: false, error: 'Unauthorized' })
    setup({ userId: 'u-1' })

    await user.click(screen.getByRole('button', { name: /^deactivate$/i }))
    await user.click(await screen.findByRole('button', { name: 'Deactivate', hidden: false }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Unauthorized'))
    expect(screen.getByRole('dialog')).toHaveTextContent(
      /cannot sign in to the portal until you reactivate them/i
    )
    expect(screen.getByRole('dialog')).not.toHaveTextContent('Unauthorized')
  })
})

describe('SpecialistStatusButton — reactivating', () => {
  it('reactivates on confirm', async () => {
    const user = userEvent.setup()
    allow('update')
    mockReactivate.mockResolvedValue({ success: true })
    const { onChanged } = setup({ isActive: false, userId: 'u-1' })

    await user.click(screen.getByRole('button', { name: /^reactivate$/i }))
    expect(await screen.findByText(/can sign in to the portal again/i)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reactivate', hidden: false }))

    await waitFor(() => expect(mockReactivate).toHaveBeenCalledWith('spec-1'))
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(mockDeactivate).not.toHaveBeenCalled()
  })
})

// UX-21 (fix batch F2a): one vocabulary. A login that cannot sign in until it is reactivated is
// "deactivated"; "suspended" and "banned" are how the code stores it, not what anyone reads.
describe('SpecialistStatusButton — one vocabulary', () => {
  it.each([
    ['deactivating, with a login', { userId: 'u-1' }, 'delete'],
    ['reactivating, with a login', { userId: 'u-1', isActive: false }, 'update'],
  ] as const)('%s: the dialog never says suspended or banned', async (_label, over, permission) => {
    const user = userEvent.setup()
    allow(permission)
    setup(over)

    await user.click(screen.getByRole('button', { name: /^(deactivate|reactivate)$/i }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).not.toMatch(/suspend|\bban/i)
  })

  it('reactivating says the login works again unless it was deactivated for another reason', async () => {
    const user = userEvent.setup()
    allow('update')
    setup({ userId: 'u-1', isActive: false })

    await user.click(screen.getByRole('button', { name: /^reactivate$/i }))
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'They can sign in to the portal again, unless their login was deactivated for another reason, for example when they were offboarded.'
    )
  })
})

// UX-21: after reactivating someone whose login stays closed for another reason, the toast says so
// and why — the sentence the HR app uses (`stillCannotSignIn`, in @denel/rbac). The server tells the
// page in `login` (the shape the staff routes answer with).
describe('SpecialistStatusButton — a reactivation that does not open the login', () => {
  async function reactivate(login: unknown) {
    const user = userEvent.setup()
    allow('update')
    mockReactivate.mockResolvedValue({ success: true, login } as never)
    const { onChanged } = setup({ isActive: false, userId: 'u-1' })
    await user.click(screen.getByRole('button', { name: /^reactivate$/i }))
    await user.click(await screen.findByRole('button', { name: 'Reactivate', hidden: false }))
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
  }

  it('a login closed for another reason: the toast says they are active again but still cannot sign in, and why', async () => {
    await reactivate({ state: 'suspended', changed: false, heldBy: 'other' })
    expect(toast.warning).toHaveBeenCalledWith(
      'Dr Jemima Adabor is active again, but still cannot sign in: their login was deactivated separately, for example when they were offboarded.'
    )
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('a login held by their staff record names it, and where to look', async () => {
    await reactivate({ state: 'suspended', changed: false, heldBy: 'staff-record' })
    expect(toast.warning).toHaveBeenCalledWith(
      'Dr Jemima Adabor is active again, but still cannot sign in: their staff record is inactive or deleted. Ask HR to look at it in the HR app.'
    )
  })

  it.each([
    ['the server opened the login', { state: 'open', changed: true, heldBy: null }],
    ['the person has no login', { state: 'none', changed: false, heldBy: null }],
    ['the server says nothing about the login', undefined],
  ])('%s: the plain "reactivated" toast, as before', async (_label, login) => {
    await reactivate(login)
    expect(toast.success).toHaveBeenCalledWith('Dr Jemima Adabor reactivated')
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('deactivating is announced as before, whatever the login says', async () => {
    const user = userEvent.setup()
    allow('delete')
    mockDeactivate.mockResolvedValue({
      success: true,
      login: { state: 'suspended', changed: true, heldBy: 'specialist' },
    } as never)
    const { onChanged } = setup({ userId: 'u-1' })
    await user.click(screen.getByRole('button', { name: /^deactivate$/i }))
    await user.click(await screen.findByRole('button', { name: 'Deactivate', hidden: false }))

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(toast.success).toHaveBeenCalledWith('Dr Jemima Adabor deactivated')
    expect(toast.warning).not.toHaveBeenCalled()
  })
})
