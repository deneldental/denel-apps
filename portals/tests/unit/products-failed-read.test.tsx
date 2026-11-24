/**
 * Task 8.21-D2 fix round 1 (review I-2) — a product list that FAILED to load is an error, never "no products".
 *
 * Store → Products and Inventory → Products read the list with a plain `useQuery` whose `queryFn` answered `[]`
 * when the read failed, so the failure was cached under `queryKeys.products.list()` as a successful, empty list
 * (30 s): the Today panel called every line of the sales draft "No longer sold" and turned its hand-off off,
 * and the daily report, opened inside that window, found a list that "was read", dropped every line of the
 * draft and made the retail a known zero. Both pages now read the list with `useApiQuery`, so a failure is an
 * error in the cache; the Products page says so and the panel says "The product list could not be loaded."
 *
 * The pages are real; the reads are stubbed.
 */
import { screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/products', () => ({
  getProducts: vi.fn(),
  createProduct: vi.fn(),
  updateProduct: vi.fn(),
  deleteProduct: vi.fn(),
}))
vi.mock('@/lib/actions/settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/actions/settings')>()),
  getProductsLockStatus: vi.fn(),
}))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: [], isLoading: false, error: null }),
}))
vi.mock('@/features/products/components/single-image-upload', () => ({
  SingleImageUpload: () => null,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

import { clearTodaySalesCart, todaySalesCart } from '@/features/products/hooks/use-today-sales-cart'
import ProductsPage from '@/features/products/pages/index'
import ProductInventoryPage from '@/features/products/pages/product-inventory'
import { getProducts } from '@/lib/actions/products'
import { getProductsLockStatus } from '@/lib/actions/settings'
import { queryKeys } from '@/lib/query-keys'
import { renderWithRouter } from './_test-utils'

const LIST_FAILED = /the product list could not be loaded\./i

beforeEach(() => {
  localStorage.clear()
  clearTodaySalesCart()
  todaySalesCart.setOwner('u1')
  vi.mocked(getProductsLockStatus).mockResolvedValue({
    success: true,
    data: { isLocked: false, isAdmin: false },
  } as never)
  vi.mocked(getProducts).mockResolvedValue({ success: false, error: 'Network down' } as never)
})
afterEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  clearTodaySalesCart()
})

describe('Store → Products, the list failed to load', () => {
  function openPageWithADraft() {
    todaySalesCart.add({ productId: 'p-floss', name: 'W10 Floss 50 m', unitPrice: 1000 })
    todaySalesCart.add({ productId: 'p-floss', name: 'W10 Floss 50 m', unitPrice: 1000 })
    return renderWithRouter(<ProductsPage />)
  }

  it('says so, instead of showing an empty shelf, and the draft’s lines are not "No longer sold"', async () => {
    openPageWithADraft()

    // The page's own sentence, and the panel's, one on the line.
    await screen.findByText(/reload the page to try again/i)
    expect(screen.getByText('The product list could not be loaded.')).toBeInTheDocument()
    expect(screen.queryByText(/no longer sold/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /add to daily report/i })).toBeDisabled()
  })

  it('does not leave a failed read in the cache as an empty list', async () => {
    const { queryClient } = openPageWithADraft()
    await screen.findByText(/reload the page to try again/i)

    // What the daily report and the picker (the same key) would find: an error, not `[]`.
    expect(queryClient.getQueryData(queryKeys.products.list())).toBeUndefined()
    expect(queryClient.getQueryState(queryKeys.products.list())?.status).toBe('error')
  })

  it('a list that was read is shown as it was, with the draft priced from it', async () => {
    vi.mocked(getProducts).mockResolvedValue({
      success: true,
      data: [
        {
          id: 'p-floss',
          name: 'W10 Floss 50 m',
          sku: 'PRD-1',
          price: 1200,
          costPrice: 583,
          stockQuantity: 60,
          reorderLevel: 10,
          sizeValue: 50,
          sizeUnit: 'm',
          image: null,
          description: null,
        },
      ],
    } as never)
    openPageWithADraft()

    expect(await screen.findByText(/GH₵12\.00\s*×\s*2/)).toBeInTheDocument()
    expect(screen.queryByText(LIST_FAILED)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /add to daily report/i })).toBeEnabled()
  })
})

describe('Inventory → Products, the list failed to load', () => {
  it('says so, and does not leave a failed read in the cache as an empty list', async () => {
    const { queryClient } = renderWithRouter(<ProductInventoryPage />)

    await waitFor(() => expect(getProducts).toHaveBeenCalled())
    expect(await screen.findByText(LIST_FAILED)).toBeInTheDocument()
    expect(queryClient.getQueryData(queryKeys.products.list())).toBeUndefined()
    expect(queryClient.getQueryState(queryKeys.products.list())?.status).toBe('error')
    // No empty table is drawn as if the shelf were bare.
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('shows the table when the list was read', async () => {
    vi.mocked(getProducts).mockResolvedValue({ success: true, data: [] } as never)
    renderWithRouter(<ProductInventoryPage />)

    await waitFor(() => expect(screen.getByRole('table')).toBeInTheDocument())
    expect(screen.queryByText(LIST_FAILED)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add Product' })).toBeInTheDocument()
  })
})
