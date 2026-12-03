/**
 * Task 8.22-F-6 (P2-232) — "Is X completed?" on the case page: Yes, No and Undo.
 *
 *  - No sent status `pending`, so an item that was Scheduled silently went back to Pending, and the No itself was
 *    kept only on that screen (a reload asks again): it was never a record. No now sends nothing, and the item
 *    keeps whatever status it had.
 *  - Undo after Yes returned the item to `pending` even when it was Scheduled before the Yes. The page remembers
 *    the status the item had before the answer and puts that back ("Reopened"). A reload forgets the answer, and
 *    Undo then reopens the item as Pending, the only thing it can know.
 *  - Undo after No has nothing to undo: it brings the question back, and sends nothing.
 *
 * The page is real. The network is a small server of its own (the item's status is kept, changed by the PATCH
 * and read back by the page's refresh); the permissions and the sheets are stubbed.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('@/lib/permissions-context', () => ({ useCan: () => true }))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({ isAdmin: true, isLoading: false }),
}))
vi.mock('@/features/patient-cases/components/add-stage-sheet', () => ({
  AddStageSheet: () => null,
}))
vi.mock('@/features/patient-cases/components/case-print-sheet', () => ({
  CasePrintSheet: () => null,
}))
// The plan sheet is a stand-in that keeps the props the page hands it, so a test can play what the real sheet does
// (change one item's status, then tell the page).
const sheet = vi.hoisted(() => ({
  props: null as null | { onItemUpdated?: (planId: string) => void },
}))
vi.mock('@/features/clinical/components/clinical-treatment-plan-sheet', () => ({
  ClinicalTreatmentPlanSheet: (props: { onItemUpdated?: (planId: string) => void }) => {
    sheet.props = props
    return null
  },
}))

import { toast } from 'sonner'
import CaseDetailPage from '@/features/patient-cases/pages/case-detail-page'
import { api } from '@/lib/api-client'

const ITEM_URL = '/api/treatment-plans/items/pi-1'
const QUESTION = 'Is "Root canal" completed?'

/** The "server": the status of the one plan item. */
let itemStatus = 'pending'
/** The case carries a plan, so the page draws the plan sheet (a stand-in here). */
let withPlan = false

function theCase() {
  return {
    id: 'case-1',
    caseNumber: 'CASE-00001',
    status: 'open',
    chiefComplaint: null,
    createdAt: '2026-11-10T09:00:00.000Z',
    createdBy: { id: 'u-1', name: 'Dr Mensah' },
    stages: [
      {
        id: 'st-1',
        caseId: 'case-1',
        stageType: 'presenting_complaint',
        data: {},
        visitDate: '2026-11-10',
        planItemId: 'pi-1',
        createdAt: '2026-11-10T09:05:00.000Z',
        createdBy: { id: 'u-1', name: 'Nurse One' },
      },
    ],
    plan: withPlan ? { id: 'plan-1', title: 'Plan', status: 'created' } : null,
    planItems: [
      {
        id: 'pi-1',
        planId: 'plan-1',
        procedureName: 'Root canal',
        serviceId: null,
        estimatedCost: '0',
        status: itemStatus,
        sortOrder: 0,
      },
    ],
  }
}

function serve() {
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path === '/api/patient-cases/case-1') return { success: true, data: theCase() }
    if (path === '/api/patients/pat-1') return { success: true, data: { name: 'Ama Mensah' } }
    return { success: true, data: null }
  }) as never)
  vi.mocked(api.patch).mockImplementation((async (path: string, body: { status: string }) => {
    if (path === ITEM_URL) {
      itemStatus = body.status
      return { success: true, data: { id: 'pi-1', status: body.status } }
    }
    return { success: true, data: null }
  }) as never)
}

async function openPage() {
  renderWithRouter(
    <Routes>
      <Route path="/patients/:patientId/cases/:caseId" element={<CaseDetailPage />} />
    </Routes>,
    { initialRoute: '/patients/pat-1/cases/case-1' }
  )
  await screen.findByText(QUESTION)
}

