/**
 * Task 8.20-C (P2-152) — the visit details dialog is handed its visit by the Scheduling shell, and the
 * shell kept the row as it was CLICKED. The list behind it reloaded after a save (and after a cancel);
 * the copy in the shell's state did not, so the open dialog read the old status and time until it was
 * closed and opened again.
 *
 * The shell now keeps which visit is open and hands the dialog that visit's row of the CURRENT list. The
 * clicked copy stays as the fallback for a row the list no longer holds (a visit moved out of the months
 * the page loads), so an open dialog is never blanked.
 *
 * The shell and the dialog are real. The calendar, the day column and the two sheets are stand-ins: one
 * button per visit stands for a click on the calendar, and the page's reload is the test re-rendering the
 * shell with a new list of new objects, as a refetch hands one over.
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/appointments', () => ({
  updateAppointment: vi.fn().mockResolvedValue({ success: true }),
  checkInAppointment: vi.fn(),
}))
vi.mock('@/lib/actions/doctor-availability', () => ({
  getDoctorUnavailability: vi.fn().mockResolvedValue({ success: true, data: [] }),
}))
vi.mock('@/lib/actions/doctors', () => ({
  getDoctors: vi.fn().mockResolvedValue({ success: true, data: [] }),
}))
vi.mock('@/lib/actions/google-calendar', () => ({
  getAppointmentSyncStatus: vi.fn().mockResolvedValue({ success: true, data: null }),
  resyncAppointmentToGoogle: vi.fn(),
}))
vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: [], isLoading: false, error: null }),
}))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({ hasPermission: () => false, isAdmin: false, isLoading: false }),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))
vi.mock('@/features/appointments/components/appointment-action-dialogs', () => ({
  SendReminderDialog: () => null,
  NoPaymentCheckInDialog: () => null,
  // The calendar-clock icon opens the card's Reschedule dialog now (P2-203); these tests reach the inline
  // form through Edit, which is the one that still saves through the dialog's own Save Changes.
  RescheduleAppointmentDialog: () => null,
}))
// The red cross asks a question first (P2-202), whose paid-notice reads what was paid for the visit.
vi.mock('@/lib/actions/worklist', () => ({
  getVisitPaidTotal: vi.fn().mockResolvedValue({ success: true, data: { paidTotal: 0 } }),
}))
vi.mock('@/features/payments/components/accept-payment-sheet', () => ({
  AcceptPaymentSheet: () => null,
}))
vi.mock('@/features/appointments/components/add-appointment-sheet', () => ({
  AddAppointmentSheet: () => null,
}))
vi.mock('@/features/appointments/components/unavailability-detail-dialog', () => ({
  UnavailabilityDetailDialog: () => null,
}))
vi.mock('@/features/appointments/components/upcoming-appointments-column', () => ({
  UpcomingAppointmentsColumn: () => null,
}))
vi.mock('@/features/appointments/components/appointment-calendar', () => ({
  AppointmentCalendar: ({
    appointments,
    onAppointmentClick,
  }: {
    appointments: Array<{ id: string }>
    onAppointmentClick: (a: { id: string }) => void
  }) => (
    <div>
      {appointments.map((a) => (
        <button key={a.id} type="button" onClick={() => onAppointmentClick(a)}>
          {`open ${a.id}`}
        </button>
      ))}
    </div>
  ),
}))

import { AppointmentsShell } from '@/features/appointments/components/appointments-shell'
import { updateAppointment } from '@/lib/actions/appointments'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

beforeAll(() => {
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
// Edit's form reads the patient for its picker (the Reschedule icon used to open a form with no picker, and
// these tests now reach the inline form through Edit): nothing here is about that read, but an unanswered one
// is an unhandled rejection in the run.
beforeEach(() => {
  vi.mocked(api.get).mockResolvedValue({
    success: true,
    data: { id: 'pat-a1', name: 'Patient a1', phone: '0240000001' },
  } as never)
})
afterEach(() => {
  vi.clearAllMocks()
  vi.mocked(updateAppointment).mockResolvedValue({ success: true } as never)
})

// Tomorrow 15:30 for 30 minutes: not a past visit.
const START = (() => {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(15, 30, 0, 0)
  return d
})()
const HOUR = 60 * 60_000

/** A visit as the list gives it: a row with its patient and doctor. */
function row(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    patientId: `pat-${id}`,
    doctorId: 'doc-1',
    date: START.toISOString(),
    durationMinutes: 30,
    status: 'confirmed',
    type: 'consultation',
    patient: { name: `Patient ${id}` },
    doctor: { user: { name: 'Dr. Owusu' } },
    ...over,
  }
}

