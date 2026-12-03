/**
 * Task 8.22-B (owner decision B-4, 2026-12-03) — the receipt dialog of Financial Records.
 *
 * Its footer used to say "Please Note that Payments Made are Non-refundable." under every income
 * transaction, beside a deposit refund that works. The owner decided to remove the sentence from every
 * receipt for now (the clinic will choose its own receipt terms later). The rest of the footer stays.
 *
 * The dialog is real; branding comes from the context's own default.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ReceiptDialog } from '@/features/financial-records/components/receipt-dialog'
import type { Transaction } from '@/lib/actions/financials'

const income: Transaction = {
  id: 'abcdef12-3456-7890-abcd-ef1234567890',
  date: '2026-12-03T10:00:00.000Z',
  amount: 52500,
  type: 'income',
  description: 'Scaling, Fluoride',
  paymentMethod: 'cash',
  category: 'treatment',
  createdAt: '2026-12-03T10:00:00.000Z',
}

describe('the Financial Records receipt dialog', () => {
  it('an income receipt no longer says that payments made are non-refundable', () => {
    render(<ReceiptDialog open onOpenChange={() => {}} transaction={income} />)

    expect(screen.getByText('Official Receipt')).toBeInTheDocument()
    expect(screen.queryByText(/non-refundable/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Payments Made/)).not.toBeInTheDocument()
  })

  it('keeps the rest of the footer: the thanks line and the transaction id', () => {
    render(<ReceiptDialog open onOpenChange={() => {}} transaction={income} />)

    expect(screen.getByText('Thank you for your business')).toBeInTheDocument()
    expect(screen.getByText('Transaction ID: abcdef12')).toBeInTheDocument()
  })

  it('an expense receipt has the same footer, as it always had', () => {
    render(
      <ReceiptDialog
        open
        onOpenChange={() => {}}
        transaction={{ ...income, type: 'expense', description: 'Gloves' }}
      />
    )

    expect(screen.queryByText(/non-refundable/i)).not.toBeInTheDocument()
    expect(screen.getByText('Thank you for your business')).toBeInTheDocument()
    expect(screen.getByText('Transaction ID: abcdef12')).toBeInTheDocument()
  })
})
