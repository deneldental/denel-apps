/**
 * Task 8.21-D2 (P2-178) — Inventory → Add Item does not offer the Retail Product category.
 *
 * "Retail Product" is a category whose `purpose` is `product`. Add Item makes a consumable with no price, so an
 * item filed under it never reached the Store, and the person found out at the till. Only Add Product makes a
 * sellable item, so the Add Item category list leaves out every category whose purpose is `product` and a
 * sentence under the field points to Products.
 *
 * The sheet is real; the lookups, the supplier and location reads and the write are stubbed.
 */
import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const categories = vi.hoisted(() => [
  {
    id: 'c1',
    name: 'General',
    displayName: null,
    colour: null,
    isActive: true,
    purpose: 'consumable',
  },
  {
    id: 'c2',
    name: 'Retail Product',
    displayName: null,
    colour: null,
    isActive: true,
    purpose: 'product',
  },
  {
    id: 'c3',
    name: 'Medication',
    displayName: null,
    colour: null,
    isActive: true,
    purpose: 'medication',
  },
  { id: 'c4', name: 'Lab Supply', displayName: null, colour: null, isActive: true, purpose: 'lab' },
  // A category made by hand has no purpose: it is offered.
  { id: 'c5', name: 'Sundries', displayName: null, colour: null, isActive: true, purpose: null },
  // The purpose is compared as a word, not as a spelling.
  {
    id: 'c6',
    name: 'Shop Floor',
    displayName: null,
    colour: null,
    isActive: true,
    purpose: ' Product ',
  },
])
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: (type: string) => ({
    rows: type === 'categories' ? categories : [],
    isLoading: false,
    error: null,
  }),
}))
vi.mock('@/lib/actions/inventory', () => ({ createInventoryItem: vi.fn() }))
vi.mock('@/lib/actions/suppliers', () => ({
  listSuppliers: vi.fn().mockResolvedValue({ success: true, data: [] }),
}))
vi.mock('@/shared/hooks/use-inventory-locations', () => ({
  useInventoryLocations: () => ({ locations: [], isLoading: false, error: null }),
}))
vi.mock('@/features/products/components/single-image-upload', () => ({
  SingleImageUpload: () => null,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { AddInventorySheet } from '@/features/inventory/components/add-inventory-sheet'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
afterEach(() => vi.clearAllMocks())

async function openCategoryList() {
  renderWithRouter(<AddInventorySheet />)
  fireEvent.click(screen.getByRole('button', { name: 'Add Item' }))
  const category = await screen.findByLabelText('Category')
  fireEvent.click(category)
  return (await screen.findAllByRole('option')).map((o) => o.textContent)
}

describe('Add Item: the category list', () => {
  it('leaves out every category whose purpose is product, and offers the rest', async () => {
    const offered = await openCategoryList()

    expect(offered).toEqual(['General', 'Medication', 'Lab Supply', 'Sundries'])
    expect(offered).not.toContain('Retail Product')
    expect(offered).not.toContain('Shop Floor')
  })

  it('says under the field where retail products are added', async () => {
    renderWithRouter(<AddInventorySheet />)
    fireEvent.click(screen.getByRole('button', { name: 'Add Item' }))

    expect(await screen.findByText('Retail products are added under Products.')).toBeInTheDocument()
  })
})