function shell(appointments: Array<Record<string, unknown>>) {
  return (
    <AppointmentsShell
      appointments={appointments as never}
      unavailability={[]}
      isAdmin
      onReload={() => {}}
    />
  )
}

/** Open a visit the way the calendar does: the shell is told the row it holds. */
async function open(id: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: `open ${id}` }))
  })
}

describe('the open details dialog follows the list behind it (P2-152)', () => {
  it('shows the status and time the reloaded list holds, without being closed and opened again', async () => {
    const view = renderWithRouter(shell([row('a1')]))
    await open('a1')
    expect(screen.getByText('confirmed')).toBeInTheDocument()
    expect(screen.getByText(/3:30 PM\s*-\s*4:00 PM/)).toBeInTheDocument()

    // The page reloads its list after a save: NEW objects, the visit moved an hour and now rescheduled.
    view.rerender(
      shell([
        row('a1', { status: 'rescheduled', date: new Date(START.getTime() + HOUR).toISOString() }),
      ])
    )

    expect(await screen.findByText('rescheduled')).toBeInTheDocument()
    expect(screen.getByText(/4:30 PM\s*-\s*5:00 PM/)).toBeInTheDocument()
    expect(screen.queryByText('confirmed')).not.toBeInTheDocument()
    expect(screen.queryByText(/3:30 PM/)).not.toBeInTheDocument()
  })

  it('follows the open visit only: another visit of the list does not take its place', async () => {
    const view = renderWithRouter(shell([row('a1'), row('a2')]))
    await open('a2')
    expect(screen.getByText('Patient a2')).toBeInTheDocument()

    view.rerender(
      shell([row('a1', { status: 'cancelled' }), row('a2', { notes: 'Bring your X-rays' })])
    )

    expect(await screen.findByText('Bring your X-rays')).toBeInTheDocument()
    expect(screen.getByText('Patient a2')).toBeInTheDocument()
    expect(screen.queryByText('Patient a1')).not.toBeInTheDocument()
    expect(screen.getByText('confirmed')).toBeInTheDocument()
  })

  it('a visit the list no longer holds keeps the dialog on the last copy: it is not blanked', async () => {
    const view = renderWithRouter(shell([row('a1')]))
    await open('a1')
    expect(screen.getByText('Patient a1')).toBeInTheDocument()

    // The visit was moved out of the months the page loads: its row is gone from the list.
    view.rerender(shell([]))

    expect(screen.getByText('Appointment Details')).toBeInTheDocument()
    expect(screen.getByText('Patient a1')).toBeInTheDocument()
    expect(screen.getByText('confirmed')).toBeInTheDocument()
  })

  it('opening a visit again shows the list’s current row', async () => {
    const view = renderWithRouter(shell([row('a1')]))
    await open('a1')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    view.rerender(shell([row('a1', { status: 'rescheduled' })]))

    await open('a1')

    expect(await screen.findByText('rescheduled')).toBeInTheDocument()
  })
})

