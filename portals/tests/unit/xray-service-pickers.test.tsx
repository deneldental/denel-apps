/**
 * Task 8.4 (P2-13) — an X-ray is billed once.
 *
 * An X-ray saved for a patient is charged automatically from the X-ray service linked to its type. The
 * same service in an estimate, a walk-in or a one-time payment would bill the patient a second time, so a
 * service of category X-ray that is linked to an X-ray type is not offered in those pickers ("charged when
 * the X-ray is saved"). An X-ray service with no type is nothing the auto-charge reads, so it stays a
 * catalogue line that can be billed by hand.
 *
 * The three sheets and the editor are real. Only the network is stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/features/appointments/hooks/use-appointment-pickers', () => ({
  useAppointmentPickers: () => ({
    doctors: [{ id: 'doc-1', user: { name: 'Dr. Mensah' } }],
    refresh: vi.fn(),
  }),
  invalidateAppointmentPickerCache: vi.fn(),
}))
vi.mock('@/features/patients/components/add-patient-sheet', () => ({ AddPatientSheet: () => null }))
vi.mock('@/features/payments/components/accept-payment-sheet', () => ({
  AcceptPaymentSheet: () => null,
}))
vi.mock('@/lib/actions/services', () => ({ getServices: vi.fn(), getServiceMatrix: vi.fn() }))
vi.mock('@/lib/actions/appointments', () => ({
  createAppointment: vi.fn(),
  checkInAppointment: vi.fn(),
}))
vi.mock('@/lib/actions/medical-records', () => ({ createPendingMedicalRecord: vi.fn() }))
vi.mock('@/lib/actions/doctor-availability', () => ({
  getDoctorUnavailability: vi.fn().mockResolvedValue({ success: true, data: [] }),
}))
vi.mock('@/lib/actions/payments', () => ({ createPayment: vi.fn() }))
vi.mock('@/lib/actions/patients', () => ({ getPatient: vi.fn(), getPatientLedger: vi.fn() }))
vi.mock('@/lib/actions/specialists', () => ({ listSpecialistDirectory: vi.fn() }))
vi.mock('@/lib/actions/walk-in', () => ({ createWalkIn: vi.fn() }))
vi.mock('@/lib/actions/worklist', () => ({
  createEstimate: vi.fn(),
  createStandaloneEstimate: vi.fn(),
  createVisitInvoice: vi.fn(),
}))
vi.mock('@/shared/hooks/use-payment-methods', () => ({
  usePaymentMethods: () => ({
    methods: [{ id: 'm1', name: 'cash', displayName: 'Cash', isActive: true }],
    isLoading: false,
    error: null,
  }),
}))
vi.mock('@/shared/utils/receipt', () => ({ generatePaymentReceipt: vi.fn() }))
vi.mock('@/shared/components/patient-picker', () => ({
  PatientPicker: ({ onChange }: { onChange: (id: string) => void }) => (
    <button type="button" onClick={() => onChange('pat-1')}>
      Pick patient
    </button>
  ),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { CreateEstimateSheet } from '@/features/activity/components/create-estimate-sheet'
import { AddWalkInSheet } from '@/features/appointments/components/add-walk-in-sheet'
import { OneTimePaymentSheet } from '@/features/payments/components/one-time-payment-sheet'
import { getPatient, getPatientLedger } from '@/lib/actions/patients'
import { getServiceMatrix, getServices } from '@/lib/actions/services'
import { listSpecialistDirectory } from '@/lib/actions/specialists'
import { isBillableByHand } from '@/shared/utils/service-billing'
import { installRadixPolyfills, matrixFor } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

/** A catalogue row as `GET /api/services` sends it (a walk-in also reads the status columns). */
const row = (over: Record<string, unknown>) => ({
  amount: 15000,
  currency: 'GHS',
  isActive: true,
  status: 'active',
  taxStatus: 'exempt',
  xrayTypeId: null,
  ...over,
})

