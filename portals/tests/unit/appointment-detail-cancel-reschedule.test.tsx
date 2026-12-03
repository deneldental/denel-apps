/**
 * Task 8.22-A (P2-202, P2-203) — Appointment Details cancels and reschedules the way the card's menu does.
 *
 * Seen in the chapter 2 walk: the card's three dots ask before they cancel ("Cancel … appointment? The slot
 * will be freed.", a Reason, Keep / Cancel Appointment) and open a "Reschedule appointment" dialog whose text
 * box starts ticked, while the same two actions in Appointment Details were different things:
 *
 *  - the red cross cancelled the visit AT ONCE, with no question and no reason (an irreversible one-click
 *    action next to the other icons);
 *  - the calendar-clock icon turned the details into an inline edit form whose "Send SMS notification" box
 *    starts UNTICKED, so a patient moved from one place was texted and from the other was not.
 *
 * Both icons now open the card's own dialogs (one component each): the cancel question, which cancels with the
 * same request as the card (`PATCH /api/appointment-workflow/:id/transition`, toast "Appointment cancelled"),
 * and the Reschedule dialog (New date, New time, "Notify patient by SMS" ticked, Save new time). The inline
 * edit form stays for the Edit pencil, with its own Save Changes.
 *
 * The details dialog and both dialogs are real; the network and the payment sheet are stubbed.
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/appointments', () => ({
  updateAppointment: vi.fn(),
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
vi.mock('@/lib/actions/worklist', () => ({
  getVisitPaidTotal: vi.fn().mockResolvedValue({ success: true, data: { paidTotal: 0 } }),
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
// The real Reschedule dialog is under test; the two this file does not touch are stand-ins.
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

import {
  type ActionAppointment,
  RescheduleAppointmentDialog,
} from '@/features/appointments/components/appointment-action-dialogs'
import { AppointmentDetailDialog } from '@/features/appointments/components/appointment-detail-dialog'
import { updateAppointment } from '@/lib/actions/appointments'
import { api } from '@/lib/api-client'
import { readPortalSource, withoutComments } from './_source-scan'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')
const mockPatch = vi.mocked(api.patch)
const mockUpdate = vi.mocked(updateAppointment)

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
  vi.mocked(api.get).mockResolvedValue({
    success: true,
    data: { id: 'pat-1', name: 'Ama Mensah', phone: '0240000001' },
  } as never)
})
afterEach(() => {
  vi.clearAllMocks()
})

const DAY = 24 * 60 * 60 * 1000
// Tomorrow 15:30 for 30 minutes: not a past visit, so every control of a confirmed visit is on offer.
const START = (() => {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(15, 30, 0, 0)
  return d
})()
const THREE_DAYS_AGO = new Date(START.getTime() - 4 * DAY)

function visit(status = 'confirmed', date: Date = START) {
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
  const view = renderWithRouter(
    <AppointmentDetailDialog
      open
      onOpenChange={onOpenChange}
      appointment={appointment}
      onUpdate={onUpdate}
      {...props}
    />
  )
  return { onOpenChange, onUpdate, ...view }
}
const button = (name: string | RegExp) => screen.queryByRole('button', { name })

/** The server's answer to a change of the visit `appt-1`: the stored row after it, scalars only. */
function answered(over: Record<string, unknown>) {
  return {
    id: 'appt-1',
    patientId: 'pat-1',
    doctorId: 'doc-1',
    durationMinutes: 30,
    type: 'consultation',
    status: 'confirmed',
    notes: null,
    date: START.toISOString(),
    ...over,
  }
}

const QUESTION = 'Cancel Ama Mensah appointment? The slot will be freed.'
/**
 * What an administrator changing a past visit reads in either dialog while the required reason is not yet typed
 * (review M-5, re-review M-ii), word for word: the box is named by its own label.
 */
const PAST_VISIT_HINT =
  'A reason is required to change a past visit. Close this window and type it in the "Reason for changing this past appointment" box on Appointment Details.'

