/**
 * Task 8.22-C-2 (P2-208, the owner's decision of 2026-12-03: "Change it") — a paid visit that is still in
 * the chair stays on reception's list until she completes it.
 *
 * Reception is the only role that can complete a visit and nothing closes one by itself, yet the lens used
 * to drop an ACTIVE visit whose invoice was paid, so the patient she had just taken payment from vanished
 * from her only to-do list and sat "In chair" for days (the walk had one 15 days old). The row now stays:
 * the Paid badge, View invoice (look only, never Collect Payment), View Ledger and a Mark completed button
 * that asks exactly what Appointment Details asks and then completes the visit the same way
 * (`PATCH /api/appointment-workflow/:id/transition`, `{ action: 'complete' }`).
 *
 * The button is offered only where Appointment Details would offer it (`appointmentAccess`: the same rule,
 * the close-out view of yesterday's visit for a non-administrator, a reason for an administrator on a past
 * day) and only to someone who may update appointments (the route's own permission).
 *
 * The lens and its dialog are real. The sheets and dialogs it hands money to are probes.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/lib/actions/worklist', () => ({
  getReceptionWorklist: vi.fn(),
  cancelEstimate: vi.fn(),
  routeVisit: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: [], isLoading: false, error: null }),
}))

// Neighbouring sheets are not under test.
vi.mock('@/features/payment-plans/components/payment-plan-sheet', () => ({
  PaymentPlanSheet: () => null,
}))
vi.mock('@/features/payments/components/invoice-view-sheet', () => ({
  InvoiceViewSheet: (props: { open: boolean; invoiceId: string | null }) =>
    props.open ? <div data-testid="invoice-view">invoice-view:{props.invoiceId}</div> : null,
}))
vi.mock('@/features/activity/components/confirm-estimate-sheet', () => ({
  ConfirmEstimateSheet: () => null,
}))
vi.mock('@/features/activity/components/cancel-visit-dialog', () => ({
  CancelVisitDialog: () => null,
}))
vi.mock('@/features/payments/components/receive-payment-dialog', () => ({
  ReceivePaymentDialog: () => null,
}))
vi.mock('@/features/payments/components/one-time-payment-sheet', () => ({
  OneTimePaymentSheet: () => null,
}))

import { toast } from 'sonner'
import { ReceptionLens } from '@/features/activity/components/reception-lens'
import { PAST_VISIT_REASON_MESSAGE } from '@/features/appointments/appointment-actions'
import { getReceptionWorklist, type WorklistVisit } from '@/lib/actions/worklist'
import { api } from '@/lib/api-client'
import { type PermissionsPayload, PermissionsProvider } from '@/lib/permissions-context'
import { queryKeys } from '@/lib/query-keys'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
afterEach(() => vi.resetAllMocks())

const mockPatch = vi.mocked(api.patch)

const QUESTION = 'Mark this visit as completed?'
const WARNING = 'It moves to Done and cannot be reopened.'

const DAY = 24 * 60 * 60 * 1000
/** Noon, `offsetDays` from today. */
function at(offsetDays: number): Date {
  const d = new Date()
  d.setHours(12, 0, 0, 0)
  return new Date(d.getTime() + offsetDays * DAY)
}
/** Today, already begun: a moment after this morning's midnight (never yesterday's, even just after 00:00). */
function startedToday(): Date {
  const d = new Date()
  d.setHours(0, 0, 0, 1)
  return d
}

/** The permissions a signed-in person holds: appointments:update is what the transition route asks. */
const payload = (over: Partial<PermissionsPayload> = {}): PermissionsPayload => ({
  isAdmin: false,
  scopes: ['portal'],
  accessibleModules: ['appointments', 'payments'],
  permissions: { appointments: ['read', 'create', 'update'], payments: ['read', 'create'] },
  ...over,
})

