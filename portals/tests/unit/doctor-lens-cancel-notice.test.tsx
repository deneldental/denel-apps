/**
 * Task 8.1 — the doctor day-sheet's Cancel button and what was paid for the visit.
 * See `cancel-visit-paid-notice.test.tsx` for the dialog itself.
 *
 * The cancel dialog reads what was paid for a visit to say that cancelling does not return it. A doctor
 * may not read payments, so the day's list gives them `visitPaidTotal: null` on every visit ("not
 * yours to know", never "nothing was paid"): the sheet must not ask the dialog to read it (the server
 * would only answer 403). Someone who CAN read payments and looks at the same sheet (an administrator)
 * has a figure, and the dialog is asked.
 *
 * The lens is real; the dialog and the network are probes.
 */
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/worklist', () => ({
  getDoctorWorklist: vi.fn(),
  routeVisit: vi.fn(),
}))
vi.mock('@/lib/actions/appointments', () => ({ updateAppointment: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
// Neighbouring sheets are not under test.
vi.mock('@/features/activity/components/create-estimate-sheet', () => ({
  CreateEstimateSheet: () => null,
}))
vi.mock('@/features/activity/components/create-treatment-plan-sheet', () => ({
  CreateTreatmentPlanSheet: () => null,
}))
vi.mock('@/features/activity/components/view-estimate-sheet', () => ({
  ViewEstimateSheet: () => null,
}))
vi.mock('@/features/clinical/components/clinical-treatment-plan-sheet', () => ({
  ClinicalTreatmentPlanSheet: () => null,
}))
vi.mock('@/features/activity/components/cancel-visit-dialog', () => ({
  CancelVisitDialog: (props: { open: boolean; appointmentId?: string }) =>
    props.open ? <div data-testid="cancel-probe">cancel:{String(props.appointmentId)}</div> : null,
}))
// A visit's type is read from the clinic's appointment-types lookup, which this test does not serve (the
// real read fails in jsdom and logs an "API Error"): with no lookup rows a type reads as its readable name.
vi.mock('@/shared/utils/appointment-type-label', async () => {
  const { appointmentTypeLabel } = await import('@denel/utils')
  return {
    useAppointmentTypeLabel: () => (type: string | null | undefined) =>
      appointmentTypeLabel(type, new Map()),
  }
})

import { DoctorLens } from '@/features/activity/components/doctor-lens'
import { getDoctorWorklist } from '@/lib/actions/worklist'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.resetAllMocks())

const visit = (visitPaidTotal: number | null) => ({
  appointmentId: 'a-1',
  patientId: 'p-1',
  patientName: 'Ama Mensah',
  patientPhone: null,
  doctorId: 'd-1',
  doctorName: 'Dr Mensah',
  date: '2026-11-11T09:00:00.000Z',
  status: 'checked_in',
  type: 'consultation',
  requiresEstimate: false,
  estimateStatus: null,
  checkedInAt: null,
  hasPendingNote: false,
  estimateInvoiceId: null,
  estimateTotal: null,
  estimateInvoiceStatus: null,
  treatmentPlanId: null,
  visitPaidTotal,
})

async function openCancel(visitPaidTotal: number | null) {
  vi.mocked(getDoctorWorklist).mockResolvedValue({
    success: true,
    data: { date: '2026-11-11', visits: [visit(visitPaidTotal)], unlinked: false },
  } as never)
  renderWithRouter(<DoctorLens date="2026-11-11" />)
  await screen.findByText('Ama Mensah')
  await userEvent.click(screen.getByRole('button', { name: /^cancel$/i }))
  return screen.findByTestId('cancel-probe')
}

describe('Doctor day-sheet → Cancel', () => {
  it('does not ask the dialog to read what was paid when the doctor may not read payments (null)', async () => {
    expect(await openCancel(null)).toHaveTextContent('cancel:undefined')
  })

  it('asks it to, for someone who can read payments', async () => {
    expect(await openCancel(10000)).toHaveTextContent('cancel:a-1')
  })

  it('asks it to even when nothing was paid (0): the dialog says nothing for nothing', async () => {
    expect(await openCancel(0)).toHaveTextContent('cancel:a-1')
  })
})
