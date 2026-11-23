/**
 * Task 8.5 (P2-05) — the receipt the Payments table rebuilds when the server's receipt cannot be read.
 *
 * It used to date the paper with the browser's "now" as locale text, and gave it a second date row
 * that was the payment's creation moment under the label of an appointment. Now the header carries the
 * payment's own moment (`createdAt`, written the one way every money document is) and there is no
 * appointment row at all: the table does not know a visit's date, and a made-up one is worse than none.
 *
 * The row's actions are real; the server, the branding and the dialogs around them are stubbed.
 */
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('@/lib/actions/payment-plans', () => ({ getPaymentPlanByPatientId: vi.fn() }))
vi.mock('@/lib/actions/payments', () => ({
  deletePayment: vi.fn(),
  getPaymentsByPatientId: vi.fn(),
}))
vi.mock('@/lib/permissions-context', () => ({ useCan: () => false }))
vi.mock('@/features/payments/components/reverse-payment-dialog', () => ({
  ReversePaymentDialog: () => null,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { getOneTimePaymentColumns, type Payment } from '@/features/payments/pages/columns'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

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
  // The payment's own moment; the day is the 3rd so a swapped day and month would show.
  createdAt: new Date('2026-11-03T18:05:00.000Z'),
} as unknown as Payment

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // The server's receipt cannot be read.
  vi.mocked(api.get).mockRejectedValue(new Error('offline'))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(api.get).mockReset()
})

async function viewReceipt() {
  const actions = getOneTimePaymentColumns(() => {}).find((column) => column.id === 'actions')
  const cell = actions?.cell as (ctx: { row: { original: Payment } }) => React.ReactNode
  renderWithRouter(cell({ row: { original: payment } }) as React.ReactElement)
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: /open menu/i }))
  await user.click(await screen.findByRole('menuitem', { name: /view receipt/i }))
}

describe('the receipt rebuilt without the server', () => {
  it('is dated with the payment’s own moment, not the clock', async () => {
    await viewReceipt()

    expect(await screen.findByText('Date: 3 Nov 2026, 18:05')).toBeInTheDocument()
  })

  it('has no appointment row: the table knows no visit date', async () => {
    await viewReceipt()
    await screen.findByText('Date: 3 Nov 2026, 18:05')

    expect(screen.queryByText('Appointment:')).not.toBeInTheDocument()
    expect(screen.queryByText('Date:')).not.toBeInTheDocument()
  })
})
