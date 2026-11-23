/**
 * Task 8.3 (P2-16, owner answer 4) — a walk-in's treatment lines can be given another doctor.
 *
 * The server puts the visit's doctor (the one picked at the top of the sheet) on every line it prices
 * and pays that doctor's commission as the patient pays. Reception can give one treatment to a
 * different doctor, or to none: each line has a compact doctor select, and a line sends
 * `specialistId` only when it was changed (leave it out and the server uses the visit's doctor; `null`
 * is "no doctor"). The select lists the doctors the sheet already loaded; the walk-in's visit takes the
 * `doctors.id` of the doctor on top, a line takes the doctor's SPECIALIST id.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/features/appointments/hooks/use-appointment-pickers', () => ({
  useAppointmentPickers: () => ({
    doctors: [
      { id: 'doc-1', specialistId: 'sp-mensah', user: { name: 'Dr. Mensah' } },
      { id: 'doc-2', specialistId: 'sp-boateng', user: { name: 'Dr. Boateng' } },
    ],
    refresh: vi.fn(),
  }),
  invalidateAppointmentPickerCache: vi.fn(),
}))
vi.mock('@/features/patients/components/add-patient-sheet', () => ({ AddPatientSheet: () => null }))
vi.mock('@/features/payments/components/accept-payment-sheet', () => ({
  AcceptPaymentSheet: () => null,
}))
vi.mock('@/lib/actions/services', () => ({
  getServices: vi.fn().mockResolvedValue({
    success: true,
    data: [
      { id: 'svc-1', name: 'Scaling', amount: '150.00', isActive: true, status: 'active' },
      { id: 'svc-2', name: 'Whitening', amount: '200.00', isActive: true, status: 'active' },
    ],
  }),
}))
vi.mock('@/lib/actions/walk-in', () => ({ createWalkIn: vi.fn() }))
vi.mock('@/lib/actions/appointments', () => ({ createAppointment: vi.fn() }))
vi.mock('@/lib/actions/medical-records', () => ({ createPendingMedicalRecord: vi.fn() }))
vi.mock('@/lib/actions/doctor-availability', () => ({
  getDoctorUnavailability: vi.fn().mockResolvedValue({ success: true, data: [] }),
}))
vi.mock('@/shared/components/patient-picker', () => ({
  PatientPicker: ({ onChange }: { onChange: (id: string) => void }) => (
    <button type="button" onClick={() => onChange('pat-1')}>
      Pick patient
    </button>
  ),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

import { AddWalkInSheet } from '@/features/appointments/components/add-walk-in-sheet'
import { createWalkIn } from '@/lib/actions/walk-in'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
afterEach(() => vi.clearAllMocks())

/** Opens the sheet, picks the patient and the visit's doctor (Dr. Mensah) and adds the treatments. */
async function prepare(...treatments: string[]) {
  vi.mocked(createWalkIn).mockResolvedValue({
    success: true,
    data: { appointment: { id: 'walk-1' }, payment: null },
  } as never)
  const user = userEvent.setup()
  renderWithRouter(<AddWalkInSheet trigger={<button type="button">Walk-in</button>} />)
  await user.click(await screen.findByRole('button', { name: /walk-in/i }))
  await user.click(await screen.findByText('Pick patient'))
  fireEvent.click(screen.getByText('Select doctor'))
  fireEvent.click(await screen.findByRole('option', { name: 'Dr. Mensah' }))
  for (const name of treatments) {
    fireEvent.click(screen.getByText(/add a treatment from the catalog/i))
    fireEvent.click(await screen.findByRole('option', { name: new RegExp(name, 'i') }))
  }
  return user
}

async function record(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /record walk-in/i }))
  await waitFor(() => expect(createWalkIn).toHaveBeenCalled())
  return vi.mocked(createWalkIn).mock.calls[0][0]
}

const doctorSelect = (treatment: string) =>
  screen.getByRole('combobox', { name: `Doctor for ${treatment}` })

describe('the doctor of a walk-in treatment', () => {
  it('starts on the visit’s doctor, and sends nothing about a doctor until it is changed', async () => {
    const user = await prepare('Scaling')

    expect(doctorSelect('Scaling')).toHaveTextContent(/visit’s doctor/i)
    const sent = await record(user)

    expect(sent.appointment.doctorId).toBe('doc-1')
    expect(sent.lines).toEqual([{ serviceId: 'svc-1', quantity: 1 }])
  })

  it('sends the other doctor’s specialist id for a treatment given to them', async () => {
    const user = await prepare('Scaling', 'Whitening')

    fireEvent.click(doctorSelect('Whitening'))
    fireEvent.click(await screen.findByRole('option', { name: 'Dr. Boateng' }))
    const sent = await record(user)

    // Only the changed line names a doctor; the other stays on the visit's.
    expect(sent.lines).toEqual([
      { serviceId: 'svc-1', quantity: 1 },
      { serviceId: 'svc-2', quantity: 1, specialistId: 'sp-boateng' },
    ])
  })

  it('sends null for a treatment given to no doctor', async () => {
    const user = await prepare('Scaling')

    fireEvent.click(doctorSelect('Scaling'))
    fireEvent.click(await screen.findByRole('option', { name: /no doctor/i }))
    const sent = await record(user)

    expect(sent.lines).toEqual([{ serviceId: 'svc-1', quantity: 1, specialistId: null }])
  })

  it('sends nothing again once the treatment is back on the visit’s doctor', async () => {
    const user = await prepare('Scaling')

    fireEvent.click(doctorSelect('Scaling'))
    fireEvent.click(await screen.findByRole('option', { name: 'Dr. Boateng' }))
    fireEvent.click(doctorSelect('Scaling'))
    fireEvent.click(await screen.findByRole('option', { name: /visit’s doctor/i }))
    const sent = await record(user)

    expect(sent.lines).toEqual([{ serviceId: 'svc-1', quantity: 1 }])
  })
})
