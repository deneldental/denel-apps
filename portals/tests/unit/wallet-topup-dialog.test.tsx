/**
 * Task 8.13 (P2-23, P1-59) — the wallet top-up dialog and the browser's "Leave site?" prompt.
 *
 * The dialog kept what was typed after the top-up posted and after Discard (it reset its fields only
 * when it was opened again), and its guard did not know whether the dialog was open. So the browser
 * asked "Leave site?" about a top-up that had been taken, and about a form that was thrown away.
 *
 * The dialog is real; its network calls and the receipt are stubbed. Most tests keep `open` true
 * throughout, as a parent that has not closed the dialog yet (the fields themselves must be clean);
 * the last one has a parent that closes it, as the portal does.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/payments-v2', () => ({
  createDraftPayment: vi.fn(),
  postDraftPayment: vi.fn(),
}))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('@/shared/components/payment-method-select', () => ({
  PaymentMethodSelect: ({ id, value }: { id?: string; value: string }) => (
    <div id={id}>{`method ${value}`}</div>
  ),
}))
vi.mock('@/features/payments/components/receipt-view-dialog', () => ({
  ReceiptViewDialog: ({ open }: { open: boolean }) => (open ? <div>receipt shown</div> : null),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { toast } from 'sonner'
import { WalletTopUpDialog } from '@/features/payments/components/wallet-topup-dialog'
import { createDraftPayment, postDraftPayment } from '@/lib/actions/payments-v2'
import { api } from '@/lib/api-client'
import { browserAsks } from './_browser-asks'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

beforeEach(() => {
  vi.mocked(createDraftPayment).mockResolvedValue({ success: true, data: { id: 'pay-1' } } as never)
  vi.mocked(postDraftPayment).mockResolvedValue({ success: true, data: {} } as never)
  vi.mocked(api.get).mockResolvedValue({
    success: true,
    data: { patientName: 'Ama Mensah' },
  } as never)
})
afterEach(() => vi.resetAllMocks())

/** The dialog with `open` held true: the parent has not closed it. */
function mount() {
  const onOpenChange = vi.fn()
  const onPosted = vi.fn()
  renderWithRouter(
    <WalletTopUpDialog
      open
      onOpenChange={onOpenChange}
      patientId="pat-1"
      patientName="Ama Mensah"
      currentBalance={10000}
      onPosted={onPosted}
    />
  )
  return { onOpenChange, onPosted }
}

const amountBox = () => screen.getByLabelText('Amount (GHS)')
const topUp = () => screen.getByRole('button', { name: /^Top up GH/ })
const typeAmount = (value: string) => fireEvent.change(amountBox(), { target: { value } })

describe('the wallet top-up dialog and the leave-page prompt', () => {
  it('asks while an amount is typed that has not been posted, and not before', async () => {
    mount()
    expect(browserAsks()).toBe(false)

    typeAmount('50')

    expect(browserAsks()).toBe(true)
  })

  it('after success the browser does not ask', async () => {
    const { onOpenChange, onPosted } = mount()
    typeAmount('50')
    expect(browserAsks()).toBe(true)

    fireEvent.click(topUp())

    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    // The top-up is posted: nothing typed is left to lose, whether or not the parent has closed it.
    await waitFor(() => expect(browserAsks()).toBe(false))
  })

  // P1-59: "After choosing Discard on a portal form the browser can still ask Leave site?".
  it('after Discard the browser does not ask', async () => {
    const { onOpenChange } = mount()
    typeAmount('50')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    // Cancel asked first, so nothing has closed yet.
    expect(onOpenChange).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    await waitFor(() => expect(browserAsks()).toBe(false))
    // The form was thrown away, not just hidden.
    expect(amountBox()).toHaveValue(null)
  })

  it('an untouched dialog closes without asking', async () => {
    const { onOpenChange } = mount()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument()
  })

  it('does not ask once the parent has closed it, with the amount still typed', async () => {
    function Parent() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <button type="button" onClick={() => setOpen(false)}>
            parent closes it
          </button>
          <WalletTopUpDialog
            open={open}
            onOpenChange={setOpen}
            patientId="pat-1"
            currentBalance={10000}
          />
        </>
      )
    }
    renderWithRouter(<Parent />)
    typeAmount('50')
    expect(browserAsks()).toBe(true)

    // A click on the overlay is not the way a parent closes it; the parent's own state is.
    fireEvent.click(screen.getByRole('button', { name: 'parent closes it', hidden: true }))

    await waitFor(() => expect(browserAsks()).toBe(false))
  })
})

