/**
 * Task 8.15 (X3) — one set of names for the doctor's two menu entries.
 *
 * The sidebar said "Medical Records" and opened a page titled "Clinical", on its second tab (Estimates &
 * Plans); the reports entry said "Doctor Reports" and opened a page titled "Reports". Nothing is renamed:
 * the page titles take the sidebar's words, and "Medical Records" opens the page on its first tab, Cases,
 * where "New case" and the day's cases are. (The walk also saw "Treatments" and "My reports", which are
 * nowhere in the source; the browser re-check reads the labels on screen.)
 *
 * The modules are real (their `navItems` are what the sidebar draws); the two pages are real, with their
 * tabs and their network stubbed.
 */
import { screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({
    permissions: {},
    menuItems: [],
    isAdmin: false,
    roleId: 'doctor',
    roleName: 'Doctor',
    isLoading: false,
    error: null,
    hasPermission: () => true,
    canAccess: () => true,
    refetch: async () => {},
  }),
}))
// The Clinical page's tabs and the module's layout and legacy pages are not under test.
vi.mock('@/features/clinical/components/clinical-cases-tab', () => ({
  ClinicalCasesTab: () => null,
}))
vi.mock('@/features/clinical/components/clinical-treatments-tab', () => ({
  ClinicalTreatmentsTab: () => null,
}))
vi.mock('@/features/clinical/components/clinical-prescriptions-tab', () => ({
  ClinicalPrescriptionsTab: () => null,
}))
vi.mock('@/features/clinical/clinical-layout', () => ({ ClinicalLayout: () => null }))
vi.mock('@/features/medical-records/pages/detail', () => ({ default: () => null }))
vi.mock('@/features/medical-records/pages/patient-medical-records', () => ({
  default: () => null,
}))
// The weekly report never finishes loading: the title is there from the first frame.
vi.mock('@/lib/actions/doctor-reports', () => ({
  getDoctorWeeklySummary: vi.fn(() => new Promise(() => {})),
}))

import { clinicalModule } from '@/app/modules/clinical'
import { doctorReportsModule } from '@/app/modules/doctor-reports'
import { ClinicalPage } from '@/features/clinical/pages/clinical-page'
import DoctorReportsPage from '@/features/doctor-reports/pages/index'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.clearAllMocks())

const entries = (module: { navItems: Array<{ label: string; to: string }> }) =>
  module.navItems.map((item) => ({ label: item.label, to: item.to }))

describe('the doctor’s menu names', () => {
  it('the sidebar entries are Medical Records (to /clinical/cases) and Doctor Reports', () => {
    expect(entries(clinicalModule)).toEqual([{ label: 'Medical Records', to: '/clinical/cases' }])
    expect(entries(doctorReportsModule)).toEqual([{ label: 'Doctor Reports', to: '/my-reports' }])
  })

  it('each page title matches its sidebar entry', () => {
    const medicalRecords = clinicalModule.navItems[0].label
    const doctorReports = doctorReportsModule.navItems[0].label

    const clinical = renderWithRouter(<ClinicalPage />, { initialRoute: '/clinical/cases' })
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(medicalRecords)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Medical Records')
    clinical.unmount()

    renderWithRouter(<DoctorReportsPage />, { initialRoute: '/my-reports' })
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(doctorReports)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Doctor Reports')
  })

  it('the Medical Records entry opens the page on its Cases tab', () => {
    // Where the sidebar sends the doctor: `/clinical/cases`, whose tab is the first of the page's three.
    const link = clinicalModule.navItems[0].to
    renderWithRouter(<ClinicalPage />, { initialRoute: link })

    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual(['Cases', 'Estimates & Plans', 'Prescriptions'])
    expect(screen.getByRole('tab', { name: 'Cases' })).toHaveAttribute('aria-selected', 'true')
  })
})
