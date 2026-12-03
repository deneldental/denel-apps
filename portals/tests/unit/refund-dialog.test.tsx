/**
 * Task 8.2 (P2-41) — the Refund dialog on the patient's wallet.
 * See project-docs/production-walkthrough/register.md (P2-41).
 *
 * A deposit could never be refunded: the page listed nobody, and the credit read behind this dialog
 * answered GH₵0 for a patient who held credit, so the amount box and the button stayed off. The
 * backend now answers both from the wallet (the figure the ledger's Wallet card shows). This dialog:
 *
 *  - shows that wallet figure as "Available patient credit" and lets a refund up to it be posted;
 *  - offers only methods that move money OUT of the clinic: not Wallet credit (it is what is being
 *    refunded: a refund by wallet would post DR 2200 / CR 2200) and not Insurance;
 *  - works in the unit the API speaks. The box takes cedis ("40.50"); the credit and the refund body
 *    are pesewas. It compared and sent the typed cedis as if they were pesewas, which nobody noticed
 *    while no patient was ever listed: GH₵40.00 would have refunded GH₵0.40 and GH₵40.50 would have
 *    been refused.
 *
 * The dialog is real; only the network and the payment-method lookup are stubbed.
 */
import { cents } from '@denel/utils'
import { onlineManager } from '@tanstack/react-query'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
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
import { queryKeys } from '@/lib/query-keys'
import { formatCurrency } from '@/shared/utils/currency'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const CASH = { id: 'm1', name: 'cash', displayName: 'Cash', isActive: true }
const CARD = { id: 'm2', name: 'card', displayName: 'Card', isActive: true }
const MOMO = { id: 'm3', name: 'momo', displayName: 'Mobile Money', isActive: true }
const INSURANCE = { id: 'm4', name: 'insurance', displayName: 'Insurance', isActive: true }
const WALLET = { id: 'm5', name: 'wallet', displayName: 'Wallet credit', isActive: true }

/** The patient's wallet: GHS 250.50, in pesewas. */
const WALLET_FIGURE = 25050

