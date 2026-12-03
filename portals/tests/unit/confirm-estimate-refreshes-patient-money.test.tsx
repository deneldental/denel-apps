/**
 * Task 8.22-B fix round 1 (P2-206) — Confirm & pay tells the patient's money screens when it has posted.
 *
 * Confirming an estimate issues its invoice and, when a payment is taken, receives money: what the patient
 * owes, their wallet and their payment plans all change. The sheet invalidated nothing, so a patient page
 * opened within the app's 30-second `staleTime` of a Confirm & pay (the Activity row's "View Ledger" is one
 * click away) read the Outstanding card and the side pin from before it. It now invalidates the same set of
 * cache keys as Receive Payment, a created plan and a refund (`patientMoneyKeys`); the Activity list still
 * refetches its own worklist through `onConfirmed`, as it always did.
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
import { queryKeys } from '@/lib/query-keys'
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
            lines: [{ id: 'l1', description: 'Scaling', quantity: 1, lineTotal: 30000 }],
          },
        }) as never)
  vi.mocked(confirmEstimate).mockResolvedValue({
    success: true,
    data: { invoiceId: 'inv-1', paymentId: 'pay-1' },
  })
  vi.mocked(listSpecialistDirectory).mockResolvedValue({
    success: true,
    data: [],
    error: undefined,
  } as never)
})
afterEach(() => vi.resetAllMocks())

function mount() {
  const onConfirmed = vi.fn()
  const view = renderWithRouter(
    <ConfirmEstimateSheet
      appointmentId="appt-1"
      patientId="pat-1"
      patientName="Ama Mensah"
      estimateTotal={30000}
      estimateInvoiceId="inv-1"
      open
      onOpenChange={() => {}}
      onConfirmed={onConfirmed}
    />
  )
  const invalidate = vi.spyOn(view.queryClient, 'invalidateQueries')
  return { onConfirmed, invalidate }
}

const MONEY_KEYS: Array<[string, () => readonly unknown[]]> = [
  [
    'the ledger (Wallet and Outstanding cards, invoices, transactions)',
    () => queryKeys.patients.balance('pat-1'),
  ],
  [
    'the side pin (Outstanding Balance and Payment Plans)',
    () => queryKeys.patients.summary('pat-1'),
  ],
  ['every plan list', () => queryKeys.paymentPlans.all],
]

describe('after Confirm & pay posted', () => {
  it.each(MONEY_KEYS)('%s is told it is out of date', async (_what, key) => {
    const { onConfirmed, invalidate } = mount()
    await screen.findByText('Scaling')
    const button = screen.getByRole('button', { name: /confirm & accept payment/i })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)

    await waitFor(() => expect(onConfirmed).toHaveBeenCalledTimes(1))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: key() })
  })

  it('and the Activity list is still told, as before', async () => {
    const { onConfirmed } = mount()
    await screen.findByText('Scaling')
    const button = screen.getByRole('button', { name: /confirm & accept payment/i })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)

    await waitFor(() => expect(onConfirmed).toHaveBeenCalledTimes(1))
    expect(confirmEstimate).toHaveBeenCalledTimes(1)
  })
})

describe('after an estimate is issued to collect later', () => {
  // No money moved, but an invoice was raised: what the patient owes (and their plans) changed.
  it.each(MONEY_KEYS)('%s is told it is out of date', async (_what, key) => {
    const { onConfirmed, invalidate } = mount()
    await screen.findByText('Scaling')
    fireEvent.click(screen.getByText('Take payment now'))
    const button = screen.getByRole('button', { name: /confirm \(issue\)/i })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)

    await waitFor(() => expect(onConfirmed).toHaveBeenCalledTimes(1))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: key() })
  })
})

describe('when nothing was confirmed', () => {
  it('a confirm the server refused refreshes nothing and tells nobody', async () => {
    vi.mocked(confirmEstimate).mockResolvedValue({
      success: false,
      error: 'Estimate already confirmed',
    })
    const { onConfirmed, invalidate } = mount()
    await screen.findByText('Scaling')
    const button = screen.getByRole('button', { name: /confirm & accept payment/i })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)

    await waitFor(() => expect(confirmEstimate).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(button).toBeEnabled())
    expect(onConfirmed).not.toHaveBeenCalled()
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.patients.balance('pat-1') })
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.patients.summary('pat-1') })
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.paymentPlans.all })
  })

  it('another patient’s screens are never told', async () => {
    const { onConfirmed, invalidate } = mount()
    await screen.findByText('Scaling')
    const button = screen.getByRole('button', { name: /confirm & accept payment/i })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)

    await waitFor(() => expect(onConfirmed).toHaveBeenCalledTimes(1))
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.patients.balance('pat-2') })
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.patients.summary('pat-2') })
  })
})
