/**
 * Task 8.21-B, B-1 (register P2-165, "OBS-5") — changing one procedure's status in the plan sheet.
 *
 * The sheet's status select used to send the WHOLE item list to `PATCH /api/treatment-plans/:id` ("the backend
 * has no per-item sub-route", its comment said, which was untrue), and that route deleted every item and
 * inserted catalogue-priced copies: a plan made from a discounted estimate (GHS 730) fell to the catalogue's
 * GHS 350, the items got new ids, and the sheet went on showing the old figures from its local copy.
 *
 * Now the select calls the item route (`PATCH /api/treatment-plans/items/:itemId`) with the status alone, so
 * the payment gate applies there and an administrator's override works from the sheet as it does on the case
 * page, and the sheet reads the plan again: the total and the prices shown are the server's, and the sheet is
 * not drawn as a loading skeleton while it does.
 *
 * The sheet is real. The network, the permissions and the estimate sheet it opens are stubbed.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

const perms = vi.hoisted(() => ({ isAdmin: false }))

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), patch: vi.fn(), post: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }))
vi.mock('@/lib/permissions-context', () => ({ useCan: () => true }))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({ isAdmin: perms.isAdmin, isLoading: false }),
}))
vi.mock('@/features/clinical/use-clinical-preferences', () => ({
  useToothNotation: () => ({ toothLabel: (n: number) => String(n) }),
}))
vi.mock('@/features/activity/components/create-estimate-sheet', () => ({
  CreateEstimateSheet: () => null,
}))

import { toast } from 'sonner'
import { ClinicalTreatmentPlanSheet } from '@/features/clinical/components/clinical-treatment-plan-sheet'
import { api } from '@/lib/api-client'

const item = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  serviceId: null,
  procedureName: id === 'item-1' ? 'Filling' : 'Extraction',
  toothNumber: null,
  phase: 1,
  estimatedCost: id === 'item-1' ? 18000 : 55000,
  status: 'pending',
  notes: null,
  sortOrder: id === 'item-1' ? 0 : 1,
  ...over,
})

/** The plan as the server answers it: a discounted estimate's quoted prices (GHS 180 and GHS 550), GHS 730. */
const plan = (over: Record<string, unknown> = {}) => ({
  id: 'plan-1',
  title: 'Plan from Estimate INV-2026-00020',
  status: 'accepted',
  totalEstimated: 73000,
  createdAt: '2026-11-20T09:00:00.000Z',
  notes: null,
  patientId: 'pat-1',
  caseId: null,
  caseNumber: null,
  items: [item('item-1'), item('item-2')],
  ...over,
})

const GATE_BLOCK = {
  success: false,
  error: 'Estimate INV-2026-00020 is unpaid (GH₵730.00 outstanding).',
  reason: 'unfunded',
  invoiceNumber: 'INV-2026-00020',
  balance: 73000,
  overridable: true,
  httpStatus: 402,
}

beforeAll(installRadixPolyfills)

beforeEach(() => {
  perms.isAdmin = false
  vi.mocked(api.get).mockResolvedValue({ success: true, data: plan() } as never)
  vi.mocked(api.patch).mockResolvedValue({ success: true, data: {} } as never)
})
afterEach(() => vi.resetAllMocks())

function mount(extra: { onItemUpdated?: (planId: string) => void } = {}) {
  renderWithRouter(
    <ClinicalTreatmentPlanSheet
      planId="plan-1"
      patient={{ id: 'pat-1', name: 'Yaw Amponsah', patientId: '#P0001' }}
      open
      onOpenChange={vi.fn()}
      {...extra}
    />
  )
}

/**
 * The sheet is idle again. It disables its buttons for as long as a change is on its way, so waiting for one
 * of them to be enabled lets the state updates that come after the answer land inside `waitFor`, not between
 * the test's statements (where React warns that they were not wrapped in act).
 */
const idle = () =>
  waitFor(() =>
    expect(
      screen.getByRole('button', { name: /create supplemental estimate/i, hidden: true })
    ).toBeEnabled()
  )