let n = 0
/** One of the day's visits as the server lists it: arrived today, no invoice. */
function visit(name: string, over: Partial<WorklistVisit> = {}): WorklistVisit {
  n += 1
  return {
    appointmentId: `appt-${n}`,
    patientId: `pat-${n}`,
    patientName: name,
    patientPhone: null,
    doctorId: 'doc-1',
    doctorName: 'Mensah',
    date: startedToday().toISOString(),
    status: 'in_chair',
    type: 'consultation',
    requiresEstimate: false,
    estimateStatus: null,
    checkedInAt: null,
    hasPendingNote: false,
    treatmentBlocked: false,
    treatmentBlockedReason: null,
    estimateInvoiceId: null,
    estimateTotal: null,
    estimateInvoiceStatus: null,
    treatmentPlanId: null,
    visitPaidTotal: 0,
    ...over,
  }
}

/** A visit whose chosen invoice (the one the server shows for it) has this status. */
const invoiced = (name: string, status: string, over: Partial<WorklistVisit> = {}) =>
  visit(name, {
    estimateStatus: 'invoiced',
    estimateInvoiceId: `inv-of-${name}`,
    estimateTotal: 15000,
    estimateInvoiceStatus: status,
    ...over,
  })

const paid = (name: string, over: Partial<WorklistVisit> = {}) => invoiced(name, 'paid', over)

async function renderLens(visits: WorklistVisit[], who: PermissionsPayload = payload()) {
  vi.mocked(getReceptionWorklist).mockResolvedValue({
    success: true,
    data: { date: '2026-12-03', visits },
  } as never)
  const view = renderWithRouter(
    <PermissionsProvider value={who}>
      <ReceptionLens date="2026-12-03" />
    </PermissionsProvider>
  )
  await screen.findByText(visits[0].patientName)
  // The view is handed back: a test can watch what the lens tells the query client.
  return view
}

/** The card of one visit, found through its patient's name. */
const rowOf = (name: string) =>
  screen.getByRole('link', { name }).closest('.shadow-sm') as HTMLElement
const button = (row: HTMLElement, label: string | RegExp) =>
  within(row).queryByRole('button', { name: label })
const markCompleted = (name: string) => button(rowOf(name), 'Mark completed')

/** Open the question from a row's button. */
async function ask(name: string) {
  fireEvent.click(within(rowOf(name)).getByRole('button', { name: 'Mark completed' }))
  await screen.findByText(QUESTION)
}

