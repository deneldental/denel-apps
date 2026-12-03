/**
 * Task 8.22-C fix round 1 (review Minor 4) — Appointment Details hands `readOnly` to the shared rule.
 *
 * The calendar opens the dialog `readOnly` for a role that may look and not change (`readOnly={isClinicalUser}`:
 * a doctor, a clinical-only role). The dialog asks `appointmentAccess({ status, date }, { isAdmin, readOnly })`
 * for what it may draw; a dropped `readOnly` would silently hand that role the whole toolbar (Mark completed,
 * Edit, Cancel appointment) while every other test stayed green, because none of them passed `readOnly` and
 * the source scan only requires that `appointmentAccess(` is called. This pins the argument by what the
 * dialog does: a read-only dialog draws no toolbar, at any status, for anyone, an administrator included.
 *
 * The dialog is real. Its neighbours are stubbed as in appointment-detail-actions.test.tsx.
 */
import { act, cleanup, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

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
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

/** Today, already begun: a moment after this morning's midnight (never yesterday's, even just after 00:00). */
function startedToday(): Date {
  const d = new Date()
  d.setHours(0, 0, 0, 1)
  return d
}
function visit(status: string) {
  return {
    id: 'appt-1',
    patientId: 'pat-1',
    doctorId: 'doc-1',
    date: startedToday(),
    durationMinutes: 30,
    status,
    type: 'consultation',
    patient: { name: 'Ama Mensah' },
    doctor: { user: { name: 'Dr. Owusu' } },
  }
}
async function mount(appointment: ReturnType<typeof visit>, props: Record<string, unknown> = {}) {
  renderWithRouter(
    <AppointmentDetailDialog
      open
      onOpenChange={vi.fn()}
      appointment={appointment}
      onUpdate={vi.fn()}
      {...props}
    />
  )
  // Let the dialog's own reads (the doctor's blocked times) settle inside act.
  await act(async () => {})
}
const button = (name: string | RegExp) => screen.queryByRole('button', { name })

const TOOLBAR = [
  'Edit',
  'Check in',
  'Send reminder',
  'Reschedule',
  'Seat patient',
  'Mark completed',
  'Mark no-show',
  'Cancel appointment',
]

describe('a read-only Appointment Details draws no toolbar', () => {
  it.each([
    'scheduled',
    'checked_in',
    'in_chair',
  ])('%s: none of the buttons, though the details are there to read', async (status) => {
    await mount(visit(status), { readOnly: true })

    expect(screen.getByText('Dr. Owusu')).toBeInTheDocument()
    for (const name of TOOLBAR) {
      expect(button(name), `${name} for ${status}`).not.toBeInTheDocument()
    }
  })

  it('read-only wins over an administrator: nothing is drawn for them either', async () => {
    await mount(visit('in_chair'), { readOnly: true, isAdmin: true })

    for (const name of TOOLBAR) {
      expect(button(name), name).not.toBeInTheDocument()
    }
  })

  it('the same visit is not read-only without the prop: the toolbar is there (the test can tell the difference)', async () => {
    await mount(visit('in_chair'))

    expect(button('Mark completed')).toBeInTheDocument()
    expect(button('Edit')).toBeInTheDocument()
  })
})
