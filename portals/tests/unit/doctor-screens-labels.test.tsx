/**
 * Task 8.22-F-8 (P2-234) — two labels on the doctor's screens that said more than they knew.
 *
 *  (a) The Cases lists' "Doctor" column shows who CREATED the case (`createdBy`). A case reception's confirm opened
 *      lists the receptionist under "Doctor". Both lists (the patient's Cases tab and the clinic-wide Cases tab)
 *      draw the same column, so both now say "Created by".
 *  (b) The Overview card "New patients/day" counts everyone registered at the clinic today, while the other
 *      three cards are the doctor's own: its sub-label says so ("Registered at the clinic today").
 *
 * (The Recent Medical Records summary of an Examination stage is the server's: backend/tests/unit/stage-summary.test.ts.)
 */
import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('@/features/clinical/components/clinical-treatment-plan-sheet', () => ({
  ClinicalTreatmentPlanSheet: () => null,
}))
vi.mock('@/features/clinical/components/patient-picker-dialog', () => ({
  PatientPickerDialog: () => null,
}))
vi.mock('@/lib/auth-client', () => ({
  authClient: { getSession: () => Promise.resolve({ data: { user: { name: 'Ama Test' } } }) },
}))

import { ClinicalCasesTab } from '@/features/clinical/components/clinical-cases-tab'
import { DoctorDashboardContent } from '@/features/dashboard/components/doctor-dashboard-content'
import { PatientCasesTab } from '@/features/patient-cases/components/patient-cases-tab'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.resetAllMocks())

// A case reception's confirm opened: the person who created it is the receptionist.
const CASE = {
  id: 'case-11',
  caseNumber: 'CASE-00011',
  status: 'open',
  planId: null,
  plan: null,
  chiefComplaint: null,
  createdAt: '2026-11-25T11:44:00.000Z',
  closedAt: null,
  createdBy: { id: 'u-2', name: 'Sarah Sackuah' },
  patient: { id: 'pat-1', name: 'Akosua Boateng', patientId: 'DD-0003' },
}

const headers = () => screen.getAllByRole('columnheader').map((h) => h.textContent?.trim())

describe('the Cases lists: who created the case', () => {
  it('the patient page’s Cases tab says "Created by", not "Doctor", over the name of the creator', async () => {
    vi.mocked(api.get).mockResolvedValue({ success: true, data: [CASE] })
    renderWithRouter(<PatientCasesTab patientId="pat-1" patientName="Akosua Boateng" />, {
      initialRoute: '/patients/pat-1',
    })

    await screen.findByText('CASE-00011')

    expect(headers()).toContain('Created by')
    expect(headers()).not.toContain('Doctor')
    // Beside the date column of its own: "Created" is when, "Created by" is who.
    expect(headers()).toContain('Created')
    const row = screen.getByText('CASE-00011').closest('tr') as HTMLElement
    expect(within(row).getByText('Sarah Sackuah')).toBeInTheDocument()
  })

  it('the clinic-wide Cases tab says it too', async () => {
    vi.mocked(api.get).mockResolvedValue({ success: true, data: [CASE] })
    renderWithRouter(<ClinicalCasesTab canEdit />, { initialRoute: '/clinical/cases' })

    await screen.findByText('CASE-00011')

    expect(headers()).toContain('Created by')
    expect(headers()).not.toContain('Doctor')
    const row = screen.getByText('CASE-00011').closest('tr') as HTMLElement
    expect(within(row).getByText('Sarah Sackuah')).toBeInTheDocument()
  })

  it('a case with no creator on file still shows a dash under the column', async () => {
    vi.mocked(api.get).mockResolvedValue({ success: true, data: [{ ...CASE, createdBy: null }] })
    renderWithRouter(<PatientCasesTab patientId="pat-1" patientName="Akosua Boateng" />, {
      initialRoute: '/patients/pat-1',
    })

    const row = (await screen.findByText('CASE-00011')).closest('tr') as HTMLElement
    expect(within(row).getByText('—')).toBeInTheDocument()
  })
})

describe('the doctor’s Overview: the New patients card', () => {
  const STATS = {
    newPatients: 3,
    signedConsentForms: 2,
    pendingMedicalRecords: 4,
    todayCheckedIn: 2,
    todayBooked: 5,
  }
  const mount = () =>
    renderWithRouter(
      <DoctorDashboardContent stats={STATS} upcomingAppointments={[]} recentMedicalRecords={[]} />
    )
  const cardOf = (title: string) => screen.getByText(title).closest('div.rounded-xl') as HTMLElement

  it('says the figure is the clinic’s, since the cards beside it are the doctor’s own', async () => {
    mount()

    const card = cardOf('New patients/day')
    expect(within(card).getByText('Registered at the clinic today')).toBeInTheDocument()
    expect(within(card).getByText('3')).toBeInTheDocument()
    expect(within(card).queryByText('Registered today')).not.toBeInTheDocument()
  })

  it('the other cards keep their words', async () => {
    mount()

    expect(within(cardOf('Notes to write')).getByText('Waiting for a note')).toBeInTheDocument()
    expect(
      within(cardOf('Booked Appointments')).getByText('Total booked today')
    ).toBeInTheDocument()
    expect(within(cardOf('Checked in')).getByText('Checked-in today')).toBeInTheDocument()
  })
})
