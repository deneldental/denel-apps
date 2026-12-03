/**
 * Task 8.22-B (P2-206) — Receive Payment tells every money screen of the patient when it has posted.
 *
 * The dialog invalidated the patient's ledger query only (`queryKeys.patients.balance`), so the Wallet and
 * Outstanding cards and the invoice list refreshed, but the side pin's Payment Plans card ("Installments
 * 1 of 6", "Next due") and the plan lists did not: a payment on a plan, or on a plan's invoice, left them
 * as they were until a reload. It now invalidates the same set a created plan does (`patientMoneyKeys`).
 *
 * The dialog is real. Its network calls are stubbed, and so are the method picker and the print helpers.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/invoices-v2', () => ({
  listPatientInvoices: vi.fn(),
  listPlanInvoices: vi.fn(),
  listInvoiceLines: vi.fn(),
}))
vi.mock('@/lib/actions/payments-v2', () => ({
  createDraftPayment: vi.fn(),
  postDraftPayment: vi.fn(),
}))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('@/shared/components/payment-method-select', () => ({
  PaymentMethodSelect: ({ value }: { value: string }) => <span>{`method ${value}`}</span>,
}))
vi.mock('@/shared/utils/receipt', () => ({
  openReceiptWindow: vi.fn(),
  printOutstandingBalanceSlip: vi.fn(),
}))
vi.mock('react-to-print', () => ({ useReactToPrint: () => vi.fn() }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { ReceivePaymentDialog } from '@/features/payments/components/receive-payment-dialog'
import { listInvoiceLines, listPatientInvoices, listPlanInvoices } from '@/lib/actions/invoices-v2'
import { createDraftPayment, postDraftPayment } from '@/lib/actions/payments-v2'
import { api } from '@/lib/api-client'
import { queryKeys } from '@/lib/query-keys'
import { openReceiptWindow } from '@/shared/utils/receipt'
import { renderWithRouter } from './_test-utils'

const INVOICE = {
  id: 'inv-a',
  invoiceNumber: 'INV-A',
  status: 'issued',
  balance: 50000,
  dueDate: '2026-10-01',
  treatments: null,
}
const LEDGER = {
  walletBalance: 0,
  outstandingBalance: 50000,
  outstandingInvoices: [
    { id: 'inv-a', invoiceNumber: 'INV-A', balance: 50000, dueDate: '2026-10-01' },
  ],
}
const RECEIPT = {
  patientName: 'Ama Mensah',
  amountPaid: 10000,
  paymentType: 'cash',
  paymentFor: 'Scaling',
  clinicName: 'Denel Dental Clinic',
  generatedAt: '2026-12-03T10:00:00Z',
}

beforeAll(() => {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>
  proto.hasPointerCapture ??= () => false
  proto.setPointerCapture ??= () => {}
  proto.releasePointerCapture ??= () => {}
  proto.scrollIntoView ??= () => {}
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (url: string) => {
    if (url.includes('/ledger')) return { success: true, data: LEDGER }
    if (url.includes('/receipt')) return { success: true, data: RECEIPT }
    return { success: true, data: { name: 'Ama Mensah' } }
  }) as never)
  vi.mocked(listPatientInvoices).mockResolvedValue({
    success: true,
    data: [INVOICE] as never,
    error: undefined,
  })
  vi.mocked(listPlanInvoices).mockResolvedValue({
    success: true,
    data: [INVOICE] as never,
    error: undefined,
  })
  vi.mocked(listInvoiceLines).mockResolvedValue({ success: true, data: [], error: undefined })
  vi.mocked(createDraftPayment).mockResolvedValue({ success: true, data: { id: 'pay-1' } } as never)
  vi.mocked(postDraftPayment).mockResolvedValue({ success: true, data: {} } as never)
  vi.mocked(openReceiptWindow).mockReturnValue({ close: vi.fn() } as unknown as Window)
})
afterEach(() => vi.resetAllMocks())

function mount(extra: Record<string, unknown> = {}) {
  const onPosted = vi.fn()
  const view = renderWithRouter(
    <ReceivePaymentDialog
      open
      onOpenChange={() => {}}
      patientId="pat-1"
      onPosted={onPosted}
      {...extra}
    />
  )
  const invalidate = vi.spyOn(view.queryClient, 'invalidateQueries')
  return { onPosted, invalidate }
}

async function postHundred() {
  await screen.findByText(/invoices being paid/i)
  await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getAllByPlaceholderText('0.00').length).toBeGreaterThan(0))
  fireEvent.change(screen.getAllByPlaceholderText('0.00')[0], { target: { value: '100.00' } })
  const post = screen.getByRole('button', { name: /post (payment|\d+ payments)/i })
  await waitFor(() => expect(post).toBeEnabled())
  fireEvent.click(post)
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

describe('after a payment is posted', () => {
  it.each(MONEY_KEYS)('at a visit, %s is told it is out of date', async (_what, key) => {
    const { onPosted, invalidate } = mount({ planId: 'plan-1', appointmentId: 'appt-1' })
    await postHundred()

    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: key() })
  })

  it.each(
    MONEY_KEYS
  )('on an invoice, once the receipt is dismissed, %s is told it is out of date', async (_what, key) => {
    const { onPosted, invalidate } = mount({ invoiceId: 'inv-a' })
    await postHundred()

    // The receipt shows by itself; the dialog finishes (and refreshes) when it is dismissed.
    expect(await screen.findByText('Ama Mensah')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0])

    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: key() })
  })

  it('another patient’s screens are not told', async () => {
    const { onPosted, invalidate } = mount({ planId: 'plan-1', appointmentId: 'appt-1' })
    await postHundred()

    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1))
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.patients.balance('pat-2') })
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.patients.summary('pat-2') })
  })
})