describe('a paid visit that is still in the chair (P2-208)', () => {
  it('is listed with Paid, View invoice, View Ledger and Mark completed, and nothing to collect', async () => {
    const v = paid('Paid Kofi')
    await renderLens([v])

    const row = rowOf('Paid Kofi')
    expect(within(row).getByText('Paid')).toBeInTheDocument()
    expect(within(row).getByText('In chair')).toBeInTheDocument()
    expect(button(row, /view invoice/i)).toBeInTheDocument()
    expect(within(row).getByRole('link', { name: /view ledger/i })).toHaveAttribute(
      'href',
      `/patients/${v.patientId}?tab=ledger`
    )
    expect(button(row, 'Mark completed')).toBeInTheDocument()
    // Looked at, never collected on.
    expect(button(row, /collect payment/i)).not.toBeInTheDocument()
    expect(button(row, /confirm & pay/i)).not.toBeInTheDocument()
    expect(button(row, /create invoice/i)).not.toBeInTheDocument()
  })

  it('View invoice looks at the paid invoice', async () => {
    await renderLens([paid('Paid Kofi')])

    fireEvent.click(button(rowOf('Paid Kofi'), /view invoice/i) as HTMLElement)

    expect(await screen.findByTestId('invoice-view')).toHaveTextContent(
      'invoice-view:inv-of-Paid Kofi'
    )
  })

  it('is counted among the visits still to do, not among the Done', async () => {
    await renderLens([paid('Paid Kofi'), visit('Arrived Ama', { status: 'checked_in' })])

    expect(screen.getByText(/2 visits/)).toBeInTheDocument()
    expect(screen.queryByText(/Done \(/)).not.toBeInTheDocument()
  })

  it('the button carries a check mark and its words, so a newcomer can find it', async () => {
    await renderLens([paid('Paid Kofi')])

    const label = markCompleted('Paid Kofi') as HTMLElement
    expect(label).toHaveTextContent('Mark completed')
    expect(label.querySelector('svg')).not.toBeNull()
  })
})

describe('Mark completed asks first, then completes the visit the way Appointment Details does', () => {
  it('asks exactly what Appointment Details asks, with the same two buttons; Keep open sends nothing', async () => {
    await renderLens([paid('Paid Kofi')])
    await ask('Paid Kofi')

    expect(screen.getByText(WARNING)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Keep open' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mark completed' })).toBeInTheDocument()
    expect(mockPatch).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Keep open' }))

    await waitFor(() => expect(screen.queryByText(QUESTION)).not.toBeInTheDocument())
    expect(mockPatch).not.toHaveBeenCalled()
    // The row is as it was.
    expect(markCompleted('Paid Kofi')).toBeInTheDocument()
  })

  it('"Mark completed" in the question sends the complete transition once, says so and reads the list again', async () => {
    mockPatch.mockResolvedValue({ success: true, data: {} } as never)
    const v = paid('Paid Kofi')
    await renderLens([v])
    const before = vi.mocked(getReceptionWorklist).mock.calls.length
    await ask('Paid Kofi')

    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }))

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
    // The same call, with the same body, as Appointment Details' own Mark completed.
    expect(mockPatch).toHaveBeenCalledWith(
      `/api/appointment-workflow/${v.appointmentId}/transition`,
      {
        action: 'complete',
      }
    )
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Appointment completed'))
    await waitFor(() =>
      expect(vi.mocked(getReceptionWorklist).mock.calls.length).toBeGreaterThan(before)
    )
    await waitFor(() => expect(screen.queryByText(QUESTION)).not.toBeInTheDocument())
  })

  it('two quick clicks on the answer send one request', async () => {
    let finish: (value: { success: boolean }) => void = () => undefined
    mockPatch.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve as typeof finish
      }) as never
    )
    await renderLens([paid('Paid Kofi')])
    await ask('Paid Kofi')
    const confirm = screen.getByRole('button', { name: 'Mark completed' })

    // Both clicks land before React has redrawn the buttons (inside one act): the second must not send.
    act(() => {
      fireEvent.click(confirm)
      fireEvent.click(confirm)
    })
    finish({ success: true })

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
  })

  it('a refused change keeps the question open, with the server’s sentence, and does not read the list again', async () => {
    mockPatch.mockResolvedValue({
      success: false,
      error: 'This appointment is already completed.',
    } as never)
    await renderLens([paid('Paid Kofi')])
    const before = vi.mocked(getReceptionWorklist).mock.calls.length
    await ask('Paid Kofi')

    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('This appointment is already completed.')
    )
    expect(screen.getByText(QUESTION)).toBeInTheDocument()
    expect(toast.success).not.toHaveBeenCalled()
    expect(vi.mocked(getReceptionWorklist).mock.calls.length).toBe(before)
  })

  // Fix round 1, review Minor 8: a 409 says the list on screen is out of date (the visit was completed on
  // another screen: APPOINTMENT_TERMINAL), so the list is read again, as `sendToDoctor` does for
  // VISIT_ALREADY_INVOICED. The question's behaviour is unchanged: it stays open, with the sentence.
  it('a refusal with status 409 (the visit moved on) reads the list again and keeps the question open', async () => {
    mockPatch.mockResolvedValue({
      success: false,
      error: 'This appointment is already completed and can’t be changed further.',
      code: 'APPOINTMENT_TERMINAL',
      httpStatus: 409,
    } as never)
    await renderLens([paid('Paid Kofi')])
    const before = vi.mocked(getReceptionWorklist).mock.calls.length
    await ask('Paid Kofi')

    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'This appointment is already completed and can’t be changed further.'
      )
    )
    await waitFor(() =>
      expect(vi.mocked(getReceptionWorklist).mock.calls.length).toBeGreaterThan(before)
    )
    expect(screen.getByText(QUESTION)).toBeInTheDocument()
    expect(toast.success).not.toHaveBeenCalled()
  })

  // Fix round 1, review Minor 6: the visit's status changed, and the Scheduling calendar, the Overview and the
  // doctor's list read it too: they are told (`queryKeys.appointments.all`), as Task 8.22-B tells the patient
  // money readers after a payment. The lens's own list is re-read by the lens, as before.
  it('after a completion the appointments queries are invalidated, so the calendar and the Overview follow', async () => {
    mockPatch.mockResolvedValue({ success: true, data: {} } as never)
    const { queryClient } = await renderLens([paid('Paid Kofi')])
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await ask('Paid Kofi')

    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }))

    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.appointments.all })
    )
  })

  it('a refusal invalidates nothing: the visit was not changed', async () => {
    mockPatch.mockResolvedValue({ success: false, error: 'Failed' } as never)
    const { queryClient } = await renderLens([paid('Paid Kofi')])
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await ask('Paid Kofi')

    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed'))
    expect(invalidate).not.toHaveBeenCalled()
  })
})

