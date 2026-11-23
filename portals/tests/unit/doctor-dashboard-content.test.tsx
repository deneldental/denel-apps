/**
 * Task 8.15 (P2-28, X1) — the doctor's Overview.
 *
 *  - "Pending Medical Records" said "Pending today" about a count that was every doctor's notes of every
 *    day, and named a record nobody writes any more. The card now says what the figure is for THIS doctor:
 *    the notes he still has to write ("Notes to write", "Waiting for a note"). "Checkedin Appointments" is
 *    "Checked in".
 *  - "Recent Medical Records" listed rows of the old `medical_records` table and linked to a page for them.
 *    It lists the doctor's latest case stages instead and each one opens its case.
 *
 * The card is real; the figures and the rows are handed to it as the server answers them.
 */
import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth-client', () => ({
  authClient: { getSession: () => Promise.resolve({ data: { user: { name: 'Ama Test' } } }) },
}))

import { DoctorDashboardContent } from '@/features/dashboard/components/doctor-dashboard-content'
import type { AppointmentRow, DoctorStats, RecentMedicalRecord } from '@/features/dashboard/types'
import { renderWithRouter } from './_test-utils'

const STATS: DoctorStats = {
  newPatients: 1,
  signedConsentForms: 2,
  pendingMedicalRecords: 4,
  todayCheckedIn: 2,
  todayBooked: 5,
}

const RECORDS: RecentMedicalRecord[] = [
  {
    id: 'stage-1',
    caseId: 'case-1',
    caseNumber: 'CASE-00007',
    stageType: 'presenting_complaint',
    summary: 'Toothache',
    visitDate: '2026-11-13',
    createdAt: '2026-11-13T09:30:00.000Z',
    patient: { id: 'pat-1', name: 'Ama Mensah', profileImage: null },
    doctor: { id: 'u-1', user: { name: 'Kofi Doctor' } },
  },
  {
    id: 'stage-2',
    caseId: 'case-2',
    caseNumber: 'CASE-00008',
    // A stage that says nothing a line can carry: the card shows its name alone.
    stageType: 'review',
    summary: null,
    visitDate: '2026-11-12',
    createdAt: '2026-11-12T10:00:00.000Z',
    patient: { id: 'pat-2', name: 'Kwame Boateng', profileImage: null },
    doctor: { id: 'u-1', user: { name: 'Kofi Doctor' } },
  },
]

// One visit as GET /api/dashboard/upcoming-appointments sends it (R5 finding 1): the appointment's own
// columns, the patient with exactly the four fields the backend test `doctor-overview-figures` pins with
// `toEqual` (`id`, `name`, `phone`, `profileImage`), and the doctor with his login. Nothing here is added
// by the test to make the card work: the route used to send the patient as `{ name, phone }`, so every
// row's link read `/patients/undefined`. The visit's id and the patient's differ on purpose.
const ROUTE_ROW: AppointmentRow = {
  id: 'visit-1',
  patientId: 'pat-7',
  doctorId: 'doc-1',
  date: '2026-11-13T09:30:00.000Z',
  status: 'scheduled',
  type: 'consultation',
  patient: {
    id: 'pat-7',
    name: 'Ama Mensah',
    phone: '0240000099',
    profileImage: 'https://images.test/ama.png',
  },
  doctor: { id: 'doc-1', user: { name: 'Kofi Doctor' } },
}

function mount(records: RecentMedicalRecord[] = RECORDS, stats: DoctorStats | null = STATS) {
  return renderWithRouter(
    <DoctorDashboardContent
      stats={stats}
      upcomingAppointments={[]}
      recentMedicalRecords={records}
    />
  )
}

describe('the doctor’s stat cards', () => {
  it("the Overview card reads 'Notes to write'", async () => {
    mount()

    expect(await screen.findByText('Notes to write')).toBeInTheDocument()
    expect(screen.getByText('Waiting for a note')).toBeInTheDocument()
    // The figure sits in that card.
    const card = screen.getByText('Notes to write').closest('div.rounded-xl') as HTMLElement
    expect(within(card).getByText('4')).toBeInTheDocument()
    // The old words are gone.
    expect(screen.queryByText('Pending Medical Records')).not.toBeInTheDocument()
    expect(screen.queryByText('Pending today')).not.toBeInTheDocument()
  })

  it('the arrived card reads “Checked in”, not “Checkedin Appointments”', async () => {
    mount()

    expect(await screen.findByText('Checked in')).toBeInTheDocument()
    expect(screen.queryByText('Checkedin Appointments')).not.toBeInTheDocument()
    const card = screen.getByText('Checked in').closest('div.rounded-xl') as HTMLElement
    expect(within(card).getByText('2')).toBeInTheDocument()
  })

  it('a figure the server could not give says so, and never reads 0', async () => {
    mount(RECORDS, null)

    expect((await screen.findAllByText('Not available to you')).length).toBeGreaterThanOrEqual(3)
    const card = screen.getByText('Notes to write').closest('div.rounded-xl') as HTMLElement
    expect(within(card).queryByText('0')).not.toBeInTheDocument()
  })
})

