/**
 * Task 8.1 — what the Reverse payment dialog says about the invoice the payment paid.
 * See project-docs/production-walkthrough/register.md (P2-15).
 *
 * Reversing a posted payment puts the invoice it paid back to unpaid, so the patient's ledger reads it
 * as outstanding again, until an ADMINISTRATOR cancels the invoice (reception may reverse a payment, but
 * not cancel an invoice). A check-in fee is an invoice, paid, now, so a receptionist who reverses one to
 * undo a mistake was left with an open invoice and no word about it. The confirmation says so before it is
 * confirmed.
 *
 * Task 8.22-E-4 (P2-222) put it in plain words, with no "journal entry" and no pointer to a tab the
 * receptionist cannot see (the administrator is told where; both readings are pinned in
 * `refunds-reversals-plain-words.test.tsx`).
 *
 * The dialog is real; only the network is stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/payments', () => ({ reversePayment: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { ReversePaymentDialog } from '@/features/payments/components/reverse-payment-dialog'
import { reversePayment } from '@/lib/actions/payments'
import { queryKeys } from '@/lib/query-keys'
import { formatCurrency } from '@/shared/utils/currency'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.resetAllMocks())

function mount(extra: Record<string, unknown> = {}) {
  const onOpenChange = vi.fn()
  const onReversed = vi.fn()
  const { queryClient } = renderWithRouter(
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
  return { onOpenChange, onReversed, queryClient }
}

describe('the Reverse payment dialog', () => {
  // Task 8.22-E fix round 1 (M-9): a payment that paid no invoice (a wallet top-up, a deposit) must not be
  // told it paid one, so the sentence about the invoice is conditional.
  it('says that, if the payment paid an invoice, the invoice goes back to what the patient still owes', () => {
    mount()

    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent(
      'If it paid an invoice, the invoice goes back to what the patient still owes.'
    )
    expect(dialog).not.toHaveTextContent(/the invoice it paid goes back/i)
  })

  it('says it takes an administrator to cancel that invoice, and names no tab to the receptionist', () => {
    mount()

    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent(/ask an administrator to cancel it/i)
    expect(dialog).not.toHaveTextContent('Credit notes & voids')
  })

  it('keeps the amount, and has no "journal entry"', () => {
    mount()

    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent(`undoing ${formatCurrency(10000)}`)
    expect(dialog).not.toHaveTextContent(/journal/i)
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

  // Task 8.22-E fix round 1 (M-3): the receptionist reverses payments, and a journal-entry number is an
  // accountant's reference. The toast says what happened and nothing more, even when the server answers with
  // the reversal's entry number.
  it('says the payment is reversed, with no journal-entry number', async () => {
    vi.mocked(reversePayment).mockResolvedValue({
      success: true,
      data: { payment: {}, reversal: { entryNumber: 'JE-2026-000009' } },
    } as never)
    const { onReversed } = mount()

    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Wrong patient' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reverse payment' }))

    await waitFor(() => expect(onReversed).toHaveBeenCalledTimes(1))
    expect(toast.success).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledWith('Payment reversed')
    expect(vi.mocked(toast.success).mock.calls[0][0]).not.toMatch(/JE/)
  })
})

// Task 8.22-B fix round 2 (I-3, P2-206): reversing a payment puts the invoice it paid back to unpaid and moves
// the patient's credit, so the ledger's Outstanding and Wallet cards, the side pin's Outstanding Balance and
// the plan lists are out of date. The dialog tells them (`patientMoneyKeys`) for the payment's own patient.
describe('after a payment is reversed', () => {
  async function reverseWith(extra: Record<string, unknown>) {
    vi.mocked(reversePayment).mockResolvedValue({
      success: true,
      data: { payment: {}, reversal: { entryNumber: 'JE-9' } },
    } as never)
    const view = mount(extra)
    const invalidate = vi.spyOn(view.queryClient, 'invalidateQueries')
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Wrong patient' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reverse payment' }))
    await waitFor(() => expect(view.onReversed).toHaveBeenCalledTimes(1))
    return { ...view, invalidate }
  }

  it('the patient’s ledger, side pin and plan lists are told they are out of date', async () => {
    const { invalidate } = await reverseWith({ patientId: 'pat-1' })

    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.balance('pat-1') })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.summary('pat-1') })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.paymentPlans.all })
  })

  it('names the payment’s own patient, never another', async () => {
    const { invalidate } = await reverseWith({ patientId: 'pat-2' })

    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.balance('pat-2') })
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.patients.balance('pat-1') })
  })

  it('a payment whose patient is not known still reverses, and refreshes no patient’s money', async () => {
    const { invalidate } = await reverseWith({ patientId: null })

    expect(reversePayment).toHaveBeenCalledWith('pay-1', 'Wrong patient')
    expect(invalidate).not.toHaveBeenCalled()
  })

  it('a reversal the server refused refreshes nothing', async () => {
    vi.mocked(reversePayment).mockResolvedValue({
      success: false,
      error: 'Already reversed',
    } as never)
    const { queryClient, onReversed } = mount({ patientId: 'pat-1' })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Wrong patient' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reverse payment' }))

    await waitFor(() => expect(reversePayment).toHaveBeenCalledTimes(1))
    expect(onReversed).not.toHaveBeenCalled()
    expect(invalidate).not.toHaveBeenCalled()
  })
})
