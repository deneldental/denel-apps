/**
 * Task 8.22-B (P2-204, owner decision B-4) — the ON-SCREEN payment receipt's Subtotal / Discount / Taxes /
 * Total, and its footer. The printed twin is pinned in `receipt-discount-total.test.ts`; both draw the rows
 * from `receiptTotals` (`receipt-display.ts`), so what they print cannot drift apart.
 *
 * The slip is real; it is drawn from the data `GET /api/payments/:id/receipt` returns.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  type ReceiptDataShape,
  ReceiptViewDialog,
} from '@/features/payments/components/receipt-view-dialog'

type Allocation = NonNullable<ReceiptDataShape['allocations']>[number]

const base: ReceiptDataShape = {
  patientName: 'Ama Mensah',
  amountPaid: 52500,
  balance: 0,
  paymentType: 'cash',
  paymentFor: 'Scaling, Fluoride',
  clinicName: 'Denel Dental Clinic',
  generatedAt: '2026-12-03T10:00:00Z',
  methods: [{ method: 'cash', amount: 52500, reference: null, paymentNumber: 'PMT-2026-000001' }],
  invoiceNumbers: [],
  paymentNumbers: ['PMT-2026-000001'],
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

function show(data: Partial<ReceiptDataShape>) {
  return render(
    <ReceiptViewDialog open onOpenChange={() => {}} receiptData={{ ...base, ...data }} />
  )
}

/** The text on the right of the row with this label. */
const valueNextTo = (label: string) => screen.getByText(label).nextElementSibling?.textContent

