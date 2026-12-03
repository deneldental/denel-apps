/**
 * Task 8.22-E-2 (P2-220) — a receipt prints its Notes row only when the note says something the Service row
 * does not.
 *
 * A wallet top-up is recorded with the description "Wallet top-up", and the receipt's Service row says
 * "Wallet top-up" from the same text, so the receipt read "Service: Wallet top-up" and then "Notes: Wallet
 * top-up". Equal after trimming, whatever the capitals, the note adds nothing and is left out; a real note is
 * printed as before. Both receipts decide it the same way: the on-screen slip (`ReceiptViewDialog`) and the
 * printed document (`generateReceipt`).
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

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
import { generateReceipt } from '@/shared/utils/receipt'
import { receiptNote } from '@/shared/utils/receipt-display'

/** What the server answers for a wallet top-up: no allocations, the description as service AND as notes. */
const topUp: ReceiptDataShape = {
  patientName: 'Ama Mensah',
  amountPaid: 1000,
  paymentType: 'cash',
  paymentFor: 'Wallet top-up',
  notes: 'Wallet top-up',
  clinicName: 'Denel Dental Clinic',
  generatedAt: '2026-12-03T10:00:00Z',
  methods: [{ method: 'cash', amount: 1000, reference: null, paymentNumber: 'PMT-2026-000001' }],
  allocations: [],
  paymentNumbers: ['PMT-2026-000001'],
  invoiceNumbers: [],
}

function show(data: Partial<ReceiptDataShape>) {
  return render(
    <ReceiptViewDialog open onOpenChange={() => {}} receiptData={{ ...topUp, ...data }} />
  )
}

/** Print `data` into a stand-in window and return the document it wrote. */
function printed(data: Partial<ReceiptDataShape>): string {
  let html = ''
  const win = {
    document: { open: vi.fn(), write: (s: string) => (html += s), close: vi.fn() },
  } as unknown as Window
  generateReceipt({ ...topUp, ...data } as Parameters<typeof generateReceipt>[0], false, win)
  return html
}

describe('receiptNote', () => {
  it('is nothing for a note that only repeats the service, whatever the spaces and capitals', () => {
    expect(receiptNote('Wallet top-up', 'Wallet top-up')).toBeNull()
    expect(receiptNote('  wallet TOP-UP ', 'Wallet top-up')).toBeNull()
    expect(receiptNote('Wallet top-up', '  Wallet Top-Up  ')).toBeNull()
  })

  it('is nothing for no note, an empty one, or one of spaces', () => {
    expect(receiptNote(null, 'Scaling')).toBeNull()
    expect(receiptNote(undefined, 'Scaling')).toBeNull()
    expect(receiptNote('', 'Scaling')).toBeNull()
    expect(receiptNote('   ', 'Scaling')).toBeNull()
  })

  it('is the note itself when it says something the service does not', () => {
    expect(receiptNote('Paid by the patient’s mother', 'Scaling')).toBe(
      'Paid by the patient’s mother'
    )
    // Containing the service is not repeating it: the rest of the note is new.
    expect(receiptNote('Scaling - bring the old receipt', 'Scaling')).toBe(
      'Scaling - bring the old receipt'
    )
  })
})

describe('the on-screen receipt of a wallet top-up', () => {
  it('has a Service row and no Notes row, so the words are not printed twice', () => {
    show({})

    expect(screen.getByText('Service:')).toBeInTheDocument()
    expect(screen.getAllByText('Wallet top-up')).toHaveLength(1)
    expect(screen.queryByText('Notes:')).not.toBeInTheDocument()
  })

  it('leaves the Notes row out when the note differs only in capitals and spaces', () => {
    show({ notes: '  WALLET top-up ' })

    expect(screen.queryByText('Notes:')).not.toBeInTheDocument()
  })

  it('still shows a note that says something else', () => {
    show({ notes: 'Deposit for the crown' })

    expect(screen.getByText('Notes:')).toBeInTheDocument()
    expect(screen.getByText('Deposit for the crown')).toBeInTheDocument()
  })
})

describe('the printed receipt of a wallet top-up', () => {
  it('has a Service row and no Notes row', () => {
    const html = printed({})

    expect(html).toContain('Service:')
    expect(html).not.toContain('Notes:')
    expect(html.match(/Wallet top-up/g)).toHaveLength(1)
  })

  it('still prints a note that says something else', () => {
    const html = printed({ notes: 'Deposit for the crown' })

    expect(html).toContain('Notes:')
    expect(html).toContain('Deposit for the crown')
  })

  it('leaves the Notes row out when the note differs only in capitals and spaces', () => {
    expect(printed({ notes: '  wallet TOP-UP ' })).not.toContain('Notes:')
  })
})