describe('the doctor’s upcoming appointments', () => {
  it('names a visit that is checked in, in the chair or moved in words, never by its key', async () => {
    const row = (id: string, status: string) => ({
      id,
      date: '2026-11-13T09:30:00.000Z',
      status,
      patient: { id: `pat-${id}`, name: `Patient ${id}`, phone: null },
    })
    renderWithRouter(
      <DoctorDashboardContent
        stats={STATS}
        upcomingAppointments={[
          row('1', 'checked_in'),
          row('2', 'in_chair'),
          row('3', 'rescheduled'),
          row('4', 'confirmed'),
        ]}
        recentMedicalRecords={[]}
      />
    )

    for (const words of ['Checked in', 'In chair', 'Rescheduled', 'Confirmed']) {
      expect(await screen.findAllByText(words)).not.toHaveLength(0)
    }
    expect(screen.queryByText('checked_in')).not.toBeInTheDocument()
    expect(screen.queryByText('in_chair')).not.toBeInTheDocument()
  })

  it('links a row, as the route sends it, to the patient’s page', async () => {
    renderWithRouter(
      <DoctorDashboardContent
        stats={STATS}
        upcomingAppointments={[ROUTE_ROW]}
        recentMedicalRecords={[]}
      />
    )

    const link = await screen.findByRole('link', { name: /ama mensah/i })
    // The patient's page: not the visit's id, and never `undefined`.
    expect(link).toHaveAttribute('href', '/patients/pat-7')
    expect(link.getAttribute('href')).not.toMatch(/undefined|null|visit-1/)
    expect(within(link).getByText('Scheduled')).toBeInTheDocument()
    expect(link.textContent).not.toMatch(/Unknown patient|undefined|null/)
  })
})

describe('Recent Medical Records', () => {
  it("Recent Medical Records lists the doctor's stages and links to the case", async () => {
    mount()

    const first = await screen.findByRole('link', { name: /ama mensah/i })
    // Opens the case the stage was written in, on the patient's page.
    expect(first).toHaveAttribute('href', '/patients/pat-1/cases/case-1')
    expect(within(first).getByText('Presenting Complaint · Toothache')).toBeInTheDocument()
    expect(within(first).getByText('CASE-00007')).toBeInTheDocument()

    const second = screen.getByRole('link', { name: /kwame boateng/i })
    expect(second).toHaveAttribute('href', '/patients/pat-2/cases/case-2')
    // No summary: the stage's name stands alone, never a raw key or "undefined".
    expect(within(second).getByText('Review')).toBeInTheDocument()
    expect(second.textContent).not.toMatch(/undefined|null|review_/)
  })

  it('says so when the doctor has written nothing yet', async () => {
    mount([])

    expect(await screen.findByText('No medical records yet')).toBeInTheDocument()
  })

  // A portal newer than its backend (a deploy in two halves, a tab left open) can be handed the old
  // shape of the list: rows of the old medical-records table, with no `stageType` and no `caseId`. The
  // card must draw them, not throw ("stageLabel" reads the key), and link to the patient.
  it('draws a row in the old shape without throwing, and opens the patient', async () => {
    const oldRow = {
      id: 'old-1',
      date: null,
      complaint: 'Toothache',
      diagnosis: null,
      createdAt: '2026-11-12T10:00:00.000Z',
      patient: { id: 'pat-3', name: 'Esi Owusu', profileImage: null },
      doctor: { id: 'doc-1', user: { name: 'Kofi Doctor' } },
    }
    mount([oldRow as unknown as RecentMedicalRecord])

    const link = await screen.findByRole('link', { name: /esi owusu/i })
    expect(link).toHaveAttribute('href', '/patients/pat-3')
    expect(within(link).getByText('Medical record · Toothache')).toBeInTheDocument()
    expect(link.textContent).not.toMatch(/undefined|null/)
  })
})