/** The card that asks the question. */
const card = () => screen.getByText(QUESTION).closest('div.rounded-md') as HTMLElement
const button = (name: string) => within(card()).getByRole('button', { name })
/** Every request the page sent to the item. */
const sent = () => vi.mocked(api.patch).mock.calls.filter(([path]) => path === ITEM_URL)

beforeAll(installRadixPolyfills)
beforeEach(() => {
  itemStatus = 'pending'
  withPlan = false
  sheet.props = null
})
afterEach(() => vi.resetAllMocks())

describe('Yes, then Undo, puts the item back as it was', () => {
  it.each([
    ['scheduled'],
    ['pending'],
    ['cancelled'],
  ])('after Yes and Undo, an item that was %s is as it was', async (before) => {
    itemStatus = before
    serve()
    await openPage()

    fireEvent.click(button('Yes'))
    await waitFor(() =>
      expect(vi.mocked(api.patch)).toHaveBeenLastCalledWith(ITEM_URL, { status: 'completed' })
    )
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Marked as completed'))
    // The card is a record now: Yes (disabled) and Undo.
    await waitFor(() => expect(button('Undo')).toBeEnabled())
    expect(button('Yes')).toBeDisabled()
    expect(itemStatus).toBe('completed')

    fireEvent.click(button('Undo'))

    await waitFor(() => expect(sent()).toHaveLength(2))
    expect(sent()[1][1]).toEqual({ status: before })
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Reopened'))
    expect(itemStatus).toBe(before)
    // The question is back, as a question: both answers are on offer and enabled.
    await waitFor(() => expect(button('Yes')).toBeEnabled())
    expect(button('No')).toBeEnabled()
  })

  it('an Undo with nothing remembered (the page was reloaded after the Yes) reopens the item as pending', async () => {
    itemStatus = 'completed'
    serve()
    await openPage()
    // Completed before this page loaded: the card shows the record, with Undo.
    expect(button('Yes')).toBeDisabled()

    fireEvent.click(button('Undo'))

    await waitFor(() => expect(sent()).toHaveLength(1))
    expect(sent()[0][1]).toEqual({ status: 'pending' })
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Reopened'))
  })

  it('a second round remembers afresh: Yes, Undo, Yes, Undo comes back to Scheduled both times', async () => {
    itemStatus = 'scheduled'
    serve()
    await openPage()

    fireEvent.click(button('Yes'))
    await waitFor(() => expect(button('Undo')).toBeEnabled())
    fireEvent.click(button('Undo'))
    await waitFor(() => expect(button('Yes')).toBeEnabled())
    fireEvent.click(button('Yes'))
    await waitFor(() => expect(sent()).toHaveLength(3))
    await waitFor(() => expect(button('Undo')).toBeEnabled())
    fireEvent.click(button('Undo'))

    await waitFor(() => expect(sent()).toHaveLength(4))
    expect(sent().map(([, body]) => (body as { status: string }).status)).toEqual([
      'completed',
      'scheduled',
      'completed',
      'scheduled',
    ])
    expect(itemStatus).toBe('scheduled')
  })

  it('a refused Undo says so, and does not claim the item was reopened', async () => {
    itemStatus = 'scheduled'
    serve()
    await openPage()
    fireEvent.click(button('Yes'))
    await waitFor(() => expect(button('Undo')).toBeEnabled())
    vi.mocked(toast.success).mockClear()
    vi.mocked(api.patch).mockResolvedValueOnce({ success: false, error: 'Not allowed' } as never)

    fireEvent.click(button('Undo'))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Not allowed'))
    expect(toast.success).not.toHaveBeenCalledWith('Reopened')
    expect(itemStatus).toBe('completed')
  })
})