// Task 8.13, fix round 1 — a top-up the server REFUSES. The dialog threw the refusal from inside the
// submit callback, which has no catch: the button just came back, nothing said why, and the rejection went
// unhandled (the draft of a refused post stayed behind, once per try). It now says the server's sentence,
// keeps what was typed (it was not saved, so the guard keeps asking) and tries nothing on its own.
describe('a top-up the server refuses', () => {
  it('a refused draft says why, keeps the amount and tries nothing else', async () => {
    vi.mocked(createDraftPayment).mockResolvedValue({
      success: false,
      error: 'Top-ups are closed for this month.',
    } as never)
    const { onOpenChange, onPosted } = mount()
    typeAmount('50')

    fireEvent.click(topUp())

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Top-ups are closed for this month.')
    )
    await waitFor(() => expect(topUp()).toBeEnabled())
    // Nothing was posted or closed, and nothing was tried a second time on its own.
    expect(createDraftPayment).toHaveBeenCalledTimes(1)
    expect(postDraftPayment).not.toHaveBeenCalled()
    expect(onPosted).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    // The amount is still there, unsaved, so the browser keeps asking.
    expect(amountBox()).toHaveValue(50)
    expect(browserAsks()).toBe(true)
  })

  it('a refused post says why, keeps the amount and posts nothing twice', async () => {
    vi.mocked(postDraftPayment).mockResolvedValue({
      success: false,
      error: 'This payment can no longer be posted.',
    } as never)
    const { onOpenChange, onPosted } = mount()
    typeAmount('50')

    fireEvent.click(topUp())

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('This payment can no longer be posted.')
    )
    await waitFor(() => expect(topUp()).toBeEnabled())
    expect(createDraftPayment).toHaveBeenCalledTimes(1)
    expect(postDraftPayment).toHaveBeenCalledTimes(1)
    expect(onPosted).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(amountBox()).toHaveValue(50)
    expect(browserAsks()).toBe(true)
  })

  it.each([
    ['draft', createDraftPayment, 'Failed to create top-up draft'],
    ['post', postDraftPayment, 'Failed to post top-up'],
  ])('a refused %s that gives no sentence says a plain one', async (_what, refused, sentence) => {
    vi.mocked(refused).mockResolvedValue({ success: false } as never)
    mount()
    typeAmount('50')

    fireEvent.click(topUp())

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence))
  })

  it('after a refusal the person can try again, and the second try posts', async () => {
    vi.mocked(createDraftPayment)
      .mockResolvedValueOnce({ success: false, error: 'Try again in a minute.' } as never)
      .mockResolvedValueOnce({ success: true, data: { id: 'pay-2' } } as never)
    const { onPosted } = mount()
    typeAmount('50')

    fireEvent.click(topUp())
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Try again in a minute.'))
    await waitFor(() => expect(topUp()).toBeEnabled())
    expect(createDraftPayment).toHaveBeenCalledTimes(1)

    fireEvent.click(topUp())

    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1))
    expect(createDraftPayment).toHaveBeenCalledTimes(2)
    expect(postDraftPayment).toHaveBeenCalledWith('pay-2')
  })

  it('an accepted top-up still posts once, says so and shows no error', async () => {
    const { onOpenChange, onPosted } = mount()
    typeAmount('50')

    fireEvent.click(topUp())

    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(createDraftPayment).toHaveBeenCalledTimes(1)
    expect(vi.mocked(createDraftPayment).mock.calls[0][0]).toMatchObject({
      patientId: 'pat-1',
      amount: 5000,
      method: 'cash',
      allocations: [],
    })
    expect(postDraftPayment).toHaveBeenCalledWith('pay-1')
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Wallet topped up'))
    expect(toast.error).not.toHaveBeenCalled()
  })
})

// Task 8.20-C (P2-154) — every figure the dialog shows came from the typed CEDIS through a money
// formatter that takes CENTS: typing 50 drew "+GH₵0.50" in the preview, "Top up GH₵0.50" on the button
// and "Wallet topped up by GH₵0.50" in the toast, while the payment (5000 pesewas), the wallet and the
// dialog's own "New balance" were right. Now every figure is the typed amount in cedis.
describe('the figures the dialog shows are the typed amount', () => {
  it.each([
    ['50', '+GH₵50.00', 'Top up GH₵50.00', 'GH₵150.00'],
    ['12.5', '+GH₵12.50', 'Top up GH₵12.50', 'GH₵112.50'],
    ['0.5', '+GH₵0.50', 'Top up GH₵0.50', 'GH₵100.50'],
    ['1234.56', '+GH₵1,234.56', 'Top up GH₵1,234.56', 'GH₵1,334.56'],
  ])('typing %s shows %s in the preview and "%s" on the button', (typed, preview, label, balance) => {
    mount()

    typeAmount(typed)

    expect(screen.getByText(preview)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: label })).toBeInTheDocument()
    // The balance beside them was already right: the figures agree with each other.
    expect(screen.getByText(balance)).toBeInTheDocument()
  })

  it('an empty box shows nothing added and a button with no figure', () => {
    mount()

    expect(screen.getByText('+GH₵0.00')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Top up' })).toBeDisabled()
  })

  it.each([
    ['50', 'Wallet topped up by GH₵50.00', 5000],
    ['12.5', 'Wallet topped up by GH₵12.50', 1250],
  ])('typing %s: the success toast says "%s" and the payment is %s pesewas', async (typed, said, pesewas) => {
    const { onPosted } = mount()
    typeAmount(typed)

    fireEvent.click(screen.getByRole('button', { name: /^Top up GH/ }))

    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1))
    expect(toast.success).toHaveBeenCalledWith(said)
    // What is posted does not change: whole pesewas.
    expect(vi.mocked(createDraftPayment).mock.calls[0][0]).toMatchObject({
      patientId: 'pat-1',
      amount: pesewas,
      allocations: [],
    })
  })
})
