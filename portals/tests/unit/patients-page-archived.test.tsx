/**
 * Task 8.10 (P2-31, with flow 2.01's carried-over search text) — the Archived tab on Patient Records.
 *
 * The walk found the Archived tab empty for the receptionist and the register blamed a missing
 * permission. Nothing withheld archived patients from her then (`GET /api/patients?archived=true` needed
 * only `patients:read`). The tab was empty because switching to it changed only `?view=`: the search text
 * typed on the Active tab, and the tag chips picked there, stayed and filtered the archived list to
 * nothing, and the empty list said only "No archived patients.". Switching tab now clears the search box,
 * the value already waiting out its 300 ms debounce, and `tagIds` in the address, and an empty list
 * says whether a search or a tag is the reason.
 *
 * Task 8.20-B3 (the owner's decision of 2026-11-23: an archived patient is visible only to an
 * Administrator; the server answers anyone else `403 ADMINISTRATOR_ONLY` for `?archived=true`). The
 * behaviour above is the ADMINISTRATOR's, so the page now runs as one by default. For anyone else no tab bar
 * is drawn (follow-up 1: not even a lone "Active" tab) and the view is the Active list whatever the address
 * says: a hand-typed `?view=archived` never asks for archived patients.
 *
 * The page and its table are real; the network and the sheets are stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/patients', () => ({
  getPatientsPage: vi.fn(),
  archivePatient: vi.fn(),
  unarchivePatient: vi.fn(),
  permanentlyDeletePatient: vi.fn(),
}))
// Who is signed in: an administrator unless a test says otherwise (`beforeEach` puts it back).
const session = vi.hoisted(() => ({ isAdmin: true, isLoading: false }))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({
    isLoading: session.isLoading,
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
import { getPatientsPage } from '@/lib/actions/patients'
import { renderWithRouter } from './_test-utils'

const searchBox = () =>
  screen.getByPlaceholderText('Search by name, ID, phone…') as HTMLInputElement

/** The address the page is on, so a test can read what the tab change did to it. */
function Address() {
  const { search } = useLocation()
  return <output data-testid="address">{search}</output>
}
const address = () => screen.getByTestId('address').textContent ?? ''

function renderPage(initialRoute = '/patients') {
  renderWithRouter(
    <>
      <PatientsPage />
      <Address />
    </>,
    { initialRoute }
  )
}

/** The Radix tab is opened by a mouse-down, as in the ledger's tests. */
const openTab = (name: string) =>
  fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 })

/** Every list read the page has made so far, as the filters it asked for. */
const reads = () =>
  vi
    .mocked(getPatientsPage)
    .mock.calls.map(([filters]) => filters as { q?: string; tagIds?: string[]; archived?: boolean })

beforeEach(() => {
  session.isAdmin = true
  session.isLoading = false
  vi.mocked(getPatientsPage).mockResolvedValue({
    success: true,
    data: [],
    total: 0,
    tagCounts: [],
  } as never)
})
afterEach(() => vi.resetAllMocks())

describe('switching to the Archived tab', () => {
  it('switching to Archived clears the search box and sends no q', async () => {
    renderPage()
    await userEvent.setup().type(searchBox(), 'dan')
    // The search has been sent (after its 300 ms wait), so the Active list was filtered by it.
    await waitFor(() => expect(reads().some((r) => r.q === 'dan' && !r.archived)).toBe(true))

    openTab('Archived')

    await waitFor(() => expect(address()).toContain('view=archived'))
    expect(searchBox().value).toBe('')
    // The archived list is asked for with no search text, at once: it never waits out the old
    // debounce, and it is never asked for with the text that was typed on the other tab.
    await waitFor(() => expect(reads().some((r) => r.archived === true)).toBe(true))
    expect(
      reads()
        .filter((r) => r.archived === true)
        .every((r) => r.q === undefined)
    ).toBe(true)
    // Past the old debounce: nothing sends the old text late.
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(
      reads()
        .filter((r) => r.archived === true)
        .every((r) => r.q === undefined)
    ).toBe(true)
  })

  it('…drops tagIds from the URL', async () => {
    renderPage('/patients?tagIds=t-1')
    // The chip is picked on the Active tab, and the Active list asks for it.
    await waitFor(() => expect(reads().some((r) => r.tagIds?.[0] === 't-1')).toBe(true))
    expect(screen.getByRole('button', { name: /ortho/i })).toHaveAttribute('aria-pressed', 'true')

    openTab('Archived')

    await waitFor(() => expect(address()).toContain('view=archived'))
    expect(address()).not.toContain('tagIds')
    await waitFor(() => expect(reads().some((r) => r.archived === true)).toBe(true))
    expect(
      reads()
        .filter((r) => r.archived === true)
        .every((r) => r.tagIds === undefined)
    ).toBe(true)
    expect(screen.getByRole('button', { name: /ortho/i })).toHaveAttribute('aria-pressed', 'false')
  })

  it('goes back to Active clean too: the text typed on the Archived tab does not follow', async () => {
    renderPage('/patients?view=archived')
    await screen.findByText('No archived patients.')
    await userEvent.setup().type(searchBox(), 'kofi')
    await screen.findByText('No archived patients match your search.')

    openTab('Active')

    await waitFor(() => expect(address()).not.toContain('view=archived'))
    expect(searchBox().value).toBe('')
  })
})

