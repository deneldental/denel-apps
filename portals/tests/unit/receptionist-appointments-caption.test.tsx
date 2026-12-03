/**
 * Task 8.22-G (G-3c, P2-239) — the Overview's "Today's Appointments" card says what its two numbers are.
 *
 * The receptionist's Overview drew "4 / 4" with the word "Today" under it: nothing said which number is who
 * has arrived and which is how many are booked. The card now carries the caption "arrived / booked", the
 * order the figure is in. It says what the code counts (`@denel/utils` `appointment-day-statuses`, behind
 * `GET /api/dashboard/receptionist/stats`): the first number, `todayCheckedIn`, is the visits whose patient
 * has ARRIVED (checked in, in the chair or completed); the second, `todayBooked`, is every visit of the day
 * but a cancelled one and a no-show.
 *
 * The page's other cards keep their sub-labels. The card is real; the sheets and reads around it are stubbed
 * as in receptionist-upcoming-appointments.test.tsx.
 */
import { screen } from '@testing-library/react'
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
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: [], isLoading: false, error: null }),
}))

import { ReceptionistDashboardContent } from '@/features/dashboard/components/receptionist-dashboard-content'
import type { ReceptionistStats } from '@/features/dashboard/types'
import { renderWithRouter } from './_test-utils'

/** Four have arrived of six booked: two different numbers, so the order of the figure can be told. */
const STATS: ReceptionistStats = {
  totalPatients: 45,
  todayPayments: 7800,
  todayExpenses: 900,
  todayCheckedIn: 4,
  todayBooked: 6,
}

async function mount(stats: ReceptionistStats | null) {
  const view = renderWithRouter(
    <ReceptionistDashboardContent
      stats={stats}
      upcomingAppointments={[]}
      lowStockItems={[]}
      birthdaysAndFollowups={{ birthdays: [], followups: [] }}
      overduePayments={[]}
      recentReports={[]}
      actionItems={{ recalls: [], reminders: [], unconfirmedAppts: [] }}
      onReloadActionItems={() => {}}
      onReload={() => {}}
    />
  )
  // The page reads the signed-in name once, after it mounts: wait for it, so no update lands after the test.
  await screen.findByText(/Welcome back, Ama/)
  return view
}

/** The card, found by its title. */
const card = () => screen.getByText("Today's Appointments").closest('div.rounded-xl') as HTMLElement

describe('the Overview’s appointments card', () => {
  it('draws the figure as arrived / booked, and says so in words under it', async () => {
    await mount(STATS)

    expect(card()).toHaveTextContent('4 / 6')
    expect(screen.getByText('arrived / booked')).toBeInTheDocument()
    // The words sit inside this card, not another one's.
    expect(card()).toContainElement(screen.getByText('arrived / booked'))
  })

  it('the caption is the order of the figure: the first number is who arrived', async () => {
    await mount(STATS)

    const figure = card().querySelector('p.text-3xl') as HTMLElement
    // "4" (todayCheckedIn, arrived) first, "/ 6" (todayBooked, booked) after it.
    expect(figure.textContent).toMatch(/^4\s*\/\s*6$/)
    expect(figure.querySelector('span')).toHaveTextContent('/ 6')
  })

  it('no longer says only "Today" under the figure', async () => {
    await mount(STATS)

    const subLabels = Array.from(card().querySelectorAll('p.text-xs')).map((p) => p.textContent)
    expect(subLabels).toEqual(['arrived / booked'])
  })

  it('the other three cards keep the sub-labels they had', async () => {
    await mount(STATS)

    expect(screen.getByText('Active patients')).toBeInTheDocument()
    // Today's Expenses and Today's Payments both say "Today" under their figure.
    expect(screen.getAllByText('Today')).toHaveLength(2)
  })

  it('a figure that could not be read still says "Not available to you", never a zero', async () => {
    await mount(null)

    expect(card()).toHaveTextContent('Not available to you')
    expect(card().querySelector('p.text-3xl')?.textContent).not.toMatch(/\d/)
  })
})