describe('No changes nothing', () => {
  it.each([
    ['scheduled'],
    ['pending'],
    ['cancelled'],
  ])('No on an item that is %s sends no request and leaves it as it was', async (before) => {
    itemStatus = before
    serve()
    await openPage()
    const readsBefore = vi.mocked(api.get).mock.calls.length

    fireEvent.click(button('No'))

    // The card is a record of the answer: No (disabled) and Undo.
    await waitFor(() => expect(button('Undo')).toBeEnabled())
    expect(button('No')).toBeDisabled()
    expect(api.patch).not.toHaveBeenCalled()
    expect(itemStatus).toBe(before)
    // Nothing was saved, so nothing is said to have been: no "Marked as …" toast, and no re-read of the case.
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    expect(vi.mocked(api.get).mock.calls.length).toBe(readsBefore)
  })

  it('Undo after No sends nothing and brings the question back', async () => {
    itemStatus = 'scheduled'
    serve()
    await openPage()
    fireEvent.click(button('No'))
    await waitFor(() => expect(button('Undo')).toBeEnabled())

    fireEvent.click(button('Undo'))

    await waitFor(() => expect(button('Yes')).toBeEnabled())
    expect(button('No')).toBeEnabled()
    expect(api.patch).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
    expect(itemStatus).toBe('scheduled')
  })

  it('Yes after a No still completes the item, and Undo then goes back to what it was', async () => {
    itemStatus = 'scheduled'
    serve()
    await openPage()
    fireEvent.click(button('No'))
    await waitFor(() => expect(button('Undo')).toBeEnabled())
    fireEvent.click(button('Undo'))
    await waitFor(() => expect(button('Yes')).toBeEnabled())

    fireEvent.click(button('Yes'))
    await waitFor(() => expect(itemStatus).toBe('completed'))
    await waitFor(() => expect(button('Undo')).toBeEnabled())
    fireEvent.click(button('Undo'))

    await waitFor(() => expect(itemStatus).toBe('scheduled'))
  })
})

describe('Undo to Scheduled goes through the payment gate like any other move to Scheduled', () => {
  it('an administrator who is refused is offered the audited override, and the retry carries it', async () => {
    itemStatus = 'scheduled'
    serve()
    await openPage()
    fireEvent.click(button('Yes'))
    await waitFor(() => expect(button('Undo')).toBeEnabled())
    vi.mocked(api.patch).mockResolvedValueOnce({
      success: false,
      error: 'INV-0042 has GH₵150.00 unpaid',
      reason: 'unfunded',
      invoiceNumber: 'INV-0042',
      balance: 15000,
      overridable: true,
    } as never)

    fireEvent.click(button('Undo'))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Proceed without payment?')).toBeInTheDocument()
    expect(toast.error).not.toHaveBeenCalled()
    fireEvent.change(within(dialog).getByRole('textbox'), {
      target: { value: 'Patient is in pain; deposit tomorrow' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Override and proceed' }))

    await waitFor(() => expect(itemStatus).toBe('scheduled'))
    expect(sent().at(-1)?.[1]).toEqual({
      status: 'scheduled',
      override: true,
      overrideReason: 'Patient is in pain; deposit tomorrow',
    })
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Reopened'))
  })
})

describe('An item changed in the plan sheet is known to the page (found live, Task 8.22)', () => {
  it('Undo after Yes puts back the status the SHEET gave the item, not the one the page loaded', async () => {
    withPlan = true
    serve()
    await openPage()
    // The doctor opens View Plan and sets the procedure to Scheduled: the sheet saves it and tells the page.
    itemStatus = 'scheduled'
    await act(async () => {
      await sheet.props?.onItemUpdated?.('plan-1')
    })

    fireEvent.click(button('Yes'))
    await waitFor(() => expect(itemStatus).toBe('completed'))
    await waitFor(() => expect(button('Undo')).toBeEnabled())
    fireEvent.click(button('Undo'))

    await waitFor(() => expect(sent()).toHaveLength(2))
    expect(sent()[1][1]).toEqual({ status: 'scheduled' })
    expect(itemStatus).toBe('scheduled')
  })

  it('the page hands the sheet the callback that makes it read the item again', async () => {
    withPlan = true
    serve()
    await openPage()

    expect(typeof sheet.props?.onItemUpdated).toBe('function')
  })
})
