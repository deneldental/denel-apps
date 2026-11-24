/**
 * Task 8.10 (P2-01) — what each role's Overview shows when a figure could not be read.
 *
 * The page chose the receptionist's Overview by "can book, cannot read medical records". The seeded
 * Receptionist CAN read medical records, so she got the administrator's layout, which asks the
 * administrator-only `/api/dashboard/stats`. The server refused, the client turned the refusal into
 * `undefined`, and the page replaced that with zeros: "0 new patients, GH₵0 revenue, 0 / 0" on the
 * front desk's first screen. Now:
 *
 *  - the receptionist ROLE gets her own Overview (`GET /api/dashboard/receptionist/stats`, which she may
 *    read), whatever else she has been granted, and never asks `/stats`;
 *  - a figure the page could not read says "Not available to you", in all three layouts, with the money
 *    masked or not. It is never `0` or `GH₵0`;
 *  - a role the page has no layout for (a custom role) gets the generic layout, asks `/stats` only if it
 *    is the administrator, and its other cards still load.
 *
 * The pages and cards are real; the reads and the sheets they open are stubbed.
 */
import { screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// ── who is signed in ─────────────────────────────────────────────────────────

interface Who {
  isAdmin: boolean
  roleId: string | null
  roleName: string | null
  granted: string[]
}
const session = vi.hoisted(() => ({
  who: { isAdmin: false, roleId: null, roleName: null, granted: [] } as Who,
}))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({
    isLoading: false,
    isAdmin: session.who.isAdmin,
    roleId: session.who.roleId,
    roleName: session.who.roleName,
    hasPermission: (module: string, action: string) =>
      session.who.isAdmin || session.who.granted.includes(`${module}:${action}`),
  }),
}))
// The quick-action row asks the permission each button needs; it is not under test.
vi.mock('@/lib/permissions-context', () => ({ useCan: () => false }))

// ── the reads ────────────────────────────────────────────────────────────────

vi.mock('@/lib/actions/dashboard', () => ({
  getDashboardStats: vi.fn(),
  getDoctorDashboardStats: vi.fn(),
  getReceptionistDashboardStats: vi.fn(),
  getUpcomingAppointments: vi.fn(),
  getRecentReports: vi.fn(),
  getLowStockItems: vi.fn(),
  getRecentMedicalRecords: vi.fn(),
  getBirthdaysAndFollowups: vi.fn(),
}))
vi.mock('@/lib/actions/payment-plans', () => ({ getOverduePaymentPlans: vi.fn() }))
vi.mock('@/features/dashboard/hooks/use-action-items', () => ({ fetchActionItems: vi.fn() }))
// One function for every render, as the real provider's is: the page reloads when it changes.
const loading = vi.hoisted(() => ({ setIsLoading: () => {} }))
vi.mock('@/lib/loading-context', () => ({
  useLoading: () => ({ setIsLoading: loading.setIsLoading }),
}))
vi.mock('@/lib/auth-client', () => ({
  authClient: { getSession: () => Promise.resolve({ data: { user: { name: 'Ama Test' } } }) },
}))

// ── neighbours that are not under test ───────────────────────────────────────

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

import { fetchActionItems } from '@/features/dashboard/hooks/use-action-items'
import DashboardPage from '@/features/dashboard/pages/index'
import {
  getBirthdaysAndFollowups,
  getDashboardStats,
  getDoctorDashboardStats,
  getLowStockItems,
  getRecentMedicalRecords,
  getRecentReports,
  getReceptionistDashboardStats,
  getUpcomingAppointments,
} from '@/lib/actions/dashboard'
import { getOverduePaymentPlans } from '@/lib/actions/payment-plans'
import { renderWithRouter } from './_test-utils'

const NOT_AVAILABLE = 'Not available to you'

const ADMIN_STATS = {
  totalPatients: 12,
  totalRevenue: 123400,
  totalExpenses: 5600,
  checkedIn: 3,
  booked: 7,
}
const RECEPTION_STATS = {
  totalPatients: 45,
  todayPayments: 7800,
  todayExpenses: 900,
  todayCheckedIn: 2,
  todayBooked: 6,
}
const DOCTOR_STATS = {
  newPatients: 1,
  signedConsentForms: 2,
  pendingMedicalRecords: 4,
  todayCheckedIn: 2,
  todayBooked: 5,
}

/** What each seeded role holds that decides which layout the page draws (CLAUDE.md RBAC). */
const RECEPTIONIST_GRANTS = [
  'dashboard:read',
  'patients:read',
  'appointments:read',
  'appointments:create',
  // The grant that sent her to the administrator's layout: the front desk reads medical records.
  'medical_records:read',
]
const DOCTOR_GRANTS = [
  'dashboard:read',
  'patients:read',
  'appointments:read',
  'medical_records:read',
]

