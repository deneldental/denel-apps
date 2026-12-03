/**
 * Task 8.22-C-1 (P2-207, the owner's decision of 2026-12-03) — a part payment at Confirm & pay says what
 * it is.
 *
 * The sheet has always accepted LESS than the total (the invoice is issued part-paid and the rest stays
 * owing) and kept it to a small note, "Remaining balance: GH₵50.00", so a receptionist pressed the button
 * by mistake expecting a refusal. The decision: keep accepting it, but say it plainly. With a payment being
 * taken now and an amount above zero and below the total, the sheet says "This is a part payment: GH₵50.00
 * stays unpaid." in the note's amber, in place of "Remaining balance". The button is neither changed nor
 * blocked; the overpayment sentence, the wallet sentence and the collect-later sentence are as they were.
 *
 * The sheet is real; its network calls, the method picker and the receipt printer are stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/worklist', () => ({ confirmEstimate: vi.fn() }))
vi.mock('@/lib/actions/specialists', () => ({ listSpecialistDirectory: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
// A picker a test can switch to the wallet with one click.
vi.mock('@/shared/components/payment-method-select', () => ({
  PaymentMethodSelect: ({
    value,
    onValueChange,
  }: {
    value: string
    onValueChange: (method: string) => void
  }) => (
    <button type="button" onClick={() => onValueChange('wallet')}>
      {`method ${value}`}
    </button>
  ),
}))
vi.mock('@/shared/utils/receipt', () => ({ generatePaymentReceipt: vi.fn() }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { ConfirmEstimateSheet } from '@/features/activity/components/confirm-estimate-sheet'
import { listSpecialistDirectory } from '@/lib/actions/specialists'
import { confirmEstimate } from '@/lib/actions/worklist'
import { api } from '@/lib/api-client'
import { formatCurrency } from '@/shared/utils/currency'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

/** GH₵300.00 and GH₵200.00: an estimate of GH₵500.00. */
beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (url: string) =>
    url.includes('/ledger')
      ? { success: true, data: { walletBalance: 0 } }
      : {
          success: true,
          data: {
            lines: [
              { id: 'l1', description: 'Scaling', quantity: 1, lineTotal: 30000 },
              { id: 'l2', description: 'Whitening', quantity: 1, lineTotal: 20000 },
            ],
          },
        }) as never)
  vi.mocked(listSpecialistDirectory).mockResolvedValue({
    success: true,
    data: [],
    error: undefined,
  } as never)
  vi.mocked(confirmEstimate).mockResolvedValue({
    success: true,
    data: { invoiceId: 'inv-1', paymentId: 'pay-1' },
  })
})
afterEach(() => vi.resetAllMocks())

function mount() {
  renderWithRouter(
    <ConfirmEstimateSheet
      appointmentId="appt-1"
      patientId="pat-1"
      patientName="Ama Mensah"
      estimateTotal={50000}
      estimateInvoiceId="inv-1"
      open
      onOpenChange={() => {}}
      onConfirmed={() => {}}
    />
  )
}

/** The amount boxes (cedis text), in order. */
const amountBoxes = () => screen.getAllByRole('spinbutton')
const type = (box: HTMLElement, cedis: string) =>
  fireEvent.change(box, { target: { value: cedis } })

const partPayment = (cents: number) =>
  `This is a part payment: ${formatCurrency(cents)} stays unpaid.`

async function loaded() {
  await screen.findByText('Whitening')
}

describe('a part payment at Confirm & pay (P2-207)', () => {
  it('says "This is a part payment: GH₵50.00 stays unpaid." for an amount below the total', async () => {
    mount()
    await loaded()

    type(amountBoxes()[0], '450')

    expect(screen.getByText('This is a part payment: GH₵50.00 stays unpaid.')).toBeInTheDocument()
    // It takes the place of the old note.
    expect(screen.queryByText(/remaining balance/i)).not.toBeInTheDocument()
  })

  it('keeps the note’s amber colour', async () => {
    mount()
    await loaded()

    type(amountBoxes()[0], '450')

    expect(screen.getByText(partPayment(5000))).toHaveClass('text-amber-600')
  })

  it('adds the methods up before it works the remainder out', async () => {
    mount()
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: /add method/i }))

    // 200.00 + 250.00 = 450.00 of 500.00.
    type(amountBoxes()[0], '200')
    type(amountBoxes()[1], '250')

    expect(screen.getByText(partPayment(5000))).toBeInTheDocument()
  })

  it('names the remainder, whatever its size, in the file’s own money format', async () => {
    mount()
    await loaded()

    type(amountBoxes()[0], '123.45')

    expect(screen.getByText(partPayment(50000 - 12345))).toBeInTheDocument()
  })

  it('does not block the button: a part payment is still confirmed, for the amount typed', async () => {
    mount()
    await loaded()
    type(amountBoxes()[0], '450')

    const button = screen.getByRole('button', { name: /confirm & accept payment/i })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)

    await waitFor(() => expect(confirmEstimate).toHaveBeenCalledTimes(1))
    expect(vi.mocked(confirmEstimate).mock.calls[0][1]).toEqual([
      expect.objectContaining({ method: 'cash', amount: 45000 }),
    ])
  })
})

