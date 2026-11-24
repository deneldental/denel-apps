/**
 * Task 8.21-D2 (P2-175, P2-179) — Store → Products and today's sales draft.
 *
 * Retail stock is counted in single ITEMS now (`quantityPerPack` is always 1 on the server's answer), so the
 * gallery's "Available Items" is the product's stock less what is in today's draft, with no pack arithmetic:
 * it used to multiply the stock by the pack (60 items of a 12-pack read as 720). "Add to Sales" and the
 * panel's "+" both stop at the stock (the panel's "+" had no check at all). The panel prices every line from
 * the LIVE product list, so a price that changed after the click is the price shown and totalled; a line for
 * a product the list no longer holds keeps the price it was added at, is flagged "No longer sold", and is
 * left out of the total and of the hand-off to the daily report.
 *
 * The gallery and the panel are real; the store is the real one (the draft in `localStorage`); only the
 * toasts are stubbed.
 */
import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

import { toast } from 'sonner'
import { ProductsGallery } from '@/features/products/components/products-gallery'
import { TodaySalesPanel } from '@/features/products/components/today-sales-panel'
import { clearTodaySalesCart, todaySalesCart } from '@/features/products/hooks/use-today-sales-cart'
import type { Product } from '@/features/products/pages/columns'
import { ProductsClient } from '@/features/products/pages/products-client'
import { formatCurrency } from '@/shared/utils/currency'
import { renderWithRouter } from './_test-utils'

const KEY = 'denel.todaySalesCart.v1'
const NOT_ENOUGH = 'Insufficient stock to add another unit.'

/** A retail product as the server answers it: single items, a pack of 1. */
const product = (over: Record<string, unknown> = {}): Product =>
  ({
    id: 'p-floss',
    name: 'W10 Floss 50 m',
    sku: 'PRD-1',
    price: 1000,
    costPrice: 583,
    stockQuantity: 60,
    quantityPerPack: 1,
    reorderLevel: 10,
    sizeValue: 50,
    sizeUnit: 'm',
    image: null,
    description: null,
    ...over,
  }) as unknown as Product

const stored = () => JSON.parse(localStorage.getItem(KEY) ?? 'null')

/** Put `quantity` of a product in today's draft, as the person's "Add to Sales" clicks would. */
function inDraft(id: string, name: string, unitPrice: number, quantity: number) {
  for (let i = 0; i < quantity; i += 1) todaySalesCart.add({ productId: id, name, unitPrice })
}

beforeEach(() => {
  localStorage.clear()
  clearTodaySalesCart()
  todaySalesCart.setOwner('u1')
})
afterEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  clearTodaySalesCart()
})

