/**
 * Task 8.20-C, fix round 1 (review I1) — an open Edit or Reschedule form is not wiped when the list behind it
 * hands the dialog a new row for the same visit.
 *
 * C3 made the shell hand the details dialog the visit's row of the CURRENT list, a new object whenever the
 * row changes. The dialog re-seeds its form from the visit in an effect that depended on that object, so the
 * moment a reload brought a changed row (the patient answered the reminder link, someone else checked the
 * patient in, the tab was refocused) the Notes a receptionist was typing came back empty and a Time she had
 * moved went back to the old one. Before C3 the dialog was handed the row as it was clicked, so the effect
 * only ran when another visit was opened.
 *
 * The form is now seeded when the visit is opened and again when the form is LEFT (Save or Cancel), and not
 * while the same visit is being edited. What the dialog SHOWS still follows the list (the read view once the
 * form is left). Task 8.22-A (P2-203): the calendar-clock icon no longer turns the details into a second inline
 * form; it opens the card's Reschedule dialog, handed the visit as it was when the icon was pressed, and the
 * time typed there survives a reload the same way (the second block below).
 *
 * The shell and the dialog are real, as in `appointments-shell-fresh-copy.test.tsx`; the page's reload is the
 * test re-rendering the shell with a new list of new objects.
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
// The real Reschedule dialog runs (the calendar-clock icon opens the card's own, P2-203); the two this file
// does not touch are stand-ins.
vi.mock(
  '@/features/appointments/components/appointment-action-dialogs',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@/features/appointments/components/appointment-action-dialogs')
    >()),
    SendReminderDialog: () => null,
    NoPaymentCheckInDialog: () => null,
  })
)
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

import { AppointmentDetailDialog } from '@/features/appointments/components/appointment-detail-dialog'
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
beforeEach(() => {
  // The Edit form reads the patient for its picker; nothing here is about that read.
  vi.mocked(api.get).mockResolvedValue({
    success: true,
    data: { id: 'pat-a1', name: 'Patient a1', phone: '0240000001' },
  } as never)
})
afterEach(() => {
  vi.clearAllMocks()
  vi.mocked(updateAppointment).mockResolvedValue({ success: true } as never)
})

// Tomorrow 15:30 for 30 minutes: not a past visit, so Edit and Reschedule are on offer.
const START = (() => {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(15, 30, 0, 0)
  return d
})()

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
    notes: null,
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

const notesBox = () => screen.findByPlaceholderText('Add notes...')

/** The page reloads its list: NEW objects, the visit's row changed in a field the form does not hold. */
async function reload(
  view: ReturnType<typeof renderWithRouter>,
  rows: Array<Record<string, unknown>>
) {
  await act(async () => {
    view.rerender(shell(rows))
  })
}

describe('an open Edit form keeps what was typed when the list hands over a new row (I1)', () => {
  it('the Notes typed survive a reload that changes the open visit’s row', async () => {
    const view = renderWithRouter(shell([row('a1')]))
    await open('a1')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(await notesBox(), { target: { value: 'Bring your X-rays' } })

    // The patient answered the reminder link: the row of the open visit changed.
    await reload(view, [row('a1', { confirmationResponse: 'yes' })])

    expect(await notesBox()).toHaveValue('Bring your X-rays')
  })

  it('and survive several reloads in a row', async () => {
    const view = renderWithRouter(shell([row('a1')]))
    await open('a1')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(await notesBox(), { target: { value: 'Bring your X-rays' } })

    await reload(view, [row('a1', { confirmationResponse: 'yes' })])
    await reload(view, [row('a1', { confirmationResponse: 'yes', confirmationRespondedAt: 'now' })])
    // Same content, new objects: a refetch with no structural sharing.
    await reload(view, [row('a1', { confirmationResponse: 'yes', confirmationRespondedAt: 'now' })])

    expect(await notesBox()).toHaveValue('Bring your X-rays')
  })

  it('a note typed over a note that was already there is not put back either', async () => {
    const view = renderWithRouter(shell([row('a1', { notes: 'Old note' })]))
    await open('a1')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    expect(await notesBox()).toHaveValue('Old note')
    fireEvent.change(await notesBox(), { target: { value: 'New note' } })

    await reload(view, [row('a1', { notes: 'Old note', confirmationResponse: 'yes' })])

    expect(await notesBox()).toHaveValue('New note')
  })
})