/** The administrator types the required reason in the amber box at the top of Appointment Details. */
function typeTheRequiredReason(reason: string) {
  fireEvent.change(screen.getByLabelText(/reason for changing this past appointment/i), {
    target: { value: reason },
  })
}
const TRANSITION = '/api/appointment-workflow/appt-1/transition'

describe('the red cross asks before it cancels (P2-202)', () => {
  it('pressing it sends nothing and shows the card’s question, with a Reason', async () => {
    mount(visit())

    fireEvent.click(screen.getByRole('button', { name: 'Cancel appointment' }))

    // Nothing was sent by pressing the cross: neither the card's request nor the old one.
    expect(mockPatch).not.toHaveBeenCalled()
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(await screen.findByText(QUESTION)).toBeInTheDocument()
    expect(screen.getByLabelText('Reason (optional)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Keep' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel Appointment' })).toBeInTheDocument()
    expect(mockPatch).not.toHaveBeenCalled()
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('Keep sends nothing and leaves the visit as it was', async () => {
    const { onOpenChange, onUpdate } = mount(visit())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel appointment' }))
    await screen.findByText(QUESTION)

    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))

    await waitFor(() => expect(screen.queryByText(QUESTION)).not.toBeInTheDocument())
    expect(mockPatch).not.toHaveBeenCalled()
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(onUpdate).not.toHaveBeenCalled()
    // The details are still open, still confirmed, and still offer the cross.
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByText('confirmed')).toBeInTheDocument()
    expect(button('Cancel appointment')).toBeInTheDocument()
  })

  it('the confirm cancels with the card’s request and the typed reason, then shows the visit cancelled', async () => {
    mockPatch.mockResolvedValue({
      success: true,
      data: answered({ status: 'cancelled', notes: 'Cancelled: Patient called to cancel' }),
    } as never)
    const { onUpdate } = mount(visit())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel appointment' }))
    await screen.findByText(QUESTION)
    fireEvent.change(screen.getByLabelText('Reason (optional)'), {
      target: { value: 'Patient called to cancel' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Appointment' }))

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
    expect(mockPatch).toHaveBeenCalledWith(TRANSITION, {
      action: 'cancel',
      notes: 'Patient called to cancel',
    })
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(toast.success).toHaveBeenCalledWith('Appointment cancelled')
    await waitFor(() => expect(onUpdate).toHaveBeenCalled())
    // The read view shows what the server answered, and nothing more to do on a cancelled visit.
    expect(await screen.findByText('cancelled')).toBeInTheDocument()
    expect(screen.queryByText('confirmed')).not.toBeInTheDocument()
    expect(button('Cancel appointment')).not.toBeInTheDocument()
  })

  it('with no reason typed the request carries none', async () => {
    mockPatch.mockResolvedValue({ success: true, data: answered({ status: 'cancelled' }) } as never)
    mount(visit())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel appointment' }))
    await screen.findByText(QUESTION)

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Appointment' }))

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
    expect(mockPatch.mock.calls[0][1]).toEqual({ action: 'cancel' })
  })

  it('two quick presses of the confirm send one request', async () => {
    let finish: (value: unknown) => void = () => undefined
    mockPatch.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }) as never
    )
    mount(visit())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel appointment' }))
    await screen.findByText(QUESTION)
    const confirm = screen.getByRole('button', { name: 'Cancel Appointment' })

    act(() => {
      fireEvent.click(confirm)
      fireEvent.click(confirm)
    })
    expect(mockPatch).toHaveBeenCalledTimes(1)

    await act(async () => {
      finish({ success: true, data: answered({ status: 'cancelled' }) })
    })
    expect(mockPatch).toHaveBeenCalledTimes(1)
  })

  it('a refused cancel keeps the question open and says why; nothing is shown as cancelled', async () => {
    mockPatch.mockResolvedValue({
      success: false,
      error: 'This appointment is already completed and can’t be changed further.',
    } as never)
    const { onUpdate } = mount(visit())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel appointment' }))
    await screen.findByText(QUESTION)

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Appointment' }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'This appointment is already completed and can’t be changed further.'
      )
    )
    expect(screen.getByText(QUESTION)).toBeInTheDocument()
    expect(toast.success).not.toHaveBeenCalled()
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('a question left open when the visit is closed is not waiting for the next visit', async () => {
    const onOpenChange = vi.fn()
    const first = visit()
    const view = renderWithRouter(
      <AppointmentDetailDialog open onOpenChange={onOpenChange} appointment={first} />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Cancel appointment' }))
    await screen.findByText(QUESTION)

    view.rerender(
      <AppointmentDetailDialog open={false} onOpenChange={onOpenChange} appointment={first} />
    )
    await waitFor(() => expect(screen.queryByText(QUESTION)).not.toBeInTheDocument())
    view.rerender(
      <AppointmentDetailDialog
        open
        onOpenChange={onOpenChange}
        appointment={{ ...visit(), id: 'appt-2' }}
      />
    )

    await screen.findByRole('button', { name: 'Cancel appointment' })
    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument()
    expect(mockPatch).not.toHaveBeenCalled()
  })

  describe('an administrator on a past visit still gives the reason first', () => {
    // Review M-5: the question's own box says "Reason (optional)" while the REQUIRED reason is typed in the box
    // on the details behind it, which she cannot reach while the question is open. The question says so.
    it('the question says where the required reason goes, and that this window has to be closed first', async () => {
      mount(visit('scheduled', THREE_DAYS_AGO), { isAdmin: true })
      fireEvent.click(screen.getByRole('button', { name: 'Cancel appointment' }))
      await screen.findByText(QUESTION)

      expect(screen.getByText(PAST_VISIT_HINT)).toBeInTheDocument()
    })

    it('an ordinary visit shows no such hint', async () => {
      mount(visit())
      fireEvent.click(screen.getByRole('button', { name: 'Cancel appointment' }))
      await screen.findByText(QUESTION)

      expect(screen.queryByText(PAST_VISIT_HINT)).not.toBeInTheDocument()
    })

    // Re-review M-ii: it told someone who had already typed the reason to type it.
    it('the question no longer asks for the reason once it is typed in the box on the details', async () => {
      mount(visit('scheduled', THREE_DAYS_AGO), { isAdmin: true })
      typeTheRequiredReason('Patient never came and called later')
      fireEvent.click(screen.getByRole('button', { name: 'Cancel appointment' }))
      await screen.findByText(QUESTION)

      expect(screen.queryByText(PAST_VISIT_HINT)).not.toBeInTheDocument()
    })

    it('a reason that is too short does not count: the question still asks for it', async () => {
      mount(visit('scheduled', THREE_DAYS_AGO), { isAdmin: true })
      typeTheRequiredReason('no')
      fireEvent.click(screen.getByRole('button', { name: 'Cancel appointment' }))
      await screen.findByText(QUESTION)

      expect(screen.getByText(PAST_VISIT_HINT)).toBeInTheDocument()
    })

    it('without it nothing is sent, and the sentence says so', async () => {
      mount(visit('scheduled', THREE_DAYS_AGO), { isAdmin: true })
      fireEvent.click(screen.getByRole('button', { name: 'Cancel appointment' }))
      await screen.findByText(QUESTION)

      fireEvent.click(screen.getByRole('button', { name: 'Cancel Appointment' }))

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/reason/i))
      )
      expect(mockPatch).not.toHaveBeenCalled()
    })

    it('with it, the request carries it as the override reason', async () => {
      mockPatch.mockResolvedValue({
        success: true,
        data: answered({ status: 'cancelled', date: THREE_DAYS_AGO.toISOString() }),
      } as never)
      mount(visit('scheduled', THREE_DAYS_AGO), { isAdmin: true })
      fireEvent.change(screen.getByLabelText(/reason for changing this past appointment/i), {
        target: { value: 'Patient never came and called later' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Cancel appointment' }))
      await screen.findByText(QUESTION)

      fireEvent.click(screen.getByRole('button', { name: 'Cancel Appointment' }))

      await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1))
      expect(mockPatch).toHaveBeenCalledWith(TRANSITION, {
        action: 'cancel',
        overrideReason: 'Patient never came and called later',
      })
    })
  })
})

