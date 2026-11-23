/**
 * Task 8.18 (P2-104) — the receptionist's Overview draws the upcoming-appointments card.
 *
 * The page loaded the next visits for her (`GET /api/dashboard/upcoming-appointments`, which serves a
 * non-doctor every doctor's live visits from today) and handed them to her layout, which never drew them.
 * It now draws the same card the doctor's Overview has — one component, so the two stay one design — with
 * the next FIVE visits: the time, the patient (a link that opens the patient), the status, and, because she
 * sees every doctor's visits, whose visit it is and what kind. The doctor's own card does not say whose.
 *
 * The cards are real; the sheets they open and the lookup that words a visit's type are stubbed.
 */
import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth-client', () => ({
  authClient: { getSession: () => Promise.resolve({ data: { user: { name: 'Ama Test' } } }) },
}))
// The quick-action row asks the permission each button needs; it is not under test.
vi.mock('@/lib/permissions-context', () => ({ useCan: () => false }))
vi.mock('@/features/appointments/components/add-appointment-sheet', () => ({
  AddAppointmentSheet: () => null,
}))
vi.mock('@/features/patients/components/add-patient-sheet', () => ({ AddPatientSheet: () => null }))
vi.mock('@/features/payments/components/accept-payment-sheet', () => ({
  AcceptPaymentSheet: () => null,
}))
vi.mock('@/features/reports/components/add-report-sheet', () => ({ AddReportSheet: () => null }))
vi.mock('@/features/inventory/components/receive-stock-sheet', () => ({
  ReceiveStockSheet: () => null,
}))
vi.mock('@/features/dashboard/components/report-detail-sheet', () => ({
  ReportDetailSheet: () => null,
}))
vi.mock('@/features/dashboard/components/action-items-card', () => ({
  ActionItemsCard: () => null,
}))
const lookup = vi.hoisted(() => ({
  rows: [{ name: 'check_up', displayName: 'Check-up' }] as Array<{
    name: string
    displayName: string | null
  }>,
}))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: lookup.rows, isLoading: false, error: null }),
}))

import { DoctorDashboardContent } from '@/features/dashboard/components/doctor-dashboard-content'
import { ReceptionistDashboardContent } from '@/features/dashboard/components/receptionist-dashboard-content'
import type { AppointmentRow } from '@/features/dashboard/types'
import { renderWithRouter } from './_test-utils'

const TITLE = 'Upcoming appointments'

/** A local-time instant, so the time the card prints does not depend on the machine's zone. */
const at = (day: number, hour: number, minute: number) =>
  new Date(2026, 10, day, hour, minute).toISOString()

const KOFI = { id: 'doc-1', user: { name: 'Kofi Doctor' } }
// A login already named with the title: it is not titled twice.
const EFUA = { id: 'doc-2', user: { name: 'Dr. Efua Mensah' } }

/** One visit as GET /api/dashboard/upcoming-appointments sends it: the patient with his own id. */
function visit(
  id: string,
  patient: { id: string; name: string },
  date: string,
  doctor: AppointmentRow['doctor'],
  over: Partial<AppointmentRow> = {}
): AppointmentRow {
  return {
    id,
    date,
    status: 'scheduled',
    type: 'check_up',
    patient: { ...patient, phone: null },
    doctor,
    ...over,
  }
}

const THREE: AppointmentRow[] = [
  visit('v-1', { id: 'pat-1', name: 'Ama Mensah' }, at(14, 9, 30), KOFI),
  visit('v-2', { id: 'pat-2', name: 'Kwame Boateng' }, at(14, 11, 15), EFUA, {
    status: 'confirmed',
    type: 'root_canal',
  }),
  visit('v-3', { id: 'pat-3', name: 'Esi Owusu' }, at(15, 14, 0), KOFI, { status: 'checked_in' }),
]