describe('an empty Archived list', () => {
  it("an empty list with a filter says 'match your search'; without one 'No archived patients.'", async () => {
    renderPage('/patients?view=archived')

    // Nothing asked for: there are simply no archived patients.
    expect(await screen.findByText('No archived patients.')).toBeInTheDocument()
    expect(screen.queryByText(/match your search/)).not.toBeInTheDocument()

    // A search is the reason now.
    await userEvent.setup().type(searchBox(), 'zzz')
    expect(await screen.findByText('No archived patients match your search.')).toBeInTheDocument()
    expect(screen.queryByText('No archived patients.')).not.toBeInTheDocument()

    // A tag is a filter too.
    await userEvent.setup().clear(searchBox())
    await screen.findByText('No archived patients.')
    fireEvent.click(screen.getByRole('button', { name: /ortho/i }))
    expect(await screen.findByText('No archived patients match your search.')).toBeInTheDocument()
  })

  it('leaves the Active list’s own sentence alone', async () => {
    renderPage('/patients')

    expect(await screen.findByText('No patients found.')).toBeInTheDocument()
  })
})

// Final-fix V-6 (final review R3 #1): the page never read `isError`, so a failed
// `GET /api/patients?archived=true` fell back to an empty list and the table drew the exact false-empty
// sentence of P2-31 — "No archived patients." — for a list that was never read. A list that could not be
// read now says so, with a Retry that asks again, in both tabs.
describe('a list that could not be read (V-6)', () => {
  const FAILED = { success: false, error: 'Failed to load', data: [], total: 0, tagCounts: [] }
  const COULD_NOT_LOAD = 'Could not load patients. Try again.'

  it('the Archived tab says it could not load, with a Retry, and never "No archived patients."', async () => {
    vi.mocked(getPatientsPage).mockResolvedValue(FAILED as never)

    renderPage('/patients?view=archived')

    const message = await screen.findByText(COULD_NOT_LOAD)
    expect(message).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.queryByText('No archived patients.')).not.toBeInTheDocument()
    expect(screen.queryByText(/match your search/)).not.toBeInTheDocument()
    // Inline error text uses the readable red, never the button red.
    expect(message.className.split(/\s+/)).toContain('text-destructive-text')
    expect(message.className.split(/\s+/)).not.toContain('text-destructive')
  })

  it('the Active tab says the same instead of "No patients found."', async () => {
    vi.mocked(getPatientsPage).mockResolvedValue(FAILED as never)

    renderPage('/patients')

    expect(await screen.findByText(COULD_NOT_LOAD)).toBeInTheDocument()
    expect(screen.queryByText('No patients found.')).not.toBeInTheDocument()
  })

  it('a request that fails outright (no answer at all) says it too', async () => {
    vi.mocked(getPatientsPage).mockRejectedValue(new Error('Network down'))

    renderPage('/patients?view=archived')

    expect(await screen.findByText(COULD_NOT_LOAD)).toBeInTheDocument()
    expect(screen.queryByText('No archived patients.')).not.toBeInTheDocument()
  })

  it('Retry reads the list again, and a list that is really empty then says so', async () => {
    vi.mocked(getPatientsPage).mockResolvedValueOnce(FAILED as never)
    renderPage('/patients?view=archived')
    await screen.findByText(COULD_NOT_LOAD)
    const readsBefore = vi.mocked(getPatientsPage).mock.calls.length

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    // The second read succeeds with nothing in it (the beforeEach answer): now it IS empty.
    expect(await screen.findByText('No archived patients.')).toBeInTheDocument()
    expect(vi.mocked(getPatientsPage).mock.calls.length).toBeGreaterThan(readsBefore)
    expect(screen.queryByText(COULD_NOT_LOAD)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })

  it('a list that is read successfully and is empty still says "No archived patients."', async () => {
    renderPage('/patients?view=archived')

    expect(await screen.findByText('No archived patients.')).toBeInTheDocument()
    expect(screen.queryByText(COULD_NOT_LOAD)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })
})

// Task 8.20-B3: an archived patient is the administrator's. The tab bar exists to reach the Archived list, so
// it is drawn for an administrator only (follow-up 1: for anyone else there is no bar at all, not even a lone
// "Active" tab that suggests a feature that is not theirs), and the list the page asks the server for follows
// the role, not just the address.
describe('who may see the Archived tab (8.20-B3)', () => {
  // A NEW element for every render: React skips a re-render of the very same element object, and the
  // last two tests change who is signed in and render again.
  const page = () => (
    <>
      <PatientsPage />
      <Address />
    </>
  )

  it('an administrator gets the tab bar with both tabs', async () => {
    renderPage()

    expect(await screen.findByRole('tablist')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Archived' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Active' })).toHaveAttribute('data-state', 'active')
  })

  it('anyone else gets no tab bar at all: no Active tab either, and the list still renders', async () => {
    session.isAdmin = false

    renderPage()

    // The list has been read and drawn, so the bar's absence is not just "not yet".
    expect(await screen.findByText('No patients found.')).toBeInTheDocument()
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(screen.queryByRole('tab', { name: 'Active' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Archived' })).not.toBeInTheDocument()
    // Everything else on the page is where it was: the heading, the search box and the table.
    expect(screen.getByRole('heading', { name: 'Patient Records' })).toBeInTheDocument()
    expect(searchBox()).toBeInTheDocument()
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(reads().length).toBeGreaterThan(0)
    expect(reads().every((r) => !r.archived)).toBe(true)
  })

  it('a hand-typed ?view=archived shows the Active list and never asks for archived patients', async () => {
    session.isAdmin = false

    renderPage('/patients?view=archived')

    // The Active list's own sentence, never "No archived patients.": the server would answer a person
    // who is not an administrator 403 for that list, so the page does not ask.
    expect(await screen.findByText('No patients found.')).toBeInTheDocument()
    expect(screen.queryByText('No archived patients.')).not.toBeInTheDocument()
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()

    // A search and a tag are the other ways the list is asked for again: still the Active list.
    await userEvent.setup().type(searchBox(), 'dan')
    await waitFor(() => expect(reads().some((r) => r.q === 'dan')).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: /ortho/i }))
    await waitFor(() => expect(reads().some((r) => r.tagIds?.[0] === 't-1')).toBe(true))
    expect(reads().every((r) => !r.archived)).toBe(true)
  })

  it('asks for nothing while the role is unknown, then for the archived list as an administrator', async () => {
    // Permissions still loading: `isAdmin` reads false. The address says Archived, but that is not an
    // answer to "may this person see it", so nothing is asked yet.
    session.isLoading = true
    session.isAdmin = false
    const { rerender } = renderWithRouter(page(), { initialRoute: '/patients?view=archived' })
    expect(reads()).toEqual([])

    // The role arrives and it is the administrator's: the address is honoured.
    session.isLoading = false
    session.isAdmin = true
    rerender(page())

    await waitFor(() => expect(reads().some((r) => r.archived === true)).toBe(true))
    expect(await screen.findByText('No archived patients.')).toBeInTheDocument()
  })

  it('…and a person who turns out not to be one is never asked for the archived list', async () => {
    session.isLoading = true
    session.isAdmin = false
    const { rerender } = renderWithRouter(page(), { initialRoute: '/patients?view=archived' })
    expect(reads()).toEqual([])

    // The role arrives and it is not the administrator's.
    session.isLoading = false
    rerender(page())

    expect(await screen.findByText('No patients found.')).toBeInTheDocument()
    expect(reads().length).toBeGreaterThan(0)
    expect(reads().every((r) => !r.archived)).toBe(true)
  })
})