/**
 * What the card's own Reschedule dialog gives `updateAppointment` for a move of `appt-1` to 16:30 on the
 * visit's day, whether or not the patient is texted: the one payload both routes must send (the visit, the
 * change and the text flag; a fourth argument, the override reason, is only for an administrator on a past
 * visit).
 */
function rescheduleCall(text: boolean) {
  const moved = new Date(START)
  moved.setHours(16, 30, 0, 0)
  return ['appt-1', { date: moved, status: 'rescheduled' }, text] as const
}

/** What the one `updateAppointment` call of a test was made with. */
function updateSent() {
  expect(mockUpdate).toHaveBeenCalledTimes(1)
  const [id, change, text, overrideReason] = mockUpdate.mock.calls[0]
  return { payload: [id, change, text], overrideReason }
}

describe('the card’s Reschedule dialog, on its own, is the payload to match (P2-203)', () => {
  const CARD_VISIT: ActionAppointment = {
    id: 'appt-1',
    date: START,
    doctorId: 'doc-1',
    durationMinutes: 30,
    patient: { name: 'Ama Mensah' },
    doctor: { user: { name: 'Dr. Owusu' } },
  }

  it('opens with the text box ticked and sends the new time as a reschedule', async () => {
    mockUpdate.mockResolvedValue({ success: true, smsSent: true, data: answered({}) } as never)
    renderWithRouter(
      <RescheduleAppointmentDialog open onOpenChange={vi.fn()} appointment={CARD_VISIT} />
    )

    expect(screen.getByRole('checkbox', { name: 'Notify patient by SMS' })).toBeChecked()
    fireEvent.change(await screen.findByLabelText('New time *'), { target: { value: '16:30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save new time' }))

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    expect(updateSent().payload).toEqual(rescheduleCall(true))
    expect(updateSent().overrideReason).toBeUndefined()
  })
})

