/**
 * Task 8.21-D2 (P2-175) — a retail product's stock and cost are counted in single ITEMS.
 *
 * Add Product asked for "Quantity per Pack", "Number of Packs" and "Cost Price per Pack": the price was per
 * item and the cost per pack, so a 12-pack floss at GHS 10 an item and GHS 70 a pack read as a loss of GHS 60
 * before a single sale, and a sale took whole packs off the stock. The forms now ask for the "Quantity in
 * stock" (items) and the "Cost price per item", send both as single items and never send a pack; the view
 * sheet, the detail page and the lists say items and show no pack. The product list's Profit/Loss is
 * price less cost per item.
 *
 * The sheets and pages are real; the writes, the reads and the heavy widgets are stubbed.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/products', () => ({
  createProduct: vi.fn(),
  updateProduct: vi.fn(),
  deleteProduct: vi.fn(),
}))
vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({
    rows: [
      { id: 'u1', name: 'm', displayName: 'm', colour: null, isActive: true },
      { id: 'u2', name: 'g', displayName: 'g', colour: null, isActive: true },
    ],
    isLoading: false,
    error: null,
  }),
}))
// The image box: a button that picks a new picture.
vi.mock('@/features/products/components/single-image-upload', () => ({
  SingleImageUpload: (props: { onChange: (url: string | null) => void }) => (
    <button type="button" onClick={() => props.onChange('https://img.test/new.jpg')}>
      pick a new picture
    </button>
  ),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

import { toast } from 'sonner'
import { AddProductSheet } from '@/features/products/components/add-product-sheet'
import { EditProductSheet } from '@/features/products/components/edit-product-sheet'
import { ProductList } from '@/features/products/components/product-list'
import { ViewProductSheet } from '@/features/products/components/view-product-sheet'
import type { Product } from '@/features/products/pages/columns'
import ProductDetailPage from '@/features/products/pages/product-detail'
import { createProduct, updateProduct } from '@/lib/actions/products'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

/** The walk's floss: made with a pack of 12 before, now 60 single items at GHS 5.83 each, sold at GHS 10.00. */
const floss = {
  id: 'p-floss',
  name: 'W10 Floss 50 m',
  sku: 'PRD-FLOSS',
  category: 'Retail Product',
  price: 1000,
  costPrice: 583,
  stockQuantity: 60,
  // A row from before the conversion that still names its pack: no screen may use it.
  quantityPerPack: 12,
  reorderLevel: 10,
  sizeValue: 50,
  sizeUnit: 'm',
  isLocked: false,
  image: null,
  description: null,
  createdAt: '2026-11-20T09:00:00.000Z',
  updatedAt: '2026-11-24T09:00:00.000Z',
} as unknown as Product

beforeEach(() => {
  vi.mocked(createProduct).mockResolvedValue({ success: true } as never)
  vi.mocked(updateProduct).mockResolvedValue({ success: true } as never)
})
afterEach(() => vi.resetAllMocks())