function signInAs(who: Partial<Who>) {
  session.who = { isAdmin: false, roleId: null, roleName: null, granted: [], ...who }
}

beforeEach(() => {
  vi.mocked(getDashboardStats).mockResolvedValue(ADMIN_STATS as never)
  vi.mocked(getReceptionistDashboardStats).mockResolvedValue(RECEPTION_STATS as never)
  vi.mocked(getDoctorDashboardStats).mockResolvedValue(DOCTOR_STATS as never)
  vi.mocked(getUpcomingAppointments).mockResolvedValue([] as never)
  vi.mocked(getRecentReports).mockResolvedValue([] as never)
  vi.mocked(getLowStockItems).mockResolvedValue([] as never)
  vi.mocked(getRecentMedicalRecords).mockResolvedValue([] as never)
  vi.mocked(getBirthdaysAndFollowups).mockResolvedValue({ birthdays: [], followups: [] } as never)
  vi.mocked(getOverduePaymentPlans).mockResolvedValue([] as never)
  vi.mocked(fetchActionItems).mockResolvedValue({
    recalls: [],
    reminders: [],
    unconfirmedAppts: [],
  })
})
afterEach(() => {
  vi.resetAllMocks()
  window.localStorage.clear()
})

/** Show the money (the cards hide it behind dots until the eye is pressed). */
const showMoney = (key: string) => window.localStorage.setItem(key, '1')
const ADMIN_MONEY = 'denel.dashboard.showMoney'
const RECEPTION_MONEY = 'denel.receptionist_dashboard.showMoney'

describe('the receptionist role', () => {
  it('the receptionist role gets her overview and never requests /stats', async () => {
    signInAs({ roleId: 'receptionist', roleName: 'Receptionist', granted: RECEPTIONIST_GRANTS })
    showMoney(RECEPTION_MONEY)

    renderWithRouter(<DashboardPage />)

    // Her layout: its own labels and the figures her own endpoint answered.
    expect(await screen.findByText('Total Patients')).toBeInTheDocument()
    expect(screen.getByText("Today's Payments")).toBeInTheDocument()
    expect(screen.getByText('45')).toBeInTheDocument()
    expect(screen.queryByText('Total Revenue')).not.toBeInTheDocument()
    expect(screen.queryByText(NOT_AVAILABLE)).not.toBeInTheDocument()

    expect(getReceptionistDashboardStats).toHaveBeenCalledWith('day')
    // The administrator's endpoint is never asked: it would refuse her.
    expect(getDashboardStats).not.toHaveBeenCalled()
    // Her Activities load too (the generic layout never loaded them for her).
    expect(fetchActionItems).toHaveBeenCalledWith(false)
  })

  // Task 8.20-B3: an archived patient is the administrator's, and the server's "Total Patients" figure now
  // counts active patients only, so the card must not call it "All registered patients".
  it('the Total Patients card says it counts active patients', async () => {
    signInAs({ roleId: 'receptionist', roleName: 'Receptionist', granted: RECEPTIONIST_GRANTS })

    renderWithRouter(<DashboardPage />)

    expect(await screen.findByText('Total Patients')).toBeInTheDocument()
    expect(screen.getByText('45')).toBeInTheDocument()
    expect(screen.getByText('Active patients')).toBeInTheDocument()
    expect(screen.queryByText('All registered patients')).not.toBeInTheDocument()
  })

  it('still gets her overview when she has also been given another permission', async () => {
    signInAs({
      roleId: 'receptionist',
      roleName: 'Receptionist',
      // A per-person grant on top of the role: it must not change which layout she gets.
      granted: [...RECEPTIONIST_GRANTS, 'reports:update', 'inventory:update', 'analytics:read'],
    })

    renderWithRouter(<DashboardPage />)

    expect(await screen.findByText('Total Patients')).toBeInTheDocument()
    expect(getDashboardStats).not.toHaveBeenCalled()
  })

  // Fix round 1 (F4): the doctor's layout is chosen by "reads medical records, cannot book". A matrix saved on
  // the Receptionist role that strips `appointments:create` makes her look exactly like that, and her
  // endpoint (`/receptionist/stats`) is chosen by her ROLE, so the layout must be too.
  it("a receptionist whose permissions look like a doctor's still gets her own Overview", async () => {
    signInAs({
      roleId: 'receptionist',
      roleName: 'Receptionist',
      granted: ['dashboard:read', 'patients:read', 'appointments:read', 'medical_records:read'],
    })

    renderWithRouter(<DashboardPage />)

    // Her layout, her figures…
    expect(await screen.findByText('Total Patients')).toBeInTheDocument()
    expect(screen.getByText("Today's Payments")).toBeInTheDocument()
    expect(screen.getByText('45')).toBeInTheDocument()
    expect(getReceptionistDashboardStats).toHaveBeenCalledWith('day')
    // …never the doctor's layout or its endpoint, and never the administrator's.
    expect(screen.queryByText('New patients/day')).not.toBeInTheDocument()
    expect(getDoctorDashboardStats).not.toHaveBeenCalled()
    expect(getDashboardStats).not.toHaveBeenCalled()
    expect(screen.queryByText(NOT_AVAILABLE)).not.toBeInTheDocument()
  })
})

