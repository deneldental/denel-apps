/**
 * Task 8.2, fix round 1 — the invoice composer's "Apply credit" button, now that it is live.
 * See project-docs/production-walkthrough/register.md (P2-41).
 *
 * `/credit` answers the patient's wallet since Task 8.2, so the button (shown for an open invoice while
 * the wallet is above 0) appears for the first time. It must:
 *  - label what a click can apply to THIS invoice, min(what it owes, the wallet), not the whole wallet;
 *  - say what was applied in cedis ("Applied GH₵30.00 from 1 payment"), not the raw pesewas the server
 *    sends;
 *  - refresh what the click changed: the patient's ledger (wallet card, outstanding invoices,
 *    transactions) as Receive Payment does when it posts, and the payment lists;
 *  - show the server's sentence as it is when nothing could be applied (the FIFO route now says WHY
 *    when the wallet's credit was not paid in as a payment).
 *
 * The page is real; its network calls are stubbed.
 */
import { cents } from '@denel/utils'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/invoices-v2', () => ({
  getInvoice: vi.fn(),
  listInvoiceLines: vi.fn(),
  addInvoiceLine: vi.fn(),
  removeInvoiceLine: vi.fn(),
  issueInvoice: vi.fn(),
  voidInvoice: vi.fn(),
  applyInvoiceCredit: vi.fn(),
}))
vi.mock('@/lib/actions/accounting', () => ({
  listAccounts: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/lib/actions/credit-notes', () => ({
  listCreditNotes: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/lib/actions/payments-v2', () => ({ getPatientCredit: vi.fn() }))
vi.mock('@/lib/actions/specialists', () => ({
  listSpecialists: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/lib/permissions-context', () => ({ usePermissions: () => ({ isAdmin: false }) }))
vi.mock('@/features/audit-logs/components/view-audit-history-link', () => ({
  ViewAuditHistoryLink: () => null,
}))
vi.mock('@/features/payments/components/receive-payment-dialog', () => ({
  ReceivePaymentDialog: () => null,
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { toast } from 'sonner'
import InvoiceComposerPage from '@/features/invoices/pages/invoice-composer'
import { patientMoneyKeys } from '@/features/patients/lib/patient-money-keys'
import { applyInvoiceCredit, getInvoice, listInvoiceLines } from '@/lib/actions/invoices-v2'
import { getPatientCredit } from '@/lib/actions/payments-v2'
import { queryKeys } from '@/lib/query-keys'
import { formatCurrency } from '@/shared/utils/currency'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

/** An issued invoice that still owes GH₵30.00. */
const OWED = 3000
/** The patient's wallet: GH₵100.00. */
const WALLET = 10000

beforeEach(() => {
  vi.mocked(getInvoice).mockResolvedValue({
    success: true,
    data: {
      id: 'inv-1',
      invoiceNumber: 'INV-0042',
      patientId: 'pat-1',
      status: 'issued',
      currency: 'GHS',
      subtotal: 5000,
      discountTotal: 0,
      taxableAmount: 5000,
      taxTotal: 0,
      total: 5000,
      balance: OWED,
    },
  } as never)
  vi.mocked(listInvoiceLines).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getPatientCredit).mockResolvedValue({
    success: true,
    data: { depositBalance: cents(WALLET), arBalance: cents(0) },
  })
  vi.mocked(applyInvoiceCredit).mockResolvedValue({
    success: true,
    data: {
      applied: [{ paymentId: 'pay-1', amount: OWED }],
      totalApplied: OWED,
      remainingInvoiceBalance: 0,
    },
  })
})
afterEach(() => vi.resetAllMocks())

function mount() {
  return renderWithRouter(
    <Routes>
      <Route path="/invoices/:id" element={<InvoiceComposerPage />} />
    </Routes>,
    { initialRoute: '/invoices/inv-1' }
  )
}

const applyButton = () => screen.findByRole('button', { name: /^apply credit/i })

describe('the invoice composer Apply credit button', () => {
  it('labels the credit that can be applied to this invoice, not the whole wallet', async () => {
    mount()

    const button = await applyButton()

    expect(button).toHaveTextContent(`Apply credit (${formatCurrency(OWED)})`)
    expect(button).not.toHaveTextContent(formatCurrency(WALLET))
    expect(button).toHaveAttribute('title', expect.stringContaining(formatCurrency(OWED)))
  })

  it('labels the whole wallet when the invoice owes more than it holds', async () => {
    vi.mocked(getPatientCredit).mockResolvedValue({
      success: true,
      data: { depositBalance: cents(2000), arBalance: cents(0) },
    })
    mount()

    expect(await applyButton()).toHaveTextContent(`Apply credit (${formatCurrency(2000)})`)
  })

  it('is not shown while the wallet is empty', async () => {
    vi.mocked(getPatientCredit).mockResolvedValue({
      success: true,
      data: { depositBalance: cents(0), arBalance: cents(0) },
    })
    mount()

    await screen.findByRole('button', { name: /receive payment/i })
    await waitFor(() => expect(getPatientCredit).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: /^apply credit/i })).not.toBeInTheDocument()
  })

  it('says what was applied in cedis and from how many payments', async () => {
    mount()

    fireEvent.click(await applyButton())

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    expect(toast.success).toHaveBeenCalledWith('Applied GH₵30.00 from 1 payment')
    expect(vi.mocked(toast.success).mock.calls[0][0]).not.toMatch(/\b3000\b/)
  })

  it('refreshes the ledger of the patient and the payment lists after the click', async () => {
    const { queryClient } = mount()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    fireEvent.click(await applyButton())

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    const keys = invalidate.mock.calls.map((call) => JSON.stringify(call[0]?.queryKey))
    expect(keys).toContain(JSON.stringify(queryKeys.patients.balance('pat-1')))
    expect(keys).toContain(JSON.stringify(queryKeys.payments.all))
    expect(keys).toContain(JSON.stringify(queryKeys.paymentPlans.all))
  })

  // Fix round 2 (I-3, P2-206): the click pays an invoice down from the wallet, so the side pin's Outstanding
  // Balance (the patient's summary) is out of date too, with the ledger and the plan lists: the whole set of
  // the patient's money (`patientMoneyKeys`), each told once.
  it('also tells the side pin’s summary of that patient, and tells every key once', async () => {
    const { queryClient } = mount()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    fireEvent.click(await applyButton())

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    const keys = invalidate.mock.calls.map((call) => JSON.stringify(call[0]?.queryKey))
    expect(keys).toContain(JSON.stringify(queryKeys.patients.summary('pat-1')))
    for (const money of patientMoneyKeys('pat-1')) {
      expect(keys.filter((k) => k === JSON.stringify(money))).toHaveLength(1)
    }
  })

  it('shows the sentence of the server as it is when nothing could be applied, and refreshes nothing', async () => {
    const sentence =
      "The patient's wallet holds GHS 100.00, but none of it was paid in as a payment that can be applied from here (credit from a credit note, for example). Use Receive payment and choose Wallet credit."
    vi.mocked(applyInvoiceCredit).mockResolvedValue({ success: false, error: sentence })
    const { queryClient } = mount()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    fireEvent.click(await applyButton())

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence))
    expect(toast.success).not.toHaveBeenCalled()
    expect(invalidate).not.toHaveBeenCalled()
  })
})
