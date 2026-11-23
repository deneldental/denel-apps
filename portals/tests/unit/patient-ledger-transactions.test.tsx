/**
 * Task 8.2 (P2-41) — the patient ledger's Transactions tab, now that credit is the wallet.
 * See project-docs/production-walkthrough/register.md (P2-41).
 *
 * Two things on the tab told a patient's story wrongly:
 *
 *  - A payment that left credit carried the note "→ Credit: GH₵X", which reads as what the patient has
 *    NOW. It is what that payment ADDED to the wallet, history: later payments from the wallet and
 *    refunds lower the wallet without touching it. It now says "Added to wallet GH₵X".
 *  - A refund (an outgoing payment) was drawn like a payment: "+GH₵60", green, and with the same note.
 *    It is money going out: minus, red, the Refund badge, and it added nothing to the wallet.
 *
 * The tab is real; only the network is stubbed.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { PatientLedgerTab } from '@/features/patients/components/patient-ledger-tab'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const LEDGER = {
  patientName: 'Ama Mensah',
  walletBalance: 9000,
  walletCreditTransactions: [],
  outstandingBalance: 0,
  outstandingInvoices: [],
  planTotal: 0,
  invoices: [],
  completedPayments: [
    {
      // A refund row whose amount arrives NEGATIVE (the backend still flags `amount < 0` as a refund):
      // it must read as one minus, not "−GH₵-50".
      id: 'pay-negative',
      paymentNumber: 'PAY-0003',
      paymentGroupId: null,
      amount: -5000,
      allocatedAmount: 0,
      unallocatedAmount: 0,
      method: 'cash',
      description: 'Refund recorded as a negative amount',
      status: 'posted',
      isRefund: true,
      createdAt: '2026-11-12T11:00:00.000Z',
      allocatedInvoices: [],
    },
    {
      id: 'pay-refund',
      paymentNumber: 'PAY-0002',
      paymentGroupId: null,
      amount: 6000,
      allocatedAmount: 0,
      unallocatedAmount: 6000,
      method: 'cash',
      description: 'Refund of the deposit',
      status: 'posted',
      isRefund: true,
      createdAt: '2026-11-11T11:00:00.000Z',
      allocatedInvoices: [],
    },
    {
      id: 'pay-deposit',
      paymentNumber: 'PAY-0001',
      paymentGroupId: null,
      amount: 15000,
      allocatedAmount: 0,
      unallocatedAmount: 15000,
      method: 'cash',
      description: 'Deposit',
      status: 'posted',
      isRefund: false,
      createdAt: '2026-11-10T11:00:00.000Z',
      allocatedInvoices: [],
    },
  ],
}

beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (url: string) => {
    if (url.endsWith('/ledger')) return { success: true, data: LEDGER }
    return { success: true, data: [] }
  }) as never)
})
afterEach(() => vi.resetAllMocks())

/** Open the Transactions tab and return the table row of the payment with this description. */
async function rowOf(description: string) {
  renderWithRouter(<PatientLedgerTab patientId="pat-1" />)
  const tab = await screen.findByRole('tab', { name: 'Transactions' })
  fireEvent.mouseDown(tab, { button: 0 })
  const cell = await screen.findByText(description)
  const row = cell.closest('tr')
  if (!row) throw new Error(`no table row for ${description}`)
  await waitFor(() => expect(screen.getByRole('table')).toBeInTheDocument())
  return within(row)
}

describe('the Transactions tab', () => {
  it('says what a deposit ADDED to the wallet, not what the patient has left', async () => {
    const row = await rowOf('Deposit')

    expect(row.getByText('Added to wallet GH₵150')).toBeInTheDocument()
    expect(row.queryByText(/→ Credit/)).not.toBeInTheDocument()
    expect(row.getByText('+GH₵150')).toBeInTheDocument()
  })

  it('draws a refund as money out: minus, the Refund badge, and no wallet note', async () => {
    const row = await rowOf('Refund of the deposit')

    expect(row.getByText('−GH₵60')).toBeInTheDocument()
    expect(row.queryByText('+GH₵60')).not.toBeInTheDocument()
    expect(row.getByText('Refund')).toBeInTheDocument()
    // The refund row carries unallocated_amount = amount; it added nothing to the wallet.
    expect(row.queryByText(/Added to wallet/)).not.toBeInTheDocument()
    expect(row.queryByText(/→ Credit/)).not.toBeInTheDocument()
  })

  it('draws a refund that arrives with a negative amount as one minus, never minus-minus', async () => {
    const row = await rowOf('Refund recorded as a negative amount')

    expect(row.getByText('−GH₵50')).toBeInTheDocument()
    expect(row.queryByText(/GH₵-/)).not.toBeInTheDocument()
    expect(row.getByText('Refund')).toBeInTheDocument()
  })
})

// Follow-up M-10: reversing a wallet-method payment gives its credit back as a wallet row of its own
// (`payment_reversal`). The wallet card's list of active credits names a row by its source type.
describe('the Wallet card’s active credits', () => {
  const credit = (id: string, sourceType: string, description: string) => ({
    id,
    amount: 10000,
    originalAmount: 10000,
    description,
    sourceType,
    createdAt: '2026-11-12T10:00:00.000Z',
  })

  it('names a credit given back by a reversed payment "Payment reversed", beside the labels it already had', async () => {
    vi.mocked(api.get).mockImplementation((async (url: string) => {
      if (url.endsWith('/ledger')) {
        return {
          success: true,
          data: {
            ...LEDGER,
            walletBalance: 20000,
            walletCreditTransactions: [
              credit(
                'wt-1',
                'payment_reversal',
                'Reversed payment PMT-2026-000007 — credit returned'
              ),
              credit('wt-2', 'payment', 'Payment PMT-2026-000001 — unapplied'),
            ],
          },
        }
      }
      return { success: true, data: [] }
    }) as never)
    renderWithRouter(<PatientLedgerTab patientId="pat-1" />)

    fireEvent.click(await screen.findByRole('button', { name: /wallet/i }))

    expect(await screen.findByText('Payment reversed')).toBeInTheDocument()
    // The word on the row is the label, not the stored value with its underscore taken out.
    expect(screen.queryByText(/payment reversal/i)).not.toBeInTheDocument()
    // The labels it already had are as they were.
    expect(screen.getByText('Top-up')).toBeInTheDocument()
  })
})
