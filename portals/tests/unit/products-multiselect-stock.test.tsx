/**
 * Task 8.21-D2 (P2-175, P2-177) — the daily report's "Products sold" picker knows the stock.
 *
 * The picker let a quantity go to any number, so a report could name more items than the shelf held and the
 * server then refused the whole day. It now limits each quantity to the product's stock (a number of single
 * items), marks a product with no stock "Out of stock" and does not let it be added, and shows a line whose
 * product the list no longer holds as "No longer sold" with a way to take it out (the server refuses such a
 * report with a sentence that tells the person to remove it, so the line must be reachable).
 *
 * The picker is real; the product list is stubbed.
 */
import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/products', () => ({ getProducts: vi.fn() }))

import { getProducts } from '@/lib/actions/products'
import { ProductsMultiSelect } from '@/shared/components/ui/products-multiselect'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const product = (id: string, name: string, stockQuantity: number) => ({
  id,
  name,
  sku: `SKU-${id}`,
  category: 'Retail Product',
  price: 1000,
  stockQuantity,
})

beforeEach(() => {
  vi.mocked(getProducts).mockResolvedValue({
    success: true,
    data: [
      product('floss', 'Floss', 5),
      product('gauze', 'Gauze', 0),
      product('brush', 'Brush', 2),
    ],
  } as never)
})
afterEach(() => vi.resetAllMocks())

/** The picker, opened, with its list read. */
async function openPicker(value: Array<{ id: string; quantity: number }> = []) {
  const onChange = vi.fn()
  renderWithRouter(<ProductsMultiSelect value={value} onChange={onChange} />)
  fireEvent.click(screen.getByRole('combobox'))
  await screen.findByRole('checkbox', { name: 'Select Floss' })
  return { onChange }
}

describe('the stock in the list', () => {
  it('says how many items each product has, and marks one with none "Out of stock"', async () => {
    await openPicker()

    expect(screen.getByText('5 in stock')).toBeInTheDocument()
    expect(screen.getByText('2 in stock')).toBeInTheDocument()
    expect(screen.getByText('Out of stock')).toBeInTheDocument()
    expect(screen.queryByText('0 in stock')).not.toBeInTheDocument()
  })

  it('a product with no stock cannot be added', async () => {
    const { onChange } = await openPicker()
    const gauze = screen.getByRole('checkbox', { name: 'Select Gauze' })

    expect(gauze).toBeDisabled()
    fireEvent.click(gauze)

    expect(onChange).not.toHaveBeenCalled()
  })

  it('a product with stock is added with a quantity of one', async () => {
    const { onChange } = await openPicker()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Floss' }))

    expect(onChange).toHaveBeenCalledWith([{ id: 'floss', quantity: 1 }])
  })

  it('a selected product that has run out can still be taken out', async () => {
    const { onChange } = await openPicker([{ id: 'gauze', quantity: 1 }])
    const gauze = screen.getByRole('checkbox', { name: 'Select Gauze' })

    expect(gauze).toBeEnabled()
    fireEvent.click(gauze)

    expect(onChange).toHaveBeenCalledWith([])
  })
})

describe('the quantity', () => {
  it('goes up one item at a time below the stock', async () => {
    const { onChange } = await openPicker([{ id: 'floss', quantity: 2 }])

    fireEvent.click(screen.getByRole('button', { name: 'Add one Floss' }))

    expect(onChange).toHaveBeenCalledWith([{ id: 'floss', quantity: 3 }])
  })

  it('stops at the stock: the plus button is off and a click changes nothing', async () => {
    const { onChange } = await openPicker([{ id: 'brush', quantity: 2 }])
    const plus = screen.getByRole('button', { name: 'Add one Brush' })

    expect(plus).toBeDisabled()
    fireEvent.click(plus)

    expect(onChange).not.toHaveBeenCalled()
  })

  it('comes down from above the stock to the stock, never below one', async () => {
    // Stock fell after the line was made: 5 asked, 2 on the shelf.
    const { onChange } = await openPicker([{ id: 'brush', quantity: 5 }])

    fireEvent.click(screen.getByRole('button', { name: 'Remove one Brush' }))

    expect(onChange).toHaveBeenCalledWith([{ id: 'brush', quantity: 2 }])
  })

  it('does not go below one', async () => {
    const { onChange } = await openPicker([{ id: 'floss', quantity: 1 }])

    fireEvent.click(screen.getByRole('button', { name: 'Remove one Floss' }))

    expect(onChange).toHaveBeenCalledWith([{ id: 'floss', quantity: 1 }])
  })
})

describe('a line whose product the list no longer holds', () => {
  it('is shown as "No longer sold" and can be taken out', async () => {
    const { onChange } = await openPicker([
      { id: 'floss', quantity: 1 },
      { id: 'gone', quantity: 2 },
    ])
    const trigger = screen.getByRole('combobox')

    expect(within(trigger).getByText(/no longer sold \(2\)/i)).toBeInTheDocument()
    fireEvent.click(
      within(trigger).getByRole('button', { name: 'Remove the product that is no longer sold' })
    )

    expect(onChange).toHaveBeenCalledWith([{ id: 'floss', quantity: 1 }])
  })

  it('is not shown while the list has not been read: nothing says it is gone yet', async () => {
    vi.mocked(getProducts).mockReturnValue(new Promise(() => {}) as never)
    renderWithRouter(
      <ProductsMultiSelect value={[{ id: 'floss', quantity: 1 }]} onChange={vi.fn()} />
    )

    expect(screen.queryByText(/no longer sold/i)).not.toBeInTheDocument()
  })
})
