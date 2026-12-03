/**
 * Task 8.22-E-6 (P2-224) — the receipt that opens after a check-in payment is the same document as the one
 * Receive Payment shows in the page.
 *
 * Seen live: the check-in receipt (a pop-up window, `generatePaymentReceipt` -> `generateReceipt`) had no
 * "Appointment:" row and no "Reference:", and printed "Total Amount: GHS 100.00" again after Balance, while the
 * in-page receipt (`ReceiptViewDialog`) of the same payment has "Appointment:" and "Reference: INV-...". The
 * pop-up read only some fields of the server's receipt and printed the rest from its own template.
 *
 * Both are now drawn from the same answer (`GET /api/payments/:id/receipt`) with the same helpers
 * (`receipt-display.ts`): the same rows, in the same order, the total printed once. The window itself is
 * unchanged: a 400-px pop-up, printing only when asked to.
 */
import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/branding', () => ({
  getBranding: vi.fn(async () => ({
    success: true,
    data: { name: 'Denel Dental Clinic', phones: [], address: '', website: '' },
  })),
}))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))

import {
  type ReceiptDataShape,
  ReceiptViewDialog,
} from '@/features/payments/components/receipt-view-dialog'
import { api } from '@/lib/api-client'
import { generatePaymentReceipt } from '@/shared/utils/receipt'

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(api.get).mockReset()
})

const consultation = {
  invoiceNumber: 'INV-2026-00019',
  invoiceTotal: 10000,
  invoiceSubtotal: 10000,
  invoiceTaxTotal: 0,
  amountApplied: 10000,
  remainingBalance: 0,
  status: 'paid',
  treatments: ['Consultation'],
  items: [{ name: 'Consultation', cost: 10000 }],
}

/** What the server answers for the GH₵100.00 check-in fee: the payment names its visit and pays an invoice. */
const checkIn: ReceiptDataShape = {
  patientName: 'Kwabena Boateng',
  appointmentDate: '2026-11-25T11:55:00.000Z',
  amountPaid: 10000,
  status: 'posted',
  totalAmount: 10000,
  balance: 0,
  paymentType: 'cash',
  methods: [
    {
      method: 'cash',
      amount: 10000,
      reference: null,
      paymentNumber: 'PMT-2026-002439',
      status: 'posted',
    },
  ],
  paymentFor: 'Consultation',
  notes: 'Consultation',
  paymentNumber: 'PMT-2026-002439',
  paymentNumbers: ['PMT-2026-002439'],
  invoiceNumbers: ['INV-2026-00019'],
  allocations: [consultation],
  clinicName: 'Denel Dental Clinic',
  generatedAt: '2026-11-25T12:00:00.000Z',
}

/** Make a window that remembers what is written into it. */
function standInWindow() {
  const written = { html: '' }
  const win = {
    document: { open: vi.fn(), write: (s: string) => (written.html += s), close: vi.fn() },
  } as unknown as Window
  return { win, written }
}

/** Print the payment's receipt the way a check-in does, from `server`, and return the document. */
async function popupFor(server: ReceiptDataShape, params: Record<string, unknown> = {}) {
  const { win, written } = standInWindow()
  vi.spyOn(window, 'open').mockReturnValue(win)
  vi.mocked(api.get).mockResolvedValue({ success: true, data: server } as never)
  await generatePaymentReceipt({
    paymentId: 'pay-1',
    patientName: server.patientName,
    amountPaid: server.amountPaid,
    paymentMethod: 'Cash',
    description: server.paymentFor,
    paymentType: 'one-time',
    autoPrint: false,
    ...params,
  })
  return written.html
}

/** The rows of a receipt, in the order they are printed: every label the two documents share. */
const LABELS =
  /(Total Amount|Subtotal|Discount|Surcharge|Taxes|Total|PAID|Reversed|Payment Methods|Method|Balance|Reference|Appointment|Patient|Service|Notes):/g

function labelsOf(text: string): string[] {
  return [...text.matchAll(LABELS)].map((m) => m[1])
}

