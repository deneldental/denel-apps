/**
 * Task 8.22-G (G-1, P2-237) — two notes on one visit are two lines on the screen.
 *
 * Seen live: Appointment Details → Description read "Guide visit: doctor first Checked in without payment: …",
 * the booking note and the check-in line run together on one line. The server joins the two with a line break
 * (`appendVisitNote`, backend `lib/visit-note.ts`), but HTML collapses a break into a space unless the element
 * keeps it, and the Edit form's Notes box was a single-line `<input>`, which drops a break from its value
 * altogether (so editing a visit that already held two lines glued them together and saved them that way).
 *
 * Now:
 *  - the Description keeps the breaks (`whitespace-pre-line`);
 *  - the Edit form's Notes is a multi-line box, so a stored break is shown in it and a typed one is sent;
 *  - the day's "more" sheet, the other place a visit's notes are printed, keeps them too.
 *
 * jsdom has no layout and no Tailwind, so what a line break "looks like" is pinned the way the other detail
 * screens pin it: the text keeps its break, and the element carries the class that keeps it on screen.
 *
 * The dialog and the sheet are real. Their neighbours are stubbed as in appointment-detail-read-only.test.tsx.
 */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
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
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))
vi.mock('@/features/appointments/components/appointment-action-dialogs', () => ({
  SendReminderDialog: () => null,
  NoPaymentCheckInDialog: () => null,
  RescheduleAppointmentDialog: () => null,
}))
vi.mock('@/lib/actions/worklist', () => ({
  getVisitPaidTotal: vi.fn().mockResolvedValue({ success: true, data: { paidTotal: 0 } }),
}))
vi.mock('@/features/payments/components/accept-payment-sheet', () => ({
  AcceptPaymentSheet: () => null,
}))

import { AppointmentDetailDialog } from '@/features/appointments/components/appointment-detail-dialog'
import { DayAppointmentsSheet } from '@/features/appointments/components/calendar/day-appointments-sheet'
import { updateAppointment } from '@/lib/actions/appointments'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
beforeEach(() => {
  // The Edit form reads the patient for its picker; nothing here is about that read.
  vi.mocked(api.get).mockResolvedValue({
    success: true,
    data: { id: 'pat-1', name: 'Ama Mensah', phone: '0240000001' },
  } as never)
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

/** What the server leaves in the notes after a check-in without payment: the booking note, then the line. */
const TWO_NOTES =
  'Guide visit: doctor first\nChecked in without payment: follow-up, covered (Sarah, 10 Nov 18:42)'

/** Tomorrow 15:30: not a past visit, so the toolbar (Edit) is on offer to a front-desk role. */
const TOMORROW = (() => {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(15, 30, 0, 0)
  return d
})()

function visit(notes: string | null) {
  return {
    id: 'appt-1',
    patientId: 'pat-1',
    doctorId: 'doc-1',
    date: TOMORROW,
    durationMinutes: 30,
    status: 'scheduled',
    type: 'consultation',
    notes,
    patient: { name: 'Ama Mensah' },
    doctor: { user: { name: 'Dr. Owusu' } },
  }
}

async function mount(notes: string | null) {
  renderWithRouter(
    <AppointmentDetailDialog
      open
      onOpenChange={vi.fn()}
      appointment={visit(notes)}
      onUpdate={vi.fn()}
    />
  )
  // Let the dialog's own reads (the doctor's blocked times) settle inside act.
  await act(async () => {})
}

/** The box under the "Description" label. */
const descriptionBody = () => screen.getByText('Description').nextElementSibling as HTMLElement

describe('Appointment Details: the Description keeps the line breaks of the notes', () => {
  it('two notes are two lines: the text keeps its break and the box shows it', async () => {
    await mount(TWO_NOTES)

    const body = descriptionBody()
    // The stored break is in the text, not collapsed into a space…
    expect(body.textContent).toBe(TWO_NOTES)
    expect(body.textContent?.split('\n')).toEqual([
      'Guide visit: doctor first',
      'Checked in without payment: follow-up, covered (Sarah, 10 Nov 18:42)',
    ])
    // …and the element is the kind that draws a break as a new line (HTML would run the two together).
    expect(body).toHaveClass('whitespace-pre-line')
  })

  it('a visit with no notes still says so', async () => {
    await mount(null)

    expect(descriptionBody()).toHaveTextContent('No description provided.')
  })
})

describe('Appointment Details: the Edit form’s Notes box holds more than one line', () => {
  async function openEdit() {
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    return screen.findByPlaceholderText('Add notes...')
  }

  it('is a multi-line box, and shows both notes with the break between them', async () => {
    await mount(TWO_NOTES)
    const box = await openEdit()

    // A one-line <input> drops the break from its value: the two lines came back glued together.
    expect(box.tagName).toBe('TEXTAREA')
    expect(box).toHaveValue(TWO_NOTES)
  })

  it('saves the notes it was opened with as they were: the stored break is not lost on the way through', async () => {
    await mount(TWO_NOTES)
    await openEdit()

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() => expect(updateAppointment).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateAppointment).mock.calls[0][1]).toMatchObject({ notes: TWO_NOTES })
  })

  it('sends a line break the receptionist types', async () => {
    await mount(null)
    const box = await openEdit()

    fireEvent.change(box, { target: { value: 'Line one\nLine two' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() => expect(updateAppointment).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateAppointment).mock.calls[0][1]).toMatchObject({
      notes: 'Line one\nLine two',
    })
  })
})

describe('the day’s "more" sheet keeps the line breaks of a visit’s notes', () => {
  function sheet(notes: string | null) {
    return renderWithRouter(
      <DayAppointmentsSheet
        open
        onOpenChange={() => {}}
        date={TOMORROW}
        events={[
          {
            id: 'appt-1',
            title: 'Ama Mensah',
            date: TOMORROW,
            type: 'appointment',
            appointment: {
              id: 'appt-1',
              date: TOMORROW,
              status: 'scheduled',
              type: 'consultation',
              durationMinutes: 30,
              notes,
              patient: { name: 'Ama Mensah' },
              doctor: { user: { name: 'Dr. Owusu' } },
            },
          },
        ]}
      />
    )
  }

  it('the notes line keeps its break and carries the class that draws it', () => {
    sheet(TWO_NOTES)

    const line = screen.getByText(
      (_, element) => element?.tagName === 'P' && element.textContent === TWO_NOTES
    )
    expect(line).toHaveClass('whitespace-pre-line')
  })

  it('a visit with no notes draws no notes line', () => {
    sheet(null)

    expect(screen.queryByText(/Checked in without payment/)).not.toBeInTheDocument()
  })
})