function mount(upcoming: AppointmentRow[]) {
  return renderWithRouter(
    <ReceptionistDashboardContent
      stats={null}
      upcomingAppointments={upcoming}
      lowStockItems={[]}
      birthdaysAndFollowups={{ birthdays: [], followups: [] }}
      overduePayments={[]}
      recentReports={[]}
      actionItems={{ recalls: [], reminders: [], unconfirmedAppts: [] }}
      onReloadActionItems={() => {}}
      onReload={() => {}}
    />
  )
}

/** The card, found by its title. */
const card = () => screen.getByText(TITLE).closest('div.rounded-lg') as HTMLElement

describe('the receptionist’s upcoming appointments', () => {
  it('draws three visits across two doctors with their times, a link to each patient and the doctor’s name', async () => {
    mount(THREE)

    expect(await screen.findByText(TITLE)).toBeInTheDocument()
    const inCard = within(card())

    const first = inCard.getByRole('link', { name: /ama mensah/i })
    expect(first).toHaveAttribute('href', '/patients/pat-1')
    expect(within(first).getByText('Nov 14, 2026 at 9:30 AM')).toBeInTheDocument()
    expect(within(first).getByText(/Dr\. Kofi Doctor/)).toBeInTheDocument()
    expect(within(first).getByText('Scheduled')).toBeInTheDocument()

    const second = inCard.getByRole('link', { name: /kwame boateng/i })
    expect(second).toHaveAttribute('href', '/patients/pat-2')
    expect(within(second).getByText('Nov 14, 2026 at 11:15 AM')).toBeInTheDocument()
    // A doctor whose name already carries the title is not titled twice.
    expect(within(second).getByText(/Dr\. Efua Mensah/)).toBeInTheDocument()
    expect(second.textContent).not.toContain('Dr. Dr.')
    expect(within(second).getByText('Confirmed')).toBeInTheDocument()

    const third = inCard.getByRole('link', { name: /esi owusu/i })
    expect(third).toHaveAttribute('href', '/patients/pat-3')
    expect(within(third).getByText('Nov 15, 2026 at 2:00 PM')).toBeInTheDocument()
    expect(within(third).getByText('Checked in')).toBeInTheDocument()

    // Never the visit's id, and never a raw word.
    for (const link of inCard.getAllByRole('link')) {
      expect(link.getAttribute('href')).not.toMatch(/undefined|null|v-\d/)
      expect(link.textContent).not.toMatch(/undefined|null|Unknown patient/)
    }
  })

  it('says each visit’s type as the clinic wrote it, never the stored name', async () => {
    mount(THREE)

    await screen.findByText(TITLE)
    const inCard = within(card())
    // `check_up` has the display name the clinic set up; `root_canal` has no row and is made readable.
    expect(inCard.getAllByText(/Check-up/)).toHaveLength(2)
    expect(inCard.getByText(/Root canal/)).toBeInTheDocument()
    expect(card().textContent).not.toMatch(/check_up|root_canal/)
  })

  it('names the doctor of every shape the server may send, and says nothing made up when there is none', async () => {
    const SPECIALIST_ONLY = {
      id: 'doc-3',
      user: null,
      specialist: { name: 'Yaw Asare', user: null },
    }
    const SPECIALIST_LOGIN = {
      id: 'doc-4',
      user: null,
      specialist: { name: 'Specialist Row', user: { name: 'Akua Login' } },
    }
    // A doctor whose name only BEGINS with the letters "Dr" is a name, not a title (fix round 1).
    const DREW = { id: 'doc-7', user: { name: 'Drew Mensah' } }
    mount([
      visit('v-4', { id: 'pat-4', name: 'Patient Four' }, at(14, 9, 0), SPECIALIST_ONLY),
      visit('v-5', { id: 'pat-5', name: 'Patient Five' }, at(14, 10, 0), SPECIALIST_LOGIN),
      visit('v-6', { id: 'pat-6', name: 'Patient Six' }, at(14, 11, 0), undefined),
      visit('v-7', { id: 'pat-7', name: 'Patient Seven' }, at(14, 12, 0), DREW),
    ])

    await screen.findByText(TITLE)
    const inCard = within(card())
    const seven = inCard.getByRole('link', { name: /patient seven/i })
    expect(within(seven).getByText(/Dr\. Drew Mensah/)).toBeInTheDocument()
    expect(seven.textContent).not.toMatch(/Dr\. ew|Dr\. Dr\. /)
    // A doctor made by Add specialist has no login of his own: the specialist's name is his.
    expect(
      within(inCard.getByRole('link', { name: /patient four/i })).getByText(/Dr\. Yaw Asare/)
    ).toBeInTheDocument()
    // The specialist's login's name comes before the specialist row's own.
    const five = inCard.getByRole('link', { name: /patient five/i })
    expect(within(five).getByText(/Dr\. Akua Login/)).toBeInTheDocument()
    expect(five.textContent).not.toContain('Specialist Row')
    // No doctor read at all: the visit's type alone, and nothing invented.
    const six = inCard.getByRole('link', { name: /patient six/i })
    expect(six.textContent).not.toMatch(/Dr\.|undefined|null|your doctor/)
    expect(within(six).getByText('Check-up')).toBeInTheDocument()
  })

  it('draws the next five when there are six', async () => {
    const six = Array.from({ length: 6 }, (_, i) =>
      visit(`v-${i}`, { id: `pat-${i}`, name: `Patient No${i}` }, at(14, 8 + i, 0), KOFI)
    )
    mount(six)

    await screen.findByText(TITLE)
    const links = within(card()).getAllByRole('link')
    expect(links).toHaveLength(5)
    expect(links.map((l) => l.getAttribute('href'))).toEqual([
      '/patients/pat-0',
      '/patients/pat-1',
      '/patients/pat-2',
      '/patients/pat-3',
      '/patients/pat-4',
    ])
    expect(screen.queryByText('Patient No5')).not.toBeInTheDocument()
  })

  it('with no visit says so', async () => {
    mount([])

    await screen.findByText(TITLE)
    expect(within(card()).getByText('No upcoming appointments.')).toBeInTheDocument()
    expect(within(card()).queryAllByRole('link')).toHaveLength(0)
  })

  it('sits with the cards she already had, and none of them moved', async () => {
    mount(THREE)

    const upcoming = await screen.findByText(TITLE)
    const reports = screen.getByText('Recent Reports')
    const stock = screen.getByText('Low Stock Alert')
    // The same two cards, still in the same order, and the new one before them.
    expect(
      upcoming.compareDocumentPosition(reports) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(reports.compareDocumentPosition(stock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // Her four stat cards and her welcome are still there.
    expect(screen.getByText('Total Patients')).toBeInTheDocument()
    expect(screen.getByText(/Welcome back/)).toBeInTheDocument()
  })
})

describe('the doctor’s own card is the same card, unchanged', () => {
  it('keeps its title, its words and its rows, and does not say whose visit it is', async () => {
    renderWithRouter(
      <DoctorDashboardContent stats={null} upcomingAppointments={THREE} recentMedicalRecords={[]} />
    )

    expect(await screen.findByText('Pending Appointments')).toBeInTheDocument()
    expect(screen.getByText('Your scheduled appointments')).toBeInTheDocument()
    const doctorCard = screen
      .getByText('Pending Appointments')
      .closest('div.rounded-lg') as HTMLElement
    const link = within(doctorCard).getByRole('link', { name: /ama mensah/i })
    expect(link).toHaveAttribute('href', '/patients/pat-1')
    expect(within(link).getByText('Nov 14, 2026 at 9:30 AM')).toBeInTheDocument()
    expect(within(link).getByText('Scheduled')).toBeInTheDocument()
    // His own visits: no doctor line, no type.
    expect(link.textContent).not.toMatch(/Dr\.|Kofi|Check-up/)
  })

  it('says “No upcoming appointments” as it always did, with no full stop', async () => {
    renderWithRouter(
      <DoctorDashboardContent stats={null} upcomingAppointments={[]} recentMedicalRecords={[]} />
    )

    expect(await screen.findByText('No upcoming appointments')).toBeInTheDocument()
    expect(screen.queryByText('No upcoming appointments.')).not.toBeInTheDocument()
  })
})
