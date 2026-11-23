/**
 * Task 8.15 (P2-17) — one visit, one case, as the two Cases tabs show it.
 *
 *  - The patient page's Cases tab always said "Linked Plan: None": the list the server sent had no
 *    `planId`. It carries the plan's title now, and the title opens the plan in place, as the clinic-wide
 *    Cases tab does (it used to say "Plan Linked" and toast the first characters of an id).
 *  - "New case" hands back the patient's empty case of today instead of opening a second one
 *    (`reused: true`). Both tabs say which happened: "Opened today's case CASE-…" or "Case created".
 *
 * The tabs are real; the network, the toasts and the neighbouring sheets are stubbed.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
// The plan sheet is a probe that records what the tab hands it.
vi.mock('@/features/clinical/components/clinical-treatment-plan-sheet', () => ({
  ClinicalTreatmentPlanSheet: (props: {
    planId: string
    patient: { id: string; name: string }
    open: boolean
  }) =>
    props.open ? (
      <div data-testid="plan-sheet">
        <span>plan:{props.planId}</span>
        <span>patient:{props.patient.id}</span>
        <span>name:{props.patient.name}</span>
      </div>
    ) : null,
}))
// The clinic-wide tab picks the patient in a dialog; here a button picks one.
vi.mock('@/features/clinical/components/patient-picker-dialog', () => ({
  PatientPickerDialog: ({
    open,
    onSelect,
  }: {
    open: boolean
    onSelect: (p: { id: string; name: string; patientId: string | null }) => void
  }) =>
    open ? (
      <button
        type="button"
        onClick={() => onSelect({ id: 'pat-1', name: 'Ama Mensah', patientId: 'DD-0001' })}
      >
        pick-patient
      </button>
    ) : null,
}))

import { ClinicalCasesTab } from '@/features/clinical/components/clinical-cases-tab'
import { PatientCasesTab } from '@/features/patient-cases/components/patient-cases-tab'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')

function Where() {
  const { pathname } = useLocation()
  return <output data-testid="where">{pathname}</output>
}

const CASE_WITH_PLAN = {
  id: 'case-1',
  caseNumber: 'CASE-00007',
  status: 'open',
  planId: 'plan-1',
  plan: { id: 'plan-1', title: 'Plan from Estimate INV-0001' },
  chiefComplaint: null,
  createdAt: '2026-11-13T09:00:00.000Z',
  createdBy: { id: 'u-1', name: 'Dr Mensah' },
  closedAt: null,
}
const CASE_WITHOUT_PLAN = {
  ...CASE_WITH_PLAN,
  id: 'case-2',
  caseNumber: 'CASE-00006',
  planId: null,
  plan: null,
}

beforeEach(() => {
  vi.mocked(api.get).mockResolvedValue({ success: true, data: [] })
})
afterEach(() => vi.resetAllMocks())

describe('the patient page’s Cases tab: the linked plan', () => {
  it("shows the plan's title and opens it", async () => {
    vi.mocked(api.get).mockResolvedValue({
      success: true,
      data: [CASE_WITH_PLAN, CASE_WITHOUT_PLAN],
    })
    const user = userEvent.setup()
    renderWithRouter(
      <>
        <PatientCasesTab patientId="pat-1" patientName="Ama Mensah" />
        <Where />
      </>,
      { initialRoute: '/patients/pat-1' }
    )

    const title = await screen.findByRole('button', { name: 'Plan from Estimate INV-0001' })
    await user.click(title)

    const sheet = await screen.findByTestId('plan-sheet')
    expect(within(sheet).getByText('plan:plan-1')).toBeInTheDocument()
    expect(within(sheet).getByText('patient:pat-1')).toBeInTheDocument()
    expect(within(sheet).getByText('name:Ama Mensah')).toBeInTheDocument()
    // The click opened the plan, not the case behind the row, and it toasted no id.
    expect(screen.getByTestId('where')).toHaveTextContent('/patients/pat-1')
    expect(toast.info).not.toHaveBeenCalled()
    // The case with no plan still says so, and the old badge is gone.
    expect(screen.getByText('None')).toBeInTheDocument()
    expect(screen.queryByText('Plan Linked')).not.toBeInTheDocument()
  })
})

describe('New case on the patient page', () => {
  it("New case toasts 'Opened today's case' when the case was reused", async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: true,
      data: { id: 'case-9', caseNumber: 'CASE-00009' },
      reused: true,
    } as never)
    const user = userEvent.setup()
    renderWithRouter(
      <>
        <PatientCasesTab patientId="pat-1" />
        <Where />
      </>,
      { initialRoute: '/patients/pat-1' }
    )

    await user.click(await screen.findByRole('button', { name: /new case/i }))

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Opened today's case CASE-00009")
    )
    expect(toast.success).not.toHaveBeenCalledWith('Case created')
    expect(api.post).toHaveBeenCalledWith('/api/patient-cases', { patientId: 'pat-1' })
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent('/patients/pat-1/cases/case-9')
    )
  })

  it('says “Case created” when a new case was opened', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: true,
      data: { id: 'case-10', caseNumber: 'CASE-00010' },
    } as never)
    const user = userEvent.setup()
    renderWithRouter(
      <>
        <PatientCasesTab patientId="pat-1" />
        <Where />
      </>,
      { initialRoute: '/patients/pat-1' }
    )

    await user.click(await screen.findByRole('button', { name: /new case/i }))

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Case created'))
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent('/patients/pat-1/cases/case-10')
    )
  })
})

describe('New case on the Clinical page', () => {
  it("New case toasts 'Opened today's case' when the case was reused", async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: true,
      data: { id: 'case-9', caseNumber: 'CASE-00009' },
      reused: true,
    } as never)
    const user = userEvent.setup()
    renderWithRouter(
      <>
        <ClinicalCasesTab canEdit />
        <Where />
      </>,
      { initialRoute: '/clinical/cases' }
    )

    await user.click(await screen.findByRole('button', { name: /new case/i }))
    await user.click(await screen.findByRole('button', { name: 'pick-patient' }))

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Opened today's case CASE-00009")
    )
    expect(toast.success).not.toHaveBeenCalledWith('Case created')
    expect(api.post).toHaveBeenCalledWith('/api/patient-cases', { patientId: 'pat-1' })
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent('/patients/pat-1/cases/case-9')
    )
  })

  it('says “Case created” when a new case was opened', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: true,
      data: { id: 'case-10', caseNumber: 'CASE-00010' },
    } as never)
    const user = userEvent.setup()
    renderWithRouter(<ClinicalCasesTab canEdit />, { initialRoute: '/clinical/cases' })

    await user.click(await screen.findByRole('button', { name: /new case/i }))
    await user.click(await screen.findByRole('button', { name: 'pick-patient' }))

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Case created'))
  })
})

// A list that could not be read is not an empty list (fix round 2, R5 finding 9). Both tabs kept `cases = []`
// when the read failed and drew "No cases yet — Create a case to start recording medical history" for a
// patient who has three. Now they say so, as the Patients page does ("Could not load patients. Try again."):
// an alert with a Retry that reads again. A read that succeeds with nothing still says there are no cases.
describe('a list of cases that could not be read', () => {
  const FAILED = { success: false, error: 'Request failed (500)' } as never

  it('the patient page says so, offers Retry, and never says "No cases yet"', async () => {
    vi.mocked(api.get).mockResolvedValue(FAILED)
    const user = userEvent.setup()
    renderWithRouter(<PatientCasesTab patientId="pat-1" />, { initialRoute: '/patients/pat-1' })

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Could not load cases. Try again.')
    expect(screen.queryByText(/no cases yet/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/create a case to start/i)).not.toBeInTheDocument()

    // Retry reads again, and the cases are there.
    vi.mocked(api.get).mockResolvedValue({ success: true, data: [CASE_WITHOUT_PLAN] } as never)
    await user.click(within(alert).getByRole('button', { name: 'Retry' }))

    expect(await screen.findByText('CASE-00006')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('the patient page says so when the read throws', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('network down'))
    renderWithRouter(<PatientCasesTab patientId="pat-1" />, { initialRoute: '/patients/pat-1' })

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load cases. Try again.')
    expect(screen.queryByText(/no cases yet/i)).not.toBeInTheDocument()
  })

  it('the patient page still says "No cases yet" for a read that succeeded with none', async () => {
    vi.mocked(api.get).mockResolvedValue({ success: true, data: [] } as never)
    renderWithRouter(<PatientCasesTab patientId="pat-1" />, { initialRoute: '/patients/pat-1' })

    expect(await screen.findByText('No cases yet')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('the Clinical page says so, offers Retry, and never says "No cases found"', async () => {
    vi.mocked(api.get).mockResolvedValue(FAILED)
    const user = userEvent.setup()
    renderWithRouter(<ClinicalCasesTab canEdit />, { initialRoute: '/clinical/cases' })

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Could not load cases. Try again.')
    expect(screen.queryByText(/no cases found/i)).not.toBeInTheDocument()

    vi.mocked(api.get).mockResolvedValue({
      success: true,
      data: [
        {
          id: 'case-1',
          caseNumber: 'CASE-00007',
          status: 'open',
          chiefComplaint: null,
          createdAt: '2026-11-13T09:00:00.000Z',
          closedAt: null,
          patient: { id: 'pat-1', name: 'Ama Mensah', patientId: 'DD-0001' },
          createdBy: null,
          plan: null,
        },
      ],
    } as never)
    await user.click(within(alert).getByRole('button', { name: 'Retry' }))

    expect(await screen.findByText('CASE-00007')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('the Clinical page says so when the read throws', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('network down'))
    renderWithRouter(<ClinicalCasesTab canEdit />, { initialRoute: '/clinical/cases' })

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load cases. Try again.')
    expect(screen.queryByText(/no cases found/i)).not.toBeInTheDocument()
  })

  it('the Clinical page still says "No cases found" for a read that succeeded with none', async () => {
    vi.mocked(api.get).mockResolvedValue({ success: true, data: [] } as never)
    renderWithRouter(<ClinicalCasesTab canEdit />, { initialRoute: '/clinical/cases' })

    expect(await screen.findByText('No cases found')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
