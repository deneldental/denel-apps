/**
 * Task 8.5 (P2-05) — the receipt printed after a confirmed estimate carries no made-up date.
 *
 * The sheet used to hand the receipt `appointmentDate: new Date()` (the clock, not an appointment), so
 * the printed paper had a second "Date:" that was neither the visit's nor the payment's. Now it hands
 * over the payment (the receipt reads its own moment from the server) and nothing else about time.
 *
 * The sheet is real; its network calls, the method picker and the receipt printer are stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/worklist', () => ({ confirmEstimate: vi.fn() }))
vi.mock('@/lib/actions/specialists', () => ({ listSpecialistDirectory: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('@/shared/components/payment-method-select', () => ({
  PaymentMethodSelect: ({ value }: { value: string }) => <span>{`method ${value}`}</span>,
}))
vi.mock('@/shared/utils/receipt', () => ({ generatePaymentReceipt: vi.fn() }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { ConfirmEstimateSheet } from '@/features/activity/components/confirm-estimate-sheet'
import { listSpecialistDirectory } from '@/lib/actions/specialists'
import { confirmEstimate } from '@/lib/actions/worklist'
import { api } from '@/lib/api-client'
import { generatePaymentReceipt } from '@/shared/utils/receipt'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (url: string) =>
    url.includes('/ledger')
      ? { success: true, data: { walletBalance: 0 } }
      : {
          success: true,
          data: {
            lines: [
              {
                id: 'l1',
                description: 'Scaling',
                quantity: 1,
                lineTotal: 30000,
                specialistId: 'sp-mensah',
              },
            ],
          },
        }) as never)
  vi.mocked(confirmEstimate).mockResolvedValue({
    success: true,
    data: { invoiceId: 'inv-1', paymentId: 'pay-1' },
  })
  vi.mocked(listSpecialistDirectory).mockResolvedValue({
    success: true,
    data: [{ id: 'sp-mensah', name: 'Dr. Mensah', isActive: true }],
    error: undefined,
  } as never)
})
afterEach(() => vi.resetAllMocks())

describe('the receipt printed after the estimate is confirmed', () => {
  it('is handed the payment, and no appointment date of the sheet’s own making', async () => {
    renderWithRouter(
      <ConfirmEstimateSheet
        appointmentId="appt-1"
        patientId="pat-1"
        patientName="Ama Mensah"
        estimateTotal={30000}
        estimateInvoiceId="inv-1"
        open
        onOpenChange={() => {}}
        onConfirmed={() => {}}
      />
    )
    await screen.findByText('Scaling')
    const button = screen.getByRole('button', { name: /confirm & accept payment/i })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)

    await waitFor(() => expect(generatePaymentReceipt).toHaveBeenCalledTimes(1))
    const params = vi.mocked(generatePaymentReceipt).mock.calls[0][0]
    expect(params).toMatchObject({ paymentId: 'pay-1', patientName: 'Ama Mensah' })
    expect(params).not.toHaveProperty('appointmentDate')
  })
})
