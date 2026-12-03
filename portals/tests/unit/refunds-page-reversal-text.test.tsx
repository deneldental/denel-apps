/**
 * Follow-up M-13 (final review 2, R7-4) — what the Refunds & Reversals page says about reversing a payment.
 *
 * The "Payment reversals" tab used to say a reversal "rolls back the invoice balance(s) it settled and any
 * wallet credit it created" (and, until Task 8.22-E-4, that it "posts a reversing journal entry": it now says
 * that the invoice goes back to what the patient still owes). That is true of a payment that LEFT credit (an overpayment's), and not of one
 * that SPENT credit: since fix M-2 reversing a payment made from the patient's credit GIVES THAT CREDIT BACK.
 * The tab now says both. The page is real; the network is stubbed.
 */
import { fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/actions/payments')>()),
  getPayments: vi.fn(async () => ({ success: true, data: [] })),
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
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.clearAllMocks())

describe('the Payment reversals tab', () => {
  it('says a payment made from the patient’s credit gives that credit back, and any other takes back the credit it created', async () => {
    renderWithRouter(<RefundsPage />)

    const tab = await screen.findByRole('tab', { name: 'Payment reversals' })
    fireEvent.mouseDown(tab, { button: 0 })

    const text = await screen.findByText(/Posted patient payments\./)
    expect(text).toHaveTextContent(
      /A payment made from the patient.s credit gives that credit back/i
    )
    expect(text).toHaveTextContent(/any other payment also takes back the credit it created/i)
    // It still says what a reversal does to the invoice and the status, in plain words: the receptionist
    // reads this tab, and "journal entry" is an accountant's word (Task 8.22-E-4, P2-222). The invoice
    // sentence is conditional (fix round 1, M-9): a payment that paid no invoice names none.
    expect(text).toHaveTextContent(
      /if it paid an invoice, the invoice goes back to what the patient still owes/i
    )
    expect(text).not.toHaveTextContent(/the invoice it paid goes back/i)
    expect(text).toHaveTextContent(/reversed/)
    expect(text).not.toHaveTextContent(/journal/i)
    expect(text).not.toHaveTextContent(/and any wallet credit it created/i)
  })
})
