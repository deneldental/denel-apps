/**
 * Task 8.22-B fix round 2 (I-3, P2-206) — reversing a payment from Refunds & Reversals refreshes the patient's
 * money screens.
 *
 * Reversing a posted payment puts the invoice it paid back to unpaid and moves the patient's credit, so the
 * ledger's Outstanding and Wallet cards, the side pin's Outstanding Balance and the plan lists are out of date.
 * The "Payment reversals" tab gives the dialog the payment's patient, and the dialog tells those screens
 * (`patientMoneyKeys`; the dialog itself is pinned in `reverse-payment-dialog.test.tsx`).
 *
 * The page and the dialog are real; the server is stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/actions/payments')>()),
  getPayments: vi.fn(),
  reversePayment: vi.fn(),
}))
vi.mock('@/lib/actions/payments-v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/actions/payments-v2')>()),
  getPatientsWithCredit: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/lib/permissions-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/permissions-context')>()),
  usePermissions: () => ({ isAdmin: false }),
  useCan: () => true,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import RefundsPage from '@/features/payments/pages/refunds'
import { getPayments, reversePayment } from '@/lib/actions/payments'
import { queryKeys } from '@/lib/query-keys'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
afterEach(() => vi.resetAllMocks())

describe('reversing a payment from the Payment reversals tab', () => {
  it('tells the payment’s patient’s ledger, side pin and plan lists that they are out of date', async () => {
    vi.mocked(getPayments).mockResolvedValue({
      success: true,
      data: [
        {
          id: 'pay-7',
          paymentNumber: 'PMT-2026-000007',
          amount: 20000,
          method: 'cash',
          status: 'posted',
          direction: 'incoming',
          createdAt: '2026-12-03T09:00:00Z',
          patient: { id: 'pat-7', name: 'Ama Mensah' },
        },
      ],
    } as never)
    vi.mocked(reversePayment).mockResolvedValue({
      success: true,
      data: { payment: {}, reversal: { entryNumber: 'JE-9' } },
    } as never)
    const { queryClient } = renderWithRouter(<RefundsPage />)
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Payment reversals' }), {
      button: 0,
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Reverse' }))
    fireEvent.change(await screen.findByLabelText('Reason'), { target: { value: 'Wrong patient' } })
    await user.click(screen.getByRole('button', { name: 'Reverse payment' }))

    await waitFor(() => expect(reversePayment).toHaveBeenCalledWith('pay-7', 'Wrong patient'))
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.balance('pat-7') })
    )
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.summary('pat-7') })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.paymentPlans.all })
  })
})