describe('the calendar-clock icon opens the same Reschedule dialog (P2-203)', () => {
  it('shows the card’s dialog with the text box ticked, not the inline edit form', async () => {
    mount(visit())

    fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }))

    expect(await screen.findByText('Reschedule appointment')).toBeInTheDocument()
    expect(screen.getByLabelText('New date *')).toBeInTheDocument()
    expect(screen.getByLabelText('New time *')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Notify patient by SMS' })).toBeChecked()
    expect(screen.getByRole('button', { name: 'Save new time' })).toBeInTheDocument()
    // None of the inline form: no Save Changes, no unticked "Send SMS notification".
    expect(button('Save Changes')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Send SMS notification')).not.toBeInTheDocument()
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('saving sends the very payload the card’s dialog sends, and the patient is texted', async () => {
    mockUpdate.mockResolvedValue({
      success: true,
      smsSent: true,
      data: answered({ status: 'rescheduled', date: rescheduleCall(true)[1].date.toISOString() }),
    } as never)
    const { onUpdate } = mount(visit())
    fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }))
    fireEvent.change(await screen.findByLabelText('New time *'), { target: { value: '16:30' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save new time' }))

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    expect(updateSent().payload).toEqual(rescheduleCall(true))
    expect(updateSent().overrideReason).toBeUndefined()
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Rescheduled and patient notified by SMS')
    )
    expect(onUpdate).toHaveBeenCalled()
  })

  it('unticking the box sends no text, as on the card', async () => {
    mockUpdate.mockResolvedValue({ success: true, smsSent: false, data: answered({}) } as never)
    mount(visit())
    fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }))
    fireEvent.change(await screen.findByLabelText('New time *'), { target: { value: '16:30' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Notify patient by SMS' }))

    fireEvent.click(screen.getByRole('button', { name: 'Save new time' }))

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    expect(updateSent().payload).toEqual(rescheduleCall(false))
  })

  it('the details then show the new status and time at once, without being reopened', async () => {
    mockUpdate.mockResolvedValue({
      success: true,
      smsSent: false,
      data: answered({ status: 'rescheduled', date: rescheduleCall(false)[1].date.toISOString() }),
    } as never)
    mount(visit())
    expect(screen.getByText('confirmed')).toBeInTheDocument()
    expect(screen.getByText(/3:30 PM\s*-\s*4:00 PM/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }))
    fireEvent.change(await screen.findByLabelText('New time *'), { target: { value: '16:30' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save new time' }))

    // The dialog's own sentence says "Status will flip to rescheduled": read the details once it has closed.
    await waitFor(() =>
      expect(screen.queryByText('Reschedule appointment')).not.toBeInTheDocument()
    )
    expect(screen.getByText('rescheduled')).toBeInTheDocument()
    expect(screen.getByText(/4:30 PM\s*-\s*5:00 PM/)).toBeInTheDocument()
    expect(screen.queryByText('confirmed')).not.toBeInTheDocument()
  })

  it('a refused save keeps the dialog open with what was typed, and says why', async () => {
    mockUpdate.mockResolvedValue({ success: false, error: 'That time is taken.' } as never)
    mount(visit())
    fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }))
    fireEvent.change(await screen.findByLabelText('New time *'), { target: { value: '16:30' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save new time' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('That time is taken.'))
    expect(screen.getByLabelText('New time *')).toHaveValue('16:30')
  })

  it('a reload of the list behind it does not wipe the time that was typed', async () => {
    const first = visit()
    const onOpenChange = vi.fn()
    const view = renderWithRouter(
      <AppointmentDetailDialog open onOpenChange={onOpenChange} appointment={first} />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }))
    fireEvent.change(await screen.findByLabelText('New time *'), { target: { value: '16:30' } })

    // The page reloads its list: a NEW object for the same visit, changed in a field the dialog does not hold.
    await act(async () => {
      view.rerender(
        <AppointmentDetailDialog
          open
          onOpenChange={onOpenChange}
          appointment={{ ...first, confirmationResponse: 'yes' }}
        />
      )
    })

    expect(screen.getByLabelText('New time *')).toHaveValue('16:30')
  })

  it('a dialog left open when the visit is closed is not waiting for the next visit', async () => {
    const onOpenChange = vi.fn()
    const first = visit()
    const view = renderWithRouter(
      <AppointmentDetailDialog open onOpenChange={onOpenChange} appointment={first} />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }))
    await screen.findByText('Reschedule appointment')

    // The parent closes the visit (a refresh, another screen) with the dialog still open…
    view.rerender(
      <AppointmentDetailDialog open={false} onOpenChange={onOpenChange} appointment={first} />
    )
    await waitFor(() =>
      expect(screen.queryByText('Reschedule appointment')).not.toBeInTheDocument()
    )

    // …and opening the next one shows its details, not the old dialog.
    view.rerender(
      <AppointmentDetailDialog
        open
        onOpenChange={onOpenChange}
        appointment={{ ...visit(), id: 'appt-2' }}
      />
    )
    await screen.findByRole('button', { name: 'Reschedule' })
    expect(screen.queryByText('Reschedule appointment')).not.toBeInTheDocument()
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  describe('an administrator on a past visit gives the reason first', () => {
    it('the dialog says where the required reason goes, and that this window has to be closed first', async () => {
      mount(visit('scheduled', THREE_DAYS_AGO), { isAdmin: true })
      fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }))
      await screen.findByText('Reschedule appointment')

      expect(screen.getByText(PAST_VISIT_HINT)).toBeInTheDocument()
    })

    it('an ordinary visit shows no such hint', async () => {
      mount(visit())
      fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }))
      await screen.findByText('Reschedule appointment')

      expect(screen.queryByText(PAST_VISIT_HINT)).not.toBeInTheDocument()
    })

    it('the dialog no longer asks for the reason once it is typed in the box on the details', async () => {
      mount(visit('scheduled', THREE_DAYS_AGO), { isAdmin: true })
      typeTheRequiredReason('Patient asked to come next week')
      fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }))
      await screen.findByText('Reschedule appointment')

      expect(screen.queryByText(PAST_VISIT_HINT)).not.toBeInTheDocument()
    })

    it('a reason that is too short does not count: the dialog still asks for it', async () => {
      mount(visit('scheduled', THREE_DAYS_AGO), { isAdmin: true })
      typeTheRequiredReason('no')
      fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }))
      await screen.findByText('Reschedule appointment')

      expect(screen.getByText(PAST_VISIT_HINT)).toBeInTheDocument()
    })

    it('without it nothing is sent', async () => {
      mount(visit('scheduled', THREE_DAYS_AGO), { isAdmin: true })
      fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }))
      fireEvent.change(await screen.findByLabelText('New time *'), { target: { value: '16:30' } })

      fireEvent.click(screen.getByRole('button', { name: 'Save new time' }))

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/reason/i))
      )
      expect(mockUpdate).not.toHaveBeenCalled()
    })

    it('with it, the change carries it as the override reason', async () => {
      mockUpdate.mockResolvedValue({ success: true, smsSent: false, data: answered({}) } as never)
      mount(visit('scheduled', THREE_DAYS_AGO), { isAdmin: true })
      fireEvent.change(screen.getByLabelText(/reason for changing this past appointment/i), {
        target: { value: 'Patient asked to come next week' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }))
      fireEvent.change(await screen.findByLabelText('New time *'), { target: { value: '16:30' } })

      fireEvent.click(screen.getByRole('button', { name: 'Save new time' }))

      await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
      expect(updateSent().overrideReason).toBe('Patient asked to come next week')
    })
  })
})