// Fix round 1, review Minor 3. The request sends only the amounts above zero (a box that is empty, zero or
// negative adds nothing), so the sentence, the total under the boxes and the overpayment sentence are all
// worked out from the same amounts: a sentence is a firmer claim than a note, and "GH₵150.00 stays unpaid"
// for a GH₵450.00 payment on GH₵500.00 would be a wrong one.
describe('the figures follow what the request sends: only amounts above zero count (Minor 3)', () => {
  async function twoMethods(first: string, second: string) {
    mount()
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: /add method/i }))
    type(amountBoxes()[0], first)
    type(amountBoxes()[1], second)
  }

  it('450 and -100 on 500: GH₵50.00 stays unpaid, the total is the 450 that is sent', async () => {
    await twoMethods('450', '-100')

    expect(screen.getByText(partPayment(5000))).toBeInTheDocument()
    expect(screen.queryByText(partPayment(15000))).not.toBeInTheDocument()
    // "Total payment" is what will be recorded, not the 350 the two boxes add up to.
    expect(screen.getByText(formatCurrency(45000))).toBeInTheDocument()
    expect(screen.queryByText(formatCurrency(35000))).not.toBeInTheDocument()
  })

  it('and the request carries the 450 alone, as the sentence says', async () => {
    await twoMethods('450', '-100')

    const button = screen.getByRole('button', { name: /confirm & accept payment/i })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)

    await waitFor(() => expect(confirmEstimate).toHaveBeenCalledTimes(1))
    expect(vi.mocked(confirmEstimate).mock.calls[0][1]).toEqual([
      expect.objectContaining({ amount: 45000 }),
    ])
  })

  it('600 and -100 on 500: the overpayment is GH₵100.00, which is what becomes wallet credit', async () => {
    await twoMethods('600', '-100')

    expect(
      screen.getByText(`Overpayment (will become wallet credit): ${formatCurrency(10000)}`)
    ).toBeInTheDocument()
  })

  it('a negative amount on its own is no payment: the sentence does not call it one', async () => {
    mount()
    await loaded()

    type(amountBoxes()[0], '-100')

    expect(screen.queryByText(/part payment/i)).not.toBeInTheDocument()
    expect(screen.getByText(`Remaining balance: ${formatCurrency(50000)}`)).toBeInTheDocument()
  })
})

describe('what is left as it was', () => {
  it('an amount equal to the total says nothing about a part payment or a balance', async () => {
    mount()
    await loaded()

    // The sheet fills in the total itself; typing it again changes nothing.
    expect(screen.queryByText(/part payment/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/remaining balance/i)).not.toBeInTheDocument()
    type(amountBoxes()[0], '500')
    expect(screen.queryByText(/part payment/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/remaining balance/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/overpayment/i)).not.toBeInTheDocument()
  })

  it('an amount above the total gives the overpayment sentence, not the part-payment one', async () => {
    mount()
    await loaded()

    type(amountBoxes()[0], '530')

    expect(
      screen.getByText(`Overpayment (will become wallet credit): ${formatCurrency(3000)}`)
    ).toBeInTheDocument()
    expect(screen.queryByText(/part payment/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/remaining balance/i)).not.toBeInTheDocument()
  })

  it('with Take payment now unticked it says neither: the collect-later sentence is what is there', async () => {
    mount()
    await loaded()
    type(amountBoxes()[0], '450')
    expect(screen.getByText(partPayment(5000))).toBeInTheDocument()

    fireEvent.click(screen.getByText('Take payment now'))

    expect(screen.queryByText(/part payment/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/overpayment/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/remaining balance/i)).not.toBeInTheDocument()
    expect(
      screen.getByText(
        'Issue now, collect later — the invoice stays unpaid until a payment or a payment plan is recorded.'
      )
    ).toBeInTheDocument()
  })

  it('an empty or zero amount is not a part payment: the old note stands, and the button stays off', async () => {
    mount()
    await loaded()

    type(amountBoxes()[0], '0')

    expect(screen.queryByText(/part payment/i)).not.toBeInTheDocument()
    expect(screen.getByText(`Remaining balance: ${formatCurrency(50000)}`)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /confirm & accept payment/i })).toBeDisabled()
  })

  it('an overdrawn wallet is still said as it was, beside the part-payment sentence', async () => {
    vi.mocked(api.get).mockImplementation((async (url: string) =>
      url.includes('/ledger')
        ? { success: true, data: { walletBalance: 1000 } }
        : {
            success: true,
            data: {
              lines: [
                { id: 'l1', description: 'Scaling', quantity: 1, lineTotal: 30000 },
                { id: 'l2', description: 'Whitening', quantity: 1, lineTotal: 20000 },
              ],
            },
          }) as never)
    mount()
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: 'method cash' }))
    type(amountBoxes()[0], '450')

    expect(
      screen.getByText(
        `Wallet credit available is ${formatCurrency(1000)}; you've entered ${formatCurrency(45000)}.`
      )
    ).toBeInTheDocument()
    expect(screen.getByText(partPayment(5000))).toBeInTheDocument()
  })
})