describe('a figure the page could not read', () => {
  it("a null stats read shows 'Not available to you', not 0, in all three layouts", async () => {
    const layouts: Array<{ name: string; who: Partial<Who>; unread: () => void; money: string }> = [
      {
        name: 'the administrator’s',
        who: { isAdmin: true, roleId: 'admin', roleName: 'Administrator' },
        unread: () => vi.mocked(getDashboardStats).mockResolvedValue(null as never),
        money: ADMIN_MONEY,
      },
      {
        name: 'the receptionist’s',
        who: { roleId: 'receptionist', roleName: 'Receptionist', granted: RECEPTIONIST_GRANTS },
        unread: () => vi.mocked(getReceptionistDashboardStats).mockResolvedValue(null as never),
        money: RECEPTION_MONEY,
      },
      {
        name: 'the doctor’s',
        who: { roleId: 'doctor', roleName: 'Doctor', granted: DOCTOR_GRANTS },
        unread: () => vi.mocked(getDoctorDashboardStats).mockResolvedValue(null as never),
        money: 'none',
      },
    ]

    for (const layout of layouts) {
      for (const moneyShown of [true, false]) {
        window.localStorage.clear()
        if (moneyShown) showMoney(layout.money)
        signInAs(layout.who)
        layout.unread()

        const { unmount } = renderWithRouter(<DashboardPage />)

        // Four stat cards, each unread: said once each, whether or not the money is masked.
        await waitFor(() => expect(screen.getAllByText(NOT_AVAILABLE), layout.name).toHaveLength(4))
        // Never a zero: not "0", not "GH₵0", not the masked dots standing in for an unread amount.
        expect(screen.queryByText('0'), layout.name).not.toBeInTheDocument()
        expect(document.body.textContent, layout.name).not.toMatch(/GH₵\s?0\b/)
        expect(screen.queryByText('••••'), layout.name).not.toBeInTheDocument()

        unmount()
        vi.mocked(getDashboardStats).mockResolvedValue(ADMIN_STATS as never)
        vi.mocked(getReceptionistDashboardStats).mockResolvedValue(RECEPTION_STATS as never)
        vi.mocked(getDoctorDashboardStats).mockResolvedValue(DOCTOR_STATS as never)
      }
    }
  })

  // The other half of the rule: a figure that WAS read, and is really nothing, is a zero. A quiet morning has
  // no payments and no visits yet; "Not available to you" there would be as false as "0" for a refusal.
  it('a real all-zero stats read shows zeros, not Not available', async () => {
    const layouts: Array<{
      name: string
      who: Partial<Who>
      real: () => void
      money: string
      zeros: number
      moneyZeros: number
    }> = [
      {
        name: 'the administrator’s',
        who: { isAdmin: true, roleId: 'admin', roleName: 'Administrator' },
        real: () =>
          vi.mocked(getDashboardStats).mockResolvedValue({
            totalPatients: 0,
            totalRevenue: 0,
            totalExpenses: 0,
            checkedIn: 0,
            booked: 0,
          } as never),
        money: ADMIN_MONEY,
        // New patients, and "0 / 0" checked in / booked (the first 0 is a figure of its own).
        zeros: 2,
        moneyZeros: 2,
      },
      {
        name: 'the receptionist’s',
        who: { roleId: 'receptionist', roleName: 'Receptionist', granted: RECEPTIONIST_GRANTS },
        real: () =>
          vi.mocked(getReceptionistDashboardStats).mockResolvedValue({
            totalPatients: 0,
            todayPayments: 0,
            todayExpenses: 0,
            todayCheckedIn: 0,
            todayBooked: 0,
          } as never),
        money: RECEPTION_MONEY,
        zeros: 2,
        moneyZeros: 2,
      },
      {
        name: 'the doctor’s',
        who: { roleId: 'doctor', roleName: 'Doctor', granted: DOCTOR_GRANTS },
        real: () =>
          vi.mocked(getDoctorDashboardStats).mockResolvedValue({
            newPatients: 0,
            signedConsentForms: 0,
            pendingMedicalRecords: 0,
            todayCheckedIn: 0,
            todayBooked: 0,
          } as never),
        money: 'none',
        zeros: 4,
        moneyZeros: 0,
      },
    ]

    for (const layout of layouts) {
      window.localStorage.clear()
      showMoney(layout.money)
      signInAs(layout.who)
      layout.real()

      const { unmount } = renderWithRouter(<DashboardPage />)

      // The cards are drawn from the answer (a zero is an answer), and none says it is unavailable.
      await waitFor(() =>
        expect(
          screen.getAllByText('0', { exact: true }).length,
          layout.name
        ).toBeGreaterThanOrEqual(layout.zeros)
      )
      expect(screen.queryByText(NOT_AVAILABLE), layout.name).not.toBeInTheDocument()
      expect(screen.queryAllByText('GH₵0'), layout.name).toHaveLength(layout.moneyZeros)

      unmount()
      vi.mocked(getDashboardStats).mockResolvedValue(ADMIN_STATS as never)
      vi.mocked(getReceptionistDashboardStats).mockResolvedValue(RECEPTION_STATS as never)
      vi.mocked(getDoctorDashboardStats).mockResolvedValue(DOCTOR_STATS as never)
    }
  })

  it('says nothing about a figure while the first read is still on its way', async () => {
    signInAs({ roleId: 'receptionist', roleName: 'Receptionist', granted: RECEPTIONIST_GRANTS })
    vi.mocked(getReceptionistDashboardStats).mockReturnValue(new Promise(() => {}))

    renderWithRouter(<DashboardPage />)
    await waitFor(() => expect(getReceptionistDashboardStats).toHaveBeenCalled())

    // Not "0", not "Not available": the page is waiting, and draws no card until it has the answer.
    expect(screen.queryByText(NOT_AVAILABLE)).not.toBeInTheDocument()
    expect(screen.queryByText('Total Patients')).not.toBeInTheDocument()
  })
})

