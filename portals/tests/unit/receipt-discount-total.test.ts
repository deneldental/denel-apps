/**
 * Task 8.22-B (P2-204, owner decision B-4) — the PRINTED receipt's Subtotal / Discount / Taxes / Total, and its
 * footer.
 *
 * Seen live at Confirm & pay for an estimate with a 10 % discount on one line: the lines read GHS 300.00 and
 * GHS 225.00 (after the discount) but "Subtotal GHS 550.00", "Total GHS 550.00", then "PAID GHS 525.00" and
 * "Balance GHS 0.00". Subtotal was the sum of the invoices' pre-discount subtotals and Total was
 * `subtotal + taxes`, so a discount was in none of the rows. The server already sends the invoice's own total
 * on every allocation (`invoiceTotal`); the receipt now prints it, with a Discount row between Subtotal and
 * Taxes, so the rows read as a sum: Subtotal - Discount + Taxes = Total.
 *
 * The footer used to say "Please Note that Payments Made are Non-refundable." beside a deposit refund that
 * works. The owner decided (2026-12-03) to remove the sentence from every receipt for now.
 *
 * `generateReceipt` writes an HTML document into a window; it is handed a stand-in and read back as text.
 * The on-screen slip is pinned in `receipt-slip-discount-total.test.tsx`.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/branding', () => ({
  getBranding: vi.fn(async () => ({
    success: true,
    data: { name: 'Denel Dental Clinic', phones: [], address: '', website: '' },
  })),
}))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))

import { generateReceipt } from '@/shared/utils/receipt'

type ReceiptData = Parameters<typeof generateReceipt>[0]
type Allocation = NonNullable<ReceiptData['allocations']>[number]

const base: ReceiptData = {
  patientName: 'Ama Mensah',
  amountPaid: 52500,
  balance: 0,
  paymentType: 'cash',
  paymentFor: 'Scaling, Fluoride',
  clinicName: 'Denel Dental Clinic',
  generatedAt: '2026-12-03T10:00:00Z',
  methods: [{ method: 'cash', amount: 52500, reference: null, paymentNumber: 'PMT-2026-000001' }],
}

/** An invoice's allocation as the server builds it: the invoice's own figures, in pesewas. */
function invoice(figures: {
  subtotal: number | null
  taxes?: number | null
  total: number | null
  number?: string
}): Allocation {
  return {
    invoiceNumber: figures.number ?? 'INV-2026-000007',
    invoiceTotal: figures.total,
    invoiceSubtotal: figures.subtotal,
    invoiceTaxTotal: figures.taxes === undefined ? 0 : figures.taxes,
    amountApplied: figures.total ?? 0,
    remainingBalance: 0,
    status: 'paid',
    treatments: ['Scaling', 'Fluoride'],
    items: [
      { name: 'Scaling', cost: 30000 },
      { name: 'Fluoride', cost: 22500 },
    ],
  }
}

/** Print `data` into a stand-in window and return the document it wrote. */
function printed(data: Partial<ReceiptData>): string {
  let html = ''
  const win = {
    document: { open: vi.fn(), write: (s: string) => (html += s), close: vi.fn() },
  } as unknown as Window
  generateReceipt({ ...base, ...data }, false, win)
  return html
}

/** The text of the amount on the row with this label, or null when the receipt has no such row. */
function rowValue(html: string, label: string): string | null {
  const match = html.match(
    new RegExp(`<span class="label">${label}:</span>\\s*<span>([^<]*)</span>`)
  )
  return match ? match[1] : null
}

/** "GHS 1,035.00" and "-GHS 25.00" as pesewas (-2500 for the second). */
function pesewas(text: string | null): number {
  if (text === null) throw new Error('no such row')
  const negative = text.startsWith('-')
  const cedis = Number(text.replace(/[^0-9.]/g, ''))
  return Math.round(cedis * 100) * (negative ? -1 : 1)
}

describe('a receipt for an invoice with a discount (P2-204)', () => {
  const html = printed({
    allocations: [invoice({ subtotal: 55000, taxes: 0, total: 52500 })],
  })

  it('prints Subtotal 550.00, a Discount row of 25.00, Total 525.00 and PAID 525.00', () => {
    expect(rowValue(html, 'Subtotal')).toBe('GHS 550.00')
    expect(rowValue(html, 'Discount')).toBe('-GHS 25.00')
    expect(rowValue(html, 'Total')).toBe('GHS 525.00')
    expect(html).toMatch(/PAID:<\/span>\s*<span>GHS 525\.00/)
  })

  it('reads as a sum: Subtotal - Discount + Taxes = Total', () => {
    const subtotal = pesewas(rowValue(html, 'Subtotal'))
    const discount = pesewas(rowValue(html, 'Discount')) // already negative
    const taxes = pesewas(rowValue(html, 'Taxes'))
    expect(subtotal + discount + taxes).toBe(pesewas(rowValue(html, 'Total')))
  })

  it('puts the Discount row between Subtotal and Taxes', () => {
    expect(html).toMatch(/Subtotal:[\s\S]*Discount:[\s\S]*Taxes:[\s\S]*Total:/)
  })
})

