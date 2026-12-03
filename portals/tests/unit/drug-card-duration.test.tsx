/**
 * Task 8.22-F fix round 1 (M-8) — the prescription dialog's drug card says "1 day", not "1 days".
 *
 * `DrugCard` (the card on the prescription dialog) wrote its own "<n> days" for a numeric duration, so a one-day
 * course read "1 days" there, while the printed paper and the case page's card already said "1 day" through
 * `durationText`. The card reads it through that same function now.
 */
import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/actions/drug-frequencies', () => ({
  getDrugFrequencies: vi.fn(async () => ({ success: true, data: [] })),
}))

import { DrugCard } from '@/shared/components/drug-card'

describe('the drug card’s Duration chip', () => {
  it('a one-day course reads "1 day"', () => {
    renderWithRouter(<DrugCard drug={{ medication: 'Amoxicillin 500mg', duration: '1' }} />)

    expect(screen.getByText('1 day')).toBeInTheDocument()
    expect(screen.queryByText(/1 days/)).not.toBeInTheDocument()
  })
})
