/**
 * Task 8.16 (P2-18): a specialist's page shows the registration number the prescriptions print.
 *
 * The Identity card is where an administrator checks that the number is there. It reads like the
 * other fields: the number when there is one, an em dash ("not entered yet") when there is not.
 */
import { screen } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SpecialistDetailPage from '@/features/specialists/pages/detail'
import type { Specialist } from '@/lib/actions/specialists'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/actions/specialists', () => ({ getSpecialist: vi.fn() }))
vi.mock('@/lib/actions/specialist-payouts', () => ({
  getSpecialistBalance: vi.fn(async () => ({ success: true, data: null })),
  listSpecialistCommissions: vi.fn(async () => ({ success: true, data: [] })),
  createPayout: vi.fn(),
  postPayout: vi.fn(),
}))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({ hasPermission: () => true }),
}))
vi.mock('@/features/specialists/specialty-label', () => ({
  useSpecialtyLabel: () => (specialty: string | null) => specialty ?? '',
}))
// The other tabs and sheets are not what is under test.
vi.mock('@/features/specialists/components/specialist-status-button', () => ({
  SpecialistStatusButton: () => null,
}))
vi.mock('@/features/specialists/components/edit-specialist-sheet', () => ({
  EditSpecialistSheet: () => null,
}))
vi.mock('@/features/specialists/components/calendar-link-tab', () => ({
  CalendarLinkTab: () => null,
}))
vi.mock('@/features/specialists/components/specialist-access-step', () => ({
  SpecialistAccessStep: () => null,
}))
vi.mock('@/features/specialists/components/commission-step', () => ({
  CommissionStep: () => null,
}))
vi.mock('@/shared/components/payment-method-select', () => ({
  PaymentMethodSelect: () => null,
}))

import { getSpecialist } from '@/lib/actions/specialists'

const specialist = (over: Partial<Specialist> = {}): Specialist => ({
  id: 'spec-1',
  name: 'Dr Jemima Adabor',
  specialty: null,
  profileImage: null,
  contactEmail: 'jemima@clinic.test',
  contactPhone: '0244000111',
  tin: null,
  specialistType: 'internal',
  userId: null,
  defaultCommissionRate: 10,
  withholdingTaxRate: 5,
  payoutMethod: null,
  payoutAccountDetails: null,
  gcalCalendarId: null,
  isActive: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
})

function open(s: Specialist) {
  vi.mocked(getSpecialist).mockResolvedValue({ success: true, data: s } as never)
  renderWithRouter(
    <Routes>
      <Route path="/specialists/:id" element={<SpecialistDetailPage />} />
    </Routes>,
    { initialRoute: '/specialists/spec-1' }
  )
}

/** The value printed under a labelled field of the Identity card. */
const valueUnder = (label: string) =>
  screen.getByRole('heading', { name: label }).nextElementSibling as HTMLElement

afterEach(() => vi.clearAllMocks())

describe('the Identity card of a specialist', () => {
  it('shows the registration number', async () => {
    open(specialist({ registrationNumber: 'MDC/12345' }))

    await screen.findByRole('heading', { name: 'Registration number' })
    expect(valueUnder('Registration number')).toHaveTextContent('MDC/12345')
  })

  it('reads an em dash when it has not been entered yet', async () => {
    open(specialist({ registrationNumber: null }))
    await screen.findByRole('heading', { name: 'Registration number' })
    expect(valueUnder('Registration number')).toHaveTextContent('—')
  })

  it('reads an em dash from an older response that has no such field at all', async () => {
    open(specialist())
    await screen.findByRole('heading', { name: 'Registration number' })
    expect(valueUnder('Registration number')).toHaveTextContent('—')
  })

  it('shows it beside the other identity fields', async () => {
    open(specialist({ registrationNumber: 'MDC/12345' }))

    await screen.findByRole('heading', { name: 'Registration number' })
    for (const label of ['Full name', 'Email', 'Phone', 'Type']) {
      expect(screen.getByRole('heading', { name: label })).toBeInTheDocument()
    }
  })
})
