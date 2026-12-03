/**
 * Task 8.22-B fix round 1 (P2-204) — the invoice slip's Subtotal, Discount, Surcharge, Tax and Total add up,
 * the way the receipts' now do.
 *
 * The slip drew Subtotal and Discount only when the invoice had a discount, then the invoice's own Total, and
 * never a Surcharge or a Tax row: for an invoice with a surcharge or with taxes the rows above Total did not
 * add up (the Total itself was right). It now draws the rows from `receiptTotals` (the receipts' one helper):
 * Subtotal - Discount + Surcharge + Tax = Total, whatever the invoice; an invoice with nothing to break down
 * still shows just its Total.
 *
 * The sheet is real; its network calls and the print hook are stubbed.
 */
import { screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/invoices-v2', () => ({
  getInvoice: vi.fn(),
  listInvoiceLines: vi.fn(),
  voidInvoice: vi.fn(),
}))
vi.mock('@/lib/actions/branding', () => ({
  getBranding: vi.fn(async () => ({ success: true, data: { name: 'Denel Dental Clinic' } })),
}))
vi.mock('@/lib/branding-context', () => ({ useBranding: () => ({ name: 'Denel Dental Clinic' }) }))
vi.mock('@/lib/permissions-context', () => ({ usePermissions: () => ({ isAdmin: false }) }))
// One function for every render: the sheet's load effect depends on it.
const { printNow } = vi.hoisted(() => ({ printNow: vi.fn() }))
vi.mock('react-to-print', () => ({ useReactToPrint: () => printNow }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { InvoiceViewSheet } from '@/features/payments/components/invoice-view-sheet'
import { getInvoice, listInvoiceLines } from '@/lib/actions/invoices-v2'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
afterEach(() => vi.resetAllMocks())

/** An invoice's header figures as the server stores them, in pesewas. */
function serve(figures: {
  subtotal: number
  discountTotal?: number
  surchargeTotal?: number
  taxTotal?: number
  total: number
  balance?: number
}) {
  vi.mocked(getInvoice).mockResolvedValue({
    success: true,
    data: {
      id: 'inv-1',
      invoiceNumber: 'INV-0042',
      status: 'issued',
      discountTotal: 0,
      surchargeTotal: 0,
      taxTotal: 0,
      balance: figures.total,
      ...figures,
    },
  } as never)
  vi.mocked(listInvoiceLines).mockResolvedValue({
    success: true,
    data: [
      {
        id: 'l1',
        invoiceId: 'inv-1',
        lineNumber: 1,
        description: 'Scaling',
        quantity: 1,
        unitPrice: figures.subtotal,
        discountAmount: figures.discountTotal ?? 0,
        lineSubtotal: figures.subtotal,
        lineTotal: figures.total,
      },
    ],
  } as never)
}

async function mount() {
  renderWithRouter(
    <InvoiceViewSheet open onOpenChange={() => {}} invoiceId="inv-1" patientName="Ama Mensah" />
  )
  await screen.findByText('Scaling')
}

/**
 * The value on the totals row with this label, or null when there is no such row. The lines table has
 * header cells called "Discount" and "Total" too: the totals rows are the label spans followed by a value.
 */
function totalsRow(label: string): string | null {
  const span = screen
    .queryAllByText(label)
    .find((el) => el.tagName === 'SPAN' && el.nextElementSibling?.tagName === 'SPAN')
  return span?.nextElementSibling?.textContent ?? null
}

/** "GHS 1,035.00" and "−GHS 25.00" (the slip's own minus sign) as pesewas. */
function pesewas(text: string | null): number {
  if (text === null) throw new Error('no such row')
  const negative = text.startsWith('−') || text.startsWith('-')
  return Math.round(Number(text.replace(/[^0-9.]/g, '')) * 100) * (negative ? -1 : 1)
}

/** What the rows between Subtotal and Total add up to. */
function sumOfRows(): number {
  let sum = pesewas(totalsRow('Subtotal'))
  for (const label of ['Discount', 'Surcharge', 'Tax']) {
    const value = totalsRow(label)
    if (value !== null) sum += label === 'Discount' ? -Math.abs(pesewas(value)) : pesewas(value)
  }
  return sum
}

describe('an invoice with a discount', () => {
  it('shows Subtotal 550.00, Discount −25.00 and Total 525.00, as it always did', async () => {
    serve({ subtotal: 55000, discountTotal: 2500, total: 52500 })
    await mount()

    expect(totalsRow('Subtotal')).toBe('GHS 550.00')
    expect(totalsRow('Discount')).toBe('−GHS 25.00')
    expect(totalsRow('Total')).toBe('GHS 525.00')
    expect(totalsRow('Surcharge')).toBeNull()
    expect(totalsRow('Tax')).toBeNull()
    expect(sumOfRows()).toBe(pesewas(totalsRow('Total')))
  })
})

describe('an invoice with a surcharge (no row for it before)', () => {
  it('shows Subtotal 500.00, Surcharge 25.00 and Total 525.00: they add up', async () => {
    serve({ subtotal: 50000, surchargeTotal: 2500, total: 52500 })
    await mount()

    expect(totalsRow('Subtotal')).toBe('GHS 500.00')
    expect(totalsRow('Surcharge')).toBe('GHS 25.00')
    expect(totalsRow('Total')).toBe('GHS 525.00')
    expect(totalsRow('Discount')).toBeNull()
    expect(sumOfRows()).toBe(pesewas(totalsRow('Total')))
  })
})

describe('an invoice with taxes (no row for them before)', () => {
  it('with a discount: Subtotal, Discount, Tax and Total add up', async () => {
    // 1,000.00 less 10 % is 900.00; 15 % tax on it is 135.00; the invoice totals 1,035.00.
    serve({ subtotal: 100000, discountTotal: 10000, taxTotal: 13500, total: 103500 })
    await mount()

    expect(totalsRow('Subtotal')).toBe('GHS 1,000.00')
    expect(totalsRow('Discount')).toBe('−GHS 100.00')
    expect(totalsRow('Tax')).toBe('GHS 135.00')
    expect(totalsRow('Total')).toBe('GHS 1,035.00')
    expect(sumOfRows()).toBe(pesewas(totalsRow('Total')))
  })

  it('with no discount: Subtotal, Tax and Total add up', async () => {
    serve({ subtotal: 100000, taxTotal: 15000, total: 115000 })
    await mount()

    expect(totalsRow('Subtotal')).toBe('GHS 1,000.00')
    expect(totalsRow('Tax')).toBe('GHS 150.00')
    expect(totalsRow('Total')).toBe('GHS 1,150.00')
    expect(totalsRow('Discount')).toBeNull()
    expect(sumOfRows()).toBe(pesewas(totalsRow('Total')))
  })
})

// Fix round 2 (M-5): the slip's header carries the invoice's own discount and surcharge, and the invoice maths
// is `total = subtotal + surcharge - discount + tax`. Netted, an invoice with BOTH printed only their
// difference; it now prints the header's own figures whenever they make the total, and nets when they do not
// or when the row carries no surcharge figure.
describe('an invoice with a discount and a surcharge', () => {
  it('shows the header’s own figures, not their difference, and the rows add up', async () => {
    serve({ subtotal: 50000, discountTotal: 5000, surchargeTotal: 2000, total: 47000 })
    await mount()

    expect(totalsRow('Subtotal')).toBe('GHS 500.00')
    expect(totalsRow('Discount')).toBe('−GHS 50.00')
    expect(totalsRow('Surcharge')).toBe('GHS 20.00')
    expect(totalsRow('Total')).toBe('GHS 470.00')
    expect(sumOfRows()).toBe(pesewas(totalsRow('Total')))
  })

  it('with taxes too, each row is the header’s own', async () => {
    // 1,000.00 less 100.00 plus 20.00 is 920.00; 15 % tax on it is 138.00 (not worked out here): 1,058.00.
    serve({
      subtotal: 100000,
      discountTotal: 10000,
      surchargeTotal: 2000,
      taxTotal: 13800,
      total: 105800,
    })
    await mount()

    expect(totalsRow('Discount')).toBe('−GHS 100.00')
    expect(totalsRow('Surcharge')).toBe('GHS 20.00')
    expect(totalsRow('Tax')).toBe('GHS 138.00')
    expect(sumOfRows()).toBe(pesewas(totalsRow('Total')))
  })

  it('nets them when the row carries no surcharge figure at all', async () => {
    serve({ subtotal: 50000, discountTotal: 5000, surchargeTotal: undefined, total: 47000 })
    await mount()

    expect(totalsRow('Discount')).toBe('−GHS 30.00')
    expect(totalsRow('Surcharge')).toBeNull()
    expect(totalsRow('Total')).toBe('GHS 470.00')
    expect(sumOfRows()).toBe(pesewas(totalsRow('Total')))
  })

  it('nets them when the header figures do not make the total', async () => {
    // 500.00 - 50.00 + 20.00 is 470.00, not the 480.00 the invoice says.
    serve({ subtotal: 50000, discountTotal: 5000, surchargeTotal: 2000, total: 48000 })
    await mount()

    expect(totalsRow('Discount')).toBe('−GHS 20.00')
    expect(totalsRow('Surcharge')).toBeNull()
    expect(totalsRow('Total')).toBe('GHS 480.00')
    expect(sumOfRows()).toBe(pesewas(totalsRow('Total')))
  })
})

describe('an invoice with nothing to break down', () => {
  it('still shows just its Total, with no Subtotal row', async () => {
    serve({ subtotal: 22000, total: 22000 })
    await mount()

    expect(totalsRow('Total')).toBe('GHS 220.00')
    expect(totalsRow('Subtotal')).toBeNull()
    expect(totalsRow('Discount')).toBeNull()
    expect(totalsRow('Surcharge')).toBeNull()
    expect(totalsRow('Tax')).toBeNull()
  })

  it('an old invoice that never stored a subtotal does not invent a surcharge out of its total', async () => {
    serve({ subtotal: 0, total: 22000 })
    await mount()

    expect(totalsRow('Total')).toBe('GHS 220.00')
    expect(totalsRow('Subtotal')).toBeNull()
    expect(totalsRow('Surcharge')).toBeNull()
  })

  // Fix round 2 (M-4): the guard is now the helper's ("figures unknown": a subtotal of 0 or less beside a total
  // above zero), so it holds with taxes on the row and with header figures that would otherwise be used; the
  // slip's Total is always the invoice's own, never the helper's older sum.
  it('the same invoice with a tax or a header discount shows no breakdown and its own Total', async () => {
    serve({ subtotal: 0, taxTotal: 1000, discountTotal: 500, total: 22000 })
    await mount()

    expect(totalsRow('Total')).toBe('GHS 220.00')
    expect(totalsRow('Subtotal')).toBeNull()
    expect(totalsRow('Discount')).toBeNull()
    expect(totalsRow('Surcharge')).toBeNull()
    expect(totalsRow('Tax')).toBeNull()
  })

  it('Paid and Balance Due are unchanged', async () => {
    serve({ subtotal: 55000, discountTotal: 2500, total: 52500, balance: 20000 })
    await mount()

    expect(totalsRow('Paid')).toBe('GHS 325.00')
    expect(totalsRow('Balance Due')).toBe('GHS 200.00')
  })
})