describe('the gallery counts items', () => {
  it('Available Items is the stock less what the draft holds, with no pack arithmetic', () => {
    // A row that still names a pack of 12 must not make 60 items read as 720.
    const floss = product({ stockQuantity: 60, quantityPerPack: 12 })
    inDraft('p-floss', 'W10 Floss 50 m', 1000, 3)

    renderWithRouter(<ProductsGallery products={[floss]} />)

    const row = screen.getByText('Available Items:').parentElement as HTMLElement
    expect(row).toHaveTextContent('57')
    expect(row).toHaveTextContent('(3 in cart)')
    expect(row).not.toHaveTextContent('717')
  })

  it('"Add to Sales" takes the stock down one item at a time and stops at the stock', () => {
    renderWithRouter(<ProductsGallery products={[product({ stockQuantity: 2 })]} />)
    const add = () => screen.getByRole('button', { name: 'Add to Sales' })

    fireEvent.click(add())
    fireEvent.click(add())

    expect(todaySalesCart.getQuantity('p-floss')).toBe(2)
    expect(screen.getByText('Available Items:').parentElement).toHaveTextContent('0')
    expect(add()).toBeDisabled()
    // No third item goes in.
    fireEvent.click(add())
    expect(todaySalesCart.getQuantity('p-floss')).toBe(2)
  })

  it('the click handler refuses too when it is reached with the stock used up, as a stale render’s click would', () => {
    inDraft('p-floss', 'W10 Floss 50 m', 1000, 2)
    renderWithRouter(<ProductsGallery products={[product({ stockQuantity: 2 })]} />)
    const add = screen.getByRole('button', { name: 'Add to Sales' })
    expect(add).toBeDisabled()

    // The button is off, so a click never gets to the handler; call it the way a click on a render that
    // has not caught up with the stock would.
    const propsKey = Object.keys(add).find((key) => key.startsWith('__reactProps$')) as string
    ;(add as unknown as Record<string, { onClick: () => void }>)[propsKey].onClick()

    expect(toast.error).toHaveBeenCalledWith(NOT_ENOUGH)
    expect(todaySalesCart.getQuantity('p-floss')).toBe(2)
  })

  it('never reads below zero when the draft holds more than the shelf does', () => {
    // `add` takes the extra items (the gallery's button stops a person; a stock that fell after the click does not).
    inDraft('p-floss', 'W10 Floss 50 m', 1000, 5)
    renderWithRouter(<ProductsGallery products={[product({ stockQuantity: 2 })]} />)

    const row = screen.getByText('Available Items:').parentElement as HTMLElement
    expect(row).toHaveTextContent('0')
    expect(row).toHaveTextContent('(5 in cart)')
    expect(row).not.toHaveTextContent('-3')
    expect(screen.getByRole('button', { name: 'Add to Sales' })).toBeDisabled()
  })

  it('a product with no stock cannot be added', () => {
    renderWithRouter(<ProductsGallery products={[product({ stockQuantity: 0 })]} />)

    expect(screen.getByRole('button', { name: 'Add to Sales' })).toBeDisabled()
    expect(todaySalesCart.getQuantity('p-floss')).toBe(0)
  })

  it('a product with no price is refused with a sentence', () => {
    renderWithRouter(<ProductsGallery products={[product({ price: 0 })]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Add to Sales' }))

    expect(toast.error).toHaveBeenCalledWith('Product has no price. Cannot add to sales.')
    expect(todaySalesCart.getQuantity('p-floss')).toBe(0)
  })

  it('the draft line keeps the price it was added at and no cost price', () => {
    renderWithRouter(<ProductsGallery products={[product()]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Add to Sales' }))

    expect(stored().items).toEqual([
      { productId: 'p-floss', name: 'W10 Floss 50 m', unitPrice: 1000, quantity: 1 },
    ])
  })
})

describe('the panel prices the draft from the live product list', () => {
  it('shows and totals the product’s current price, not the one copied when it was added', () => {
    inDraft('p-floss', 'W10 Floss 50 m', 1000, 2)
    renderWithRouter(<TodaySalesPanel products={[product({ price: 1200 })]} />)

    expect(screen.getByText(/GH₵12\.00\s*×\s*2/)).toBeInTheDocument()
    const total = screen.getByText('Total').parentElement as HTMLElement
    expect(total).toHaveTextContent(formatCurrency(2400))
    expect(total).not.toHaveTextContent(formatCurrency(2000))
  })

  it('a price that changes while the panel is open is the price shown next', () => {
    inDraft('p-floss', 'W10 Floss 50 m', 1000, 1)
    const { rerender } = renderWithRouter(<TodaySalesPanel products={[product({ price: 1000 })]} />)
    expect(screen.getByText('Total').parentElement).toHaveTextContent(formatCurrency(1000))

    rerender(<TodaySalesPanel products={[product({ price: 1500 })]} />)

    expect(screen.getByText('Total').parentElement).toHaveTextContent(formatCurrency(1500))
  })

  it('"+" adds one item below the stock, and refreshes the price the line carries', () => {
    inDraft('p-floss', 'W10 Floss 50 m', 1000, 2)
    renderWithRouter(<TodaySalesPanel products={[product({ price: 1200, stockQuantity: 5 })]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(todaySalesCart.getQuantity('p-floss')).toBe(3)
    expect(stored().items[0]).toEqual({
      productId: 'p-floss',
      name: 'W10 Floss 50 m',
      unitPrice: 1200,
      quantity: 3,
    })
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('"+" refuses to go above the stock, with the gallery’s sentence', () => {
    inDraft('p-floss', 'W10 Floss 50 m', 1000, 2)
    renderWithRouter(<TodaySalesPanel products={[product({ stockQuantity: 2 })]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(toast.error).toHaveBeenCalledWith(NOT_ENOUGH)
    expect(todaySalesCart.getQuantity('p-floss')).toBe(2)
  })

  it('the minus button is named for what it does: Decrease above one, Remove at one', () => {
    inDraft('p-floss', 'W10 Floss 50 m', 1000, 2)
    renderWithRouter(<TodaySalesPanel products={[product()]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Decrease' }))
    expect(todaySalesCart.getQuantity('p-floss')).toBe(1)

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(todaySalesCart.getQuantity('p-floss')).toBe(0)
  })
})

describe('a product the list no longer holds', () => {
  function withAGoneProduct() {
    inDraft('p-floss', 'W10 Floss 50 m', 1000, 1)
    inDraft('p-gone', 'Old Toothpaste', 500, 2)
    renderWithRouter(<TodaySalesPanel products={[product()]} />)
    return screen.getByText('Old Toothpaste').closest('div[class*="px-4"]') as HTMLElement
  }

  it('is flagged "No longer sold" and keeps the price it was added at', () => {
    const line = withAGoneProduct()

    expect(within(line).getByText(/no longer sold/i)).toBeInTheDocument()
    expect(within(line).getByText(/GH₵5\.00\s*×\s*2/)).toBeInTheDocument()
  })

  it('is left out of the total, the count and the hand-off to the daily report', () => {
    withAGoneProduct()

    // Only the floss is counted: 1 item, GH₵10.00.
    expect(screen.getByText('Total').parentElement).toHaveTextContent(formatCurrency(1000))
    expect(screen.getByText('Total').parentElement).not.toHaveTextContent(formatCurrency(2000))
    expect(screen.getByText(/1 item ·\s*1 unit/)).toBeInTheDocument()
  })

  it('cannot be increased, but can still be taken out of the draft', () => {
    const line = withAGoneProduct()

    expect(within(line).getByRole('button', { name: 'Add' })).toBeDisabled()
    fireEvent.click(within(line).getByRole('button', { name: 'Decrease' }))
    expect(todaySalesCart.getQuantity('p-gone')).toBe(1)
  })

  it('with nothing but such lines, the hand-off to the daily report is off', () => {
    inDraft('p-gone', 'Old Toothpaste', 500, 2)
    renderWithRouter(<TodaySalesPanel products={[]} />)

    expect(screen.getByRole('button', { name: /add to daily report/i })).toBeDisabled()
  })

  it('with a listed line too, the hand-off is on', () => {
    inDraft('p-floss', 'W10 Floss 50 m', 1000, 1)
    inDraft('p-gone', 'Old Toothpaste', 500, 2)
    renderWithRouter(<TodaySalesPanel products={[product()]} />)

    expect(screen.getByRole('button', { name: /add to daily report/i })).toBeEnabled()
  })
})

// Fix round 1 (review I-2): a product list that FAILED to load is not "no products". The Products page cached a
// failed read as an empty list, so the panel called every line "No longer sold" and turned the hand-off off,
// and the daily report, opened within 30 s on that cached list, dropped every line of the draft.
describe('a product list that has not been read', () => {
  function withUnreadList() {
    inDraft('p-floss', 'W10 Floss 50 m', 1000, 2)
    inDraft('p-gauze', 'Gauze', 500, 1)
    renderWithRouter(<TodaySalesPanel products={null} />)
  }

  it('says the list could not be loaded on every line, and never "No longer sold"', () => {
    withUnreadList()

    expect(screen.getAllByText('The product list could not be loaded.')).toHaveLength(2)
    expect(screen.queryByText(/no longer sold/i)).not.toBeInTheDocument()
  })

  it('does not total at a price it has not read, and keeps the hand-off and the plus buttons off', () => {
    withUnreadList()

    expect(screen.getByText('Total').parentElement).toHaveTextContent('—')
    expect(screen.getByText('Total').parentElement).not.toHaveTextContent(formatCurrency(0))
    expect(screen.getByRole('button', { name: /add to daily report/i })).toBeDisabled()
    for (const plus of screen.getAllByRole('button', { name: 'Add' })) expect(plus).toBeDisabled()
  })

  it('still lets a line be taken out of the draft', () => {
    withUnreadList()

    fireEvent.click(screen.getAllByRole('button', { name: 'Decrease' })[0])

    expect(todaySalesCart.getQuantity('p-floss')).toBe(1)
  })
})

describe('Store → Products wires the product list into the panel', () => {
  it('the panel beside the gallery totals the draft at the gallery’s own prices', () => {
    inDraft('p-floss', 'W10 Floss 50 m', 1000, 2)

    renderWithRouter(
      <ProductsClient products={[product({ price: 1300 })]} isLocked={false} isAdmin={false} />
    )

    expect(screen.getByText('Total').parentElement).toHaveTextContent(formatCurrency(2600))
  })
})