describe('the administrator', () => {
  it('an admin still sees the figures and the period switcher', async () => {
    signInAs({ isAdmin: true, roleId: 'admin', roleName: 'Administrator' })
    showMoney(ADMIN_MONEY)

    renderWithRouter(<DashboardPage />)

    expect(await screen.findByText('Total Revenue')).toBeInTheDocument()
    expect(screen.getByText('12')).toBeInTheDocument()
    expect(screen.getByText('Checked-in / Booked')).toBeInTheDocument()
    expect(screen.getByText('/ 7')).toBeInTheDocument()
    expect(screen.queryByText(NOT_AVAILABLE)).not.toBeInTheDocument()
    // The switcher is the administrator's alone: the receptionist's layout has none.
    expect(screen.getByRole('combobox')).toHaveTextContent('Last 30 Days')

    expect(getDashboardStats).toHaveBeenCalledWith('month')
    expect(getReceptionistDashboardStats).not.toHaveBeenCalled()
    expect(fetchActionItems).toHaveBeenCalledWith(true)
  })
})

describe('a custom role', () => {
  it('a custom role shows Not available on the refused cards and the other cards still load', async () => {
    signInAs({
      roleId: 'front_desk_lead',
      roleName: 'Front desk lead',
      granted: ['dashboard:read', 'appointments:read', 'appointments:create', 'inventory:read'],
    })
    vi.mocked(getLowStockItems).mockResolvedValue([
      {
        id: 'i-1',
        name: 'Gauze rolls',
        stockQuantity: 2,
        reorderLevel: 10,
        unit: 'box',
        type: 'inventory',
      },
    ] as never)
    vi.mocked(getRecentReports).mockResolvedValue([
      {
        id: 'r-1',
        reportDate: '2026-11-10T00:00:00Z',
        totalPayments: 70000,
        totalExpenses: 0,
        checkedInCount: 4,
        newPatientsCount: 1,
        submittedBy: { name: 'Ama', email: null },
      },
    ] as never)

    renderWithRouter(<DashboardPage />)

    // The administrator-only stats are never asked of this role: the four stat cards say so…
    await waitFor(() => expect(screen.getAllByText(NOT_AVAILABLE)).toHaveLength(4))
    expect(getDashboardStats).not.toHaveBeenCalled()
    expect(getReceptionistDashboardStats).not.toHaveBeenCalled()
    expect(getDoctorDashboardStats).not.toHaveBeenCalled()
    // …and the cards it may read are drawn from what their reads answered.
    expect(screen.getByText('Gauze rolls')).toBeInTheDocument()
    expect(screen.getByText('4 patients')).toBeInTheDocument()
    expect(screen.queryByText('0')).not.toBeInTheDocument()
  })
})
