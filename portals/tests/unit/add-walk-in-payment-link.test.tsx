/**
 * F33 — the payment taken after recording a walk-in names the walk-in's visit.
 * See project-docs/DENEL_FRAMADA_AUDIT_2026-10-25.md.
 *
 * The walk-in sheet records the visit (already checked in) and then opens the
 * Accept Payment sheet with the patient only, so the payment named no visit. It now
 * hands over the visit to NAME — not the check-in visit, because the check-in request
 * would refuse a visit that is already checked in and take no money.
 *
 * Task 8.1: the walk-in is recorded with its OWN invoice (issued, linked to the visit). The sheet
 * hands that invoice over too, so the payment step offers "Pay invoice INV-…" instead of a one-time
 * payment, which would raise a second invoice for the same services.
 */
import { QueryClient } from '@tanstack/react-query'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => ({ accept: null as null | Record<string, unknown> }))

vi.mock('@/features/appointments/hooks/use-appointment-pickers', () => ({
  useAppointmentPickers: () => ({
    doctors: [{ id: 'doc-1', user: { name: 'Dr. Mensah' } }],
    refresh: vi.fn(),
  }),
  invalidateAppointmentPickerCache: vi.fn(),
}))
vi.mock('@/features/patients/components/add-patient-sheet', () => ({ AddPatientSheet: () => null }))
vi.mock('@/features/payments/components/accept-payment-sheet', () => ({
  AcceptPaymentSheet: (props: Record<string, unknown>) => {
    seen.accept = props
    return null
  },
}))
vi.mock('@/lib/actions/services', () => ({
  getServices: vi.fn().mockResolvedValue({
    success: true,
    data: [{ id: 'svc-1', name: 'Scaling', amount: '150.00', isActive: true, status: 'active' }],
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
import { patientMoneyKeys } from '@/features/patients/lib/patient-money-keys'
import { createWalkIn } from '@/lib/actions/walk-in'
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
afterEach(() => {
  seen.accept = null
  vi.clearAllMocks()
})

/**
 * Records a walk-in; `invoice` is what the server answers with (`null`: it sent none), and `refusal` makes
 * the server refuse the walk-in instead.
 */
async function recordWalkIn(
  invoice: Record<string, unknown> | null = {
    id: 'inv-1',
    invoiceNumber: 'INV-2026-00001',
    total: 15000,
    balance: 15000,
    status: 'issued',
  },
  refusal?: string
) {
  vi.mocked(createWalkIn).mockResolvedValue(
    (refusal
      ? { success: false, error: refusal }
      : {
          success: true,
          data: {
            appointment: { id: 'walk-1' },
            ...(invoice ? { invoice } : {}),
            payment: null,
          },
        }) as never
  )
  const user = userEvent.setup()
  renderWithRouter(<AddWalkInSheet trigger={<button type="button">Walk-in</button>} />)
  // The parent uses the sheet with its own trigger (uncontrolled); open it that way.
  await user.click(await screen.findByRole('button', { name: /walk-in/i }))
  await user.click(await screen.findByText('Pick patient'))
  fireEvent.click(screen.getByText('Select doctor'))
  fireEvent.click(await screen.findByRole('option', { name: 'Dr. Mensah' }))
  fireEvent.click(screen.getByText(/add a treatment from the catalog/i))
  fireEvent.click(await screen.findByRole('option', { name: /scaling/i }))
  await user.click(screen.getByRole('button', { name: /record walk-in/i }))
  await waitFor(() => expect(createWalkIn).toHaveBeenCalled())
}

describe('walk-in → Accept Payment', () => {
  // F39: recording the walk-in set the hand-off and then cleared it in the same
  // render (the form reset wiped it), so the payment sheet never opened.
  it('opens the payment sheet for the walk-in patient once the walk-in is recorded', async () => {
    await recordWalkIn()
    await waitFor(() => expect(seen.accept).not.toBeNull())
    expect(seen.accept).toMatchObject({ open: true, presetPatientId: 'pat-1' })
  })

  // F33: and the payment names the visit, without going through check-in.
  it('hands it the walk-in visit to name, not a visit to check in', async () => {
    await recordWalkIn()
    await waitFor(() => expect(seen.accept).not.toBeNull())
    expect(seen.accept).toMatchObject({ linkAppointmentId: 'walk-1' })
    expect(seen.accept?.appointmentId).toBeUndefined()
  })

  // Task 8.1 (P2-30): the walk-in's invoice is linked to its visit, and what is owed on it is what
  // the payment step offers to take. Only what the step needs travels: the number and the balance.
  it('the sheet is handed the invoice', async () => {
    await recordWalkIn()
    await waitFor(() => expect(seen.accept).not.toBeNull())

    expect(seen.accept?.invoice).toEqual({
      id: 'inv-1',
      invoiceNumber: 'INV-2026-00001',
      balance: 15000,
    })
  })

  it('hands it the balance as it stands after the walk-in, not the total', async () => {
    // A walk-in recorded with part of its invoice already paid: 100.00 of 150.00 is still owed.
    await recordWalkIn({
      id: 'inv-2',
      invoiceNumber: 'INV-2026-00002',
      total: 15000,
      balance: 10000,
      status: 'partially_paid',
    })
    await waitFor(() => expect(seen.accept).not.toBeNull())

    expect(seen.accept?.invoice).toMatchObject({ id: 'inv-2', balance: 10000 })
  })

  it('hands it no invoice when the server sent none, so the payment step is the ordinary one', async () => {
    await recordWalkIn(null)
    await waitFor(() => expect(seen.accept).not.toBeNull())

    expect(seen.accept?.invoice).toBeUndefined()
  })
})

// Fix round 2 (I-3, P2-206): a walk-in with services is recorded with its OWN invoice (issued), so what the
// patient owes changed before any payment is taken: the ledger's Outstanding card, the side pin's Outstanding
// Balance and the plan lists (`patientMoneyKeys`) read the money from before it until a reload. The patient is
// the one the sheet recorded the walk-in for.
describe('walk-in → the patient’s money screens', () => {
  /** What the query clients made while the test runs were told is out of date, as key text. */
  const told = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map(([filters]) =>
      JSON.stringify((filters as { queryKey?: unknown } | undefined)?.queryKey)
    )

  it('tells the patient’s ledger, side pin and plan lists once the walk-in’s invoice is raised', async () => {
    const spy = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    try {
      await recordWalkIn()

      await waitFor(() => {
        for (const key of patientMoneyKeys('pat-1')) {
          expect(told(spy)).toContain(JSON.stringify(key))
        }
      })
    } finally {
      spy.mockRestore()
    }
  })

  it('a walk-in the server refused raised no invoice, so nothing is refreshed', async () => {
    const spy = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    try {
      await recordWalkIn(undefined, 'Failed to record walk-in')

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to record walk-in'))
      for (const key of patientMoneyKeys('pat-1')) {
        expect(told(spy)).not.toContain(JSON.stringify(key))
      }
    } finally {
      spy.mockRestore()
    }
  })
})
