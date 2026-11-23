/**
 * Task 8.18 (P2-81a) — the Refund dialog and credit an unpaid insurance claim put in the wallet.
 *
 * A reconciliation entry credits the wallet by what the clinic charged the insurer before the insurer has
 * paid, so that part of the wallet cannot be paid out in cash. `GET /api/payments/patient/:id/credit` keeps
 * `depositBalance` = the whole wallet (Receive Payment pays invoices with it) and adds `refundableBalance`
 * and `heldBack`. The dialog caps the refund at the REFUNDABLE figure and says what is held back. With no
 * claim nothing on screen changes (`refund-dialog.test.tsx` runs unedited).
 *
 * The dialog is real; only the network and the payment-method lookup are stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/payments-v2', () => ({ getPatientCredit: vi.fn() }))
vi.mock('@/lib/actions/credit-notes', () => ({ postRefund: vi.fn() }))
const lookup = vi.hoisted(() => ({
  methods: [] as Array<{ id: string; name: string; displayName: string; isActive: boolean }>,
}))
vi.mock('@/shared/hooks/use-payment-methods', () => ({
  usePaymentMethods: () => ({ methods: lookup.methods, isLoading: false, error: null }),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { toast } from 'sonner'
import { RefundDialog } from '@/features/payments/components/refund-dialog'
import { postRefund } from '@/lib/actions/credit-notes'
import { getPatientCredit } from '@/lib/actions/payments-v2'
import { formatCurrency } from '@/shared/utils/currency'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const CASH = { id: 'm1', name: 'cash', displayName: 'Cash', isActive: true }

/** GHS 50.00 deposit + GHS 30.00 from an unpaid claim: a wallet of GHS 80.00, of which GHS 50.00 refunds. */
const WALLET = 8000
const REFUNDABLE = 5000
const HELD_BACK = 3000

const serve = (data: Record<string, number>) =>
  vi.mocked(getPatientCredit).mockResolvedValue({ success: true, data: data as never })

beforeEach(() => {
  lookup.methods = [CASH]
  serve({
    depositBalance: WALLET,
    refundableBalance: REFUNDABLE,
    heldBack: HELD_BACK,
    arBalance: 0,
  })
  vi.mocked(postRefund).mockResolvedValue({
    success: true,
    data: {
      payment: { id: 'pay-9', paymentNumber: 'PAY-0009' },
      journalEntry: { id: 'je-9', entryNumber: 'JE-0009' },
    },
  })
})
afterEach(() => vi.resetAllMocks())

function mount() {
  return renderWithRouter(
    <RefundDialog open onOpenChange={vi.fn()} patientId="pat-1" patientName="Ama Mensah" />
  )
}

const amountBox = () => screen.getByLabelText('Amount')
const postButton = () => screen.getByRole('button', { name: 'Post refund' })
const creditRow = () => screen.getByText('Available patient credit').parentElement
const heldBackNote = () => screen.queryByText(/held back/i)

describe('the Refund dialog with credit held back for an unpaid claim', () => {
  it('shows the refundable figure as the available credit, and says what is held back and why', async () => {
    mount()

    // The wallet is GHS 80.00; GHS 50.00 of it can be refunded now.
    expect(await screen.findByText(formatCurrency(REFUNDABLE))).toBeInTheDocument()
    expect(creditRow()).not.toHaveTextContent(formatCurrency(WALLET))
    const note = await screen.findByText(/held back/i)
    expect(note).toHaveTextContent(formatCurrency(HELD_BACK))
    expect(note).toHaveTextContent(/an insurance claim the insurer has not paid yet/i)
    expect(note).toHaveTextContent(/once the insurer.s payment is recorded/i)
  })

  it('says what the figure is: what can be refunded now, not the ledger’s Wallet card', async () => {
    mount()
    await screen.findByText(formatCurrency(REFUNDABLE))

    // The figure is the refundable part of the wallet, so the sentence above it must not call it the
    // figure the Wallet card shows (that card shows the whole wallet).
    const description = screen.getByText(/Refunds are paid out of the patient.s wallet credit/)
    expect(description).toHaveTextContent(/what can be refunded now/)
    expect(description).not.toHaveTextContent(/wallet card/i)
  })

  it('takes the refundable part to the pesewa and not a pesewa more: the wallet is not the cap', async () => {
    mount()
    await screen.findByText(formatCurrency(REFUNDABLE))

    fireEvent.change(amountBox(), { target: { value: '50' } })
    expect(postButton()).toBeEnabled()

    // GHS 50.01 is within the wallet (GHS 80.00) but past what can be refunded.
    fireEvent.change(amountBox(), { target: { value: '50.01' } })
    expect(postButton()).toBeDisabled()
    expect(screen.getByText('Refund exceeds available credit')).toBeInTheDocument()

    // The whole wallet used to be allowed.
    fireEvent.change(amountBox(), { target: { value: '80' } })
    expect(postButton()).toBeDisabled()
  })

  it('refunds what was typed, in pesewas, as before', async () => {
    mount()
    await screen.findByText(formatCurrency(REFUNDABLE))

    fireEvent.change(amountBox(), { target: { value: '50' } })
    fireEvent.click(postButton())

    await waitFor(() => expect(postRefund).toHaveBeenCalledTimes(1))
    expect(vi.mocked(postRefund).mock.calls[0][0]).toMatchObject({
      patientId: 'pat-1',
      amount: 5000,
      method: 'cash',
    })
  })

  it('shows the server’s sentence when it refuses a refund that reaches into the held-back credit', async () => {
    const sentence =
      "GHS 30.00 of this patient's credit is held back while an insurance claim of theirs is unpaid, so only GHS 50.00 can be refunded now. The rest can be refunded once the insurer's payment is recorded."
    vi.mocked(postRefund).mockResolvedValue({ success: false, error: sentence })
    mount()
    await screen.findByText(formatCurrency(REFUNDABLE))

    fireEvent.change(amountBox(), { target: { value: '50' } })
    fireEvent.click(postButton())

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence))
  })

  it('a patient whose whole credit is held back has nothing to refund yet, and the dialog says why', async () => {
    serve({ depositBalance: 3000, refundableBalance: 0, heldBack: 3000, arBalance: 0 })
    mount()

    expect(await screen.findByText(/no wallet credit available to refund/i)).toBeInTheDocument()
    expect(heldBackNote()).toHaveTextContent(formatCurrency(3000))
    expect(amountBox()).toBeDisabled()
    expect(postButton()).toBeDisabled()
  })

  it('with no claim, nothing is held back and the whole wallet refunds, as before', async () => {
    serve({ depositBalance: WALLET, refundableBalance: WALLET, heldBack: 0, arBalance: 0 })
    mount()

    expect(await screen.findByText(formatCurrency(WALLET))).toBeInTheDocument()
    expect(heldBackNote()).not.toBeInTheDocument()
    fireEvent.change(amountBox(), { target: { value: '80' } })
    expect(postButton()).toBeEnabled()
    fireEvent.change(amountBox(), { target: { value: '80.01' } })
    expect(postButton()).toBeDisabled()
  })

  it('an answer without the new figures (an older server) is read as before: the wallet is the cap', async () => {
    serve({ depositBalance: WALLET, arBalance: 0 })
    mount()

    expect(await screen.findByText(formatCurrency(WALLET))).toBeInTheDocument()
    expect(heldBackNote()).not.toBeInTheDocument()
    fireEvent.change(amountBox(), { target: { value: '80' } })
    expect(postButton()).toBeEnabled()
  })
})