describe('where Appointment Details would offer Mark completed, and nowhere else', () => {
  it('a visit only Checked In (not yet in the chair) keeps its Paid row and gets no Mark completed today', async () => {
    await renderLens([paid('Waiting Efua', { status: 'checked_in' })])

    const row = rowOf('Waiting Efua')
    expect(within(row).getByText('Paid')).toBeInTheDocument()
    expect(button(row, /view invoice/i)).toBeInTheDocument()
    expect(button(row, 'Mark completed')).not.toBeInTheDocument()
  })

  it('a non-administrator on yesterday’s list may close it out, even a visit left only Checked In', async () => {
    await renderLens([
      paid('Chair Yaw', { date: at(-1).toISOString() }),
      paid('Waiting Efua', { status: 'checked_in', date: at(-1).toISOString() }),
    ])

    expect(markCompleted('Chair Yaw')).toBeInTheDocument()
    expect(markCompleted('Waiting Efua')).toBeInTheDocument()
  })

  it('an older visit is read-only for a non-administrator: the row stays, with no Mark completed', async () => {
    await renderLens([paid('Old Yaw', { date: at(-3).toISOString() })])

    expect(within(rowOf('Old Yaw')).getByText('Paid')).toBeInTheDocument()
    expect(markCompleted('Old Yaw')).not.toBeInTheDocument()
  })

  it('someone who may not update appointments is not offered the button the server would refuse', async () => {
    await renderLens(
      [paid('Paid Kofi')],
      payload({ permissions: { appointments: ['read', 'create'], payments: ['read', 'create'] } })
    )

    expect(within(rowOf('Paid Kofi')).getByText('Paid')).toBeInTheDocument()
    expect(markCompleted('Paid Kofi')).not.toBeInTheDocument()
  })

  it('is for a PAID row only: an invoice still owing is collected on, not completed here', async () => {
    await renderLens([invoiced('Owing Ama', 'issued')])

    const row = rowOf('Owing Ama')
    expect(button(row, /collect payment/i)).toBeInTheDocument()
    expect(button(row, 'Mark completed')).not.toBeInTheDocument()
  })
})

