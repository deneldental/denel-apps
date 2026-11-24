/**
 * Task 8.21-D2 (P2-177, P2-178) — the Low Stock card's restock reaches a retail product's stock.
 *
 * The restock sheet sent `inventoryId: null` for a product, on the comment "product IDs must not be sent as
 * inventoryId (FK references inventory only)". That key was dropped in migration 0102: `inventoryId` is a soft
 * reference to `items.id` now, and the low-stock row's `id` IS the item's own id, so a retail restock sent no
 * id and was kept in the report as "applied" without ever reaching stock. The sheet sends the item's id for a
 * product as for any item (the product's storage location stays empty: a product has none).
 *
 * The sheet is real; the write and the storage-location read are stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/reports', () => ({ addRestockDraft: vi.fn() }))
vi.mock('@/shared/hooks/use-inventory-locations', () => ({
  useInventoryLocations: () => ({ locations: [], isLoading: false, error: null }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { RestockSheet } from '@/features/dashboard/components/restock-sheet'
import type { LowStockItem } from '@/features/dashboard/types'
import { addRestockDraft } from '@/lib/actions/reports'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
afterEach(() => vi.resetAllMocks())

/** A row of the Low Stock card: its `id` is the item's own id, whichever kind it is. */
const lowStock = (over: Partial<LowStockItem>): LowStockItem => ({
  id: 'item-1',
  name: 'Item',
  stockQuantity: 3,
  reorderLevel: 10,
  unit: null,
  type: 'inventory',
  ...over,
})

async function restock(item: LowStockItem, quantity: string) {
  vi.mocked(addRestockDraft).mockResolvedValue({ success: true } as never)
  const onSuccess = vi.fn()
  renderWithRouter(<RestockSheet item={item} open onOpenChange={vi.fn()} onSuccess={onSuccess} />)
  fireEvent.change(screen.getByLabelText('Quantity to add'), { target: { value: quantity } })
  fireEvent.click(screen.getByRole('button', { name: "Add to today's report" }))
  await waitFor(() => expect(addRestockDraft).toHaveBeenCalledTimes(1))
  return { onSuccess }
}

describe('the restock sheet', () => {
  it('sends a retail product’s own item id, so the restock reaches its stock', async () => {
    const floss = lowStock({ id: 'items-floss-uuid', name: 'W10 Floss 50 m', type: 'product' })

    const { onSuccess } = await restock(floss, '36')

    expect(addRestockDraft).toHaveBeenCalledWith({
      inventoryId: 'items-floss-uuid',
      inventoryType: 'product',
      name: 'W10 Floss 50 m',
      quantityAdded: 36,
      location: null,
    })
    await waitFor(() => expect(onSuccess).toHaveBeenCalled())
  })

  it('sends an inventory item’s id as it always did', async () => {
    const gloves = lowStock({ id: 'items-gloves-uuid', name: 'Gloves', type: 'inventory' })

    await restock(gloves, '5')

    expect(addRestockDraft).toHaveBeenCalledWith({
      inventoryId: 'items-gloves-uuid',
      inventoryType: 'inventory',
      name: 'Gloves',
      quantityAdded: 5,
      location: null,
    })
  })

  it('an item of any other kind the card lists is restocked by its id too', async () => {
    // The card's `type` is the item's source ("item" for one made another way): it is not a product.
    const other = lowStock({ id: 'items-other-uuid', name: 'Cotton rolls', type: 'item' })

    await restock(other, '2')

    expect(addRestockDraft).toHaveBeenCalledWith(
      expect.objectContaining({ inventoryId: 'items-other-uuid', inventoryType: 'inventory' })
    )
  })
})
