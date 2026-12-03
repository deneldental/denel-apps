/**
 * Task 8.22-G (G-5, P2-241) — Appointment Details' Edit form can record a phone confirmation.
 *
 * The Edit form's Status list offered Scheduled, Completed, Cancelled and Rescheduled. "Confirmed" was not in
 * it, so a receptionist whose patient confirmed by phone had nowhere to record it (Confirmed came only from
 * the patient's own reminder link). It is now on offer for a visit the patient has not reached yet, exactly
 * where the server's status machine allows it (`backend/src/lib/appointment-status.ts`: scheduled,
 * rescheduled, booked and unconfirmed -> confirmed; nothing from checked in, in the chair, completed,
 * cancelled or no-show), and never for a visit that has started or ended.
 *
 * A visit that is ALREADY confirmed (the usual case after the patient answers the link) used to open the form
 * with an empty Status box, because "confirmed" matched no item; it now reads "Confirmed".
 *
 * The dialog is real. Its neighbours are stubbed as in appointment-detail-read-only.test.tsx.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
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

/** Tomorrow 15:30: not a past visit, so Edit is on offer to a front-desk role. */
const TOMORROW = (() => {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(15, 30, 0, 0)
  return d
})()

function visit(status: string) {
  return {
    id: 'appt-1',
    patientId: 'pat-1',
    doctorId: 'doc-1',
    date: TOMORROW,
    durationMinutes: 30,
    status,
    type: 'consultation',
    notes: null,
    patient: { name: 'Ama Mensah' },
    doctor: { user: { name: 'Dr. Owusu' } },
  }
}

async function openEdit(status: string, props: Record<string, unknown> = {}) {
  renderWithRouter(
    <AppointmentDetailDialog
      open
      onOpenChange={vi.fn()}
      appointment={visit(status)}
      onUpdate={vi.fn()}
      {...props}
    />
  )
  // Let the dialog's own reads (the doctor's blocked times) settle inside act.
  await act(async () => {})
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
  await screen.findByPlaceholderText('Add notes...')
}

/** The Status select of the Edit form: the combobox in the row labelled "Status". */
const statusBox = () =>
  within(screen.getByText('Status').parentElement as HTMLElement).getByRole('combobox')

/** Open the Status list and read what it offers, in order. */
async function statusOptions(): Promise<string[]> {
  fireEvent.click(statusBox())
  return (await screen.findAllByRole('option')).map((o) => o.textContent ?? '')
}

describe('the Edit form’s Status list offers Confirmed for a visit that has not started', () => {
  it.each([
    'scheduled',
    'rescheduled',
    'confirmed',
  ])('%s: Confirmed is there, beside the statuses the list always had', async (status) => {
    await openEdit(status)

    const options = await statusOptions()

    expect(options).toContain('Confirmed')
    for (const always of ['Scheduled', 'Completed', 'Cancelled', 'Rescheduled']) {
      expect(options, `${always} for ${status}`).toContain(always)
    }
  })

  it('a visit that is already confirmed opens the form reading "Confirmed", not an empty box', async () => {
    await openEdit('confirmed')

    expect(statusBox()).toHaveTextContent('Confirmed')
  })

  it('picking Confirmed on a scheduled visit and saving sends status "confirmed"', async () => {
    await openEdit('scheduled')
    await statusOptions()

    fireEvent.click(screen.getByRole('option', { name: 'Confirmed' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() => expect(updateAppointment).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateAppointment).mock.calls[0][1]).toMatchObject({ status: 'confirmed' })
  })
})

/**
 * The review of G-5 (I-1): `handleSave` turned a stored `scheduled` visit into `rescheduled` whenever the date or
 * the time moved, whatever the receptionist had picked in Status, so "the patient confirmed the NEW time by phone"
 * (Confirmed + a new time) was saved as Rescheduled with no word on why. The server stores what it is sent
 * (`scheduled -> confirmed` is allowed, and a real move clears the old answer and re-arms the reminders on its own),
 * so the form keeps a status the person chose and turns a visit into Rescheduled only when Status was left alone.
 */
describe('a status picked beside a moved time is kept (the review of G-5, I-1)', () => {
  /** The visit starts at 15:30; 16:00 is a real move. */
  const moveTimeTo = (value: string) =>
    fireEvent.change(screen.getByLabelText('Time'), { target: { value } })

  const savedStatus = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(updateAppointment).toHaveBeenCalledTimes(1))
    return (vi.mocked(updateAppointment).mock.calls[0][1] as { status: string }).status
  }

  it('Confirmed + a new time on a scheduled visit is sent as "confirmed"', async () => {
    await openEdit('scheduled')
    moveTimeTo('16:00')
    await statusOptions()
    fireEvent.click(screen.getByRole('option', { name: 'Confirmed' }))

    expect(await savedStatus()).toBe('confirmed')
  })

  it('a Cancelled picked beside a new time is kept as well (the line used to discard it)', async () => {
    await openEdit('scheduled')
    moveTimeTo('16:00')
    await statusOptions()
    fireEvent.click(screen.getByRole('option', { name: 'Cancelled' }))

    expect(await savedStatus()).toBe('cancelled')
  })

  it('a scheduled visit whose Status was left alone and whose time moved is still sent as "rescheduled"', async () => {
    await openEdit('scheduled')
    moveTimeTo('16:00')

    expect(await savedStatus()).toBe('rescheduled')
  })

  it('a scheduled visit saved with nothing moved stays "scheduled"', async () => {
    await openEdit('scheduled')

    expect(await savedStatus()).toBe('scheduled')
  })
})

describe('the Edit form never offers Confirmed once the visit has started or ended', () => {
  it.each([
    'checked_in',
    'in_chair',
    'cancelled',
    'no_show',
  ])('%s: the list has no Confirmed', async (status) => {
    await openEdit(status)

    const options = await statusOptions()

    expect(options).not.toContain('Confirmed')
    // The list is still the plain one: nothing else was taken away.
    expect(options).toContain('Scheduled')
    expect(options).toContain('Cancelled')
  })

  it('completed (an administrator may still edit it): no Confirmed either', async () => {
    await openEdit('completed', { isAdmin: true })

    expect(await statusOptions()).not.toContain('Confirmed')
  })
})