beforeEach(() => {
  lookup.methods = [CASH, CARD, MOMO, INSURANCE, WALLET]
  vi.mocked(getPatientCredit).mockResolvedValue({
    success: true,
    data: { depositBalance: cents(WALLET_FIGURE), arBalance: cents(0) },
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
  const onOpenChange = vi.fn()
  const onPosted = vi.fn()
  const { queryClient } = renderWithRouter(
    <RefundDialog
      open
      onOpenChange={onOpenChange}
      patientId="pat-1"
      patientName="Ama Mensah"
      onPosted={onPosted}
    />
  )
  return { onOpenChange, onPosted, queryClient }
}

const amountBox = () => screen.getByLabelText('Amount')
const postButton = () => screen.getByRole('button', { name: 'Post refund' })

/** Wait until the wallet figure has been read and drawn. */
const creditShown = () => screen.findByText(formatCurrency(WALLET_FIGURE))

describe('the Refund dialog', () => {
  it('Available patient credit shows the wallet figure and enables the button', async () => {
    mount()
    // Loading is not unread: the row waits, it does not flash "Could not be read" first.
    expect(screen.getByText('Available patient credit').parentElement).not.toHaveTextContent(
      /could not be read/i
    )
    await creditShown()

    const row = screen.getByText('Available patient credit').parentElement
    expect(row).toHaveTextContent(formatCurrency(WALLET_FIGURE))
    expect(getPatientCredit).toHaveBeenCalledWith('pat-1')
    // The box is open (it was disabled while the credit read GH₵0), and the button waits for an amount.
    expect(amountBox()).toBeEnabled()
    expect(screen.queryByText(/no wallet credit available/i)).not.toBeInTheDocument()
    expect(postButton()).toBeDisabled()

    fireEvent.change(amountBox(), { target: { value: '40' } })

    expect(postButton()).toBeEnabled()
  })

  it('the method list has no Wallet credit and no Insurance', async () => {
    mount()
    await creditShown()

    fireEvent.click(screen.getByRole('combobox', { name: 'Method' }))

    const options = (await screen.findAllByRole('option')).map((o) => o.textContent)
    expect(options).toEqual(['Cash', 'Card', 'Mobile Money'])
  })

  it('refunds what was typed in pesewas, not as cedis read as pesewas', async () => {
    const { onPosted } = mount()
    await creditShown()

    fireEvent.change(amountBox(), { target: { value: '40.50' } })
    fireEvent.click(postButton())

    await waitFor(() => expect(postRefund).toHaveBeenCalledTimes(1))
    expect(vi.mocked(postRefund).mock.calls[0][0]).toMatchObject({
      patientId: 'pat-1',
      amount: 4050,
      method: 'cash',
    })
    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1))

    // A number box hands over ".5" for half a cedi: that is 50 pesewas, not a precision error.
    fireEvent.change(amountBox(), { target: { value: '.5' } })
    expect(screen.queryByText('Amount must have at most 2 decimal places')).not.toBeInTheDocument()
    expect(postButton()).toBeEnabled()
    fireEvent.click(postButton())
    await waitFor(() => expect(postRefund).toHaveBeenCalledTimes(2))
    expect(vi.mocked(postRefund).mock.calls[1][0]).toMatchObject({ amount: 50 })
  })

  it('takes the whole wallet but not a pesewa more', async () => {
    mount()
    await creditShown()

    fireEvent.change(amountBox(), { target: { value: '250.50' } })
    expect(postButton()).toBeEnabled()

    // GH₵300.00 is more than the GH₵250.50 held: the box compared cedis with pesewas, so it let this through.
    fireEvent.change(amountBox(), { target: { value: '300' } })
    expect(postButton()).toBeDisabled()
    expect(screen.getByText('Refund exceeds available credit')).toBeInTheDocument()

    fireEvent.change(amountBox(), { target: { value: '250.51' } })
    expect(postButton()).toBeDisabled()

    // ".50" is fifty pesewas and fine; three decimals and an exponent are refused, and say why.
    fireEvent.change(amountBox(), { target: { value: '.50' } })
    expect(screen.queryByText('Amount must have at most 2 decimal places')).not.toBeInTheDocument()
    expect(postButton()).toBeEnabled()
    for (const typed of ['1.005', '1e3']) {
      fireEvent.change(amountBox(), { target: { value: typed } })
      expect(screen.getByText('Amount must have at most 2 decimal places')).toBeInTheDocument()
      expect(postButton(), `typed ${typed}`).toBeDisabled()
    }
  })

  it('says a patient with an empty wallet has nothing to refund, and keeps the button off', async () => {
    vi.mocked(getPatientCredit).mockResolvedValue({
      success: true,
      data: { depositBalance: cents(0), arBalance: cents(0) },
    })
    mount()

    expect(await screen.findByText(/no wallet credit available to refund/i)).toBeInTheDocument()
    expect(amountBox()).toBeDisabled()
    expect(postButton()).toBeDisabled()
  })

  it('says the credit could not be read, and not that there is none, when the read fails', async () => {
    vi.mocked(getPatientCredit)
      .mockResolvedValueOnce({ success: false, error: 'Network down' })
      .mockResolvedValue({
        success: true,
        data: { depositBalance: cents(WALLET_FIGURE), arBalance: cents(0) },
      })
    mount()

    // A figure that could not be read is said to be unread: not GH₵0.00, and not "no credit".
    const unread = await screen.findByText(/could not be read/i)
    expect(unread).toHaveClass('text-destructive-text')
    const row = screen.getByText('Available patient credit').parentElement
    expect(row).toHaveTextContent(/could not be read/i)
    expect(row).not.toHaveTextContent(formatCurrency(0))
    expect(amountBox()).toBeDisabled()
    expect(postButton()).toBeDisabled()
    expect(screen.queryByText(/no wallet credit available/i)).not.toBeInTheDocument()

    // Try again reads it once more, and the figure then shows and opens the box.
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    await creditShown()
    expect(getPatientCredit).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(/could not be read/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    expect(amountBox()).toBeEnabled()
  })

  it('says the credit could not be read, and not that there is none, while the browser is offline', async () => {
    // Offline, TanStack PAUSES the read: it has not failed and is not loading, so a dialog that only
    // watches for an error would draw the empty figure and "no wallet credit available".
    onlineManager.setOnline(false)
    try {
      mount()

      expect(await screen.findByText(/could not be read/i)).toBeInTheDocument()
      const row = screen.getByText('Available patient credit').parentElement
      expect(row).not.toHaveTextContent(formatCurrency(0))
      expect(screen.queryByText(/no wallet credit available/i)).not.toBeInTheDocument()
      expect(amountBox()).toBeDisabled()
      expect(postButton()).toBeDisabled()
      expect(getPatientCredit).not.toHaveBeenCalled()
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('does not trust a figure it read before when the next read fails', async () => {
    mount()
    await creditShown()
    // A refund the server refused makes the dialog read the credit again (so its cap never leans on a
    // stale copy); that second read fails.
    vi.mocked(postRefund).mockResolvedValue({ success: false, error: 'The bank said no' })
    vi.mocked(getPatientCredit).mockResolvedValue({ success: false, error: 'Network down' })
    fireEvent.change(amountBox(), { target: { value: '40' } })
    fireEvent.click(postButton())

    expect(await screen.findByText(/could not be read/i)).toBeInTheDocument()
    expect(screen.getByText('Available patient credit').parentElement).not.toHaveTextContent(
      formatCurrency(WALLET_FIGURE)
    )
    expect(amountBox()).toBeDisabled()
    expect(postButton()).toBeDisabled()
  })

  it('stops saying the refund is over the credit once that credit can no longer be read', async () => {
    const { queryClient } = mount()
    await creditShown()
    fireEvent.change(amountBox(), { target: { value: '300' } })
    expect(screen.getByText('Refund exceeds available credit')).toBeInTheDocument()

    vi.mocked(getPatientCredit).mockResolvedValue({ success: false, error: 'Network down' })
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: queryKeys.patients.credit('pat-1') })
    })

    expect(await screen.findByText(/could not be read/i)).toBeInTheDocument()
    expect(screen.queryByText('Refund exceeds available credit')).not.toBeInTheDocument()
    expect(postButton()).toBeDisabled()
  })
})

// Task 8.22-B (P2-206): a refund lowers the wallet, which the patient's ledger draws as its Wallet card (and
// lists among its transactions). The dialog refreshed only the credit read behind it, so the ledger's cards
// read the wallet from before the refund until the page was reloaded. It now tells the ledger and the rest
// of the patient's money screens (`patientMoneyKeys`) as well.
describe('after a refund is posted', () => {
  // Task 8.22-E fix round 1 (M-3): the receptionist posts deposit refunds, and a journal-entry number is an
  // accountant's reference. The toast keeps the payment number (the one she can find on the Payments page)
  // and drops the entry, even though the server answers with both.
  it('says the refund is done and names its payment number, with no journal-entry number', async () => {
    const { onPosted } = mount()
    await creditShown()

    fireEvent.change(amountBox(), { target: { value: '40' } })
    fireEvent.click(postButton())

    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1))
    expect(toast.success).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledWith('Refunded — payment PAY-0009')
    expect(vi.mocked(toast.success).mock.calls[0][0]).not.toMatch(/JE/)
  })

  it('says only that it was refunded when the server sent no payment number', async () => {
    vi.mocked(postRefund).mockResolvedValue({ success: true } as never)
    const { onPosted } = mount()
    await creditShown()

    fireEvent.change(amountBox(), { target: { value: '40' } })
    fireEvent.click(postButton())

    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1))
    expect(toast.success).toHaveBeenCalledWith('Refunded')
  })

  it('the patient’s ledger, side pin and plan lists are told they are out of date, with the credit read', async () => {
    const { queryClient, onPosted } = mount()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await creditShown()

    fireEvent.change(amountBox(), { target: { value: '40' } })
    fireEvent.click(postButton())

    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.credit('pat-1') })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.balance('pat-1') })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.summary('pat-1') })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.paymentPlans.all })
  })

  it('a refund the server refused refreshes only what it re-reads: the credit', async () => {
    vi.mocked(postRefund).mockResolvedValue({ success: false, error: 'The bank said no' })
    const { queryClient, onPosted } = mount()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await creditShown()

    fireEvent.change(amountBox(), { target: { value: '40' } })
    fireEvent.click(postButton())

    await waitFor(() => expect(postRefund).toHaveBeenCalledTimes(1))
    expect(onPosted).not.toHaveBeenCalled()
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.patients.balance('pat-1') })
  })
})
