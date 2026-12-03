/**
 * F09 / D6 — what the appointment detail dialog offers, and how Check in behaves.
 * See project-docs/DENEL_FRAMADA_AUDIT_2026-10-25.md (F09, F10, F11).
 *
 *  - Check in is offered for scheduled, confirmed AND rescheduled visits (the
 *    handler used to accept only "scheduled"), and never once the patient has
 *    arrived. It opens the shared check-in flow for THIS visit.
 *  - A non-admin looking at YESTERDAY's visit can only close it out (no-show, or
 *    completed if the patient was here); anything older is read-only (D6).
 *  - An admin changing a past visit must give a reason, which is sent with the
 *    change (the server refuses it otherwise).
 *
 * The dialog is real. The check-in flow is real, with the payment sheet stubbed.
 */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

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
// The appointment types the clinic has set up; a test that wants the clinic's wording sets the rows.
const lookup = vi.hoisted(() => ({
  rows: [] as Array<{ id: string; name: string; displayName: string | null }>,
}))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: lookup.rows, isLoading: false, error: null }),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))
vi.mock('@/features/appointments/components/appointment-action-dialogs', () => ({
  SendReminderDialog: () => null,
  NoPaymentCheckInDialog: () => null,
  // The calendar-clock icon opens the card's Reschedule dialog now (P2-203), tested for real in
  // appointment-detail-cancel-reschedule.test.tsx; the inline form below is reached through Edit.
  RescheduleAppointmentDialog: () => null,
}))
// The cross asks a question first (P2-202), whose paid-notice reads what was paid for the visit.
vi.mock('@/lib/actions/worklist', () => ({
  getVisitPaidTotal: vi.fn().mockResolvedValue({ success: true, data: { paidTotal: 0 } }),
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

import { AppointmentDetailDialog } from '@/features/appointments/components/appointment-detail-dialog'
import { checkInAppointment, updateAppointment } from '@/lib/actions/appointments'
import { getAppointmentSyncStatus } from '@/lib/actions/google-calendar'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const mockPatch = vi.mocked(api.patch)
const { toast } = await import('sonner')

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
afterEach(() => {
  vi.clearAllMocks()
  sheet.props = null
  lookup.rows = []
})

const DAY = 24 * 60 * 60 * 1000
function at(offsetDays: number): Date {
  const d = new Date()
  d.setHours(12, 0, 0, 0)
  return new Date(d.getTime() + offsetDays * DAY)
}
/**
 * Today, already begun: a moment after this morning's midnight. A no-show waits for the visit to start
 * (P2-45), and a visit "an hour ago" would be yesterday's for a suite run just after midnight.
 */
function startedToday(): Date {
  const d = new Date()
  d.setHours(0, 0, 0, 1)
  return d
}
function visit(status: string, date: Date = new Date(Date.now() + 60 * 60 * 1000)) {
  return {
    id: 'appt-1',
    patientId: 'pat-1',
    doctorId: 'doc-1',
    date,
    durationMinutes: 30,
    status,
    type: 'consultation',
    patient: { name: 'Ama Mensah' },
    doctor: { user: { name: 'Dr. Owusu' } },
  }
}
function mount(appointment: ReturnType<typeof visit>, props: Record<string, unknown> = {}) {
  const onOpenChange = vi.fn()
  const onUpdate = vi.fn()
  renderWithRouter(
    <AppointmentDetailDialog
      open
      onOpenChange={onOpenChange}
      appointment={appointment}
      onUpdate={onUpdate}
      {...props}
    />
  )
  return { onOpenChange, onUpdate }
}
const button = (name: string | RegExp) => screen.queryByRole('button', { name })

describe('which actions each status offers today', () => {
  it.each([
    'scheduled',
    'confirmed',
    'rescheduled',
  ])('%s: check in, reminder, reschedule, no-show, cancel', (s) => {
    // A visit that has started: the no-show waits for the start (P2-45, below).
    mount(visit(s, startedToday()))
    for (const name of [
      'Check in',
      'Send reminder',
      'Reschedule',
      'Mark no-show',
      'Cancel appointment',
    ]) {
      expect(button(name), `${name} for ${s}`).toBeInTheDocument()
    }
    expect(button('Seat patient')).not.toBeInTheDocument()
  })

  // Task 8.8 (P2-45): the server refuses a no-show for a visit that has not started (409
  // APPOINTMENT_NOT_STARTED), so the dialog does not offer it; everything else a booking offers stays.
  it.each([
    'scheduled',
    'confirmed',
    'rescheduled',
  ])('%s, not started yet: everything but Mark no-show', async (s) => {
    mount(visit(s))
    // Let the dialog's own reads (the doctor's blocked times) settle inside act.
    await act(async () => {})
    for (const name of ['Check in', 'Send reminder', 'Reschedule', 'Cancel appointment']) {
      expect(button(name), `${name} for ${s}`).toBeInTheDocument()
    }
    expect(button('Mark no-show')).not.toBeInTheDocument()
  })

  it('checked_in: seat or cancel, and NO Check in (the second-payment trap)', () => {
    mount(visit('checked_in'))
    expect(button('Seat patient')).toBeInTheDocument()
    expect(button('Cancel appointment')).toBeInTheDocument()
    expect(button('Check in')).not.toBeInTheDocument()
    expect(button('Mark no-show')).not.toBeInTheDocument()
  })

  it('in_chair: only Mark completed', () => {
    mount(visit('in_chair'))
    expect(button('Mark completed')).toBeInTheDocument()
    expect(button('Check in')).not.toBeInTheDocument()
    expect(button('Cancel appointment')).not.toBeInTheDocument()
  })

  it.each(['completed', 'cancelled', 'no_show'])('%s: nothing to do', (s) => {
    mount(visit(s))
    for (const name of [
      'Check in',
      'Seat patient',
      'Mark completed',
      'Mark no-show',
      'Cancel appointment',
    ]) {
      expect(button(name)).not.toBeInTheDocument()
    }
  })
})

describe('Check in opens the shared flow for this visit (F11)', () => {
  it.each([
    'scheduled',
    'confirmed',
    'rescheduled',
  ])('%s → the payment sheet, told the visit', async (s) => {
    mount(visit(s))
    fireEvent.click(screen.getByRole('button', { name: 'Check in' }))

    await waitFor(() => expect(sheet.props?.open).toBe(true))
    expect(sheet.props).toMatchObject({
      presetPatientId: 'pat-1',
      appointmentId: 'appt-1',
      showNoPaymentOption: true,
    })
  })

  it('a finished check-in refreshes the list and closes the dialog', async () => {
    const { onOpenChange, onUpdate } = mount(visit('scheduled'))
    fireEvent.click(screen.getByRole('button', { name: 'Check in' }))
    fireEvent.click(await screen.findByText('stub: payment taken and checked in'))

    await waitFor(() => expect(onUpdate).toHaveBeenCalled())
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  // Review M-1: the check-in flow forgets an attempt when it ends, so it relies on its caller to clear the visit it
  // was given (the details do, with `setCheckInOpen(false)`); a caller that kept it set would see the payment
  // sheet open again straight after a successful check-in, and a second payment could be taken. `onOpenChange`
  // is a mock here, so the details stay open and the flow is still mounted: it is the caller that closes it.
  it('after a successful one-time check-in no payment sheet is open', async () => {
    const { onUpdate } = mount(visit('scheduled'))
    fireEvent.click(screen.getByRole('button', { name: 'Check in' }))
    fireEvent.click(await screen.findByText('stub: payment taken and checked in'))
    await waitFor(() => expect(onUpdate).toHaveBeenCalled())

    expect(sheet.props?.open).toBe(false)
    expect(screen.queryByText('stub: payment taken and checked in')).not.toBeInTheDocument()
    // Nothing asked the server to check the patient in a second time.
    expect(vi.mocked(checkInAppointment)).not.toHaveBeenCalled()
  })
})

describe("yesterday's visit (D6)", () => {
  it('a non-admin can only mark a never-arrived visit as no-show', () => {
    mount(visit('scheduled', at(-1)))

    expect(button('Mark no-show')).toBeInTheDocument()
    for (const name of ['Check in', 'Edit', 'Reschedule', 'Cancel appointment', 'Send reminder']) {
      expect(button(name), `${name} should be hidden`).not.toBeInTheDocument()
    }
  })

  it('a non-admin can only complete a visit that was left checked in', () => {
    mount(visit('checked_in', at(-1)))

    expect(button('Mark completed')).toBeInTheDocument()
    for (const name of ['Seat patient', 'Edit', 'Cancel appointment', 'Check in']) {
      expect(button(name)).not.toBeInTheDocument()
    }
  })

  it('closing it out sends the change with no override reason', async () => {
    mockPatch.mockResolvedValue({ success: true } as never)
    mount(visit('in_chair', at(-1)))
    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }))
    // Mark completed asks first (P2-24, there is no undo); the question's answer sends it.
    fireEvent.click(await screen.findByRole('button', { name: 'Mark completed' }))

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
    expect(mockPatch).toHaveBeenCalledWith('/api/appointment-workflow/appt-1/transition', {
      action: 'complete',
    })
  })

  it('anything older than yesterday is read-only for a non-admin', () => {
    mount(visit('scheduled', at(-3)))

    expect(screen.getByText(/read-only/i)).toBeInTheDocument()
    for (const name of ['Mark no-show', 'Check in', 'Edit', 'Cancel appointment']) {
      expect(button(name)).not.toBeInTheDocument()
    }
  })
})

describe('an admin changing a past visit must give a reason', () => {
  it('without a reason nothing is sent', async () => {
    mount(visit('scheduled', at(-3)), { isAdmin: true })
    fireEvent.click(screen.getByRole('button', { name: 'Mark no-show' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/reason/i)))
    expect(mockPatch).not.toHaveBeenCalled()
  })

  it('with a reason, it is sent with the change', async () => {
    mockPatch.mockResolvedValue({ success: true } as never)
    mount(visit('scheduled', at(-3)), { isAdmin: true })
    fireEvent.change(screen.getByLabelText(/reason for changing this past appointment/i), {
      target: { value: 'Patient called to say they could not come' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Mark no-show' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }))

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
    expect(mockPatch).toHaveBeenCalledWith('/api/appointment-workflow/appt-1/transition', {
      action: 'no-show',
      overrideReason: 'Patient called to say they could not come',
    })
  })

  it('a visit from today needs no reason, and the reason box is not shown', async () => {
    mockPatch.mockResolvedValue({ success: true } as never)
    mount(visit('scheduled', startedToday()), { isAdmin: true })

    expect(
      screen.queryByLabelText(/reason for changing this past appointment/i)
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Mark no-show' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }))

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
    expect(mockPatch.mock.calls[0][1]).not.toHaveProperty('overrideReason')
  })
})

// Final review R2-3: a ticked "Send SMS notification" on an edit said nothing when the server had no
// number to text (the dialog read the SMS answer only for a change of time) — the receptionist
// believed the patient was told. The save now says what happened to the text, whatever was edited.
describe('saving an edit with "Send SMS notification" ticked says what happened to the text (R2-3)', () => {
  // Edit mode reads the patient; nothing here is about that read.
  beforeEach(() => {
    vi.mocked(api.get).mockResolvedValue({
      success: true,
      data: { id: 'pat-1', name: 'Ama Mensah', phone: '0240000001' },
    } as never)
  })

  async function saveWithSms(answer: Record<string, unknown>) {
    vi.mocked(updateAppointment).mockResolvedValue({ success: true, ...answer } as never)
    const { onUpdate } = mount(visit('scheduled'))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByPlaceholderText('Add notes...'), {
      target: { value: 'Bring your X-rays' },
    })
    fireEvent.click(screen.getByLabelText('Send SMS notification'))
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(updateAppointment).toHaveBeenCalledTimes(1))
    return { onUpdate }
  }

  it('no phone number: a warning with the server’s sentence, not "updated successfully"', async () => {
    await saveWithSms({ smsSent: false, smsError: 'This patient has no phone number.' })

    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Appointment updated, but SMS failed: This patient has no phone number.'
      )
    )
    expect(toast.success).not.toHaveBeenCalled()
    // The save itself stands: the list is refreshed.
    expect(updateAppointment).toHaveBeenCalledWith(
      'appt-1',
      expect.objectContaining({ notes: 'Bring your X-rays' }),
      true,
      undefined
    )
  })

  it('the text went out: says so', async () => {
    await saveWithSms({ smsSent: true })

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Appointment updated and SMS notification sent.')
    )
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('no text asked for: the usual sentence', async () => {
    vi.mocked(updateAppointment).mockResolvedValue({ success: true, smsSent: false } as never)
    mount(visit('scheduled'))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByPlaceholderText('Add notes...'), {
      target: { value: 'Bring your X-rays' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Appointment updated successfully.')
    )
  })
})

// Task 8.20-C (P2-152): after "Save Changes" the dialog read the OLD status and time. The server answered 200
// and held "rescheduled" at the new time, the calendar behind the dialog updated, but the dialog kept
// "Confirmed ... 3:30 PM - 4:00 PM" until it was closed and opened again, and there was no sign that the
// save had gone through. It now shows what the server answered, and keeps its own "updated" toast.
describe('after Save Changes the dialog shows what was saved (P2-152)', () => {
  // Tomorrow 15:30 for 30 minutes: not a past visit, so every control of a confirmed visit is on offer.
  const START = (() => {
    const d = new Date()
    d.setDate(d.getDate() + 1)
    d.setHours(15, 30, 0, 0)
    return d
  })()
  const confirmed = () => ({ ...visit('confirmed', START), type: 'consultation' })

  /** The server's answer to a change: the stored row after it (a confirmed visit that really moved comes
   *  back "rescheduled", P2-128), scalars only, as `PATCH /api/appointments/:id` answers. */
  function answerWith(over: Record<string, unknown>) {
    vi.mocked(updateAppointment).mockImplementation((async (
      _id: string,
      data: { date?: Date; notes?: string | null }
    ) => ({
      success: true,
      smsSent: false,
      data: {
        id: 'appt-1',
        patientId: 'pat-1',
        doctorId: 'doc-1',
        durationMinutes: 30,
        type: 'consultation',
        notes: data.notes ?? null,
        // The server stores the time it was sent and answers it as text.
        date: (data.date ?? START).toISOString(),
        ...over,
      },
    })) as never)
  }

  beforeEach(() => {
    vi.mocked(api.get).mockResolvedValue({
      success: true,
      data: { id: 'pat-1', name: 'Ama Mensah', phone: '0240000001' },
    } as never)
  })
  afterEach(() => {
    // The answers above are this block's: the file's other blocks get the plain success back.
    vi.mocked(updateAppointment).mockResolvedValue({ success: true } as never)
  })

  it('a moved visit shows its new status and time in the read view, without being reopened', async () => {
    answerWith({ status: 'rescheduled' })
    mount(confirmed())
    expect(screen.getByText('confirmed')).toBeInTheDocument()
    expect(screen.getByText(/3:30 PM\s*-\s*4:00 PM/)).toBeInTheDocument()

    // Edit's inline form (the Reschedule icon opens the card's dialog now, P2-203).
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByLabelText('Time'), { target: { value: '16:30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    // The read view again, with what the server holds: the new status and the new time.
    expect(await screen.findByText('rescheduled')).toBeInTheDocument()
    expect(screen.getByText(/4:30 PM\s*-\s*5:00 PM/)).toBeInTheDocument()
    expect(screen.queryByText('confirmed')).not.toBeInTheDocument()
    expect(screen.queryByText(/3:30 PM/)).not.toBeInTheDocument()
    // The dialog's own success sentence is said (it was there all along), and the dialog stays open.
    expect(toast.success).toHaveBeenCalledWith('Appointment rescheduled successfully.')
  })

  it('an edited note is shown too', async () => {
    answerWith({ status: 'confirmed' })
    mount(confirmed())
    expect(screen.getByText('No description provided.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByPlaceholderText('Add notes...'), {
      target: { value: 'Bring your X-rays' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    // The Notes box is a textarea (Task 8.22-G, G-1), and a textarea's text is its value, so it matches this
    // text while the form is still open: wait for the form to be left, then read the Description.
    await waitFor(() =>
      expect(screen.queryByPlaceholderText('Add notes...')).not.toBeInTheDocument()
    )
    expect(screen.getByText('Bring your X-rays')).toBeInTheDocument()
    expect(screen.queryByText('No description provided.')).not.toBeInTheDocument()
    expect(toast.success).toHaveBeenCalledWith('Appointment updated successfully.')
  })

  it('a refused save shows nothing new: the visit is as it was', async () => {
    vi.mocked(updateAppointment).mockResolvedValue({
      success: false,
      error: 'This appointment was just changed by someone else.',
    } as never)
    mount(confirmed())

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByLabelText('Time'), { target: { value: '16:30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('This appointment was just changed by someone else.')
    )
    // Still in the form, with what was typed: nothing was saved.
    expect(screen.getByLabelText('Time')).toHaveValue('16:30')
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('a cancelled visit reads cancelled at once, and offers nothing more to do', async () => {
    // The cross asks first (P2-202) and the question cancels with the card's request, whose answer is the
    // stored row: `PATCH /api/appointment-workflow/:id/transition`.
    mockPatch.mockResolvedValue({
      success: true,
      data: {
        id: 'appt-1',
        patientId: 'pat-1',
        doctorId: 'doc-1',
        durationMinutes: 30,
        type: 'consultation',
        notes: null,
        date: START.toISOString(),
        status: 'cancelled',
      },
    } as never)
    mount(confirmed())

    fireEvent.click(screen.getByRole('button', { name: 'Cancel appointment' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel Appointment' }))

    expect(await screen.findByText('cancelled')).toBeInTheDocument()
    expect(screen.queryByText('confirmed')).not.toBeInTheDocument()
    expect(button('Cancel appointment')).not.toBeInTheDocument()
    expect(toast.success).toHaveBeenCalledWith('Appointment cancelled')
  })

  it('a fresher copy from the parent takes over from what the save answered', async () => {
    answerWith({ status: 'rescheduled' })
    const onOpenChange = vi.fn()
    const first = confirmed()
    const view = renderWithRouter(
      <AppointmentDetailDialog open onOpenChange={onOpenChange} appointment={first} />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByLabelText('Time'), { target: { value: '16:30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
    await screen.findByText('rescheduled')

    // The list behind the dialog reloads: its row for this visit is the truth from then on (the doctor
    // was changed by someone else in the meantime).
    view.rerender(
      <AppointmentDetailDialog
        open
        onOpenChange={onOpenChange}
        appointment={{
          ...first,
          status: 'rescheduled',
          date: new Date(START.getTime() + 60 * 60_000),
          doctor: { user: { name: 'Dr. Mensah' } },
        }}
      />
    )

    expect(await screen.findByText('Dr. Mensah')).toBeInTheDocument()
    expect(screen.queryByText('Dr. Owusu')).not.toBeInTheDocument()
    expect(screen.getByText(/4:30 PM\s*-\s*5:00 PM/)).toBeInTheDocument()
  })
})

// Task 8.8 (P2-24): "Mark completed" asks first. A completed visit moves to Done and cannot be reopened
// (the server refuses it: reopening could disturb commission and stock), so one stray click must not do it.
describe('Mark completed asks first (P2-24)', () => {
  const QUESTION = 'Mark this visit as completed?'
  const WARNING = 'It moves to Done and cannot be reopened.'
  const mark = () => screen.getByRole('button', { name: 'Mark completed' })

  it('Mark completed asks first; Keep open sends nothing', async () => {
    const { onOpenChange, onUpdate } = mount(visit('in_chair'))

    fireEvent.click(mark())

    // The question, and nothing sent yet.
    expect(await screen.findByText(QUESTION)).toBeInTheDocument()
    expect(screen.getByText(WARNING)).toBeInTheDocument()
    expect(mockPatch).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Keep open' }))

    await waitFor(() => expect(screen.queryByText(QUESTION)).not.toBeInTheDocument())
    expect(mockPatch).not.toHaveBeenCalled()
    expect(onUpdate).not.toHaveBeenCalled()
    // The visit's dialog is still open, and still offers it.
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(mark()).toBeInTheDocument()
  })

  it('"Mark completed" in the question sends it, refreshes the list and closes the visit', async () => {
    mockPatch.mockResolvedValue({ success: true } as never)
    const { onOpenChange, onUpdate } = mount(visit('in_chair'))

    fireEvent.click(mark())
    await screen.findByText(QUESTION)
    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }))

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
    expect(mockPatch).toHaveBeenCalledWith('/api/appointment-workflow/appt-1/transition', {
      action: 'complete',
    })
    await waitFor(() => expect(onUpdate).toHaveBeenCalled())
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(toast.success).toHaveBeenCalledWith('Appointment completed')
  })

  it('two quick clicks on Mark completed send one request', async () => {
    let finish: (value: { success: boolean }) => void = () => undefined
    mockPatch.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }) as never
    )
    mount(visit('in_chair'))
    fireEvent.click(mark())
    await screen.findByText(QUESTION)
    const confirm = screen.getByRole('button', { name: 'Mark completed' })

    // Both clicks land before React has redrawn the buttons (inside one act): the second must not send.
    act(() => {
      fireEvent.click(confirm)
      fireEvent.click(confirm)
    })
    expect(mockPatch).toHaveBeenCalledTimes(1)

    await act(async () => {
      finish({ success: true })
    })
    expect(mockPatch).toHaveBeenCalledTimes(1)
  })

  it('a refused change keeps the question open, with the server’s sentence', async () => {
    mockPatch.mockResolvedValue({
      success: false,
      error: 'This appointment is already completed.',
    } as never)
    mount(visit('in_chair'))
    fireEvent.click(mark())
    await screen.findByText(QUESTION)
    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('This appointment is already completed.')
    )
    expect(screen.getByText(QUESTION)).toBeInTheDocument()
  })

  it('an admin on a past visit still gives a reason first: nothing is sent without one', async () => {
    mount(visit('in_chair', at(-3)), { isAdmin: true })
    fireEvent.click(mark())
    await screen.findByText(QUESTION)
    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/reason/i)))
    expect(mockPatch).not.toHaveBeenCalled()
  })

  it('a question left open when the visit is closed is not waiting for the next visit', async () => {
    const onOpenChange = vi.fn()
    const first = visit('in_chair')
    const view = renderWithRouter(
      <AppointmentDetailDialog open onOpenChange={onOpenChange} appointment={first} />
    )
    fireEvent.click(mark())
    await screen.findByText(QUESTION)

    // The parent closes the visit (a refresh, another screen) with the question still open…
    view.rerender(
      <AppointmentDetailDialog open={false} onOpenChange={onOpenChange} appointment={first} />
    )
    await waitFor(() => expect(screen.queryByText(QUESTION)).not.toBeInTheDocument())

    // …and opening the next one shows its details, not the old question.
    view.rerender(
      <AppointmentDetailDialog
        open
        onOpenChange={onOpenChange}
        appointment={{ ...visit('in_chair'), id: 'appt-2' }}
      />
    )
    await screen.findByRole('button', { name: 'Mark completed' })
    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument()
    expect(mockPatch).not.toHaveBeenCalled()
  })

  it('seating a patient does not ask: only completing a visit is final', async () => {
    mockPatch.mockResolvedValue({ success: true } as never)
    mount(visit('checked_in'))
    fireEvent.click(screen.getByRole('button', { name: 'Seat patient' }))

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument()
  })
})

// Task 8.8 (P2-07): the title and the Type line said the stored name ("Check_up"); the clinic wrote
// "Check-up". And the Google Calendar set-up is for administrators, not a front-desk screen.
describe('the appointment type and the Google Calendar block (P2-07)', () => {
  const efua = (over: Record<string, unknown> = {}) => ({
    ...visit('scheduled'),
    type: 'check_up',
    patient: { name: 'Efua' },
    ...over,
  })

  it("the title reads 'Check-up — Efua' when the lookup has { name:'check_up', displayName:'Check-up' }", async () => {
    lookup.rows = [{ id: 't-1', name: 'check_up', displayName: 'Check-up' }]
    mount(efua())
    await act(async () => {})

    expect(screen.getByText('Check-up — Efua')).toBeInTheDocument()
    expect(screen.queryByText(/check_up/i)).not.toBeInTheDocument()
  })

  it('a type the clinic has no display name for is made readable, never the stored name', async () => {
    mount(efua({ type: 'root_canal' }))
    await act(async () => {})

    expect(screen.getByText('Root canal — Efua')).toBeInTheDocument()
    expect(screen.queryByText(/root_canal/)).not.toBeInTheDocument()
  })

  // The read-only Type line of the inline Reschedule form went with that form (P2-203): the calendar-clock icon
  // opens the card's Reschedule dialog now, which shows no type at all, and Edit's form picks the type from a
  // list written by the clinic. The title above is what still says it.

  describe('Google Calendar', () => {
    const SYNC = {
      method: 'oauth' as const,
      configured: true,
      doctorConnected: true,
      eventLinked: true,
      syncedAt: '2026-11-12T10:00:00.000Z',
    }
    beforeEach(() => {
      vi.mocked(getAppointmentSyncStatus).mockResolvedValue({ success: true, data: SYNC } as never)
    })
    afterEach(() => {
      vi.mocked(getAppointmentSyncStatus).mockResolvedValue({ success: true, data: null } as never)
    })

    it('a non-admin never calls getAppointmentSyncStatus; an admin sees the block', async () => {
      mount(efua())
      // Give a (wrongly) started read every chance to land.
      await act(async () => {
        await Promise.resolve()
      })
      expect(getAppointmentSyncStatus).not.toHaveBeenCalled()
      expect(screen.queryByText(/Google Calendar/)).not.toBeInTheDocument()
      cleanup()

      mount(efua(), { isAdmin: true })

      expect(await screen.findByText(/Google Calendar/)).toBeInTheDocument()
      expect(getAppointmentSyncStatus).toHaveBeenCalledWith('appt-1')
    })

    it('a front-desk screen with an unconfigured server does not say "Not configured on server"', async () => {
      vi.mocked(getAppointmentSyncStatus).mockResolvedValue({
        success: true,
        data: { ...SYNC, configured: false, eventLinked: false },
      } as never)
      mount(efua())
      await act(async () => {
        await Promise.resolve()
      })

      expect(screen.queryByText('Not configured on server')).not.toBeInTheDocument()
    })
  })
})

// Task 8.8 fix round 1 (review Minor 1): a Done card "opens read-only details". `actionsFor('completed')`
// already hides the status buttons, but a completed visit of today still drew the Edit pencil. A completed
// visit is history: only an administrator edits it (with the past-day override path unchanged).
describe('a completed visit is read-only for everyone but an administrator', () => {
  const EVERY_BUTTON = [
    'Edit',
    'Check in',
    'Send reminder',
    'Reschedule',
    'Seat patient',
    'Mark completed',
    'Mark no-show',
    'Cancel appointment',
  ]

  it('a completed visit offers a non-admin no Edit (history is read-only)', async () => {
    mount(visit('completed', startedToday()))
    await act(async () => {})

    for (const name of EVERY_BUTTON) {
      expect(button(name), `${name} on a completed visit`).not.toBeInTheDocument()
    }
    // The details are still there to read.
    expect(screen.getByText('Dr. Owusu')).toBeInTheDocument()
    cleanup()

    // Positive control: the same dialog for a visit still to do offers Edit.
    mount(visit('scheduled', startedToday()))
    await act(async () => {})
    expect(button('Edit')).toBeInTheDocument()
  })

  it('an administrator keeps Edit on a completed visit', async () => {
    mount(visit('completed', startedToday()), { isAdmin: true })
    await act(async () => {})

    expect(button('Edit')).toBeInTheDocument()
    // …and still no status button: a completed visit has nothing left to do.
    for (const name of EVERY_BUTTON.filter((n) => n !== 'Edit')) {
      expect(button(name), `${name} on a completed visit`).not.toBeInTheDocument()
    }
  })
})