describe('Edit keeps the inline form, with its own Save Changes (P2-203)', () => {
  it('opens the form with "Send SMS notification" unticked and Save Changes', async () => {
    mount(visit())

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))

    expect(await screen.findByRole('button', { name: 'Save Changes' })).toBeInTheDocument()
    expect(screen.getByLabelText('Send SMS notification')).not.toBeChecked()
    expect(screen.queryByText('Reschedule appointment')).not.toBeInTheDocument()
  })
})

// The two routes are one component each, not two that agree today: the next change to the question, the
// request or the dialog has to be made in one place (the brief of P2-202 and P2-203: "do not copy it").
describe('each action is one component for both routes (P2-202, P2-203)', () => {
  const details = withoutComments(
    readPortalSource('features/appointments/components/appointment-detail-dialog.tsx')
  )
  const card = withoutComments(
    readPortalSource('features/appointments/components/upcoming-appointments-column.tsx')
  )

  it('the details and the card both draw the shared cancel dialog', () => {
    for (const source of [details, card]) {
      expect(source).toContain(
        "import { CancelAppointmentDialog } from '@/features/appointments/components/cancel-appointment-dialog'"
      )
      expect(source).toContain('<CancelAppointmentDialog')
    }
  })

  it('only the shared dialog sends the cancel request: neither screen builds it', () => {
    for (const source of [details, card]) {
      expect(source).not.toContain("action: 'cancel'")
      expect(source).not.toContain("status: 'cancelled'")
    }
  })

  it('the details and the card both draw the Reschedule dialog of the action dialogs', () => {
    for (const source of [details, card]) {
      expect(source).toMatch(/RescheduleAppointmentDialog,?\s*[\n}]/)
      expect(source).toContain('<RescheduleAppointmentDialog')
    }
  })

  it('the details no longer have a second reschedule: no inline reschedule mode is left', () => {
    expect(details).not.toContain('isRescheduleMode')
    expect(details).not.toContain('setIsRescheduleMode')
  })
})