describe('an administrator on a past day', () => {
  const admin = () => payload({ isAdmin: true, permissions: {} })

  it('is asked for a reason, which is required: nothing is sent without one', async () => {
    await renderLens([paid('Old Yaw', { date: at(-3).toISOString() })], admin())
    await ask('Old Yaw')

    expect(screen.getByLabelText(/reason for changing this past appointment/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(PAST_VISIT_REASON_MESSAGE))
    expect(mockPatch).not.toHaveBeenCalled()
    expect(screen.getByText(QUESTION)).toBeInTheDocument()
  })

  it('a reason of fewer than 3 characters is not enough', async () => {
    await renderLens([paid('Old Yaw', { date: at(-3).toISOString() })], admin())
    await ask('Old Yaw')

    fireEvent.change(screen.getByLabelText(/reason for changing this past appointment/i), {
      target: { value: 'ok' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(PAST_VISIT_REASON_MESSAGE))
    expect(mockPatch).not.toHaveBeenCalled()
  })

  it('with a reason it is sent with the change', async () => {
    mockPatch.mockResolvedValue({ success: true, data: {} } as never)
    const v = paid('Old Yaw', { date: at(-3).toISOString() })
    await renderLens([v], admin())
    await ask('Old Yaw')

    fireEvent.change(screen.getByLabelText(/reason for changing this past appointment/i), {
      target: { value: '  Closed after the stock count  ' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }))

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
    expect(mockPatch).toHaveBeenCalledWith(
      `/api/appointment-workflow/${v.appointmentId}/transition`,
      {
        action: 'complete',
        overrideReason: 'Closed after the stock count',
      }
    )
  })

  it('today’s visit needs no reason, and the reason box is not shown', async () => {
    mockPatch.mockResolvedValue({ success: true, data: {} } as never)
    const v = paid('Paid Kofi')
    await renderLens([v], admin())
    await ask('Paid Kofi')

    expect(screen.queryByLabelText(/reason for changing this past appointment/i)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }))

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
    expect(mockPatch).toHaveBeenCalledWith(
      `/api/appointment-workflow/${v.appointmentId}/transition`,
      {
        action: 'complete',
      }
    )
  })

  it('a non-administrator’s close-out of yesterday’s visit sends no reason and shows no box', async () => {
    mockPatch.mockResolvedValue({ success: true, data: {} } as never)
    const v = paid('Chair Yaw', { date: at(-1).toISOString() })
    await renderLens([v])
    await ask('Chair Yaw')

    expect(screen.queryByLabelText(/reason for changing this past appointment/i)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }))

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
    expect(mockPatch.mock.calls[0][1]).toEqual({ action: 'complete' })
  })

  it('the reason typed for one visit is not waiting for the next', async () => {
    await renderLens(
      [
        paid('Old Yaw', { date: at(-3).toISOString() }),
        paid('Older Kofi', { date: at(-4).toISOString() }),
      ],
      admin()
    )
    await ask('Old Yaw')
    fireEvent.change(screen.getByLabelText(/reason for changing this past appointment/i), {
      target: { value: 'Typed for the first' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Keep open' }))
    await waitFor(() => expect(screen.queryByText(QUESTION)).not.toBeInTheDocument())

    await ask('Older Kofi')

    expect(screen.getByLabelText(/reason for changing this past appointment/i)).toHaveValue('')
  })
})

describe('the rest of the list is unchanged', () => {
  // A completed visit is locked for a non-administrator, but not for an administrator: for them only the rule
  // (`appointmentAccess`: a completed visit offers nothing) keeps Mark completed off a Done row.
  it.each([
    ['a non-administrator', payload()],
    ['an administrator', payload({ isAdmin: true, permissions: {} })],
  ])('a Done row is as it was for %s: Paid, View invoice, View Ledger, and no Mark completed', async (_who, viewer) => {
    await renderLens([paid('Done Kwame', { status: 'completed' })], viewer)

    expect(screen.getByText('Done (1)')).toBeInTheDocument()
    const row = rowOf('Done Kwame')
    expect(within(row).getByText('Paid')).toBeInTheDocument()
    expect(within(row).getByText('Completed')).toBeInTheDocument()
    expect(button(row, /view invoice/i)).toBeInTheDocument()
    expect(within(row).getByRole('link', { name: /view ledger/i })).toBeInTheDocument()
    expect(button(row, 'Mark completed')).not.toBeInTheDocument()
    expect(button(row, /cancel visit/i)).not.toBeInTheDocument()
  })

  it('a paid visit whose remainder draft exists (a split confirm) shows the draft, as before', async () => {
    // The first part was confirmed and paid; what reception left unticked is a new draft on the same
    // visit, which the server chooses before the paid one.
    await renderLens([
      invoiced('Split Efua', 'draft', { estimateTotal: 6000, estimateInvoiceId: 'inv-remainder' }),
    ])

    const row = rowOf('Split Efua')
    expect(button(row, /view estimate/i)).toBeInTheDocument()
    expect(button(row, /confirm & pay/i)).toBeInTheDocument()
    expect(button(row, 'Mark completed')).not.toBeInTheDocument()
    expect(within(row).queryByText('Paid')).not.toBeInTheDocument()
  })

  it('a standalone estimate is not a visit: a paid one stays off the list, as before', async () => {
    vi.mocked(getReceptionWorklist).mockResolvedValue({
      success: true,
      data: {
        date: '2026-12-03',
        visits: [paid('Quote Pat', { type: 'estimate', status: 'none', requiresEstimate: true })],
      },
    } as never)
    renderWithRouter(
      <PermissionsProvider value={payload()}>
        <ReceptionLens date="2026-12-03" />
      </PermissionsProvider>
    )

    expect(await screen.findByText(/No visits for this day/)).toBeInTheDocument()
    expect(screen.getByText(/0 visits/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Quote Pat' })).not.toBeInTheDocument()
  })
})

// Fix round 1, review Minor 2. Cancel Visit sat beside Mark completed on a paid visit in the chair, and the
// server refuses a cancel from the chair (409 "A in chair appointment can't be moved to cancelled."), as
// Appointment Details, which offers no Cancel there. The button is drawn only where the shared rule
// (`appointmentAccess(...).actions.cancel`) offers Cancel: before the patient is seated, and for a past visit
// only to an administrator.
describe('Cancel Visit is drawn where Appointment Details would offer Cancel (Minor 2)', () => {
  it('a paid visit in the chair has Mark completed and no Cancel Visit', async () => {
    await renderLens([paid('Paid Kofi')])

    const row = rowOf('Paid Kofi')
    expect(button(row, 'Mark completed')).toBeInTheDocument()
    expect(button(row, /cancel visit/i)).not.toBeInTheDocument()
  })

  it('a visit in the chair that is not paid has none either', async () => {
    await renderLens([visit('Seated Ama')])

    expect(button(rowOf('Seated Ama'), /cancel visit/i)).not.toBeInTheDocument()
  })

  it.each([
    ['checked_in', 'a visit only Checked In'],
    ['scheduled', 'a booked visit'],
    ['confirmed', 'a confirmed visit'],
  ])('%s: %s still has Cancel Visit, paid or not', async (status) => {
    await renderLens([visit('Unpaid Ama', { status }), paid('Paid Kofi', { status })])

    expect(button(rowOf('Unpaid Ama'), /cancel visit/i)).toBeInTheDocument()
    expect(button(rowOf('Paid Kofi'), /cancel visit/i)).toBeInTheDocument()
  })

  it('a non-administrator has none on yesterday’s visit (close-out only) or an older one', async () => {
    await renderLens([
      visit('Yesterday Yaw', { status: 'checked_in', date: at(-1).toISOString() }),
      visit('Older Efua', { status: 'checked_in', date: at(-3).toISOString() }),
    ])

    expect(button(rowOf('Yesterday Yaw'), /cancel visit/i)).not.toBeInTheDocument()
    expect(button(rowOf('Older Efua'), /cancel visit/i)).not.toBeInTheDocument()
  })

  it('an administrator keeps it on a past visit that has not been seated (with the reason the dialog asks for)', async () => {
    await renderLens(
      [visit('Older Efua', { status: 'checked_in', date: at(-3).toISOString() })],
      payload({ isAdmin: true, permissions: {} })
    )

    expect(button(rowOf('Older Efua'), /cancel visit/i)).toBeInTheDocument()
  })

  it('a standalone estimate row is not a visit: whatever status it carries it never gets Cancel Visit', async () => {
    await renderLens([
      visit('Odd Estimate', {
        type: 'estimate',
        status: 'checked_in',
        requiresEstimate: true,
        estimateStatus: 'estimate_ready',
        estimateInvoiceId: 'inv-quote',
        estimateTotal: 9000,
        estimateInvoiceStatus: 'draft',
      }),
    ])

    expect(button(rowOf('Odd Estimate'), /cancel visit/i)).not.toBeInTheDocument()
  })
})

// Fix round 1, review Minor 1. The estimate buttons (View estimate, Confirm & pay, Cancel Estimate) are for the
// visit's DRAFT. They keyed on the visit's stored `estimateStatus` alone, so an estimate issued and paid OUTSIDE
// the lens (the invoice composer's Issue does not touch the visit) left a row that still read `estimate_ready`
// with an invoice that is paid, drawing the estimate buttons without View invoice or Mark completed. The
// server refuses the confirm (there is no draft), so no money moved, but the row offered what could not be
// done. The row now follows the chosen invoice.
describe('a visit that still reads estimate_ready whose chosen invoice is no longer a draft (Minor 1)', () => {
  const stale = (name: string, status: string, over: Partial<WorklistVisit> = {}) =>
    invoiced(name, status, { requiresEstimate: true, estimateStatus: 'estimate_ready', ...over })

  const ESTIMATE_BUTTONS = [/view estimate/i, /confirm & pay/i, /cancel estimate/i]

  it('a paid invoice: View invoice and Mark completed, and none of the estimate buttons', async () => {
    await renderLens([stale('Stale Kofi', 'paid')])

    const row = rowOf('Stale Kofi')
    expect(within(row).getByText('Paid')).toBeInTheDocument()
    expect(button(row, /view invoice/i)).toBeInTheDocument()
    expect(button(row, 'Mark completed')).toBeInTheDocument()
    for (const label of ESTIMATE_BUTTONS) {
      expect(button(row, label), String(label)).not.toBeInTheDocument()
    }
    expect(button(row, /collect payment/i)).not.toBeInTheDocument()
  })

  it('an issued invoice: View invoice and Collect Payment, and none of the estimate buttons', async () => {
    await renderLens([stale('Stale Yaw', 'issued')])

    const row = rowOf('Stale Yaw')
    expect(button(row, /view invoice/i)).toBeInTheDocument()
    expect(button(row, /collect payment/i)).toBeInTheDocument()
    for (const label of ESTIMATE_BUTTONS) {
      expect(button(row, label), String(label)).not.toBeInTheDocument()
    }
  })

  it('a Done row with a paid invoice and the same stale flag shows no Confirm & pay either', async () => {
    await renderLens([stale('Stale Done', 'paid', { status: 'completed' })])

    const row = rowOf('Stale Done')
    expect(button(row, /view invoice/i)).toBeInTheDocument()
    for (const label of ESTIMATE_BUTTONS) {
      expect(button(row, label), String(label)).not.toBeInTheDocument()
    }
  })

  it('a draft on such a visit is still the estimate row: View estimate, Confirm & pay, Cancel Estimate', async () => {
    await renderLens([stale('Quoted Abena', 'draft')])

    const row = rowOf('Quoted Abena')
    for (const label of ESTIMATE_BUTTONS) {
      expect(button(row, label), String(label)).toBeInTheDocument()
    }
    expect(button(row, /view invoice/i)).not.toBeInTheDocument()
    expect(button(row, /collect payment/i)).not.toBeInTheDocument()
  })
})
