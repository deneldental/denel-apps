/**
 * Task 8.20-B3 — the REQUEST the Patient Records page sends for archived patients.
 *
 * patients-page-archived.test.tsx stubs the action, so it sees the filters the page asks for. This file stubs
 * only `fetch`, so it sees the address the browser would call: the page, the real `getPatientsPage` and the
 * real client run. A person who is not an administrator never sends `archived=true`, whatever the page's
 * address says (the server would answer them `403 ADMINISTRATOR_ONLY`); an administrator does.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Who is signed in: set by each test.
const session = vi.hoisted(() => ({ isAdmin: false }))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({
    isLoading: false,
    isAdmin: session.isAdmin,
    hasPermission: () => false,
  }),
}))
vi.mock('@/lib/permissions-context', () => ({ useCan: () => false }))
const loading = vi.hoisted(() => ({ setIsLoading: () => {} }))
vi.mock('@/lib/loading-context', () => ({
  useLoading: () => ({ setIsLoading: loading.setIsLoading }),
}))
const catalog = vi.hoisted(() => [{ id: 't-1', name: 'Ortho', color: 'blue' }])
vi.mock('@/shared/hooks/use-patient-tag-catalog', () => ({
  usePatientTagCatalog: () => ({ catalog, isLoading: false, error: null }),
}))
vi.mock('@/features/patients/components/add-patient-sheet', () => ({ AddPatientSheet: () => null }))
vi.mock('@/features/patients/components/edit-patient-sheet', () => ({
  EditPatientSheet: () => null,
}))
vi.mock('@/features/patients/components/archive-confirmation-dialog', () => ({
  ArchiveConfirmationDialog: () => null,
}))
vi.mock('@/shared/components/ui/admin-password-dialog', () => ({ AdminPasswordDialog: () => null }))

import PatientsPage from '@/features/patients/pages/index'
import { renderWithRouter } from './_test-utils'

const fetchMock = vi.fn()

/** Every address the page has asked the server for so far. */
const asked = () => fetchMock.mock.calls.map(([url]) => String(url))

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockImplementation(
    async () => new Response(JSON.stringify({ success: true, data: [], total: 0, tagCounts: [] }))
  )
})
afterEach(() => {
  fetchMock.mockReset()
  vi.unstubAllGlobals()
})

describe('what the page asks the server for', () => {
  it('an administrator on ?view=archived asks for the archived list', async () => {
    session.isAdmin = true

    renderWithRouter(<PatientsPage />, { initialRoute: '/patients?view=archived' })

    await waitFor(() =>
      expect(
        asked().some((url) => url.includes('/api/patients') && url.includes('archived=true'))
      ).toBe(true)
    )
    expect(await screen.findByText('No archived patients.')).toBeInTheDocument()
  })

  it('anyone else on ?view=archived asks only for the Active list: no request carries archived', async () => {
    session.isAdmin = false

    renderWithRouter(<PatientsPage />, { initialRoute: '/patients?view=archived' })

    expect(await screen.findByText('No patients found.')).toBeInTheDocument()
    expect(asked().length).toBeGreaterThan(0)
    expect(asked().every((url) => url.includes('/api/patients'))).toBe(true)

    // A search and a tag ask for the list again: still the Active list.
    await userEvent.setup().type(screen.getByPlaceholderText('Search by name, ID, phone…'), 'dan')
    await waitFor(() => expect(asked().some((url) => url.includes('q=dan'))).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: /ortho/i }))
    await waitFor(() => expect(asked().some((url) => url.includes('tagIds'))).toBe(true))

    expect(asked().filter((url) => url.includes('archived'))).toEqual([])
  })
})
