/**
 * Task 8.11 (flow 2.19) — the Accept Payment card grid while Insurance is switched off.
 *
 * Insurance is not used at the clinic at go-live, so its card is not offered until an administrator
 * switches it on in Settings → Module Visibility (no deploy). The card FAILS CLOSED: it is absent while
 * the setting is loading or could not be read. The cards sit in one row from md up, so the column count
 * follows the number of cards: two, three or four.
 *
 * The grid is real; the one hook it asks is stubbed.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const insurance = vi.hoisted(() => ({ on: false }))
vi.mock('@/shared/hooks/use-insurance-enabled', () => ({
  useInsuranceEnabled: () => insurance.on,
}))

import { AcceptPaymentCardGrid } from '@/features/payments/components/accept-payment-card-grid'

afterEach(() => {
  insurance.on = false
})

/** The row of cards and the titles in it, in order. */
function mount(props: Partial<React.ComponentProps<typeof AcceptPaymentCardGrid>> = {}) {
  const onSelect = vi.fn()
  const { container } = render(<AcceptPaymentCardGrid onSelect={onSelect} {...props} />)
  const grid = container.firstElementChild as HTMLElement
  const titles = [...grid.querySelectorAll('[role="button"] > div.font-medium')].map(
    (el) => el.textContent
  )
  return { onSelect, grid, titles }
}

const columns = (grid: HTMLElement) => grid.className.match(/md:grid-cols-\d/g)

describe('the Accept Payment card grid', () => {
  it('no Insurance card while off; the grid has the right column count', () => {
    insurance.on = false

    // The usual: two cards, so two columns (three would leave an empty third of the row).
    const usual = mount()
    expect(usual.titles).toEqual(['One-time payment', 'Payment plan'])
    expect(screen.queryByText('Insurance')).not.toBeInTheDocument()
    expect(columns(usual.grid)).toEqual(['md:grid-cols-2'])

    // At check-in the "No payment" card joins: three cards, three columns.
    const checkIn = mount({ includeNoPayment: true })
    expect(checkIn.titles).toEqual(['One-time payment', 'Payment plan', 'No payment'])
    expect(columns(checkIn.grid)).toEqual(['md:grid-cols-3'])

    // A visit that already has an invoice: "Pay invoice" replaces One-time, and the count is unchanged.
    const invoice = mount({
      invoice: { id: 'inv-1', invoiceNumber: 'INV-2026-00007', balance: 15000 },
    })
    expect(invoice.titles).toEqual(['Pay invoice INV-2026-00007', 'Payment plan'])
    expect(columns(invoice.grid)).toEqual(['md:grid-cols-2'])
  })

  it('the card is back when on', () => {
    insurance.on = true

    const usual = mount()
    expect(usual.titles).toEqual(['One-time payment', 'Payment plan', 'Insurance'])
    expect(columns(usual.grid)).toEqual(['md:grid-cols-3'])

    const checkIn = mount({ includeNoPayment: true })
    expect(checkIn.titles).toEqual(['One-time payment', 'Payment plan', 'Insurance', 'No payment'])
    expect(columns(checkIn.grid)).toEqual(['md:grid-cols-4'])

    // The card still opens the claim, as it always did.
    fireEvent.click(screen.getAllByText('Insurance')[0] as HTMLElement)
    expect(usual.onSelect).toHaveBeenCalledWith('insurance')
  })

  it('shows the card with its words when on, and never offers a card that is not there to choose', () => {
    insurance.on = true
    const { onSelect } = mount()
    expect(screen.getByText('Covered by an insurance company')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Payment plan'))
    expect(onSelect).toHaveBeenCalledWith('plan')
    expect(onSelect).not.toHaveBeenCalledWith('insurance')
  })
})