function labelsOfPopup(html: string): string[] {
  return labelsOf(
    html
      .replace(/<style[\s\S]*?<\/style>/g, ' ')
      .replace(/<script[\s\S]*?<\/script>/g, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
}

function labelsOfSlip(data: ReceiptDataShape): string[] {
  const view = render(<ReceiptViewDialog open onOpenChange={() => {}} receiptData={data} />)
  const labels = labelsOf(document.body.textContent ?? '')
  view.unmount()
  return labels
}

describe('the check-in receipt (a pop-up) carries the rows of the in-page receipt', () => {
  it('has an Appointment row, the visit the payment names, written the way every receipt writes a date', async () => {
    const html = await popupFor(checkIn)

    expect(html).toMatch(/Appointment:<\/span>\s*<span class="value">25 Nov 2026, 11:55</)
  })

  it('has a Reference row with the invoice number it paid', async () => {
    const html = await popupFor(checkIn)

    expect(html).toMatch(/Reference:<\/span>\s*<span class="value">INV-2026-00019</)
  })

  it('falls back to the payment number when it paid no invoice', async () => {
    const html = await popupFor({
      ...checkIn,
      invoiceNumbers: [],
      allocations: [],
      totalAmount: undefined,
      balance: undefined,
    })

    expect(html).toMatch(/Reference:<\/span>\s*<span class="value">PMT-2026-002439</)
  })

  it('prints the total once, as "Total:", and never "Total Amount" after Balance', async () => {
    const html = await popupFor(checkIn)

    expect(html).not.toContain('Total Amount')
    expect(html.match(/Total( Amount)?:/g)).toHaveLength(1)
    expect(html).toMatch(/<span class="label">Total:<\/span>\s*<span>GHS 100\.00</)
  })

  it('prints its rows in the order the in-page receipt does', async () => {
    const html = await popupFor(checkIn)

    expect(labelsOfPopup(html)).toEqual([
      'Patient',
      'Appointment',
      'Subtotal',
      'Taxes',
      'Total',
      'PAID',
      'Method',
      'Balance',
      'Reference',
    ])
  })

  it('still prints a note the caller typed, as an extra row, and still prints nothing for a note that repeats the service', async () => {
    const withNote = await popupFor(checkIn, { description: 'Consultation - Bring the old card' })
    expect(withNote).toContain('Notes:')
    expect(withNote).toContain('Bring the old card')

    const plain = await popupFor(checkIn)
    expect(plain).not.toContain('Notes:')
  })

  it('is unchanged as a window: a 400-px pop-up that prints only when asked to', async () => {
    const quiet = standInWindow()
    const open = vi.spyOn(window, 'open').mockReturnValue(quiet.win)
    vi.mocked(api.get).mockResolvedValue({ success: true, data: checkIn } as never)
    await generatePaymentReceipt({
      paymentId: 'pay-1',
      patientName: 'Kwabena Boateng',
      amountPaid: 10000,
      paymentMethod: 'Cash',
      autoPrint: false,
    })
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith('', '_blank', 'width=400,height=800')
    expect(quiet.written.html).not.toContain('window.print()')

    const loud = standInWindow()
    vi.spyOn(window, 'open').mockReturnValue(loud.win)
    await generatePaymentReceipt({
      paymentId: 'pay-1',
      patientName: 'Kwabena Boateng',
      amountPaid: 10000,
      paymentMethod: 'Cash',
    })
    expect(loud.written.html.match(/window\.print\(\)/g)).toHaveLength(1)
  })

  it('still prints from what it was told when the server’s receipt cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { win, written } = standInWindow()
    vi.spyOn(window, 'open').mockReturnValue(win)
    vi.mocked(api.get).mockRejectedValue(new Error('offline'))

    await generatePaymentReceipt({
      paymentId: 'pay-1',
      patientName: 'Kwabena Boateng',
      amountPaid: 10000,
      paymentMethod: 'Cash',
      description: 'Consultation',
      autoPrint: false,
    })

    expect(written.html).toContain('Kwabena Boateng')
    expect(written.html).toMatch(/PAID:<\/span>\s*<span>GHS 100\.00/)
    expect(written.html).not.toContain('Appointment:')
    expect(written.html).not.toContain('Reference:')
  })
})

// The same rows in the same order, for every kind of receipt the two documents draw.
describe('the pop-up and the in-page receipt carry the same rows, in the same order', () => {
  const split: ReceiptDataShape = {
    ...checkIn,
    amountPaid: 20000,
    totalAmount: 20000,
    methods: [
      { method: 'cash', amount: 12000, reference: null, paymentNumber: 'PMT-2026-000001' },
      { method: 'card', amount: 8000, reference: 'POS-77', paymentNumber: 'PMT-2026-000002' },
    ],
    paymentNumbers: ['PMT-2026-000001', 'PMT-2026-000002'],
    allocations: [
      {
        ...consultation,
        invoiceTotal: 20000,
        invoiceSubtotal: 20000,
        amountApplied: 20000,
        items: [{ name: 'Consultation', cost: 20000 }],
      },
    ],
  }

  const discounted: ReceiptDataShape = {
    ...checkIn,
    amountPaid: 52500,
    totalAmount: 52500,
    allocations: [
      {
        ...consultation,
        invoiceTotal: 52500,
        invoiceSubtotal: 55000,
        amountApplied: 52500,
        items: [
          { name: 'Scaling', cost: 30000 },
          { name: 'Fluoride', cost: 25000 },
        ],
      },
    ],
  }

  const planInstallment: ReceiptDataShape = {
    ...checkIn,
    appointmentDate: undefined,
    amountPaid: 5000,
    // A payment on a plan answers the PLAN's total: the in-page receipt never printed it.
    totalAmount: 100000,
    balance: 45000,
    allocations: [
      { ...consultation, amountApplied: 5000, remainingBalance: 45000, status: 'partially_paid' },
    ],
  }

  const itemisedNoInvoice: ReceiptDataShape = {
    ...checkIn,
    appointmentDate: undefined,
    totalAmount: undefined,
    balance: undefined,
    invoiceNumbers: [],
    allocations: [
      {
        invoiceNumber: '',
        invoiceTotal: null,
        invoiceSubtotal: null,
        invoiceTaxTotal: null,
        amountApplied: 10000,
        remainingBalance: null,
        status: null,
        treatments: ['Consultation'],
        items: [{ name: 'Consultation', cost: 10000 }],
      },
    ],
  }

  const walletTopUp: ReceiptDataShape = {
    ...checkIn,
    appointmentDate: undefined,
    totalAmount: undefined,
    balance: undefined,
    paymentFor: 'Wallet top-up',
    notes: 'Wallet top-up',
    invoiceNumbers: [],
    allocations: [],
  }

  // The server sends no balance of its own: both documents add up what the invoices still owe.
  const derivedBalance: ReceiptDataShape = {
    ...checkIn,
    appointmentDate: undefined,
    balance: undefined,
    amountPaid: 5000,
    allocations: [
      { ...consultation, amountApplied: 5000, remainingBalance: 5000, status: 'partially_paid' },
    ],
  }

  const reversed: ReceiptDataShape = {
    ...checkIn,
    status: 'reversed',
    amountPaid: 0,
    reversedAmount: 10000,
    methods: [
      {
        method: 'cash',
        amount: 10000,
        reference: null,
        paymentNumber: 'PMT-2026-002439',
        status: 'reversed',
      },
    ],
  }

  it.each([
    ['a check-in fee', checkIn],
    ['a payment split across two methods', split],
    ['an invoice with a discount', discounted],
    ['an installment of a plan', planInstallment],
    ['an itemised payment that paid no invoice', itemisedNoInvoice],
    ['a wallet top-up', walletTopUp],
    ['an invoice whose balance the server did not send', derivedBalance],
    ['a reversed payment', reversed],
  ])('%s', async (_what, data) => {
    const popup = labelsOfPopup(await popupFor(data))

    expect(popup).toEqual(labelsOfSlip(data))
    // And never the second total.
    expect(popup).not.toContain('Total Amount')
  })
})
