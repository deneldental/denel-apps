/**
 * F09 — the Today column's check-in rules.
 * See project-docs/DENEL_FRAMADA_AUDIT_2026-10-25.md (F09, F10, F11).
 *
 *  - Check In was offered for EVERY non-terminal status, including a patient already
 *    checked in or in the chair. Clicking it reopened the payment sheet and allowed a
 *    second payment for the same visit.
 *  - The list dropped any visit whose slot time had passed, so a patient who arrived
 *    late vanished from the actionable list. Task 8.8 (P2-24, E2) widened the fix: every
 *    visit of the day stays (arrived ones too, and a walk-in recorded "now"), except the
 *    ones that never happened; completed visits are listed under Done.
 *  - Check In runs the shared flow for that visit; a finished check-in reloads the list.
 *
 * The column is real; payment sheets and network calls are stubbed.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

/** The props the stubbed payment sheets and dialogs are given, as the tests use them. */
type StubProps = {
  open?: boolean
  onOpenChange: (open: boolean) => void
  onSuccess?: (info?: { checkedIn?: boolean }) => void
  onNoPayment?: () => void
  onCheckedIn?: () => void
  [key: string]: unknown
}

const sheet = vi.hoisted(() => ({ props: null as null | StubProps }))

vi.mock('@/features/appointments/components/add-appointment-sheet', () => ({
  AddAppointmentSheet: () => null,
}))
vi.mock('@/features/appointments/components/add-walk-in-sheet', () => ({
  AddWalkInSheet: () => null,
}))
vi.mock('@/features/appointments/components/appointment-action-dialogs', () => ({
  NoPaymentCheckInDialog: () => null,
  RescheduleAppointmentDialog: () => null,
  SendReminderDialog: () => null,
}))
vi.mock('@/features/appointments/components/block-time-sheet', () => ({
  BlockTimeSheet: () => null,
}))
vi.mock('@/features/appointments/components/website-bookings-panel', () => ({
  WebsiteBookingsPanel: () => null,
}))
vi.mock('@/features/payments/components/accept-payment-sheet', () => ({
  AcceptPaymentSheet: (props: StubProps) => {
    sheet.props = props
    return props.open ? (
      <button
        type="button"
        onClick={() => {
          props.onOpenChange(false)
          props.onSuccess?.({ checkedIn: true })
        }}
      >
        stub: payment taken and checked in
      </button>
    ) : null
  },
}))
vi.mock('@/lib/actions/appointments', () => ({
  updateAppointment: vi.fn(),
  checkInAppointment: vi.fn(),
}))
vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn().mockResolvedValue({ success: true, data: [] }), patch: vi.fn() },
}))
vi.mock('@/lib/permissions-context', () => ({ useCan: vi.fn(() => true) }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { UpcomingAppointmentsColumn } from '@/features/appointments/components/upcoming-appointments-column'
import { renderWithRouter } from './_test-utils'

beforeAll(() => {
  // Radix menus lean on pointer-capture, scrolling and ResizeObserver, which jsdom lacks.
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>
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
afterEach(() => {
  vi.clearAllMocks()
  sheet.props = null
})

/** Later today, so the slot time has not passed whatever time the suite runs. */
function laterToday(): Date {
  const d = new Date()
  d.setHours(23, 59, 0, 0)
  return d
}
/** Earlier today, always on today's date: half the time since midnight, at most 30 minutes ago. */
function earlierToday(): Date {
  const now = Date.now()
  const startOfDay = new Date(now)
  startOfDay.setHours(0, 0, 0, 0)
  return new Date(now - Math.min(30 * 60 * 1000, (now - startOfDay.getTime()) / 2))
}

let n = 0
function visit(name: string, status: string, date: Date) {
  n += 1
  return {
    id: `appt-${n}`,
    patientId: `pat-${n}`,
    date,
    status,
    patient: { id: `pat-${n}`, name, phone: '+233201234567' },
    doctor: { id: 'doc-1', user: { name: 'Dr. Mensah' } },
  }
}

function mount(appointments: ReturnType<typeof visit>[]) {
  const onReload = vi.fn()
  renderWithRouter(
    <UpcomingAppointmentsColumn
      appointments={appointments}
      unavailability={[]}
      onReload={onReload}
    />
  )
  return { onReload }
}

describe('who is offered Check In', () => {
  it.each(['scheduled', 'confirmed', 'rescheduled'])('a %s visit', (status) => {
    mount([visit('Ama Mensah', status, laterToday())])
    expect(screen.getByText('Check In')).toBeInTheDocument()
  })

  it.each([
    'checked_in',
    'in_chair',
  ])('a visit that is already %s is NOT (that reopened the payment sheet)', (status) => {
    mount([visit('Ama Mensah', status, laterToday())])
    expect(screen.getByText('Ama Mensah')).toBeInTheDocument()
    expect(screen.queryByText('Check In')).not.toBeInTheDocument()
  })

  it('a checked-in visit still offers Cancel, and none of the pre-arrival actions', async () => {
    mount([visit('Ama Mensah', 'checked_in', laterToday())])
    await userEvent.click(screen.getByRole('button', { name: 'More options' }))

    expect(await screen.findByText('Cancel appointment')).toBeInTheDocument()
    for (const label of ['Mark no-show', 'Reschedule', 'Send reminder']) {
      expect(screen.queryByText(label)).not.toBeInTheDocument()
    }
  })

  it('an in-chair visit offers no action at all', () => {
    mount([visit('Ama Mensah', 'in_chair', laterToday())])
    expect(screen.queryByRole('button', { name: 'More options' })).not.toBeInTheDocument()
  })

  it('a scheduled visit that has started still offers the whole menu', async () => {
    mount([visit('Ama Mensah', 'scheduled', earlierToday())])
    await userEvent.click(screen.getByRole('button', { name: 'More options' }))

    for (const label of ['Reschedule', 'Send reminder', 'Mark no-show', 'Cancel appointment']) {
      expect(await screen.findByText(label)).toBeInTheDocument()
    }
  })

  // Task 8.8 (P2-45): the server refuses a no-show for a visit that has not started, so the menu does
  // not offer it (hidden, not disabled).
  it('a scheduled visit that has not started offers no no-show; the rest of the menu stays', async () => {
    mount([visit('Ama Mensah', 'scheduled', laterToday())])
    await userEvent.click(screen.getByRole('button', { name: 'More options' }))

    for (const label of ['Reschedule', 'Send reminder', 'Cancel appointment']) {
      expect(await screen.findByText(label)).toBeInTheDocument()
    }
    expect(screen.queryByText('Mark no-show')).not.toBeInTheDocument()
  })
})

describe('a late arrival does not vanish from the list', () => {
  it('a visit whose slot time has passed but who has not arrived stays', () => {
    mount([visit('Late Patient', 'scheduled', earlierToday())])
    expect(screen.getByText('Late Patient')).toBeInTheDocument()
    expect(screen.getByText('Check In')).toBeInTheDocument()
  })

  it.each(['confirmed', 'rescheduled'])('also when %s', (status) => {
    mount([visit('Late Patient', status, earlierToday())])
    expect(screen.getByText('Late Patient')).toBeInTheDocument()
  })

  // Task 8.8 (P2-24, E2): a visit that had arrived and whose slot time had passed was dropped, so a
  // walk-in (created checked_in with date = now) vanished the moment it was recorded, and so did anyone
  // checked in a little after their slot. Every visit of the day is listed; only the ones that never
  // happened are not.
  it('a checked_in visit whose time has passed is listed', () => {
    mount([visit('Seen Already', 'checked_in', earlierToday())])
    expect(screen.getByText('Seen Already')).toBeInTheDocument()
  })

  it('a walk-in (checked_in, date = now) is listed', () => {
    mount([visit('Walk In', 'checked_in', new Date())])
    expect(screen.getByText('Walk In')).toBeInTheDocument()
  })

  it('an in-chair visit whose time has passed is listed too', () => {
    mount([visit('In The Chair', 'in_chair', earlierToday())])
    expect(screen.getByText('In The Chair')).toBeInTheDocument()
  })

  it('cancelled and no_show are still hidden', () => {
    mount([
      visit('Gone Patient', 'cancelled', laterToday()),
      visit('Absent Patient', 'no_show', laterToday()),
      visit('Absent Dash', 'no-show', laterToday()),
      visit('Here Patient', 'scheduled', laterToday()),
    ])
    for (const name of ['Gone Patient', 'Absent Patient', 'Absent Dash']) {
      expect(screen.queryByText(name)).not.toBeInTheDocument()
    }
    expect(screen.getByText('Here Patient')).toBeInTheDocument()
  })
})

/**
 * Task 8.8 (P2-24): a completed visit stays on the day's list, in its own "Done" section after the visits
 * still to do. Done cards are read-only (no Check In, no menu), a click still opens the details, and the
 * header counts what is left to do apart from what is done.
 */
describe('the Done section (P2-24)', () => {
  /** The card of a visit: the root div that holds the visit's button and, if it has any, its actions. */
  const cardOf = (name: string) =>
    screen.getByText(name).closest('button')?.parentElement as HTMLElement

  it('a completed visit is listed under Done with no menu', () => {
    mount([
      visit('Ama Mensah', 'scheduled', laterToday()),
      visit('Done Patient', 'completed', earlierToday()),
    ])

    expect(screen.getByText('Done (1)')).toBeInTheDocument()
    const card = cardOf('Done Patient')
    expect(within(card).queryByText('Check In')).not.toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'More options' })).not.toBeInTheDocument()
    // The only thing on a Done card is the visit itself.
    expect(within(card).getAllByRole('button')).toHaveLength(1)
    // …and the visit still to do keeps its own.
    expect(within(cardOf('Ama Mensah')).getByText('Check In')).toBeInTheDocument()
  })

  it('lists the visits to do first, in time order, then Done', () => {
    mount([
      visit('Done Patient', 'completed', earlierToday()),
      visit('Late Pat', 'scheduled', laterToday()),
      visit('Early Pat', 'scheduled', earlierToday()),
    ])

    const order = ['Early Pat', 'Late Pat', 'Done (1)', 'Done Patient'].map((text) =>
      screen.getByText(text)
    )
    for (let i = 1; i < order.length; i++) {
      expect(
        order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING,
        `${order[i - 1].textContent} comes before ${order[i].textContent}`
      ).toBeTruthy()
    }
  })

  it("the header reads 'N appointments · M done'", () => {
    mount([
      visit('One', 'scheduled', laterToday()),
      visit('Two', 'checked_in', earlierToday()),
      visit('Three', 'completed', earlierToday()),
      visit('Four', 'completed', earlierToday()),
      visit('Five', 'cancelled', earlierToday()),
    ])

    // Done visits never count as "appointments to do"; hidden ones count for nothing.
    expect(screen.getByText(/2 appointments · 2 done/)).toBeInTheDocument()
    expect(screen.getByText('Done (2)')).toBeInTheDocument()
  })

  it('says only the count when nothing is done, and speaks of one appointment in the singular', () => {
    mount([visit('One', 'scheduled', laterToday())])

    expect(screen.getByText(/1 appointment\b/)).toBeInTheDocument()
    expect(screen.queryByText(/done/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Done \(/)).not.toBeInTheDocument()
  })

  it('a day with only done visits lists them under Done and does not claim there are no appointments', () => {
    mount([visit('Done Patient', 'completed', earlierToday())])

    expect(screen.getByText(/0 appointments · 1 done/)).toBeInTheDocument()
    expect(screen.getByText('Done Patient')).toBeInTheDocument()
    expect(screen.queryByText(/No appointments on/)).not.toBeInTheDocument()
  })

  it('a day with nothing at all says so', () => {
    mount([visit('Gone', 'cancelled', laterToday())])

    expect(screen.getByText(/No appointments on/)).toBeInTheDocument()
  })

  it('a Done card opens read-only details with no action buttons', async () => {
    const onAppointmentClick = vi.fn()
    const a = visit('Done Patient', 'completed', earlierToday())
    renderWithRouter(
      <UpcomingAppointmentsColumn
        appointments={[a]}
        unavailability={[]}
        onReload={vi.fn()}
        onAppointmentClick={onAppointmentClick}
      />
    )

    await userEvent.click(screen.getByText('Done Patient'))

    expect(onAppointmentClick).toHaveBeenCalledTimes(1)
    expect(onAppointmentClick).toHaveBeenCalledWith(a)
    const card = cardOf('Done Patient')
    for (const name of ['Check In', 'More options', 'Cancel appointment', 'Mark no-show']) {
      expect(within(card).queryByRole('button', { name })).not.toBeInTheDocument()
    }
  })

  it('a clinical user (a doctor) sees Done cards the same way', () => {
    renderWithRouter(
      <UpcomingAppointmentsColumn
        appointments={[visit('Done Patient', 'completed', earlierToday())]}
        unavailability={[]}
        onReload={vi.fn()}
        isClinicalUser
      />
    )

    expect(screen.getByText('Done (1)')).toBeInTheDocument()
    expect(screen.getByText('Done Patient')).toBeInTheDocument()
  })
})

describe('Check In runs the shared flow for that visit', () => {
  it('opens the payment sheet carrying the visit and its patient', async () => {
    const a = visit('Ama Mensah', 'scheduled', laterToday())
    mount([a])
    await userEvent.click(screen.getByText('Check In'))

    await waitFor(() => expect(sheet.props?.open).toBe(true))
    expect(sheet.props).toMatchObject({
      appointmentId: a.id,
      presetPatientId: a.patientId,
      showNoPaymentOption: true,
    })
  })

  it('a finished check-in reloads the list', async () => {
    const { onReload } = mount([visit('Ama Mensah', 'scheduled', laterToday())])
    await userEvent.click(screen.getByText('Check In'))
    await userEvent.click(await screen.findByText('stub: payment taken and checked in'))

    await waitFor(() => expect(onReload).toHaveBeenCalled())
  })

  // Review M-1: the check-in flow forgets an attempt when it ends, so it relies on its caller to clear the visit
  // it was given (the column does, with `setCheckInAppt(null)`); a caller that kept it set would see the payment
  // sheet open again straight after a successful check-in, and a second payment could be taken. `onReload` is a
  // mock here, so the list still holds the visit (and its Check In): it is the column that closes the flow.
  it('after a successful one-time check-in no payment sheet is open', async () => {
    const { onReload } = mount([visit('Ama Mensah', 'scheduled', laterToday())])
    await userEvent.click(screen.getByText('Check In'))
    await userEvent.click(await screen.findByText('stub: payment taken and checked in'))
    await waitFor(() => expect(onReload).toHaveBeenCalled())

    expect(sheet.props?.open).toBe(false)
    expect(screen.queryByText('stub: payment taken and checked in')).not.toBeInTheDocument()
  })
})
