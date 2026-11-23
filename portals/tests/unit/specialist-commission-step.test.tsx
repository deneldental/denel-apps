/**
 * The Commission tab's terms card on a specialist's page (walk problems P1-17 and P1-17b).
 *
 * With no default rate it said "This specialist does not receive commission. (Internal specialists
 * are typically paid via payroll, not commission.)". Neither is true in this clinic: every doctor
 * earns commission on the services they perform, and a doctor with no default rate still earns it on
 * any service that sets a rate for them. Whether the card says the doctor "earns commission" stays a
 * function of the rate alone, never of the type.
 */
import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CommissionStep } from '@/features/specialists/components/commission-step'
import type { Specialist } from '@/lib/actions/specialists'
import { renderWithRouter } from './_test-utils'

const NO_DEFAULT_SENTENCE =
  'No default commission rate is set. This specialist earns commission only on services that set a rate for them. Use Edit to set a default.'

const specialist = (over: Partial<Specialist> = {}): Specialist => ({
  id: 'sp-1',
  name: 'Mathias Elorm',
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

describe('CommissionStep', () => {
  it.each([
    'internal',
    'external',
  ] as const)('a rate of 0 shows the new sentence for an internal and an external specialist, and never mentions payroll (%s)', (specialistType) => {
    const { container } = renderWithRouter(
      <CommissionStep specialist={specialist({ specialistType })} canEdit onEdit={vi.fn()} />
    )

    expect(screen.getByText(NO_DEFAULT_SENTENCE)).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/payroll/i)
    expect(container.textContent).not.toMatch(/does not receive commission/i)
  })

  it('shows the default rate, whatever the type', () => {
    for (const specialistType of ['internal', 'external'] as const) {
      const { container, unmount } = renderWithRouter(
        <CommissionStep
          specialist={specialist({ specialistType, defaultCommissionRate: 40 })}
          canEdit={false}
          onEdit={vi.fn()}
        />
      )
      expect(screen.getByText('40%')).toBeInTheDocument()
      expect(container.textContent).not.toMatch(/No default commission rate/i)
      expect(container.textContent).not.toMatch(/payroll/i)
      unmount()
    }
  })

  it('does not point at an Edit button that someone without the right cannot see', () => {
    renderWithRouter(<CommissionStep specialist={specialist()} canEdit={false} onEdit={vi.fn()} />)

    expect(screen.getByText(/No default commission rate is set\./)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument()
    expect(screen.queryByText(/Use Edit/)).not.toBeInTheDocument()
  })
})
