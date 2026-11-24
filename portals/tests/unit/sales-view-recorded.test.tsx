/**
 * Task 8.21-D2 (P2-175) — Store → Sales Reports shows the stored profit and when each sale was RECORDED.
 *
 *  - Profit and loss are the sale's own stored `profit`: nothing is worked out again in the browser from the
 *    unit price and a cost (the stored cost of a sale made with a pack was per pack, and a profit worked out
 *    from it read as a loss for a profitable sale; the server restates the stored rows, the page only reads).
 *  - The "Time" column showed 12:00 AM for every sale, because a sale's date is the report's midnight. The
 *    column is "Recorded" and shows when the sale was written (`createdAt`, the moment the report was
 *    submitted): the time, and the date too when that is not the sale's own day (a late report).
 *  - A draft sale's quantity is counted in items.
 *
 * The page is real; the sales read is stubbed.
 */
import { fireEvent, screen, within } from '@testing-library/react'
import { format } from 'date-fns'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/sales', () => ({
  getDailySales: vi.fn(),
  updateSale: vi.fn(),
  deleteSale: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { SalesView } from '@/features/products/components/sales-view'
import { getDailySales } from '@/lib/actions/sales'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.resetAllMocks())

/** The report's midnight is the sale's date; the report was submitted in the afternoon. */
const SALE_DATE = '2026-11-24T00:00:00.000Z'
const RECORDED = '2026-11-24T14:15:00.000Z'

const row = (id: string, over: Record<string, unknown> = {}) => ({
  sale: {
    id,
    itemId: 'p-floss',
    quantity: 3,
    unitPrice: 1000,
    costPrice: 583,
    totalAmount: 3000,
    profit: 1251,
    saleDate: SALE_DATE,
    createdAt: RECORDED,
    status: 'submitted',
    ...over,
  },
  product: { name: 'W10 Floss 50 m' },
})

function showSales(rows: unknown[], props: { readOnly?: boolean } = { readOnly: true }) {
  vi.mocked(getDailySales).mockResolvedValue({ success: true, data: rows } as never)
  renderWithRouter(<SalesView initialDate="2026-11-24" {...props} />)
}

const dataRow = async (name = 'W10 Floss 50 m') =>
  (await screen.findByText(name)).closest('tr') as HTMLElement

describe('the Recorded column', () => {
  it('is headed "Recorded", not "Time"', async () => {
    showSales([row('s1')])
    await dataRow()

    expect(screen.getByRole('columnheader', { name: 'Recorded' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Time' })).not.toBeInTheDocument()
  })

  it('shows when the sale was recorded, not the report’s midnight', async () => {
    showSales([row('s1')])
    const line = await dataRow()

    expect(within(line).getByText(format(new Date(RECORDED), 'h:mm a'))).toBeInTheDocument()
    // The old column read the sale's own date: 12:00 AM wherever the report's midnight falls.
    expect(within(line).queryByText(format(new Date(SALE_DATE), 'h:mm a'))).not.toBeInTheDocument()
  })

  it('names the day too when the sale was recorded on another day than its own (a late report)', async () => {
    const nextDay = '2026-11-25T09:30:00.000Z'
    showSales([row('s1', { createdAt: nextDay })])
    const line = await dataRow()

    expect(within(line).getByText(format(new Date(nextDay), 'MMM d, h:mm a'))).toBeInTheDocument()
  })
})

describe('profit and loss are the stored ones', () => {
  it('a sale’s profit is its stored profit, whatever cost the row carries', async () => {
    // A stale per-pack cost (7000) beside a profitable stored profit: price less this cost would be -18000.
    showSales([row('s1', { costPrice: 7000, profit: 1251 })])
    const line = await dataRow()

    expect(within(line).getByText('+GH₵12.51')).toBeInTheDocument()
    expect(within(line).queryByText(/-GH₵/)).not.toBeInTheDocument()
  })

  it('the day’s cards add up the stored profits: no loss on a profitable day', async () => {
    showSales([
      row('s1', { profit: 1251 }),
      row('s2', { profit: 417, quantity: 1, totalAmount: 1000 }),
    ])
    expect(await screen.findAllByText('W10 Floss 50 m')).toHaveLength(2)

    const card = (title: string) =>
      screen.getByText(title).closest('div[class*="rounded"]') as HTMLElement
    expect(card('Total Profit')).toHaveTextContent('GH₵16.68')
    expect(card('Total Loss')).toHaveTextContent('GH₵0.00')
  })

  it('a stored loss is still a loss', async () => {
    showSales([row('s1', { profit: -500, totalAmount: 1000, quantity: 1 })])
    await dataRow()

    expect(screen.getByText('Total Loss').closest('div[class*="rounded"]')).toHaveTextContent(
      'GH₵5.00'
    )
  })
})

describe('a draft sale’s quantity', () => {
  it('is edited in items', async () => {
    showSales([row('s1', { status: 'draft' })], { readOnly: false })
    await dataRow()

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))

    expect(await screen.findByLabelText('Quantity (items)')).toBeInTheDocument()
    expect(screen.queryByText(/packs/i)).not.toBeInTheDocument()
  })
})
