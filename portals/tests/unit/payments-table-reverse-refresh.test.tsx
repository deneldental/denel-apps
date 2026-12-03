/**
 * Task 8.22-B fix round 2 (I-3, P2-206) — reversing a payment from the Payments table refreshes the patient's
 * money screens.
 *
 * Reversing a posted payment puts the invoice it paid back to unpaid and moves the patient's credit, so the
 * ledger's Outstanding and Wallet cards, the side pin's Outstanding Balance and the plan lists are out of date.
 * The row's dialog is given the payment's patient and tells them (`patientMoneyKeys`); the dialog itself is
 * pinned in `reverse-payment-dialog.test.tsx`, and this file pins that the Payments table hands it the patient.
 *
 * The row's actions and the dialog are real; the server is stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('@/lib/actions/payment-plans', () => ({ getPaymentPlanByPatientId: vi.fn() }))
vi.mock('@/lib/actions/payments', () => ({
  deletePayment: vi.fn(),
  getPaymentsByPatientId: vi.fn(),
  reversePayment: vi.fn(),
}))
// The Reverse payment dialog reads who is signed in (`usePermissions`, Task 8.22-E-4), so only `useCan` is replaced.
vi.mock('@/lib/permissions-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/permissions-context')>()),
  useCan: () => false,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { getOneTimePaymentColumns, type Payment } from '@/features/payments/pages/columns'
import { reversePayment } from '@/lib/actions/payments'
import { queryKeys } from '@/lib/query-keys'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
afterEach(() => vi.resetAllMocks())

const payment = {
  id: 'pay-1',
  patientId: 'pat-1',
  patient: { id: 'pat-1', name: 'Ama Mensah', phone: null },
  amount: 20000,
  method: 'cash',
  status: 'posted',
  direction: 'incoming',
  paymentPlanId: null,
  paymentNumber: 'PMT-2026-000001',
  treatments: [],
  description: null,
  balance: null,
  createdAt: new Date('2026-11-03T18:05:00.000Z'),
} as unknown as Payment

async function reverseFromTheRow(onReload = vi.fn()) {
  vi.mocked(reversePayment).mockResolvedValue({
    success: true,
    data: { payment: {}, reversal: { entryNumber: 'JE-9' } },
  } as never)
  const actions = getOneTimePaymentColumns(onReload).find((column) => column.id === 'actions')
  const cell = actions?.cell as (ctx: { row: { original: Payment } }) => React.ReactNode
  const view = renderWithRouter(cell({ row: { original: payment } }) as React.ReactElement)
  const invalidate = vi.spyOn(view.queryClient, 'invalidateQueries')

  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: /open menu/i }))
  await user.click(await screen.findByRole('menuitem', { name: /reverse payment/i }))
  fireEvent.change(await screen.findByLabelText('Reason'), { target: { value: 'Wrong patient' } })
  await user.click(screen.getByRole('button', { name: 'Reverse payment' }))
  await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1))
  return { invalidate }
}

describe('reversing a payment from the Payments table', () => {
  it('tells the payment’s patient’s ledger, side pin and plan lists that they are out of date', async () => {
    const { invalidate } = await reverseFromTheRow()

    expect(reversePayment).toHaveBeenCalledWith('pay-1', 'Wrong patient')
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.balance('pat-1') })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.summary('pat-1') })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.paymentPlans.all })
  })
})