describe('Add Product', () => {
  async function openAdd() {
    renderWithRouter(<AddProductSheet />)
    fireEvent.click(screen.getByRole('button', { name: 'Add Product' }))
    await screen.findByText('Create Product')
  }

  it('has no pack field, and says what the stock and the cost mean', async () => {
    await openAdd()

    expect(screen.queryByLabelText(/pack/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/pack/i)).not.toBeInTheDocument()
    expect(screen.getByLabelText('Quantity in stock')).toBeInTheDocument()
    expect(screen.getByText('Items in stock')).toBeInTheDocument()
    expect(screen.getByLabelText(/cost price per item/i)).toBeInTheDocument()
    expect(screen.getByText('What one item costs you')).toBeInTheDocument()
    // The size of the product (value and unit) stays.
    expect(screen.getByLabelText('Product Size (Optional)')).toBeInTheDocument()
  })

  it('sends the stock and the cost as single items, and no pack', async () => {
    await openAdd()

    fireEvent.change(screen.getByLabelText('Product Name'), { target: { value: 'W10 Floss 50 m' } })
    fireEvent.change(screen.getByLabelText('Quantity in stock'), { target: { value: '60' } })
    fireEvent.change(screen.getByLabelText('Selling Price per Item (₵)'), {
      target: { value: '10' },
    })
    fireEvent.change(screen.getByLabelText(/cost price per item/i), { target: { value: '5.83' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create Product' }))

    await waitFor(() => expect(createProduct).toHaveBeenCalledTimes(1))
    const sent = vi.mocked(createProduct).mock.calls[0][0]
    expect(sent).toMatchObject({
      name: 'W10 Floss 50 m',
      price: 1000,
      costPrice: 583,
      stockQuantity: 60,
    })
    expect(sent).not.toHaveProperty('quantityPerPack')
  })

  it('refuses a stock that is not a whole number of items, and sends nothing', async () => {
    await openAdd()
    fireEvent.change(screen.getByLabelText('Product Name'), { target: { value: 'Floss' } })
    fireEvent.change(screen.getByLabelText('Selling Price per Item (₵)'), {
      target: { value: '10' },
    })

    fireEvent.change(screen.getByLabelText('Quantity in stock'), { target: { value: '5.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create Product' }))

    expect(toast.error).toHaveBeenCalledWith('Quantity in stock must be a whole number')
    expect(createProduct).not.toHaveBeenCalled()
  })

  it('refuses a stock below zero, and sends nothing', async () => {
    await openAdd()
    fireEvent.change(screen.getByLabelText('Product Name'), { target: { value: 'Floss' } })
    fireEvent.change(screen.getByLabelText('Selling Price per Item (₵)'), {
      target: { value: '10' },
    })

    fireEvent.change(screen.getByLabelText('Quantity in stock'), { target: { value: '-3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create Product' }))

    expect(toast.error).toHaveBeenCalledWith('Quantity in stock must be 0 or more')
    expect(createProduct).not.toHaveBeenCalled()
  })
})

describe('Edit Product', () => {
  function openEdit() {
    renderWithRouter(<EditProductSheet product={floss} open onOpenChange={vi.fn()} />)
  }

  it('has no pack field, and the stock and the cost are the product’s items', async () => {
    openEdit()

    // The form fills itself in once it opens for the record.
    await waitFor(() => expect(screen.getByLabelText(/cost price per item/i)).toHaveValue(5.83))
    expect(screen.getByLabelText('Quantity in stock')).toHaveValue(60)
    expect(screen.getByText('Items in stock')).toBeInTheDocument()
    expect(screen.getByText('What one item costs you')).toBeInTheDocument()
    expect(screen.queryByLabelText(/pack/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/pack/i)).not.toBeInTheDocument()
  })

  /** The sheet is open on the floss, filled in; `change` edits it, Save is pressed. What was sent: */
  async function editAndSave(change: () => unknown, props: { isAdmin?: boolean } = {}) {
    const onOpenChange = vi.fn()
    renderWithRouter(
      <EditProductSheet product={floss} open onOpenChange={onOpenChange} {...props} />
    )
    await waitFor(() => expect(screen.getByLabelText(/cost price per item/i)).toHaveValue(5.83))
    await change()
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
    return { onOpenChange }
  }
  const type = (label: string | RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  const sentFields = () => vi.mocked(updateProduct).mock.calls[0][1]

  it('sends single items on save, and never the pack the row still carries', async () => {
    await editAndSave(() => type('Quantity in stock', '55'))

    await waitFor(() => expect(updateProduct).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateProduct).mock.calls[0][0]).toBe('p-floss')
    expect(sentFields()).toEqual({ stockQuantity: 55 })
    expect(sentFields()).not.toHaveProperty('quantityPerPack')
  })

  // A sheet that was opened before a report took items off the shelf still holds the old stock. Sending it
  // back with an edit of the NAME would put the old stock over the report's deductions, with nothing to say
  // why, so a save sends only what the person changed.
  it('sends only the fields that changed: a new name carries no stock and no cost', async () => {
    await editAndSave(() => type('Product Name', 'W10 Floss 100 m'))

    await waitFor(() => expect(updateProduct).toHaveBeenCalledTimes(1))
    expect(sentFields()).toEqual({ name: 'W10 Floss 100 m' })
    expect(sentFields()).not.toHaveProperty('stockQuantity')
    expect(sentFields()).not.toHaveProperty('costPrice')
  })

  it.each([
    ['the cost of one item', /cost price per item/i, '6.00', { costPrice: 600 }],
    ['the selling price', 'Selling Price per Item (₵)', '11', { price: 1100 }],
    ['the stock', 'Quantity in stock', '0', { stockQuantity: 0 }],
  ])('%s alone is all that is sent when it alone changed', async (_what, label, value, sent) => {
    await editAndSave(() => type(label, value))

    await waitFor(() => expect(updateProduct).toHaveBeenCalledTimes(1))
    expect(sentFields()).toEqual(sent)
  })

  // Fix round 1 (review minor 1): the other half of "what changed is what is sent".
  it.each([
    ['the size', () => type('Product Size (Optional)', '75'), { sizeValue: 75 }],
    [
      'the size’s unit',
      async () => {
        fireEvent.click(screen.getByRole('combobox'))
        fireEvent.click(await screen.findByRole('option', { name: 'g' }))
      },
      { sizeUnit: 'g' },
    ],
    [
      'an expiry date (the toggle and the date)',
      async () => {
        fireEvent.click(screen.getByRole('switch', { name: 'Track an expiry date for this item' }))
        fireEvent.change(await screen.findByLabelText('Expiry date'), {
          target: { value: '2027-01-31' },
        })
      },
      { expiryDate: new Date(2027, 0, 31) },
    ],
    [
      'the picture',
      () => fireEvent.click(screen.getByRole('button', { name: 'pick a new picture' })),
      { image: 'https://img.test/new.jpg' },
    ],
  ])('%s alone is sent when it alone changed', async (_what, change, sent) => {
    await editAndSave(change)

    await waitFor(() => expect(updateProduct).toHaveBeenCalledTimes(1))
    expect(sentFields()).toEqual(sent)
  })

  it('the lock is sent when an administrator changes it, and an ordinary editor is not offered it', async () => {
    await editAndSave(() => fireEvent.click(screen.getAllByRole('switch')[0]), { isAdmin: true })

    await waitFor(() => expect(updateProduct).toHaveBeenCalledTimes(1))
    expect(sentFields()).toEqual({ isLocked: true })
    cleanup()
    renderWithRouter(<EditProductSheet product={floss} open onOpenChange={vi.fn()} />)
    expect(screen.queryByText('Lock Product')).not.toBeInTheDocument()
  })

  it('a price typed in another spelling of the same amount is no change: nothing is sent', async () => {
    // "10" for "10.00": the box differs, the amount does not, and an empty save is no request.
    const { onOpenChange } = await editAndSave(() => type('Selling Price per Item (₵)', '10'))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(updateProduct).not.toHaveBeenCalled()
  })

  it('refuses a stock that is not a whole number of items', async () => {
    openEdit()
    await waitFor(() => expect(screen.getByLabelText(/cost price per item/i)).toHaveValue(5.83))

    fireEvent.change(screen.getByLabelText('Quantity in stock'), { target: { value: '5.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    expect(toast.error).toHaveBeenCalledWith('Quantity in stock must be a whole number')
    expect(updateProduct).not.toHaveBeenCalled()
  })
})

describe('View Product', () => {
  it('shows the stock in items, no pack, and the profit per item', () => {
    renderWithRouter(<ViewProductSheet product={floss} open onOpenChange={vi.fn()} />)

    expect(screen.getByText('Stock (items)')).toBeInTheDocument()
    expect(screen.queryByText(/pack/i)).not.toBeInTheDocument()
    // 10.00 less 5.83 is a profit of 4.17 an item, 71.5 % of the cost: not a loss.
    const profit = screen.getByText('Profit / margin').parentElement as HTMLElement
    expect(profit).toHaveTextContent('+GHS 4.17 (71.5%)')
  })
})

describe('the product list and the detail page', () => {
  it('Profit/Loss is price less cost per item: a 12-pack floss at 10.00 and 5.83 an item is a profit', () => {
    renderWithRouter(<ProductList data={[floss]} onReload={vi.fn()} />)

    const row = screen.getByText('W10 Floss 50 m').closest('tr') as HTMLElement
    const cell = within(row).getByText(/4\.17/)
    expect(cell).toHaveTextContent('GH₵4.17 (71.5%)')
    expect(cell.className).toContain('text-green-600')
    expect(cell.className).not.toContain('text-destructive')
    // The stock column is the product's items, as stored.
    expect(within(row).getByText('60')).toBeInTheDocument()
  })

  it('a product sold below its cost is still shown as a loss', () => {
    const loss = { ...floss, id: 'p-loss', name: 'Loss leader', price: 500, costPrice: 700 }
    renderWithRouter(<ProductList data={[loss as unknown as Product]} onReload={vi.fn()} />)

    const row = screen.getByText('Loss leader').closest('tr') as HTMLElement
    const cell = within(row).getByText(/2\.00/)
    expect(cell.className).toContain('text-destructive')
  })

  it('the detail page says no word of packs and shows the stock', async () => {
    vi.mocked(api.get).mockResolvedValue({ success: true, data: floss } as never)

    renderWithRouter(
      <Routes>
        <Route path="/inventory/products/:id" element={<ProductDetailPage />} />
      </Routes>,
      { initialRoute: '/inventory/products/p-floss' }
    )

    await screen.findByText('Stock Qty')
    expect(screen.queryByText(/per pack/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/pack/i)).not.toBeInTheDocument()
    expect(screen.getByText('Stock Qty').nextElementSibling).toHaveTextContent('60')
  })
})