// Task 8.20-C, fix round 1 (review m1): the saved answer and the fallback copy were tied to the OBJECT the
// dialog or the shell held when the click was made, so two corners still showed the visit as it was before:
// (a) a reload swapped the row after Save was pressed and before the answer arrived, so the answer was
// stamped on a row the dialog no longer showed; (b) when the list stopped holding the visit, the shell fell
// back to the row as it was clicked, which a reload before the Cancel had already replaced.
describe('the dialog keeps the freshest copy of the open visit (m1)', () => {
  /** The server's answer to a change of the visit `a1`: the stored row after it, scalars only. */
  const answered = (over: Record<string, unknown>) => ({
    success: true,
    smsSent: false,
    data: {
      id: 'a1',
      patientId: 'pat-a1',
      doctorId: 'doc-1',
      durationMinutes: 30,
      type: 'consultation',
      status: 'confirmed',
      notes: null,
      date: START.toISOString(),
      ...over,
    },
  })

  it('(b0) when the list stops holding the visit, the dialog keeps the last row the list held, not the row as clicked', async () => {
    const view = renderWithRouter(shell([row('a1')]))
    await open('a1')
    // A reload brings a changed row; the dialog shows it.
    view.rerender(shell([row('a1', { status: 'rescheduled' })]))
    expect(await screen.findByText('rescheduled')).toBeInTheDocument()

    // The next reload no longer holds the visit (a scoped doctor's list drops some statuses; a visit moved out
    // of the months the page loads leaves it): the dialog keeps what it showed last.
    view.rerender(shell([]))

    expect(screen.getByText('Appointment Details')).toBeInTheDocument()
    expect(screen.getByText('rescheduled')).toBeInTheDocument()
    expect(screen.queryByText('confirmed')).not.toBeInTheDocument()
  })

  it('(a) the saved answer is shown even when a reload swapped the row while the save was on its way', async () => {
    const view = renderWithRouter(shell([row('a1')]))
    await open('a1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByLabelText('Time'), { target: { value: '16:30' } })
    let answer: (value: unknown) => void = () => undefined
    vi.mocked(updateAppointment).mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve
        }) as never
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(updateAppointment).toHaveBeenCalledTimes(1))

    // A background reload lands while the answer is on its way: a NEW row for the open visit, as it was
    // before the change was stored.
    await act(async () => {
      view.rerender(shell([row('a1', { confirmationResponse: 'yes' })]))
    })
    await act(async () => {
      answer(
        answered({
          status: 'rescheduled',
          date: new Date(START.getTime() + HOUR).toISOString(),
        })
      )
    })

    expect(await screen.findByText('rescheduled')).toBeInTheDocument()
    expect(screen.getByText(/4:30 PM\s*-\s*5:00 PM/)).toBeInTheDocument()
    expect(screen.queryByText('confirmed')).not.toBeInTheDocument()
  })

  it('(b) a cancelled visit that then leaves the list stays cancelled, although a reload had replaced the row before the Cancel', async () => {
    const view = renderWithRouter(shell([row('a1')]))
    await open('a1')
    // A reload replaces the row the dialog shows, before anyone presses Cancel.
    view.rerender(shell([row('a1', { confirmationResponse: 'yes' })]))
    // The cross asks first (P2-202); the question cancels with the card's request, whose answer is the row.
    vi.mocked(api.patch).mockResolvedValue(answered({ status: 'cancelled' }) as never)

    fireEvent.click(screen.getByRole('button', { name: 'Cancel appointment' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel Appointment' }))
    expect(await screen.findByText('cancelled')).toBeInTheDocument()

    // The page reloads: its list no longer holds a cancelled visit.
    view.rerender(shell([]))

    expect(screen.getByText('cancelled')).toBeInTheDocument()
    expect(screen.queryByText('confirmed')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancel appointment' })).not.toBeInTheDocument()
  })

  it('a NEWER row from the list is never hidden by an older saved answer', async () => {
    const view = renderWithRouter(shell([row('a1')]))
    await open('a1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByLabelText('Time'), { target: { value: '16:30' } })
    vi.mocked(updateAppointment).mockResolvedValue(
      answered({
        status: 'rescheduled',
        date: new Date(START.getTime() + HOUR).toISOString(),
      }) as never
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
    expect(await screen.findByText('rescheduled')).toBeInTheDocument()

    // Someone checks the patient in: the list now holds a newer row for the visit.
    await act(async () => {
      view.rerender(shell([row('a1', { status: 'checked_in' })]))
    })

    expect(await screen.findByText('checked in')).toBeInTheDocument()
    expect(screen.queryByText('rescheduled')).not.toBeInTheDocument()
  })
})
