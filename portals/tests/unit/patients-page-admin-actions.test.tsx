/**
 * Task 8.20-B3, fix round 1 (review M-1) — the Patient Records page hands the table who is signed in.
 *
 * Archive, Restore and Permanently delete need the administrator AND the permission (`canArchive` in
 * `patient-table.tsx`), and the table gets `isAdmin` from the page (`<PatientTable isAdmin={isAdmin} />`).
 * The table's own tests pass that prop by hand and the page tests that came before this file mock
 * `useCan: () => false`, so no Archive, Restore or Permanently delete ever rendered at page level and
 * nothing pinned the hand-over: delete the prop and the table, whose default is `isAdmin = false`, would
 * quietly take all three from every administrator with the suite still green.
 *
 * Here the real page and the real table render a row and open its menu. `useCan` says "yes" to
 * `patients:delete` and `patients:update` for everyone (an administrator holds them through `isAdmin`; the
 * person who is not one is a custom role that was given them), so the ONLY thing that differs between the
 * cases is the `isAdmin` the page reads and passes down.
 */
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/patients', () => ({
  getPatientsPage: vi.fn(),
  archivePatient: vi.fn(),
  unarchivePatient: vi.fn(),
  permanentlyDeletePatient: vi.fn(),
}))
// Who is signed in, as the page reads it.
const session = vi.hoisted(() => ({ isAdmin: true }))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({
    isLoading: false,
    isAdmin: session.isAdmin,
    hasPermission: () => false,
  }),
}))
// What the table's own `useCan` reads: the permission, for everyone (see the header).
vi.mock('@/lib/permissions-context', () => ({
  useCan: (module: string, action: string) =>
    module === 'patients' && (action === 'delete' || action === 'update'),
}))
const loading = vi.hoisted(() => ({ setIsLoading: () => {} }))
vi.mock('@/lib/loading-context', () => ({
  useLoading: () => ({ setIsLoading: loading.setIsLoading }),
}))
vi.mock('@/shared/hooks/use-patient-tag-catalog', () => ({
  usePatientTagCatalog: () => ({ catalog: [], isLoading: false, error: null }),
}))
vi.mock('@/features/patients/components/add-patient-sheet', () => ({ AddPatientSheet: () => null }))
vi.mock('@/features/patients/components/edit-patient-sheet', () => ({
  EditPatientSheet: () => null,
}))
vi.mock('@/features/patients/components/archive-confirmation-dialog', () => ({
  ArchiveConfirmationDialog: () => null,
}))
vi.mock('@/shared/components/ui/admin-password-dialog', () => ({ AdminPasswordDialog: () => null }))

import type { PatientRow } from '@/features/patients/components/patient-table'
import PatientsPage from '@/features/patients/pages/index'
import { getPatientsPage } from '@/lib/actions/patients'
import { renderWithRouter } from './_test-utils'

function patient(id: string, name: string): PatientRow {
  return {
    id,
    patientId: `FD-2609-${id}`,
    name,
    phone: '+233201234567',
    gender: 'female',
    dob: new Date('1990-01-01'),
    isChild: false,
    nationality: 'Ghanaian',
    profileImage: null,
    guardianName: null,
    guardianPhone: null,
    guardianEmail: null,
    guardianAddress: null,
    guardianOccupation: null,
    email: null,
    address: null,
    occupation: null,
    createdAt: new Date('2026-01-01'),
  }
}

const ACTIVE = patient('0001', 'Ama Mensah')
const ARCHIVED = patient('0002', 'Kofi Boateng')

beforeEach(() => {
  session.isAdmin = true
  // The server's own split: the Archived list holds the archived patient, the Active list the active one.
  vi.mocked(getPatientsPage).mockImplementation((async (filters?: { archived?: boolean }) => ({
    success: true,
    data: filters?.archived ? [ARCHIVED] : [ACTIVE],
    total: 1,
    tagCounts: [],
  })) as never)
})

/** The row's name is on screen, then its action menu is open (View is there for everyone). */
async function openRowMenu(name: string) {
  expect(await screen.findByText(name)).toBeInTheDocument()
  await userEvent.setup().click(screen.getByRole('button', { name: 'Open menu' }))
  expect(await screen.findByRole('menuitem', { name: 'View' })).toBeInTheDocument()
}

const offered = (name: string) => screen.queryByRole('menuitem', { name }) !== null

describe('the row menu of the real Patient Records page', () => {
  it('an administrator is offered Archive on the Active list', async () => {
    renderWithRouter(<PatientsPage />, { initialRoute: '/patients' })

    await openRowMenu('Ama Mensah')

    expect(offered('Archive')).toBe(true)
    expect(offered('Restore')).toBe(false)
    expect(offered('Permanently delete')).toBe(false)
  })

  it('…and Restore and Permanently delete on the Archived list', async () => {
    renderWithRouter(<PatientsPage />, { initialRoute: '/patients?view=archived' })

    await openRowMenu('Kofi Boateng')

    expect(offered('Restore')).toBe(true)
    expect(offered('Permanently delete')).toBe(true)
    expect(offered('Archive')).toBe(false)
  })

  // They hold `patients:delete` (useCan says yes) but are not an administrator: the page hands the table
  // `isAdmin: false`, and the Archived address they typed shows them the Active list.
  it.each([
    ['the Active list', '/patients'],
    ['a hand-typed ?view=archived', '/patients?view=archived'],
  ])('someone who is not an administrator is offered none of the three on %s', async (_where, route) => {
    session.isAdmin = false
    renderWithRouter(<PatientsPage />, { initialRoute: route })

    await openRowMenu('Ama Mensah')

    expect(offered('Archive')).toBe(false)
    expect(offered('Restore')).toBe(false)
    expect(offered('Permanently delete')).toBe(false)
  })
})
