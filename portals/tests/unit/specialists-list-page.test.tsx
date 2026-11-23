/**
 * Specialists list — showing inactive specialists.
 *
 * Deactivating someone only helps if you can find them again: reactivation
 * happens on their page, and the list used to hide inactive rows and refuse to
 * open them. Two things are pinned here: the toggle brings them back AND makes
 * them openable, and the inactive-inclusive query lives under its own key —
 * the invoice composer, kiosk and service pages share the plain list key and
 * must never be handed inactive doctors.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SpecialistsPage from '@/features/specialists/pages/index'
import type { Specialist } from '@/lib/actions/specialists'
import { queryKeys } from '@/lib/query-keys'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/actions/specialists', () => ({
  listSpecialists: vi.fn(),
  createSpecialist: vi.fn(),
  listSpecialtyOptions: vi.fn().mockResolvedValue({ data: [] }),
}))
vi.mock('@/lib/permissions-context', () => ({ useCan: vi.fn().mockReturnValue(false) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { listSpecialists, listSpecialtyOptions } from '@/lib/actions/specialists'

const mockList = vi.mocked(listSpecialists)
const mockOptions = vi.mocked(listSpecialtyOptions)

const row = (over: Partial<Specialist>): Specialist => ({
  id: 'x',
  name: 'x',
  specialty: null,
  profileImage: null,
  contactEmail: null,
  contactPhone: null,
  tin: null,
  specialistType: 'internal',
  userId: null,
  defaultCommissionRate: 0,
  withholdingTaxRate: 0,
  payoutMethod: null,
  payoutAccountDetails: null,
  gcalCalendarId: null,
  isActive: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
})

const ACTIVE = row({ id: 'a-1', name: 'Dr Active' })
const INACTIVE = row({ id: 'i-1', name: 'Dr Retired', isActive: false })

/** The backend hides inactive rows unless asked; the mock does the same. */
function backend() {
  mockList.mockImplementation(async (opts) => ({
    success: true,
    data: opts?.includeInactive ? [ACTIVE, INACTIVE] : [ACTIVE],
    error: undefined,
  }))
}

function renderPage() {
  return renderWithRouter(
    <Routes>
      <Route path="/" element={<SpecialistsPage />} />
      <Route path="/specialists/:id" element={<div>detail page</div>} />
    </Routes>
  )
}

afterEach(() => vi.clearAllMocks())

describe('Specialists list — inactive specialists', () => {
  it('hides inactive specialists by default and asks the API for active ones only', async () => {
    backend()
    renderPage()

    expect(await screen.findByText('Dr Active')).toBeInTheDocument()
    expect(screen.queryByText('Dr Retired')).not.toBeInTheDocument()
    expect(mockList).toHaveBeenCalledWith({ includeInactive: false })
  })

  it('"Show inactive" brings them back, marked inactive', async () => {
    const user = userEvent.setup()
    backend()
    renderPage()
    await screen.findByText('Dr Active')

    await user.click(screen.getByRole('switch', { name: /show inactive/i }))

    expect(await screen.findByText('Dr Retired')).toBeInTheDocument()
    expect(mockList).toHaveBeenCalledWith({ includeInactive: true })
    expect(screen.getByText('inactive')).toBeInTheDocument()
  })

  // The dead end this fixes: an inactive row used to ignore clicks, so a
  // deactivated specialist could never be opened — and so never reactivated.
  it('lets an inactive specialist be opened, so they can be reactivated', async () => {
    const user = userEvent.setup()
    backend()
    renderPage()
    await screen.findByText('Dr Active')
    await user.click(screen.getByRole('switch', { name: /show inactive/i }))

    await user.click(await screen.findByText('Dr Retired'))

    await waitFor(() => expect(screen.getByText('detail page')).toBeInTheDocument())
  })

  it('hides them again when the toggle is turned off', async () => {
    const user = userEvent.setup()
    backend()
    renderPage()
    await screen.findByText('Dr Active')
    const toggle = screen.getByRole('switch', { name: /show inactive/i })

    await user.click(toggle)
    await screen.findByText('Dr Retired')
    await user.click(toggle)

    await waitFor(() => expect(screen.queryByText('Dr Retired')).not.toBeInTheDocument())
  })
})

