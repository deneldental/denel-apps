/**
 * Task 8.13 (P2-26 family) — the Receive Stock sheet opened on an item and "Discard unsaved changes?".
 *
 * The dashboard's Restock opens the sheet with the item already on its first line (`defaultItemId`).
 * The sheet counted that item as something the person had done, so Back on an untouched sheet asked
 * "Discard unsaved changes?" and the browser asked "Leave site?". The item the sheet starts with is
 * where the form begins; choosing another, or anything else, is work.
 *
 * The sheet is real. The reads and the writes are stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/inventory', () => ({
  getInventoryItems: vi.fn(),
  receiveInventory: vi.fn(),
}))
vi.mock('@/lib/actions/suppliers', () => ({ listSuppliers: vi.fn() }))
vi.mock('@/lib/actions/upload', () => ({ uploadFile: vi.fn() }))
vi.mock('@/shared/hooks/use-inventory-locations', () => ({
  useInventoryLocations: () => ({ locations: [], isLoading: false, error: null }),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { ReceiveStockSheet } from '@/features/inventory/components/receive-stock-sheet'
import { getInventoryItems } from '@/lib/actions/inventory'
import { listSuppliers } from '@/lib/actions/suppliers'
import { browserAsks } from './_browser-asks'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

beforeEach(() => {
  vi.mocked(getInventoryItems).mockResolvedValue({
    success: true,
    data: [
      { id: 'item-1', name: 'Gloves' },
      { id: 'item-2', name: 'Masks' },
    ],
  } as never)
  vi.mocked(listSuppliers).mockResolvedValue({ success: true, data: [] } as never)
})
afterEach(() => vi.resetAllMocks())

function mount(props: { defaultItemId?: string } = {}) {
  const onOpenChange = vi.fn()
  renderWithRouter(<ReceiveStockSheet open onOpenChange={onOpenChange} {...props} />)
  return { onOpenChange }
}

/** The lists have loaded: the first line's item box names the item it was opened on. */
async function loaded() {
  await waitFor(() => expect(getInventoryItems).toHaveBeenCalled())
  await waitFor(() => expect(listSuppliers).toHaveBeenCalled())
  await screen.findByText('Receive Stock', { selector: 'h2' })
}

describe('the Receive Stock sheet opened on an item', () => {
  it('a preset item alone is not changed work: Cancel closes without asking', async () => {
    const user = userEvent.setup()
    const { onOpenChange } = mount({ defaultItemId: 'item-1' })
    await loaded()
    expect(browserAsks()).toBe(false)

    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument()
  })

  it('notes typed on it are work: the browser asks, and so does Cancel', async () => {
    const user = userEvent.setup()
    const { onOpenChange } = mount({ defaultItemId: 'item-1' })
    await loaded()

    fireEvent.change(screen.getByLabelText('Notes (optional)'), { target: { value: 'Box 3' } })
    expect(browserAsks()).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('after Discard the browser does not ask, and the form starts again on the item', async () => {
    const user = userEvent.setup()
    const { onOpenChange } = mount({ defaultItemId: 'item-1' })
    await loaded()
    fireEvent.change(screen.getByLabelText('Notes (optional)'), { target: { value: 'Box 3' } })
    expect(browserAsks()).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Discard' }))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    // `open` is held true here, so the fields themselves must be what they start as: no notes, and the
    // first line back on the item (not on no item, which would read as a change).
    await waitFor(() => expect(browserAsks()).toBe(false))
    expect(screen.getByLabelText('Notes (optional)')).toHaveValue('')
  })

  it('another item than the one it was opened on is work', async () => {
    mount({ defaultItemId: 'item-1' })
    await loaded()
    expect(browserAsks()).toBe(false)

    fireEvent.click(screen.getAllByRole('combobox')[0])
    fireEvent.click(await screen.findByRole('option', { name: 'Masks' }))

    expect(browserAsks()).toBe(true)
  })

  it('opened on no item, an untouched sheet is clean as it always was', async () => {
    mount()
    await loaded()

    expect(browserAsks()).toBe(false)
  })
})
