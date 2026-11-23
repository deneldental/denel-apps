/**
 * Task 8.1 — what the Reverse payment dialog says about the invoice the payment paid.
 * See project-docs/production-walkthrough/register.md (P2-15).
 *
 * Reversing a posted payment puts the invoice it paid back to unpaid, so the patient's ledger reads it
 * as outstanding again, until an ADMINISTRATOR voids the invoice (Refunds & Reversals → Credit notes &
 * voids → Void; reception may reverse a payment, but not cancel an invoice). A check-in fee is an
 * invoice, paid, now, so a receptionist who reverses one to undo a mistake was left with an open
 * invoice and no word about it. The confirmation says so before it is confirmed.
 *
 * The dialog is real; only the network is stubbed.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/payments', () => ({ reversePayment: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { ReversePaymentDialog } from '@/features/payments/components/reverse-payment-dialog'
import { reversePayment } from '@/lib/actions/payments'
import { formatCurrency } from '@/shared/utils/currency'

afterEach(() => vi.resetAllMocks())

function mount(extra: Record<string, unknown> = {}) {
  const onOpenChange = vi.fn()
  const onReversed = vi.fn()
  render(
    <ReversePaymentDialog
      open
      onOpenChange={onOpenChange}
      onReversed={onReversed}
      paymentId="pay-1"
      paymentLabel="PAY-0001"
      amount={10000}
      {...extra}
    />
  )
  return { onOpenChange, onReversed }
}

describe('the Reverse payment dialog', () => {
  it('says the invoice the payment paid becomes unpaid again and shows as outstanding', () => {
    mount()

    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent(/that invoice becomes unpaid again/i)
    expect(dialog).toHaveTextContent(/outstanding in the patient.s ledger/i)
  })

  it('says it takes an administrator to cancel that invoice, and where', () => {
    mount()

    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent(/until an administrator voids it/i)
    expect(dialog).toHaveTextContent('Refunds & Reversals → Credit notes & voids → Void')
  })

  it('keeps what it said before: a reversing entry, the amount, and a credit note to reduce a bill', () => {
    mount()

    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent(/reversing journal entry/i)
    expect(dialog).toHaveTextContent(`undoing ${formatCurrency(10000)}`)
    expect(dialog).toHaveTextContent(/credit note/i)
  })

  // Follow-up M-13 (final review 2, R7-4): a payment made from the patient's credit (Wallet credit) used to
  // leave the wallet empty when it was reversed. Since fix M-2 its reversal GIVES THAT CREDIT BACK; any other
  // payment's reversal also takes back the credit it created (an overpayment's). The dialog does not know
  // the method, so it says both, in plain words.
  it('says what happens to the patient’s credit: a payment made from it gives it back, any other takes back what it created', () => {
    mount()

    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent(
      /A payment made from the patient.s credit gives that credit back/i
    )
    expect(dialog).toHaveTextContent(/any other payment also takes back the credit it created/i)
    // The old sentence rolled back "any wallet credit it created" for every payment: not true of a
    // payment that SPENT credit.
    expect(dialog).not.toHaveTextContent(/and any wallet credit it created/i)
  })

  it('still asks for a reason, and reverses with it', async () => {
    vi.mocked(reversePayment).mockResolvedValue({
      success: true,
      data: { payment: {}, reversal: { entryNumber: 'JE-9' } },
    } as never)
    const { onReversed } = mount()
    expect(screen.getByRole('button', { name: 'Reverse payment' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Reason'), {
      target: { value: 'Recorded against the wrong patient' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Reverse payment' }))

    await waitFor(() =>
      expect(reversePayment).toHaveBeenCalledWith('pay-1', 'Recorded against the wrong patient')
    )
    await waitFor(() => expect(onReversed).toHaveBeenCalledTimes(1))
  })
})
