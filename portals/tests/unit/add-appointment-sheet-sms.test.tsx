/**
 * New Appointment → "Send SMS notification" (batch B2, 3-3).
 *
 * The toast said "Appointment scheduled. SMS sent." whenever the box was ticked, and a new system
 * sends no booking text, so the receptionist was told a text went out that never did. The server now
 * answers what happened (`smsSent`, `smsError`); the sheet repeats exactly that, and does not offer
 * the box for a patient with no phone number to text.
 *
 * The sheet is real. Only the network, the patient picker (it searches the server) and the doctor and
 * type lists are stubbed.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserAsks } from './_browser-asks'
import { installRadixPolyfills } from './_service-lines-kit'

const PATIENTS: Record<string, Record<string, unknown>> = {
  ama: { id: 'pat-ama', name: 'Ama Mensah', phone: '0240000001', isChild: false },
  kofi: { id: 'pat-kofi', name: 'Kofi Boateng', phone: null, isChild: false },
  kojo: {
    id: 'pat-kojo',
    name: 'Kojo (child)',
    phone: null,
    isChild: true,
    guardianPhone: '0200000002',
  },
  efua: { id: 'pat-efua', name: 'Efua (child)', phone: null, isChild: true, guardianPhone: null },
}

vi.mock('@/shared/components/patient-picker', () => ({
  PatientPicker: ({
    onChange,
  }: {
    onChange: (id: string, patient: Record<string, unknown> | null) => void
  }) => (
    <div>
      {Object.entries(PATIENTS).map(([key, patient]) => (
        <button key={key} type="button" onClick={() => onChange(patient.id as string, patient)}>
          {`Pick ${key}`}
        </button>
      ))}
    </div>
  ),
}))
vi.mock('@/features/appointments/hooks/use-appointment-pickers', () => ({
  useAppointmentPickers: () => ({
    doctors: [{ id: 'doc-1', user: { name: 'Dr Kofi Asante', email: 'kofi@clinic.test' } }],
    appointmentTypes: [{ id: 'type-1', name: 'check_up', displayName: 'Check-up' }],
  }),
}))
vi.mock('@/lib/actions/appointments', () => ({ createAppointment: vi.fn() }))
vi.mock('@/lib/actions/doctor-availability', () => ({
  getDoctorUnavailability: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { AddAppointmentSheet } from '@/features/appointments/components/add-appointment-sheet'
import { createAppointment } from '@/lib/actions/appointments'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')

const NO_PHONE_WORDS = 'This patient has no phone number, so no text can be sent.'

beforeAll(installRadixPolyfills)

beforeEach(() => {
  vi.mocked(createAppointment).mockResolvedValue({ success: true } as never)
})
afterEach(() => vi.resetAllMocks())

function mount() {
  const onCreated = vi.fn()
  renderWithRouter(
    <AddAppointmentSheet open defaultDate={new Date(2099, 10, 3, 10, 30)} onCreated={onCreated} />
  )
  return { onCreated }
}

const box = () => screen.getByRole('checkbox', { name: /Send SMS notification/ })

async function book(patientKey: string) {
  fireEvent.click(screen.getByRole('button', { name: `Pick ${patientKey}` }))
  fireEvent.click(screen.getByRole('combobox', { name: 'Doctor' }))
  fireEvent.click(await screen.findByRole('option', { name: 'Dr Kofi Asante' }))
  fireEvent.click(screen.getByRole('button', { name: 'Schedule Appointment' }))
  await waitFor(() => expect(createAppointment).toHaveBeenCalledTimes(1))
}

describe('the toast says only what the server says (3-3)', () => {
  it('says "SMS sent." when the server says the text went out', async () => {
    vi.mocked(createAppointment).mockResolvedValue({ success: true, smsSent: true } as never)
    mount()

    await book('ama')

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Appointment scheduled. SMS sent.')
    )
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('says the text was not sent, and why, when the server says it was not', async () => {
    vi.mocked(createAppointment).mockResolvedValue({
      success: true,
      smsSent: false,
      smsError: 'The text could not be sent.',
    } as never)
    mount()

    await book('ama')

    // The server's sentence stands on its own after "Appointment scheduled." — never "The text was
    // not sent: The text could not be sent." (final review R2-2).
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Appointment scheduled. The text could not be sent.'
      )
    )
    expect(toast.success).not.toHaveBeenCalledWith('Appointment scheduled. SMS sent.')
  })

  // Final review R2-2: "still being sent" is not a failure. The server says so with `smsPending`
  // (no `smsError`), and the sheet no longer says "The text was not sent: The text is still being
  // sent", about a text that then went out.
  it('a text still being sent is said to be on its way, not called sent and not called failed', async () => {
    vi.mocked(createAppointment).mockResolvedValue({
      success: true,
      smsSent: false,
      smsPending: true,
    } as never)
    mount()

    await book('ama')

    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith(
        'Appointment scheduled. The text is still being sent; check the SMS log in a minute.'
      )
    )
    expect(toast.warning).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalledWith('Appointment scheduled. SMS sent.')
  })

  it('no phone number: the server’s sentence follows "Appointment scheduled."', async () => {
    vi.mocked(createAppointment).mockResolvedValue({
      success: true,
      smsSent: false,
      smsError: 'This patient has no phone number.',
    } as never)
    mount()

    await book('ama')

    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Appointment scheduled. This patient has no phone number.'
      )
    )
  })

  it('says only that the appointment is scheduled when no text was asked for or none was answered', async () => {
    vi.mocked(createAppointment).mockResolvedValue({ success: true, smsSent: false } as never)
    mount()

    await book('ama')

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Appointment scheduled.'))
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('an answer with no smsSent at all is not "SMS sent."', async () => {
    vi.mocked(createAppointment).mockResolvedValue({ success: true } as never)
    mount()

    await book('ama')

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Appointment scheduled.'))
  })
})

describe('the box, for a patient with nobody to text (3-3)', () => {
  it('is on and enabled before a patient is chosen, and for a patient with a phone', () => {
    mount()
    expect(box()).toBeEnabled()
    expect(box()).toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: 'Pick ama' }))
    expect(box()).toBeEnabled()
    expect(box()).toBeChecked()
    expect(screen.queryByText(NO_PHONE_WORDS)).not.toBeInTheDocument()
  })

  it('is off and disabled, with the reason in words, for a patient with no phone number', () => {
    mount()

    fireEvent.click(screen.getByRole('button', { name: 'Pick kofi' }))

    expect(box()).toBeDisabled()
    expect(box()).not.toBeChecked()
    expect(screen.getByText(NO_PHONE_WORDS)).toBeInTheDocument()
    // The words belong to the box: a screen reader reads them with it.
    const described = box().getAttribute('aria-describedby')
    expect(described).toBeTruthy()
    expect(document.getElementById(described as string)).toHaveTextContent(NO_PHONE_WORDS)
  })

  it("is available for a child with a guardian's number, and not for a child with no number at all", () => {
    mount()

    fireEvent.click(screen.getByRole('button', { name: 'Pick kojo' }))
    expect(box()).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'Pick efua' }))
    expect(box()).toBeDisabled()
    expect(screen.getByText(NO_PHONE_WORDS)).toBeInTheDocument()
  })

  it('asks the server for no text for such a patient, whatever the box held before', async () => {
    mount()

    await book('kofi')

    // createAppointment(data, sendSMS, dateStr, timeStr)
    expect(vi.mocked(createAppointment).mock.calls[0][1]).toBe(false)
  })

  it('asks for the text for a patient who can be texted, and again after choosing another patient', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Pick kofi' }))
    expect(box()).toBeDisabled()

    await book('ama')

    expect(vi.mocked(createAppointment).mock.calls[0][1]).toBe(true)
  })

  it('a ticked box that is then unticked asks for no text', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Pick ama' }))
    fireEvent.click(box())
    expect(box()).not.toBeChecked()

    await book('ama')

    expect(vi.mocked(createAppointment).mock.calls[0][1]).toBe(false)
  })

  it('keeps the words about the patient under the picker (the number it will text)', () => {
    mount()

    fireEvent.click(screen.getByRole('button', { name: 'Pick kojo' }))

    expect(screen.getAllByText('0200000002').length).toBeGreaterThan(0)
    expect(within(document.body).queryByText(NO_PHONE_WORDS)).not.toBeInTheDocument()
  })
})

// Task 8.13 — the sheet seeds its date and time from the day clicked on the calendar (`defaultDate`) and
// its type from the first one in the list: neither is work. Only a patient or a doctor the person chose
// makes the form "changed".
describe('the leave-page prompt (Task 8.13)', () => {
  function mountWithClose() {
    const onOpenChange = vi.fn()
    renderWithRouter(
      <AddAppointmentSheet
        open
        onOpenChange={onOpenChange}
        defaultDate={new Date(2099, 10, 3, 10, 30)}
      />
    )
    return { onOpenChange }
  }

  it('a seeded date or preset patient does not arm the guard', async () => {
    const user = userEvent.setup()
    const { onOpenChange } = mountWithClose()

    // The date and time boxes start at the day that was clicked.
    await waitFor(() => expect(screen.getByLabelText('Date')).toHaveValue('2099-11-03'))
    expect(screen.getByLabelText('Time')).toHaveValue('10:30')
    expect(browserAsks()).toBe(false)

    await user.keyboard('{Escape}')
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument()
  })

  it('a patient chosen is work: the browser asks, and so does closing the sheet', async () => {
    const user = userEvent.setup()
    const { onOpenChange } = mountWithClose()
    await waitFor(() => expect(screen.getByLabelText('Date')).toHaveValue('2099-11-03'))

    fireEvent.click(screen.getByRole('button', { name: 'Pick ama' }))
    expect(browserAsks()).toBe(true)
    await user.keyboard('{Escape}')

    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })
})

// Task 8.8 (P2-33): "Send doctor email" did nothing (the server never read it), yet the box was ticked by
// default and promised "Doctor will receive a booking confirmation via email". It is gone, with the
// doctor's e-mail line that only it used and the fifth argument of createAppointment.
describe('there is no "Send doctor email" (P2-33)', () => {
  it("the sheet has no 'Send doctor email' checkbox and createAppointment gets four arguments", async () => {
    mount()

    expect(screen.queryByRole('checkbox', { name: /doctor email/i })).not.toBeInTheDocument()
    expect(screen.queryByText(/doctor email/i)).not.toBeInTheDocument()

    await book('ama')

    // The doctor's address line only existed for that box.
    expect(screen.queryByText(/kofi@clinic\.test/)).not.toBeInTheDocument()
    expect(screen.queryByText('No email on file')).not.toBeInTheDocument()
    expect(vi.mocked(createAppointment).mock.calls[0]).toHaveLength(4)
    expect(vi.mocked(createAppointment).mock.calls[0].slice(1)).toEqual([
      true,
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      expect.stringMatching(/^\d{2}:\d{2}$/),
    ])
  })
})

// Task 8.8 (P2-04): the server refuses a booking more than five minutes in the past; the form says so
// before it asks. The clock is fixed (only Date), so the cases are exact.
describe('a time that has already passed (P2-04)', () => {
  const NOW = new Date(2026, 10, 12, 15, 0, 0) // 12 Nov 2026, 15:00 in the browser's own zone
  const SENTENCE = 'That time has already passed. Choose a time from now on.'

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  function mountAt(when: Date) {
    renderWithRouter(<AddAppointmentSheet open defaultDate={when} onCreated={vi.fn()} />)
  }
  async function pickPatientAndDoctor() {
    fireEvent.click(screen.getByRole('button', { name: 'Pick ama' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Doctor' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Dr Kofi Asante' }))
    // Choosing the doctor reads their blocked times; let that read settle inside act.
    await act(async () => {})
  }
  // The click is the last thing a test does before it waits (a `waitFor` or `findBy*` in the same tick),
  // so what the booking does after the answer comes back lands inside the wait, not between statements.
  const schedule = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Schedule Appointment' }))
  const timeBox = () => screen.getByLabelText('Time')

  it('a past time does not call createAppointment and shows the sentence', async () => {
    mountAt(new Date(2026, 10, 12, 10, 0, 0)) // five hours ago, the same day
    expect(timeBox()).toHaveValue('10:00')
    expect(timeBox()).not.toHaveAttribute('aria-invalid')

    await pickPatientAndDoctor()
    schedule()

    const message = await screen.findByText(SENTENCE)
    expect(createAppointment).not.toHaveBeenCalled()
    // Said where the time is typed: in the readable error colour, announced, tied to the box.
    expect(message).toHaveClass('text-destructive-text')
    expect(message).toHaveAttribute('role', 'alert')
    expect(timeBox()).toHaveAttribute('aria-invalid', 'true')
    expect(timeBox().getAttribute('aria-describedby')).toBe(message.id)
  })

  it('choosing another time takes the sentence away, and the booking then goes through', async () => {
    mountAt(new Date(2026, 10, 12, 10, 0, 0))
    await pickPatientAndDoctor()
    schedule()
    await screen.findByText(SENTENCE)

    fireEvent.change(timeBox(), { target: { value: '16:30' } })

    expect(screen.queryByText(SENTENCE)).not.toBeInTheDocument()
    expect(timeBox()).not.toHaveAttribute('aria-invalid')
    schedule()
    await waitFor(() => expect(createAppointment).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createAppointment).mock.calls[0][3]).toBe('16:30')
    // Wait for the end of the booking (the sheet closes and resets before it says so).
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Appointment scheduled.'))
  })

  it('the form’s own default, "now" a few minutes on, is not a past time (the five-minute grace)', async () => {
    // The sheet seeds the time from the date it is opened with; filling it in takes a minute or two.
    mountAt(new Date(2026, 10, 12, 14, 57, 0))

    await pickPatientAndDoctor()
    schedule()

    await waitFor(() => expect(createAppointment).toHaveBeenCalledTimes(1))
    expect(screen.queryByText(SENTENCE)).not.toBeInTheDocument()
    // Wait for the end of the booking (the sheet closes and resets before it says so).
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Appointment scheduled.'))
  })

  it('six minutes ago is past', async () => {
    mountAt(new Date(2026, 10, 12, 14, 54, 0))

    await pickPatientAndDoctor()
    schedule()

    await screen.findByText(SENTENCE)
    expect(createAppointment).not.toHaveBeenCalled()
  })
})