describe('a receipt for an invoice with no discount', () => {
  const html = printed({
    amountPaid: 25000,
    allocations: [invoice({ subtotal: 25000, taxes: 0, total: 25000 })],
  })

  it('has no Discount row and no Surcharge row, and the figures are as before', () => {
    expect(html).not.toContain('Discount:')
    expect(html).not.toContain('Surcharge:')
    expect(rowValue(html, 'Subtotal')).toBe('GHS 250.00')
    expect(rowValue(html, 'Taxes')).toBe('GHS 0.00')
    expect(rowValue(html, 'Total')).toBe('GHS 250.00')
  })
})

describe('taxes and a discount together', () => {
  // 1,000.00 less 10 % is 900.00; 15 % tax on it is 135.00; the invoice totals 1,035.00.
  const html = printed({
    amountPaid: 103500,
    allocations: [invoice({ subtotal: 100000, taxes: 13500, total: 103500 })],
  })

  it('prints each row for what it is, and they add up', () => {
    expect(rowValue(html, 'Subtotal')).toBe('GHS 1,000.00')
    expect(rowValue(html, 'Discount')).toBe('-GHS 100.00')
    expect(rowValue(html, 'Taxes')).toBe('GHS 135.00')
    expect(rowValue(html, 'Total')).toBe('GHS 1,035.00')
    const sum =
      pesewas(rowValue(html, 'Subtotal')) +
      pesewas(rowValue(html, 'Discount')) +
      pesewas(rowValue(html, 'Taxes'))
    expect(sum).toBe(pesewas(rowValue(html, 'Total')))
  })
})

describe('a payment that settled two invoices', () => {
  it('adds the invoices up: one discounted, one not', () => {
    const html = printed({
      amountPaid: 72500,
      allocations: [
        invoice({ number: 'INV-2026-000007', subtotal: 55000, total: 52500 }),
        invoice({ number: 'INV-2026-000008', subtotal: 20000, total: 20000 }),
      ],
    })

    expect(rowValue(html, 'Subtotal')).toBe('GHS 750.00')
    expect(rowValue(html, 'Discount')).toBe('-GHS 25.00')
    expect(rowValue(html, 'Total')).toBe('GHS 725.00')
  })

  it('adds the discounts of both invoices', () => {
    const html = printed({
      amountPaid: 80500,
      allocations: [
        invoice({ number: 'INV-2026-000007', subtotal: 55000, total: 52500 }),
        invoice({ number: 'INV-2026-000008', subtotal: 30000, total: 29000 }),
      ],
    })

    expect(rowValue(html, 'Subtotal')).toBe('GHS 850.00')
    expect(rowValue(html, 'Discount')).toBe('-GHS 35.00')
    expect(rowValue(html, 'Total')).toBe('GHS 815.00')
  })
})

describe('an older receipt whose allocation has no invoice total', () => {
  it('falls back to Subtotal + Taxes, with no Discount row', () => {
    const html = printed({
      allocations: [invoice({ subtotal: 55000, taxes: 5000, total: null })],
    })

    expect(html).not.toContain('Discount:')
    expect(rowValue(html, 'Subtotal')).toBe('GHS 550.00')
    expect(rowValue(html, 'Taxes')).toBe('GHS 50.00')
    expect(rowValue(html, 'Total')).toBe('GHS 600.00')
  })

  it('falls back when only one of two allocations carries its total', () => {
    const html = printed({
      allocations: [
        invoice({ number: 'INV-2026-000007', subtotal: 55000, total: 52500 }),
        invoice({ number: 'INV-2026-000008', subtotal: 20000, total: null }),
      ],
    })

    expect(html).not.toContain('Discount:')
    expect(rowValue(html, 'Subtotal')).toBe('GHS 750.00')
    expect(rowValue(html, 'Total')).toBe('GHS 750.00')
  })
})

describe('an invoice with a surcharge', () => {
  // The same invoice maths has a surcharge: total = subtotal + surcharge - discount + tax. A receipt whose
  // total is above subtotal + taxes still has to add up, so the extra is its own row, never a Discount.
  it('prints a Surcharge row, no Discount row, and the rows add up', () => {
    const html = printed({
      amountPaid: 52500,
      allocations: [invoice({ subtotal: 50000, taxes: 0, total: 52500 })],
    })

    expect(html).not.toContain('Discount:')
    expect(rowValue(html, 'Surcharge')).toBe('GHS 25.00')
    expect(rowValue(html, 'Total')).toBe('GHS 525.00')
    const sum =
      pesewas(rowValue(html, 'Subtotal')) +
      pesewas(rowValue(html, 'Surcharge')) +
      pesewas(rowValue(html, 'Taxes'))
    expect(sum).toBe(pesewas(rowValue(html, 'Total')))
  })
})

