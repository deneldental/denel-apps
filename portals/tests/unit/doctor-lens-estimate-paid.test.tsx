/**
 * Task 8.22-F-2(b) (P2-228) — the doctor's day list says WHICH invoice is paid.
 *
 * The badge read "Paid" on a completed visit while a separate X-ray invoice (GH₵40.00) was still unpaid: it covers
 * the one invoice the visit shows (the doctor's estimate), and the row carries no word about the others, so on the
 * doctor's list it now says "Estimate paid". A visit that never had an estimate (billed directly) says "Invoice
 * paid", which is what its badge covers. Reception's list keeps its own wording, "Paid".
 */
import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/worklist', () => ({
  getDoctorWorklist: vi.fn(),
  routeVisit: vi.fn(),
}))
vi.mock('@/lib/actions/appointments', () => ({ updateAppointment: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: [], isLoading: false, error: null }),
}))
vi.mock('@/features/activity/components/create-estimate-sheet', () => ({
  CreateEstimateSheet: () => null,
}))
vi.mock('@/features/activity/components/create-treatment-plan-sheet', () => ({
  CreateTreatmentPlanSheet: () => null,
}))
vi.mock('@/features/activity/components/view-estimate-sheet', () => ({
  ViewEstimateSheet: () => null,
}))
vi.mock('@/features/activity/components/cancel-visit-dialog', () => ({
  CancelVisitDialog: () => null,
}))
vi.mock('@/features/clinical/components/clinical-treatment-plan-sheet', () => ({
  ClinicalTreatmentPlanSheet: () => null,
}))

import { DoctorLens } from '@/features/activity/components/doctor-lens'
import { EstimateBadge } from '@/features/activity/components/shared'
import { getDoctorWorklist, type WorklistVisit } from '@/lib/actions/worklist'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.resetAllMocks())

function visit(name: string, over: Partial<WorklistVisit> = {}): WorklistVisit {
  return {
    appointmentId: `appt-${name}`,
    patientId: `pat-${name}`,
    patientName: name,
    patientPhone: null,
    doctorId: 'doc-1',
    doctorName: 'Dr. Mensah',
    date: '2026-12-03T09:00:00.000Z',
    status: 'completed',
    type: 'consultation',
    requiresEstimate: true,
    estimateStatus: 'invoiced',
    checkedInAt: null,
    hasPendingNote: false,
    treatmentBlocked: false,
    treatmentBlockedReason: null,
    estimateInvoiceId: `inv-${name}`,
    estimateTotal: 52500,
    estimateInvoiceStatus: 'paid',
    treatmentPlanId: 'plan-1',
    visitPaidTotal: null,
    ...over,
  }
}

async function renderLens(visits: WorklistVisit[]) {
  vi.mocked(getDoctorWorklist).mockResolvedValue({
    success: true,
    data: { date: '2026-12-03', visits, unlinked: false },
  } as never)
  renderWithRouter(<DoctorLens date="2026-12-03" />)
  await screen.findByText(visits[0].patientName)
}

const rowOf = (name: string) =>
  screen.getByRole('link', { name }).closest('.shadow-sm') as HTMLElement

describe('the doctor’s day list: what "paid" covers', () => {
  it('a paid estimate reads "Estimate paid", not "Paid"', async () => {
    await renderLens([visit('Esi')])

    const row = rowOf('Esi')
    expect(within(row).getByText('Estimate paid')).toBeInTheDocument()
    expect(within(row).queryByText('Paid')).not.toBeInTheDocument()
  })

  it('a visit that was billed directly (no estimate) reads "Invoice paid"', async () => {
    await renderLens([
      visit('Yaw', { requiresEstimate: false, estimateStatus: null, treatmentPlanId: null }),
    ])

    const row = rowOf('Yaw')
    expect(within(row).getByText('Invoice paid')).toBeInTheDocument()
    expect(within(row).queryByText('Estimate paid')).not.toBeInTheDocument()
  })

  it('every other badge reads as it did: Partially paid, Estimate ready, Needs estimate, Invoiced', async () => {
    await renderLens([
      visit('Part', { estimateInvoiceStatus: 'partially_paid', status: 'checked_in' }),
      visit('Ready', {
        estimateInvoiceStatus: 'draft',
        estimateStatus: 'estimate_ready',
        treatmentPlanId: null,
        status: 'checked_in',
      }),
      visit('Needs', {
        estimateInvoiceId: null,
        estimateInvoiceStatus: null,
        estimateStatus: 'awaiting_estimate',
        treatmentPlanId: null,
        status: 'checked_in',
      }),
      visit('Billed', { estimateInvoiceStatus: 'issued', status: 'checked_in' }),
    ])

    // The same words every other screen uses for a part-paid invoice (`invoiceStatusLabel`), not Title Case.
    expect(within(rowOf('Part')).getByText('Partially paid')).toBeInTheDocument()
    expect(within(rowOf('Ready')).getByText('Estimate ready')).toBeInTheDocument()
    expect(within(rowOf('Needs')).getByText('Needs estimate')).toBeInTheDocument()
    expect(within(rowOf('Billed')).getByText('Invoiced')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('Estimate paid')
  })
})

describe('the badge on reception’s list keeps its own wording', () => {
  it('without the doctor’s view it reads "Paid", whatever the visit', () => {
    const { container } = renderWithRouter(<EstimateBadge visit={visit('Esi')} />)
    expect(container).toHaveTextContent('Paid')
    expect(container).not.toHaveTextContent('Estimate paid')
    expect(container).not.toHaveTextContent('Invoice paid')
  })

  it('the doctor’s view is the only thing that changes the word', () => {
    const doctor = renderWithRouter(<EstimateBadge visit={visit('Esi')} doctorView />)
    expect(doctor.container).toHaveTextContent('Estimate paid')
    doctor.unmount()

    const direct = renderWithRouter(
      <EstimateBadge visit={visit('Yaw', { requiresEstimate: false })} doctorView />
    )
    expect(direct.container).toHaveTextContent('Invoice paid')
  })
})