// P1-18: the list printed the stored key (`general_dentistry`) where the picker said
// "General Dentistry". The lookup lists active rows only, so a retired key needs a readable
// fallback rather than the raw code.
describe('Specialists list — the specialty', () => {
  const withSpecialty = (specialty: string) => {
    mockList.mockResolvedValue({
      success: true,
      data: [row({ id: 'a-1', name: 'Dr Active', specialty })],
      error: undefined,
    })
  }

  afterEach(() => mockOptions.mockResolvedValue({ data: [] } as never))

  it('shows the display name, never the code', async () => {
    withSpecialty('general_dentistry')
    // A name the code alone could not produce, so the page must have read it from the lookup.
    mockOptions.mockResolvedValue({
      success: true,
      data: [{ id: 's-1', name: 'general_dentistry', displayName: 'General & Family Dentistry' }],
    })
    renderPage()

    expect(await screen.findByText('General & Family Dentistry')).toBeInTheDocument()
    expect(screen.queryByText('general_dentistry')).not.toBeInTheDocument()
    expect(screen.queryByText('General Dentistry')).not.toBeInTheDocument()
  })

  it('falls back to a readable name for a retired specialty', async () => {
    withSpecialty('oral_surgery')
    // The lookup no longer lists it (retired), so the page has only the stored key to go on.
    mockOptions.mockResolvedValue({
      success: true,
      data: [{ id: 's-1', name: 'general_dentistry', displayName: 'General & Family Dentistry' }],
    })
    renderPage()

    expect(await screen.findByText('Oral Surgery')).toBeInTheDocument()
    expect(screen.queryByText('oral_surgery')).not.toBeInTheDocument()
  })

  it('still says so when a specialist has no specialty', async () => {
    withSpecialty('')
    renderPage()

    expect(await screen.findByText('Specialisation not set')).toBeInTheDocument()
  })
})

// P1-17b: the intro set "external specialists are visiting providers paid on commission" against
// internal ones, as if the clinic's own doctors earned none. Every doctor earns commission on the
// services they perform; the type says only whether they work for the clinic and may hold a login.
describe('Specialists list — the intro', () => {
  it('says every specialist is paid commission, not only the external ones', async () => {
    backend()
    renderPage()
    await screen.findByText('Dr Active')

    const intro = screen.getByText(/Every clinical provider\./)
    expect(intro).toHaveTextContent(
      'Internal specialists work for the clinic and can hold a portal login; external specialists are visiting providers. All specialists are paid commission on the services they perform.'
    )
    expect(intro.textContent).not.toMatch(/paid on commission/i)
  })

  it('shows a rate of 0 as no default rate, not as no commission at all', async () => {
    backend()
    renderPage()

    expect(await screen.findByText('no default')).toBeInTheDocument()
    expect(screen.queryByText('none')).not.toBeInTheDocument()
  })
})

// Fix batch F1, UX-6: a failed read toasted, then fell through to "No specialists yet" with an
// Add button — as if the clinic had no doctors.
describe('Specialists list — when it does not load', () => {
  it('says so and offers to try again, instead of "No specialists yet"', async () => {
    const user = userEvent.setup()
    mockList.mockResolvedValue({ success: false, data: [], error: 'boom' })
    renderPage()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Could not load the specialists.')
    expect(screen.queryByText('No specialists yet')).not.toBeInTheDocument()

    backend()
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))

    expect(await screen.findByText('Dr Active')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('an empty list that did load still says there are no specialists', async () => {
    mockList.mockResolvedValue({ success: true, data: [], error: undefined })
    renderPage()

    expect(await screen.findByText('No specialists yet')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('specialists query keys', () => {
  it('keeps the inactive-inclusive list out of the key other screens share', () => {
    expect(queryKeys.specialists.listWithInactive()).not.toEqual(queryKeys.specialists.list())
  })

  // Invalidating `list()` after a deactivate must refresh the inclusive list
  // too — TanStack matches by prefix, so `list()` has to be a prefix of it.
  it('stays under list() so invalidating the plain list refreshes it as well', () => {
    const plain = queryKeys.specialists.list()
    expect(queryKeys.specialists.listWithInactive().slice(0, plain.length)).toEqual([...plain])
  })
})