describe('the slip of an invoice with a discount (P2-204)', () => {
  it('shows Subtotal 550.00, a Discount row of 25.00, Total 525.00 and PAID 525.00', () => {
    show({ allocations: [invoice({ subtotal: 55000, taxes: 0, total: 52500 })] })

    expect(valueNextTo('Subtotal:')).toBe('GHS 550.00')
    expect(valueNextTo('Discount:')).toBe('-GHS 25.00')
    expect(valueNextTo('Taxes:')).toBe('GHS 0.00')
    expect(valueNextTo('Total:')).toBe('GHS 525.00')
    expect(valueNextTo('PAID:')).toBe('GHS 525.00')
  })

  it('puts the Discount row between Subtotal and Taxes', () => {
    show({ allocations: [invoice({ subtotal: 55000, taxes: 0, total: 52500 })] })

    const labels = ['Subtotal:', 'Discount:', 'Taxes:', 'Total:'].map((l) => screen.getByText(l))
    for (let i = 1; i < labels.length; i++) {
      expect(
        labels[i - 1].compareDocumentPosition(labels[i]) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
    }
  })

  it('has no Discount row for an invoice with no discount', () => {
    show({
      amountPaid: 25000,
      allocations: [invoice({ subtotal: 25000, taxes: 0, total: 25000 })],
    })

    expect(screen.queryByText('Discount:')).not.toBeInTheDocument()
    expect(screen.queryByText('Surcharge:')).not.toBeInTheDocument()
    expect(valueNextTo('Subtotal:')).toBe('GHS 250.00')
    expect(valueNextTo('Total:')).toBe('GHS 250.00')
  })

  it('adds taxes and a discount together', () => {
    show({
      amountPaid: 103500,
      allocations: [invoice({ subtotal: 100000, taxes: 13500, total: 103500 })],
    })

    expect(valueNextTo('Subtotal:')).toBe('GHS 1,000.00')
    expect(valueNextTo('Discount:')).toBe('-GHS 100.00')
    expect(valueNextTo('Taxes:')).toBe('GHS 135.00')
    expect(valueNextTo('Total:')).toBe('GHS 1,035.00')
  })

  it('adds two invoices up', () => {
    show({
      amountPaid: 72500,
      allocations: [
        invoice({ number: 'INV-2026-000007', subtotal: 55000, total: 52500 }),
        invoice({ number: 'INV-2026-000008', subtotal: 20000, total: 20000 }),
      ],
    })

    expect(valueNextTo('Subtotal:')).toBe('GHS 750.00')
    expect(valueNextTo('Discount:')).toBe('-GHS 25.00')
    expect(valueNextTo('Total:')).toBe('GHS 725.00')
  })

  it('falls back to Subtotal + Taxes when an allocation carries no invoice total', () => {
    show({ allocations: [invoice({ subtotal: 55000, taxes: 5000, total: null })] })

    expect(screen.queryByText('Discount:')).not.toBeInTheDocument()
    expect(valueNextTo('Subtotal:')).toBe('GHS 550.00')
    expect(valueNextTo('Taxes:')).toBe('GHS 50.00')
    expect(valueNextTo('Total:')).toBe('GHS 600.00')
  })

  it('shows an invoice with a surcharge as a Surcharge row, never a Discount', () => {
    show({ allocations: [invoice({ subtotal: 50000, taxes: 0, total: 52500 })] })

    expect(screen.queryByText('Discount:')).not.toBeInTheDocument()
    expect(valueNextTo('Surcharge:')).toBe('GHS 25.00')
    expect(valueNextTo('Total:')).toBe('GHS 525.00')
  })

  // Fix round 2 (M-5): netted together, a 25.00 discount on one invoice and a 10.00 surcharge on another showed
  // "Discount -15.00" and nothing else. Each invoice is netted on its own, so both rows show.
  it('shows a Discount row and a Surcharge row when one invoice has each, not their difference', () => {
    show({
      amountPaid: 73500,
      allocations: [
        invoice({ number: 'INV-2026-000007', subtotal: 55000, total: 52500 }),
        invoice({ number: 'INV-2026-000008', subtotal: 20000, total: 21000 }),
      ],
    })

    expect(valueNextTo('Subtotal:')).toBe('GHS 750.00')
    expect(valueNextTo('Discount:')).toBe('-GHS 25.00')
    expect(valueNextTo('Surcharge:')).toBe('GHS 10.00')
    expect(valueNextTo('Taxes:')).toBe('GHS 0.00')
    expect(valueNextTo('Total:')).toBe('GHS 735.00')
  })

  // Fix round 2 (M-4): an invoice that never stored a subtotal arrives as 0 beside a total above zero (the
  // server sends `Number(inv.subtotal ?? 0)`); it is "figures unknown", never a surcharge as large as the total.
  it('invents no Surcharge or Discount row for an invoice that arrives with a subtotal of 0', () => {
    show({ allocations: [invoice({ subtotal: 0, taxes: 0, total: 52500 })] })

    expect(screen.queryByText('Surcharge:')).not.toBeInTheDocument()
    expect(screen.queryByText('Discount:')).not.toBeInTheDocument()
    expect(valueNextTo('PAID:')).toBe('GHS 525.00')
  })

  it('still shows no totals for a one-time payment that paid no invoice', () => {
    show({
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

    expect(screen.queryByText('Subtotal:')).not.toBeInTheDocument()
    expect(screen.queryByText('Discount:')).not.toBeInTheDocument()
    expect(screen.queryByText('Taxes:')).not.toBeInTheDocument()
    expect(screen.queryByText('Total:')).not.toBeInTheDocument()
  })
})

describe('the slip’s footer (owner decision of 2026-12-03)', () => {
  it('no longer says that payments made are non-refundable', () => {
    show({ allocations: [invoice({ subtotal: 55000, taxes: 0, total: 52500 })] })

    expect(screen.queryByText(/non-refundable/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Payments Made/)).not.toBeInTheDocument()
  })

  it('keeps the thanks line and the QR code, with no empty block between them', () => {
    show({ allocations: [invoice({ subtotal: 55000, taxes: 0, total: 52500 })] })

    const thanks = screen.getByText('Thank you!')
    expect(screen.getByText('Scan to Rate Us')).toBeInTheDocument()
    // The thanks line is followed straight away by the QR block.
    expect(thanks.nextElementSibling?.querySelector('img[alt="Scan to Rate"]')).not.toBeNull()
  })
})