// Fix round 2 (M-5): the invoices were netted TOGETHER, so a 25.00 discount on one and a 10.00 surcharge on
// another printed "Discount -15.00" and nothing else (and equal ones printed neither row). Each invoice is
// now netted on its own, so both rows show, and the rows still add up.
describe('a payment that settled one invoice with a discount and one with a surcharge', () => {
  const html = printed({
    amountPaid: 73500,
    allocations: [
      invoice({ number: 'INV-2026-000007', subtotal: 55000, total: 52500 }),
      invoice({ number: 'INV-2026-000008', subtotal: 20000, total: 21000 }),
    ],
  })

  it('prints a Discount row of 25.00 and a Surcharge row of 10.00, not their difference', () => {
    expect(rowValue(html, 'Subtotal')).toBe('GHS 750.00')
    expect(rowValue(html, 'Discount')).toBe('-GHS 25.00')
    expect(rowValue(html, 'Surcharge')).toBe('GHS 10.00')
    expect(rowValue(html, 'Total')).toBe('GHS 735.00')
  })

  it('reads as a sum: Subtotal - Discount + Surcharge + Taxes = Total', () => {
    const sum =
      pesewas(rowValue(html, 'Subtotal')) +
      pesewas(rowValue(html, 'Discount')) + // already negative
      pesewas(rowValue(html, 'Surcharge')) +
      pesewas(rowValue(html, 'Taxes'))
    expect(sum).toBe(pesewas(rowValue(html, 'Total')))
  })

  it('does not erase equal and opposite figures', () => {
    const equal = printed({
      amountPaid: 20000,
      allocations: [
        invoice({ number: 'INV-2026-000007', subtotal: 10000, total: 9000 }),
        invoice({ number: 'INV-2026-000008', subtotal: 10000, total: 11000 }),
      ],
    })

    expect(rowValue(equal, 'Discount')).toBe('-GHS 10.00')
    expect(rowValue(equal, 'Surcharge')).toBe('GHS 10.00')
  })
})

// Fix round 2 (M-4): the server sends `Number(inv.subtotal ?? 0)`, so an invoice that never stored a subtotal
// reaches the receipt as 0 beside a total above zero. Read as figures that is a surcharge as large as the whole
// total; it is "figures unknown", the same as a null, and the receipt falls back to its older sum.
describe('an invoice that never stored a subtotal (it arrives as 0)', () => {
  const html = printed({
    allocations: [invoice({ subtotal: 0, taxes: 0, total: 52500 })],
  })

  it('invents no Surcharge and no Discount row out of its total', () => {
    expect(html).not.toContain('Surcharge:')
    expect(html).not.toContain('Discount:')
  })

  it('prints exactly the rows a null subtotal prints: the older sum, never worked out from the total', () => {
    const unknown = printed({
      allocations: [invoice({ subtotal: null, taxes: 0, total: 52500 })],
    })

    for (const label of ['Subtotal', 'Taxes', 'Total']) {
      expect(rowValue(html, label)).toBe(rowValue(unknown, label))
    }
    expect(html).toMatch(/PAID:<\/span>\s*<span>GHS 525\.00/)
  })
})

describe('a one-time payment that paid no invoice', () => {
  it('still prints no Subtotal, Discount, Taxes or Total', () => {
    const html = printed({
      allocations: [
        {
          invoiceNumber: '',
          invoiceTotal: null,
          invoiceSubtotal: null,
          invoiceTaxTotal: null,
          amountApplied: 20000,
          remainingBalance: null,
          status: null,
          items: [{ name: 'Scaling', cost: 20000 }],
        },
      ],
    })

    expect(html).not.toContain('Subtotal:')
    expect(html).not.toContain('Discount:')
    expect(html).not.toContain('Taxes:')
  })
})

describe('the footer (owner decision of 2026-12-03)', () => {
  const html = printed({
    allocations: [invoice({ subtotal: 55000, taxes: 0, total: 52500 })],
  })

  it('no longer says that payments made are non-refundable', () => {
    expect(html).not.toMatch(/non-refundable/i)
    expect(html).not.toContain('Payments Made')
  })

  it('keeps the thanks line and the QR code, with no empty block between them', () => {
    expect(html).toContain('Thank you!')
    expect(html).toContain('Scan to Rate Us')
    expect(html).toMatch(/<p>Thank you!<\/p>\s*<div class="qr-code">/)
  })
})