const CATALOGUE = [
  row({ id: 'svc-scale', name: 'Scaling', category: 'preventive' }),
  // Charged when the X-ray is saved for a patient with this type: never billed by hand as well.
  row({ id: 'svc-xray-linked', name: 'Periapical X-ray', category: 'xray', xrayTypeId: 'type-1' }),
  // An X-ray service with no type is read by no auto-charge: it is still a catalogue line.
  row({ id: 'svc-xray-free', name: 'Panoramic X-ray', category: 'xray' }),
  // Only an X-ray service is held back by its type link.
  row({ id: 'svc-odd', name: 'Whitening', category: 'clinic', xrayTypeId: 'type-1' }),
]

const OFFERED = ['Panoramic X-ray', 'Scaling', 'Whitening']

beforeEach(() => {
  vi.mocked(getServices).mockResolvedValue({ success: true, data: CATALOGUE })
  vi.mocked(getServiceMatrix).mockImplementation(async (id: string) => ({
    success: true,
    data: matrixFor(id),
  }))
  vi.mocked(getPatient).mockResolvedValue({
    success: true,
    data: { id: 'pat-1', name: 'Ama Mensah', patientId: 'P-001' },
  } as never)
  vi.mocked(getPatientLedger).mockResolvedValue({
    success: true,
    data: { outstandingInvoices: [], outstandingBalance: 0 },
  })
  vi.mocked(listSpecialistDirectory).mockResolvedValue({ success: true, data: [] } as never)
})
afterEach(() => vi.resetAllMocks())

/** The names of the services a picker offers, without the price. */
const names = (options: HTMLElement[]) => options.map((o) => (o.textContent ?? '').split(' · ')[0])

describe('isBillableByHand', () => {
  it('is false only for an X-ray service that is linked to an X-ray type', () => {
    expect(isBillableByHand({ category: 'xray', xrayTypeId: 'type-1' })).toBe(false)
    expect(isBillableByHand({ category: 'xray', xrayTypeId: null })).toBe(true)
    expect(isBillableByHand({ category: 'xray' })).toBe(true)
    expect(isBillableByHand({ category: 'clinic', xrayTypeId: 'type-1' })).toBe(true)
    expect(isBillableByHand({ category: 'lab', xrayTypeId: null })).toBe(true)
  })
})

describe('an X-ray service linked to a type is not offered in an estimate, in the walk-in list or in Create invoice', () => {
  it('in an estimate', async () => {
    renderWithRouter(
      <CreateEstimateSheet
        open
        onOpenChange={vi.fn()}
        onCreated={vi.fn()}
        appointmentId="appt-1"
        patientId="pat-1"
        patientName="Ama Mensah"
      />
    )

    fireEvent.click(await screen.findByText(/add a service from the catalog/i))

    expect(names(await screen.findAllByRole('option'))).toEqual(OFFERED)
  })

  it('in the walk-in list, which keeps its own', async () => {
    const user = userEvent.setup()
    renderWithRouter(<AddWalkInSheet trigger={<button type="button">Walk-in</button>} />)
    await user.click(await screen.findByRole('button', { name: /walk-in/i }))

    fireEvent.click(await screen.findByText(/add a treatment from the catalog/i))

    expect(names(await screen.findAllByRole('option'))).toEqual(OFFERED)
  })

  it('in Create invoice (the one-time payment sheet, told which visit to invoice)', async () => {
    renderWithRouter(
      <OneTimePaymentSheet
        open
        onOpenChange={vi.fn()}
        onSuccess={vi.fn()}
        onStale={vi.fn()}
        presetPatientId="pat-1"
        invoiceForVisitId="visit-1"
      />
    )

    fireEvent.click(await screen.findByText(/add a service from the catalog/i))

    expect(names(await screen.findAllByRole('option'))).toEqual(OFFERED)
  })

  it('leaves the cached catalogue alone: other screens read the same list', async () => {
    const view = renderWithRouter(
      <CreateEstimateSheet
        open
        onOpenChange={vi.fn()}
        onCreated={vi.fn()}
        appointmentId="appt-1"
        patientId="pat-1"
        patientName="Ama Mensah"
      />
    )
    fireEvent.click(await screen.findByText(/add a service from the catalog/i))
    await screen.findAllByRole('option')

    await waitFor(() => {
      const cached = view.queryClient
        .getQueryCache()
        .getAll()
        .flatMap((q) => (Array.isArray(q.state.data) ? q.state.data : []))
      expect(cached.map((s: { name: string }) => s.name)).toContain('Periapical X-ray')
    })
  })
})
