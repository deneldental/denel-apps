/**
 * Task 8.21-C (P2-166) — the row of a standalone estimate on the Activity lists.
 *
 * A standalone estimate (a draft one-time invoice with no visit) is listed by the server as a synthetic
 * row: `type: 'estimate'`, `status: 'none'`. Both lenses drew the visit-status badge for it, which read the
 * raw word "none" ("Melarc none Estimate ready Unpaid estimate"). A standalone estimate is not a visit and
 * has no visit status: the badge is left out (the estimate badge beside it already says "Estimate ready"),
 * and an ordinary visit keeps its status badge.
 *
 * The lenses are real; the sheets and dialogs they open are stubbed out.
 */
import { screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/worklist', () => ({
  getReceptionWorklist: vi.fn(),
  getDoctorWorklist: vi.fn(),
  cancelEstimate: vi.fn(),
  routeVisit: vi.fn(),
}))
vi.mock('@/lib/actions/appointments', () => ({ updateAppointment: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: [], isLoading: false, error: null }),
}))
vi.mock('@/features/payment-plans/components/payment-plan-sheet', () => ({
  PaymentPlanSheet: () => null,
}))
vi.mock('@/features/payments/components/invoice-view-sheet', () => ({
  InvoiceViewSheet: () => null,
}))
vi.mock('@/features/payments/components/one-time-payment-sheet', () => ({
  OneTimePaymentSheet: () => null,
}))
vi.mock('@/features/payments/components/receive-payment-dialog', () => ({
  ReceivePaymentDialog: () => null,
}))
vi.mock('@/features/activity/components/confirm-estimate-sheet', () => ({
  ConfirmEstimateSheet: () => null,
}))
vi.mock('@/features/activity/components/cancel-visit-dialog', () => ({
  CancelVisitDialog: () => null,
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
vi.mock('@/features/clinical/components/clinical-treatment-plan-sheet', () => ({
  ClinicalTreatmentPlanSheet: () => null,
}))

import { DoctorLens } from '@/features/activity/components/doctor-lens'
import { ReceptionLens } from '@/features/activity/components/reception-lens'
import { getDoctorWorklist, getReceptionWorklist, type WorklistVisit } from '@/lib/actions/worklist'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.resetAllMocks())

/** An ordinary visit, as the server lists it. */
function visit(name: string, over: Partial<WorklistVisit> = {}): WorklistVisit {
  return {
    appointmentId: `appt-${name}`,
    patientId: `pat-${name}`,
    patientName: name,
    patientPhone: null,
    doctorId: 'doc-1',
    doctorName: 'Mensah',
    date: '2026-11-11T09:00:00.000Z',
    status: 'checked_in',
    type: 'consultation',
    requiresEstimate: false,
    estimateStatus: null,
    checkedInAt: null,
    hasPendingNote: false,
    treatmentBlocked: false,
    treatmentBlockedReason: null,
    estimateInvoiceId: null,
    estimateTotal: null,
    estimateInvoiceStatus: null,
    treatmentPlanId: null,
    visitPaidTotal: 0,
    ...over,
  }
}

/** A standalone estimate as `routes/worklist.ts` makes it: no visit, status `none`, type `estimate`. */
const standalone = (name: string) =>
  visit(name, {
    // The server sends no doctor for it; the client's `WorklistVisit` still types `doctorId` as a string.
    doctorId: null as unknown as string,
    doctorName: null,
    status: 'none',
    type: 'estimate',
    requiresEstimate: true,
    estimateStatus: 'estimate_ready',
    estimateInvoiceId: `inv-${name}`,
    estimateTotal: 10000,
    estimateInvoiceStatus: 'draft',
  })

/** The card of one row, found through its patient's name. */
const rowOf = (name: string) =>
  screen.getByRole('link', { name }).closest('.shadow-sm') as HTMLElement

async function renderReception(visits: WorklistVisit[]) {
  vi.mocked(getReceptionWorklist).mockResolvedValue({
    success: true,
    data: { date: '2026-11-11', visits },
  } as never)
  renderWithRouter(<ReceptionLens date="2026-11-11" />)
  await screen.findByText(visits[0].patientName)
}

async function renderDoctor(visits: WorklistVisit[]) {
  vi.mocked(getDoctorWorklist).mockResolvedValue({
    success: true,
    data: { date: '2026-11-11', visits, unlinked: false },
  } as never)
  renderWithRouter(<DoctorLens date="2026-11-11" />)
  await screen.findByText(visits[0].patientName)
}

describe.each([
  ['reception', renderReception],
  ['doctor', renderDoctor],
])('the %s lens: a standalone estimate has no visit status', (_lens, render) => {
  it('draws no status badge for a standalone estimate, and still says "Estimate ready"', async () => {
    await render([standalone('Melarc'), visit('Arrived Ama')])

    const row = rowOf('Melarc')
    expect(row.textContent).not.toMatch(/none/i)
    expect(row.textContent).toContain('Estimate ready')
    // The type line beside it is unchanged.
    expect(row.textContent).toContain('Estimate')
  })

  it('keeps the status badge of an ordinary visit', async () => {
    await render([standalone('Melarc'), visit('Arrived Ama')])

    expect(rowOf('Arrived Ama').textContent).toContain('Checked in')
  })
})
