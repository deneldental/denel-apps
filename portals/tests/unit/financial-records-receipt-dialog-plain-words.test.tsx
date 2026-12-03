/**
 * Task 8.22-D fix round (Minor 8, P2-214) — the Financial Records receipt dialog writes the stored category and
 * method in plain words.
 *
 * The dialog printed `transaction.category` and `transaction.paymentMethod` as they are stored, under a
 * `capitalize` class: an administrator opening the receipt of a lab bill read "Category: Lab_work" and a mobile
 * money payment's method as "Mobile_money". A stored name is a slug, never something to print; the shared
 * helper (`plainWords`) writes it as a sentence ("Lab work", "Mobile money"), and a name that is already words
 * reads as it was typed.
 *
 * The dialog is real; branding comes from the context's own default.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ReceiptDialog } from '@/features/financial-records/components/receipt-dialog'
import type { Transaction } from '@/lib/actions/financials'

const labBill: Transaction = {
  id: 'abcdef12-3456-7890-abcd-ef1234567890',
  date: '2026-12-03T10:00:00.000Z',
  amount: 40000,
  type: 'expense',
  description: 'Crowns for two patients',
  paymentMethod: 'mobile_money',
  category: 'lab_work',
  createdAt: '2026-12-03T10:00:00.000Z',
}

function openReceipt(transaction: Transaction) {
  render(<ReceiptDialog open onOpenChange={() => {}} transaction={transaction} />)
}

describe('the Financial Records receipt dialog: stored names in plain words', () => {
  it('writes the category as words: "Lab work", never "Lab_work"', () => {
    openReceipt(labBill)

    expect(screen.getByText('Lab work')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/lab_work/i)
  })

  it('writes the payment method as words: "Mobile money", never "Mobile_money"', () => {
    openReceipt(labBill)

    expect(screen.getByText('Mobile money')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/mobile_money/i)
  })

  it('does not draw either through a class that would capitalise every word of it', () => {
    openReceipt(labBill)

    expect(screen.getByText('Lab work')).not.toHaveClass('capitalize')
    expect(screen.getByText('Mobile money')).not.toHaveClass('capitalize')
  })

  it('leaves a name that is already words as it was typed, and a method that is one word as one', () => {
    openReceipt({ ...labBill, category: 'Communications (SMS / Email)', paymentMethod: 'cash' })

    expect(screen.getByText('Communications (SMS / Email)')).toBeInTheDocument()
    expect(screen.getByText('Cash')).toBeInTheDocument()
  })

  it('reads a transaction with no payment method as Cash, as it did', () => {
    openReceipt({ ...labBill, paymentMethod: undefined })

    expect(screen.getByText('Cash')).toBeInTheDocument()
  })
})