/** The override dialog has closed (the hook's own state updates follow the retry). */
const dialogGone = () =>
  waitFor(() =>
    expect(
      screen.queryByRole('dialog', { name: /proceed without payment/i })
    ).not.toBeInTheDocument()
  )

/**
 * Open a procedure and choose a status in its select. The choosing click is made inside an async `act`, so
 * that what the sheet does with the answer (a refusal ends in a state update at once) lands inside it.
 */
async function chooseStatus(procedure: string, option: string) {
  fireEvent.click(await screen.findByText(procedure))
  fireEvent.click(await screen.findByRole('combobox'))
  const choice = await screen.findByRole('option', { name: option })
  await act(async () => {
    fireEvent.click(choice)
  })
}

/** Press a button in the override dialog inside an async `act`, for the same reason. */
async function press(dialog: HTMLElement, name: RegExp) {
  const button = within(dialog).getByRole('button', { name })
  await act(async () => {
    fireEvent.click(button)
  })
}

describe('a status change in the plan sheet', () => {
  it('calls the ITEM route with the status alone, and never sends the item list to the plan route', async () => {
    mount()

    await chooseStatus('Filling', 'Cancelled')

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(api.patch).toHaveBeenCalledWith('/api/treatment-plans/items/item-1', {
      status: 'cancelled',
    })
    expect(
      vi.mocked(api.patch).mock.calls.some(([path]) => path === '/api/treatment-plans/plan-1')
    ).toBe(false)
    await idle()
  })

  it('reads the plan again, and shows the total and the prices the SERVER now holds, not the local copy', async () => {
    mount()
    await screen.findByText(/730\.00/)
    // The server's answer after the change: not what the sheet could work out from its own copy.
    vi.mocked(api.get).mockResolvedValue({
      success: true,
      data: plan({
        totalEstimated: 80000,
        items: [item('item-1', { status: 'cancelled', estimatedCost: 25000 }), item('item-2')],
      }),
    } as never)

    await chooseStatus('Filling', 'Cancelled')

    expect(await screen.findByText(/800\.00/)).toBeInTheDocument()
    expect(screen.queryByText(/730\.00/)).not.toBeInTheDocument()
    expect(screen.getByText(/250\.00/)).toBeInTheDocument()
    expect(screen.queryByText(/180\.00/)).not.toBeInTheDocument()
    // The plan was read twice: when the sheet opened, and after the change.
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(api.get).toHaveBeenLastCalledWith('/api/treatment-plans/plan-1')
    expect(toast.success).toHaveBeenCalledWith('Item status updated')
    await idle()
  })

  it('keeps the plan on screen while it is read again (no loading skeleton)', async () => {
    mount()
    await screen.findByText(/730\.00/)
    let finish: (value: unknown) => void = () => {}
    vi.mocked(api.get).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }) as never
    )

    await chooseStatus('Filling', 'Cancelled')

    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2))
    // The second read has not answered: the old plan is still there, not a skeleton.
    expect(screen.getByText('Filling')).toBeInTheDocument()
    expect(screen.queryByText('Loading plan')).not.toBeInTheDocument()

    finish({ success: true, data: plan({ totalEstimated: 90000 }) })
    expect(await screen.findByText(/900\.00/)).toBeInTheDocument()
    await idle()
  })

  it('does not read the plan again when the change is refused', async () => {
    mount()
    await screen.findByText(/730\.00/)
    vi.mocked(api.patch).mockResolvedValue({ success: false, error: 'Item not found' } as never)

    await chooseStatus('Filling', 'Cancelled')

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Item not found'))
    await idle()
    expect(api.get).toHaveBeenCalledTimes(1)
    expect(toast.success).not.toHaveBeenCalled()
  })
})