// The calendar-clock icon opens the card's "Reschedule appointment" dialog now (P2-203), not an inline form. The
// dialog fills its boxes from the visit it is handed, so the details hand it the visit as it was when the icon
// was pressed: a reload that brings a new object for the same visit must not wipe the time that was moved.
describe('an open Reschedule dialog keeps the time that was moved (I1)', () => {
  const newTimeBox = () => screen.findByLabelText('New time *')

  it('the time typed survives a reload, while the details behind the dialog follow the new row', async () => {
    const view = renderWithRouter(shell([row('a1')]))
    await open('a1')
    fireEvent.click(await screen.findByRole('button', { name: 'Reschedule' }))
    fireEvent.change(await newTimeBox(), { target: { value: '16:30' } })

    // Someone corrected the patient's name on the record: the details behind the dialog show it.
    await reload(view, [row('a1', { patient: { name: 'Patient a1 (corrected)' } })])

    expect(await newTimeBox()).toHaveValue('16:30')
    expect(screen.getByText('Patient a1 (corrected)')).toBeInTheDocument()
    // And the old name is gone from the details behind it. (The dialog's own sentence still names the visit as
    // it was when the clock was pressed, inside a longer sentence: "For Patient a1. Pick a new date ...", so it
    // is not an exact match for this text.)
    expect(screen.queryByText('Patient a1')).not.toBeInTheDocument()
  })

  it('and Save sends the time that was typed, not the old one', async () => {
    const view = renderWithRouter(shell([row('a1')]))
    await open('a1')
    fireEvent.click(await screen.findByRole('button', { name: 'Reschedule' }))
    fireEvent.change(await newTimeBox(), { target: { value: '16:30' } })
    await reload(view, [row('a1', { confirmationResponse: 'yes' })])

    fireEvent.click(screen.getByRole('button', { name: 'Save new time' }))

    await waitFor(() => expect(updateAppointment).toHaveBeenCalledTimes(1))
    const sent = vi.mocked(updateAppointment).mock.calls[0][1] as { date: Date }
    expect(new Date(sent.date).getHours()).toBe(16)
    expect(new Date(sent.date).getMinutes()).toBe(30)
  })
})

describe('leaving the form starts the next one from the latest copy (I1)', () => {
  it('after Cancel the form holds what the NEW row says, not what was typed or seeded before', async () => {
    const view = renderWithRouter(shell([row('a1')]))
    await open('a1')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(await notesBox(), { target: { value: 'Typed, then thrown away' } })
    // Someone else wrote a note on the visit while the form was open.
    await reload(view, [
      row('a1', { notes: 'Written by someone else', confirmationResponse: 'yes' }),
    ])
    expect(await notesBox()).toHaveValue('Typed, then thrown away')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    // The read view shows the new copy, and the next Edit starts from it.
    expect(await screen.findByText('Written by someone else')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(await notesBox()).toHaveValue('Written by someone else')
  })

  it('after Save the dialog shows what was saved, and the next Edit starts from it (C3 still holds)', async () => {
    vi.mocked(updateAppointment).mockImplementation((async (
      _id: string,
      data: { notes?: string | null; date: Date }
    ) => ({
      success: true,
      smsSent: false,
      data: {
        id: 'a1',
        patientId: 'pat-a1',
        doctorId: 'doc-1',
        durationMinutes: 30,
        type: 'consultation',
        status: 'confirmed',
        notes: data.notes ?? null,
        date: data.date.toISOString(),
      },
    })) as never)
    const view = renderWithRouter(shell([row('a1')]))
    await open('a1')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(await notesBox(), { target: { value: 'Bring your X-rays' } })
    await reload(view, [row('a1', { confirmationResponse: 'yes' })])

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    // The Notes box is a textarea (Task 8.22-G, G-1), and a textarea's text is its value, so it matches this
    // text while the form is still open: wait for the form to be left, then read the Description.
    await waitFor(() =>
      expect(screen.queryByPlaceholderText('Add notes...')).not.toBeInTheDocument()
    )
    expect(screen.getByText('Bring your X-rays')).toBeInTheDocument()
    expect(screen.queryByText('No description provided.')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(await notesBox()).toHaveValue('Bring your X-rays')
  })

  it('opening the visit again after the dialog was closed starts from the list’s current row', async () => {
    const view = renderWithRouter(shell([row('a1', { notes: 'First' })]))
    await open('a1')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(await notesBox(), { target: { value: 'Typed, then closed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await reload(view, [row('a1', { notes: 'Second' })])

    await open('a1')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))

    expect(await notesBox()).toHaveValue('Second')
  })

  it('and when the list did not change in between, the form is the stored note, not the one that was typed and closed', async () => {
    renderWithRouter(shell([row('a1', { notes: 'First' })]))
    await open('a1')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(await notesBox(), { target: { value: 'Typed, then closed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    await open('a1')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))

    // Closing the dialog leaves the form like Cancel does: the next one starts from the visit, not from the
    // text that was thrown away with the old one.
    expect(await notesBox()).toHaveValue('First')
  })
})

describe('a different visit is a new form, whatever the old one held (I1)', () => {
  it('a dialog in Edit mode that is handed another visit shows that visit’s values', async () => {
    const onOpenChange = vi.fn()
    const first = row('a1', { notes: 'Note of the first visit' })
    const view = renderWithRouter(
      <AppointmentDetailDialog
        open
        onOpenChange={onOpenChange}
        appointment={first as never}
        isAdmin
      />
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(await notesBox(), { target: { value: 'Typed on the first visit' } })

    view.rerender(
      <AppointmentDetailDialog
        open
        onOpenChange={onOpenChange}
        appointment={row('a2', { notes: 'Note of the second visit' }) as never}
        isAdmin
      />
    )

    expect(await notesBox()).toHaveValue('Note of the second visit')
  })
})
