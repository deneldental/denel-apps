/**
 * Final-fix V-13 (second final review R5, finding 3) — the visit details dialog warns about a blocked
 * time for every visit the server would refuse to double-book, not for three statuses.
 *
 * `editConflict` (edit mode: "Doctor Blocked", and the refusal of a save that moves the visit into a
 * block) and `hasBlockConflict` (view mode: "Schedule Conflict") each tested `scheduled | rescheduled |
 * checked_in` by hand: a CONFIRMED visit (what a visit becomes once the patient answers Yes on the
 * reminder link), one in the chair and the two legacy statuses got no banner, and a time edit into the
 * block was not stopped on the screen (the server still answered 409). Both ask the one rule the block
 * time sheet asks (`blocksDoctorTime` in `features/appointments/conflicts.ts`: a visit blocks unless it
 * is over, as the server's double-booking check does).
 *
 * The dialog is real; the network is stubbed. The doctor has one blocked window around the visit.
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/appointments', () => ({
  updateAppointment: vi.fn().mockResolvedValue({ success: true }),
  checkInAppointment: vi.fn(),
}))
vi.mock('@/lib/actions/doctor-availability', () => ({
  getDoctorUnavailability: vi.fn(),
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
  // The dialog renders the card's Reschedule dialog now (P2-203); nothing here is about it.
  RescheduleAppointmentDialog: () => null,
}))
vi.mock('@/features/payments/components/accept-payment-sheet', () => ({
  AcceptPaymentSheet: () => null,
}))

import { AppointmentDetailDialog } from '@/features/appointments/components/appointment-detail-dialog'
import { updateAppointment } from '@/lib/actions/appointments'
import { getDoctorUnavailability } from '@/lib/actions/doctor-availability'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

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

const MINUTE = 60_000
/** Tomorrow at noon: not past, so the dialog is as a front desk sees an ordinary visit. */
function tomorrowNoon(): Date {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(12, 0, 0, 0)
  return d
}

const START = tomorrowNoon()

function visit(status: string) {
  return {
    id: 'appt-1',
    patientId: 'pat-1',
    doctorId: 'doc-1',
    date: START,
    durationMinutes: 30,
    status,
    type: 'consultation',
    patient: { name: 'Ama Mensah' },
    doctor: { user: { name: 'Dr. Owusu' } },
  }
}

/** The doctor's blocked window: from half an hour before the visit to an hour after it starts. */
const BLOCK = {
  id: 'block-1',
  doctorId: 'doc-1',
  startTime: new Date(START.getTime() - 30 * MINUTE).toISOString(),
  endTime: new Date(START.getTime() + 60 * MINUTE).toISOString(),
  reason: 'Vacation',
}

async function mount(status: string) {
  renderWithRouter(
    <AppointmentDetailDialog
      open
      onOpenChange={vi.fn()}
      appointment={visit(status)}
      onUpdate={vi.fn()}
    />
  )
  // The dialog reads the doctor's blocked times when it opens.
  await act(async () => {})
}

beforeEach(() => {
  vi.mocked(getDoctorUnavailability).mockResolvedValue({ success: true, data: [BLOCK] } as never)
  vi.mocked(api.get).mockResolvedValue({
    success: true,
    data: { id: 'pat-1', name: 'Ama Mensah', phone: '0240000001' },
  } as never)
})
afterEach(() => vi.clearAllMocks())

// Every status of a visit that has not ended blocks, the way the server's double-booking check reads it
// (it asks "not terminal": `findActiveAppointmentConflict`), including the two legacy statuses.
const BLOCKING = [
  'scheduled',
  'confirmed',
  'rescheduled',
  'checked_in',
  'in_chair',
  'booked',
  'unconfirmed',
]
const OVER = ['completed', 'cancelled', 'no_show']

describe('the view: "Schedule Conflict" when the visit overlaps a blocked time', () => {
  it.each(BLOCKING)('a %s visit overlapping a block shows the banner', async (status) => {
    await mount(status)

    expect(screen.getByText(/Schedule Conflict:/)).toBeInTheDocument()
  })

  it.each(OVER)('a %s visit does not: it no longer needs the time', async (status) => {
    await mount(status)

    expect(screen.queryByText(/Schedule Conflict:/)).not.toBeInTheDocument()
  })

  it('a visit that does not overlap the block shows no banner, whatever its status', async () => {
    vi.mocked(getDoctorUnavailability).mockResolvedValue({
      success: true,
      data: [
        {
          ...BLOCK,
          startTime: new Date(START.getTime() + 5 * 60 * MINUTE).toISOString(),
          endTime: new Date(START.getTime() + 6 * 60 * MINUTE).toISOString(),
        },
      ],
    } as never)

    await mount('confirmed')

    expect(screen.queryByText(/Schedule Conflict:/)).not.toBeInTheDocument()
  })
})

describe('the edit: "Doctor Blocked", and a time change into the block is stopped on the screen', () => {
  async function editConfirmed() {
    await mount('confirmed')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await screen.findByRole('button', { name: 'Save Changes' })
  }

  it('a confirmed visit in the block shows "Doctor Blocked" while it is edited', async () => {
    await editConfirmed()

    expect(await screen.findByText(/Doctor Blocked:/)).toBeInTheDocument()
    expect(screen.getByText(/Vacation/)).toBeInTheDocument()
  })

  it('moving a confirmed visit to another time inside the block is refused, and nothing is sent', async () => {
    await editConfirmed()

    // Ten minutes later, still inside the blocked window.
    const later = new Date(START.getTime() + 10 * MINUTE)
    const hh = String(later.getHours()).padStart(2, '0')
    const mm = String(later.getMinutes()).padStart(2, '0')
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: `${hh}:${mm}` } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Doctor is unavailable during this time (Vacation)')
    )
    expect(updateAppointment).not.toHaveBeenCalled()
  })

  it.each([
    'in_chair',
    'booked',
    'unconfirmed',
  ])('a %s visit in the block shows "Doctor Blocked" while it is edited too', async (status) => {
    await mount(status)

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))

    expect(await screen.findByText(/Doctor Blocked:/)).toBeInTheDocument()
  })

  it.each(OVER)('a %s visit is not stopped: it is over, so it needs no time', async (status) => {
    // An administrator may still edit a finished visit; its time is not a claim on the doctor's day.
    renderWithRouter(
      <AppointmentDetailDialog
        open
        onOpenChange={vi.fn()}
        appointment={visit(status)}
        onUpdate={vi.fn()}
        isAdmin
      />
    )
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await screen.findByRole('button', { name: 'Save Changes' })

    expect(screen.queryByText(/Doctor Blocked:/)).not.toBeInTheDocument()
  })
})