describe('when the plan cannot be read again after a saved change', () => {
  it('shows the new status it was told, and says the figures may be out of date', async () => {
    mount()
    await screen.findByText(/730\.00/)
    // The change is saved; the second read of the plan fails.
    vi.mocked(api.get).mockResolvedValue({ success: false, error: 'Network error' } as never)

    await chooseStatus('Filling', 'Cancelled')

    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'The status was saved, but the plan could not be refreshed. Reopen it to see the latest figures.'
      )
    )
    await idle()
    expect(toast.success).toHaveBeenCalledWith('Item status updated')
    // The badge of the procedure reads the status that was saved, and nothing else on the sheet moved.
    expect(screen.getByText('cancelled')).toBeInTheDocument()
    expect(screen.getByText(/730\.00/)).toBeInTheDocument()
  })
})

describe('the treatment payment gate', () => {
  it('shows the server’s sentence to someone who cannot override, and no dialog', async () => {
    mount()
    await screen.findByText(/730\.00/)
    vi.mocked(api.patch).mockResolvedValue(GATE_BLOCK as never)

    await chooseStatus('Filling', 'Completed')

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(GATE_BLOCK.error))
    await idle()
    expect(screen.queryByText('Proceed without payment?')).not.toBeInTheDocument()
    expect(api.get).toHaveBeenCalledTimes(1)
  })

  it('offers an administrator the override, and retries the item route with the reason', async () => {
    perms.isAdmin = true
    mount()
    await screen.findByText(/730\.00/)
    vi.mocked(api.patch).mockResolvedValueOnce(GATE_BLOCK as never)

    await chooseStatus('Filling', 'Completed')

    const dialog = await screen.findByRole('dialog', { name: /proceed without payment/i })
    expect(within(dialog).getByText(GATE_BLOCK.error)).toBeInTheDocument()
    // The block is the administrator's to override: the server's sentence was not toasted as a failure.
    expect(toast.error).not.toHaveBeenCalled()

    fireEvent.change(within(dialog).getByRole('textbox'), {
      target: { value: 'Emergency: the patient is in pain' },
    })
    vi.mocked(api.patch).mockResolvedValueOnce({ success: true, data: {} } as never)
    await press(dialog, /override and proceed/i)

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2))
    expect(api.patch).toHaveBeenNthCalledWith(1, '/api/treatment-plans/items/item-1', {
      status: 'completed',
    })
    expect(api.patch).toHaveBeenNthCalledWith(2, '/api/treatment-plans/items/item-1', {
      status: 'completed',
      override: true,
      overrideReason: 'Emergency: the patient is in pain',
    })
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2))
    await dialogGone()
    await idle()
    expect(toast.success).toHaveBeenCalledWith('Item status updated')
  })

  it('an administrator is offered the override once: a second refusal is shown, not offered again', async () => {
    perms.isAdmin = true
    mount()
    await screen.findByText(/730\.00/)
    vi.mocked(api.patch).mockResolvedValue(GATE_BLOCK as never)

    await chooseStatus('Filling', 'Completed')
    const dialog = await screen.findByRole('dialog', { name: /proceed without payment/i })
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Emergency' } })
    await press(dialog, /override and proceed/i)

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(GATE_BLOCK.error))
    await dialogGone()
    await idle()
    // Two refusals, and the second one was not offered an override again.
    expect(api.patch).toHaveBeenCalledTimes(2)
  })
})

describe('a changed procedure is announced to the page that opened the sheet (found live, Task 8.22)', () => {
  it('tells the page once, after the status is saved', async () => {
    const onItemUpdated = vi.fn()
    mount({ onItemUpdated })

    await chooseStatus('Filling', 'Scheduled')
    await idle()

    expect(vi.mocked(api.patch)).toHaveBeenCalledWith('/api/treatment-plans/items/item-1', {
      status: 'scheduled',
    })
    expect(onItemUpdated).toHaveBeenCalledTimes(1)
    expect(onItemUpdated).toHaveBeenCalledWith('plan-1')
  })

  it('says nothing when the change was refused', async () => {
    vi.mocked(api.patch).mockResolvedValue(GATE_BLOCK as never)
    const onItemUpdated = vi.fn()
    mount({ onItemUpdated })

    await chooseStatus('Filling', 'Scheduled')
    await idle()

    expect(onItemUpdated).not.toHaveBeenCalled()
  })
})
