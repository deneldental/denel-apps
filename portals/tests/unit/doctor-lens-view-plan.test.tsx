/**
 * F03 — "View Treatment Plan" on the doctor's day-sheet. See
 * project-docs/DENEL_FRAMADA_AUDIT_2026-10-25.md (Step 5), decision D4.
 *
 * The button linked to `/clinical/treatment-plans/:id`, a route nothing registers.
 * The catch-all renders outside the app shell, so the doctor landed on a bare
 * "404 — Page Not Found" with no sidebar and no way back. Decision D4: open the
 * existing plan sheet in place, so the day-sheet stays where it is.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/worklist', () => ({
  getDoctorWorklist: vi.fn(),
  routeVisit: vi.fn(),
}))
vi.mock('@/lib/actions/appointments', () => ({ updateAppointment: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
// The appointment types the clinic has set up (the lens writes a visit's type as the clinic did).
const lookup = vi.hoisted(() => ({
  rows: [] as Array<{ name: string; displayName: string | null }>,
}))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: lookup.rows, isLoading: false, error: null }),
}))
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
vi.mock('@/features/activity/components/cancel-visit-dialog', () => ({
  CancelVisitDialog: () => null,
}))
// The plan sheet is the real, existing component in production; here a probe that
// records what the day-sheet hands it and lets a test close it or report an update.
vi.mock('@/features/clinical/components/clinical-treatment-plan-sheet', () => ({
  ClinicalTreatmentPlanSheet: (props: {
    planId: string
    patient: { id: string; name: string; patientId: string | null }
    open: boolean
    onOpenChange: (open: boolean) => void
    onPlanUpdated?: (planId: string, status: string) => void
  }) =>
    props.open ? (
      <div data-testid="plan-sheet">
        <span>plan:{props.planId}</span>
        <span>patient:{props.patient.id}</span>
        <span>name:{props.patient.name}</span>
        <button type="button" onClick={() => props.onOpenChange(false)}>
          close-sheet
        </button>
        <button type="button" onClick={() => props.onPlanUpdated?.(props.planId, 'accepted')}>
          update-plan
        </button>
      </div>
    ) : null,
}))

import { DoctorLens } from '@/features/activity/components/doctor-lens'
import { getDoctorWorklist } from '@/lib/actions/worklist'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.resetAllMocks())

function Where() {
  const { pathname } = useLocation()
  return <output data-testid="where">{pathname}</output>
}

const visit = {
  appointmentId: 'a-1',
  patientId: 'p-1',
  patientName: 'Ama Mensah',
  patientPhone: null,
  doctorId: 'd-1',
  doctorName: 'Dr Mensah',
  date: '2026-10-26T09:00:00.000Z',
  status: 'checked_in',
  type: 'consultation',
  requiresEstimate: true,
  estimateStatus: 'invoiced',
  checkedInAt: null,
  hasPendingNote: false,
  estimateInvoiceId: 'inv-1',
  estimateTotal: 40000,
  estimateInvoiceStatus: 'issued',
  treatmentPlanId: 'plan-9',
}

async function renderLens() {
  vi.mocked(getDoctorWorklist).mockResolvedValue({
    success: true,
    data: { date: '2026-10-26', visits: [visit], unlinked: false },
  } as never)
  renderWithRouter(
    <>
      <DoctorLens date="2026-10-26" />
      <Where />
    </>,
    { initialRoute: '/activity' }
  )
  await screen.findByText('Ama Mensah')
}

describe('Doctor day-sheet → View Treatment Plan (D4)', () => {
  it('is a button that opens the plan in place, not a link to a page that does not exist', async () => {
    await renderLens()
    expect(screen.getByRole('button', { name: /view treatment plan/i })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /view treatment plan/i })).not.toBeInTheDocument()
    for (const a of document.querySelectorAll('a')) {
      expect(a.getAttribute('href') ?? '').not.toContain('/clinical/treatment-plans')
    }
  })

  it('opens the existing plan sheet for that plan and patient, and leaves the day-sheet where it is', async () => {
    const user = userEvent.setup()
    await renderLens()

    await user.click(screen.getByRole('button', { name: /view treatment plan/i }))

    const sheet = await screen.findByTestId('plan-sheet')
    expect(within(sheet).getByText('plan:plan-9')).toBeInTheDocument()
    expect(within(sheet).getByText('patient:p-1')).toBeInTheDocument()
    expect(within(sheet).getByText('name:Ama Mensah')).toBeInTheDocument()
    // Still on the day-sheet, and it is still rendered behind the sheet.
    expect(screen.getByTestId('where')).toHaveTextContent('/activity')
    expect(screen.getByText('Ama Mensah')).toBeInTheDocument()
  })

  it('closing the sheet returns to the day-sheet', async () => {
    const user = userEvent.setup()
    await renderLens()
    await user.click(screen.getByRole('button', { name: /view treatment plan/i }))
    await user.click(await screen.findByRole('button', { name: 'close-sheet' }))

    await waitFor(() => expect(screen.queryByTestId('plan-sheet')).not.toBeInTheDocument())
    expect(screen.getByTestId('where')).toHaveTextContent('/activity')
    expect(screen.getByRole('button', { name: /view treatment plan/i })).toBeInTheDocument()
  })

  it('refreshes the day-sheet when the plan is changed from the sheet', async () => {
    const user = userEvent.setup()
    await renderLens()
    const before = vi.mocked(getDoctorWorklist).mock.calls.length
    await user.click(screen.getByRole('button', { name: /view treatment plan/i }))
    await user.click(await screen.findByRole('button', { name: 'update-plan' }))

    await waitFor(() =>
      expect(vi.mocked(getDoctorWorklist).mock.calls.length).toBeGreaterThan(before)
    )
  })
})

// Task 8.8 (P2-24): a completed visit stays on the doctor's day-sheet, in a read-only Done section after
// the visits still to do. Done rows can be looked at (the estimate, the plan) but nothing on them changes
// the visit: no Cancel, no Create estimate, no Skip, no "Note pending" (that badge never clears for a
// finished visit until P2-28 is fixed).
describe('Doctor day-sheet → the Done section (P2-24)', () => {
  afterEach(() => {
    lookup.rows = []
  })

  const todo = {
    ...visit,
    appointmentId: 'a-todo',
    patientId: 'p-todo',
    patientName: 'Kofi Todo',
    status: 'checked_in',
    estimateStatus: 'awaiting_estimate',
    estimateInvoiceId: null,
    estimateTotal: null,
    estimateInvoiceStatus: null,
    treatmentPlanId: null,
    hasPendingNote: true,
  }
  const done = {
    ...todo,
    appointmentId: 'a-done',
    patientId: 'p-done',
    patientName: 'Ama Done',
    status: 'completed',
  }
  /** A finished visit that was estimated and has a plan: the two read-only views stay. */
  const doneWithPlan = {
    ...visit,
    appointmentId: 'a-plan',
    patientId: 'p-plan',
    patientName: 'Esi Planned',
    status: 'completed',
    hasPendingNote: true,
  }

  async function renderVisits(visits: Array<Record<string, unknown>>) {
    vi.mocked(getDoctorWorklist).mockResolvedValue({
      success: true,
      data: { date: '2026-10-26', visits, unlinked: false },
    } as never)
    renderWithRouter(<DoctorLens date="2026-10-26" />)
    await screen.findByText(visits[0].patientName as string)
  }
  const rowOf = (name: string) =>
    screen.getByRole('link', { name }).closest('.shadow-sm') as HTMLElement

  it('a completed visit is under Done with no Cancel or Create estimate', async () => {
    await renderVisits([done, todo])

    expect(screen.getByText('Done (1)')).toBeInTheDocument()
    const doneRow = rowOf('Ama Done')
    for (const name of [/^cancel$/i, /create estimate/i, /^skip$/i, /create treatment plan/i]) {
      expect(within(doneRow).queryByRole('button', { name }), String(name)).not.toBeInTheDocument()
    }
    expect(within(doneRow).queryByText('Note pending')).not.toBeInTheDocument()
    expect(within(doneRow).getByText('Completed')).toBeInTheDocument()
    // The visit still to do keeps all of them.
    const todoRow = rowOf('Kofi Todo')
    expect(within(todoRow).getByRole('button', { name: /^cancel$/i })).toBeInTheDocument()
    expect(within(todoRow).getByRole('button', { name: /create estimate/i })).toBeInTheDocument()
    expect(within(todoRow).getByRole('button', { name: /^skip$/i })).toBeInTheDocument()
    expect(within(todoRow).getByText('Note pending')).toBeInTheDocument()
  })

  it('lists the visits to do first and Done after them, and the header counts them apart', async () => {
    await renderVisits([done, todo])

    expect(screen.getByText(/1 visit · 1 done/)).toBeInTheDocument()
    // Only the visit still to do is "awaiting an estimate".
    expect(screen.getByText('1 awaiting estimate')).toBeInTheDocument()
    const heading = screen.getByText('Done (1)')
    expect(
      screen.getByText('Kofi Todo').compareDocumentPosition(heading) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      heading.compareDocumentPosition(screen.getByText('Ama Done')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it('a Done visit never counts as awaiting an estimate, even if it was never made', async () => {
    await renderVisits([done])

    expect(screen.getByText(/0 visits · 1 done/)).toBeInTheDocument()
    expect(screen.queryByText(/awaiting estimate/)).not.toBeInTheDocument()
  })

  it('a Done row keeps the read-only views of its estimate and its plan', async () => {
    await renderVisits([doneWithPlan])

    const row = rowOf('Esi Planned')
    expect(within(row).getByRole('button', { name: /view estimate/i })).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: /view treatment plan/i })).toBeInTheDocument()
    expect(within(row).queryByRole('button', { name: /^cancel$/i })).not.toBeInTheDocument()
  })

  it('a Done row with an issued estimate and no plan yet offers no Create treatment plan', async () => {
    // The same estimate on a visit still to do offers it; on a finished visit nothing changes the visit.
    const noPlan = { ...visit, treatmentPlanId: null, hasPendingNote: false }
    await renderVisits([
      { ...noPlan, appointmentId: 'a-active', patientId: 'p-active', patientName: 'Kojo Active' },
      {
        ...noPlan,
        appointmentId: 'a-unplanned',
        patientId: 'p-unplanned',
        patientName: 'Yaw Unplanned',
        status: 'completed',
      },
    ])

    expect(
      within(rowOf('Kojo Active')).getByRole('button', { name: /create treatment plan/i })
    ).toBeInTheDocument()
    const doneRow = rowOf('Yaw Unplanned')
    expect(
      within(doneRow).queryByRole('button', { name: /create treatment plan/i })
    ).not.toBeInTheDocument()
    expect(within(doneRow).getByRole('button', { name: /view estimate/i })).toBeInTheDocument()
  })

  it('says only the count when nothing is done', async () => {
    await renderVisits([todo])

    expect(screen.getByText(/1 visit\b/)).toBeInTheDocument()
    expect(screen.queryByText(/done/i)).not.toBeInTheDocument()
  })

  it("shows a visit's type as the clinic wrote it, not the stored name", async () => {
    lookup.rows = [{ name: 'check_up', displayName: 'Check-up' }]
    await renderVisits([{ ...todo, type: 'check_up' }])

    expect(rowOf('Kofi Todo')).toHaveTextContent('Check-up')
    expect(rowOf('Kofi Todo')).not.toHaveTextContent('check_up')
  })

  it('a type the clinic has no row for is still made readable', async () => {
    await renderVisits([{ ...todo, type: 'teeth_whitening' }])

    expect(rowOf('Kofi Todo')).toHaveTextContent('Teeth whitening')
    expect(rowOf('Kofi Todo')).not.toHaveTextContent('teeth_whitening')
  })
})
