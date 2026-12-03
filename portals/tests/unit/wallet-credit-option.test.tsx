/**
 * Task 8.22-E-1 (P2-219) — "Wallet credit" is not offered as a way to pay when the patient's wallet is empty.
 *
 * Receive Payment listed Wallet credit beside Cash and Mobile Money for a patient with GH₵0.00 in the wallet;
 * choosing it added nothing. The option is now left out of the method list when the wallet was READ and holds
 * nothing. A wallet with credit still offers it. A wallet that could not be read (or has not been read yet)
 * keeps today's behaviour: the option is offered, and the dialog says "Wallet credit could not be loaded."
 *
 * Confirm estimate's payment methods show the option the same way and follow the same rule. The one-time
 * payment sheet never offers the wallet (it takes new money at the desk), so it has nothing to change; that is
 * pinned in `one-time-payment-methods.test.tsx`.
 *
 * The dialog, the sheet and the method picker are real; the network and the two lookups the picker reads are
 * stubbed.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const lookup = vi.hoisted(() => ({
  methods: [] as Array<{ id: string; name: string; displayName: string | null; isActive: boolean }>,
}))
vi.mock('@/shared/hooks/use-payment-methods', () => ({
  usePaymentMethods: () => ({ methods: lookup.methods, isLoading: false, error: null }),
}))
vi.mock('@/shared/hooks/use-insurance-enabled', () => ({ useInsuranceEnabled: () => false }))
vi.mock('@/lib/actions/invoices-v2', () => ({
  listPatientInvoices: vi.fn(),
  listPlanInvoices: vi.fn(),
  listInvoiceLines: vi.fn(),
}))
vi.mock('@/lib/actions/payments-v2', () => ({
  createDraftPayment: vi.fn(),
  postDraftPayment: vi.fn(),
}))
vi.mock('@/lib/actions/worklist', () => ({ confirmEstimate: vi.fn() }))
vi.mock('@/lib/actions/specialists', () => ({ listSpecialistDirectory: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('@/shared/utils/receipt', () => ({
  openReceiptWindow: vi.fn(),
  printOutstandingBalanceSlip: vi.fn(),
  generatePaymentReceipt: vi.fn(),
}))
vi.mock('react-to-print', () => ({ useReactToPrint: () => vi.fn() }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { ConfirmEstimateSheet } from '@/features/activity/components/confirm-estimate-sheet'
import { ReceivePaymentDialog } from '@/features/payments/components/receive-payment-dialog'
import { listInvoiceLines, listPatientInvoices } from '@/lib/actions/invoices-v2'
import { listSpecialistDirectory } from '@/lib/actions/specialists'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const CASH = { id: 'm1', name: 'cash', displayName: 'Cash', isActive: true }
const MOMO = { id: 'm2', name: 'momo', displayName: 'Mobile Money', isActive: true }
const WALLET = { id: 'm3', name: 'wallet', displayName: 'Wallet credit', isActive: true }
const INSURANCE = { id: 'm4', name: 'insurance', displayName: 'Insurance', isActive: true }

/** What the patient's ledger answers with: the wallet and one open invoice of GH₵500.00. */
const ledger = (walletBalance: number | undefined) => ({
  success: true,
  data: {
    ...(walletBalance === undefined ? {} : { walletBalance }),
    outstandingBalance: 50000,
    outstandingInvoices: [
      { id: 'inv-a', invoiceNumber: 'INV-A', balance: 50000, dueDate: '2026-10-01' },
    ],
  },
})

beforeEach(() => {
  lookup.methods = [CASH, MOMO, WALLET, INSURANCE]
  vi.mocked(listPatientInvoices).mockResolvedValue({
    success: true,
    data: [
      {
        id: 'inv-a',
        invoiceNumber: 'INV-A',
        status: 'issued',
        balance: 50000,
        dueDate: '2026-10-01',
      },
    ] as never,
    error: undefined,
  })
  vi.mocked(listInvoiceLines).mockResolvedValue({ success: true, data: [], error: undefined })
  vi.mocked(listSpecialistDirectory).mockResolvedValue({
    success: true,
    data: [],
    error: undefined,
  } as never)
})
afterEach(() => vi.resetAllMocks())

/** The payment method dropdowns on screen, in order: the ones that read Cash or Wallet credit (a sheet may hold other selects). */
function methodTriggers(): HTMLElement[] {
  return screen
    .getAllByRole('combobox')
    .filter((c) => /^(cash|wallet credit)$/i.test((c.textContent ?? '').trim()))
}

/** The first payment method dropdown on screen. */
function methodTrigger(): HTMLElement {
  const trigger = methodTriggers()[0]
  if (!trigger) throw new Error('no payment method dropdown on screen')
  return trigger
}

/** Open the n-th payment method dropdown and list what it offers. */
async function optionsOfMethod(n = 0): Promise<string[]> {
  fireEvent.click(methodTriggers()[n])
  const listbox = await screen.findByRole('listbox')
  const options = within(listbox)
    .getAllByRole('option')
    .map((o) => o.textContent ?? '')
  fireEvent.keyDown(listbox, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument())
  return options
}

describe('Receive payment (P2-219)', () => {
  function mount() {
    return renderWithRouter(
      <ReceivePaymentDialog open onOpenChange={() => {}} patientId="pat-1" invoiceId="inv-a" />
    )
  }
  const loaded = async () => {
    await screen.findByText(/invoices being paid/i)
    await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument())
  }

  it('leaves Wallet credit out when the wallet is read and empty', async () => {
    vi.mocked(api.get).mockResolvedValue(ledger(0) as never)
    mount()
    await loaded()

    expect(await optionsOfMethod()).toEqual(['Cash', 'Mobile Money'])
  })

  it('offers Wallet credit when the wallet holds something, however little', async () => {
    vi.mocked(api.get).mockResolvedValue(ledger(1) as never)
    mount()
    await loaded()

    expect(await optionsOfMethod()).toEqual(['Cash', 'Mobile Money', 'Wallet credit'])
  })

  it('offers it, and says the credit could not be loaded, when the ledger could not be read', async () => {
    vi.mocked(api.get).mockResolvedValue({ success: false, error: 'down' } as never)
    mount()
    await loaded()

    expect(screen.getByText(/wallet credit could not be loaded/i)).toBeInTheDocument()
    expect(await optionsOfMethod()).toContain('Wallet credit')
  })

  it('offers it when the ledger answers without a wallet figure: an unread wallet is not an empty one', async () => {
    vi.mocked(api.get).mockResolvedValue(ledger(undefined) as never)
    mount()
    await loaded()

    expect(await optionsOfMethod()).toContain('Wallet credit')
  })

  it('offers it while the ledger has not answered yet (nothing is known, so nothing is hidden)', async () => {
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}) as never)
    mount()
    await screen.findByText(/invoices being paid/i)

    expect(await optionsOfMethod()).toContain('Wallet credit')
  })

  it('never leaves a source that is already on the wallet blank when the answer turns out to be empty', async () => {
    let answer: (v: unknown) => void = () => {}
    vi.mocked(api.get).mockReturnValue(new Promise((resolve) => (answer = resolve)) as never)
    mount()
    await screen.findByText(/invoices being paid/i)

    // Wallet credit is chosen while the balance is still being read ...
    fireEvent.click(methodTrigger())
    fireEvent.click(await screen.findByRole('option', { name: 'Wallet credit' }))
    expect(methodTrigger()).toHaveTextContent('Wallet credit')

    // ... and then it is found to be empty: the choice stays readable (the dialog already says it is short).
    answer(ledger(0))
    await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument())
    expect(methodTrigger()).toHaveTextContent('Wallet credit')
  })
})

describe('Confirm estimate (the same picker)', () => {
  /** Two methods are not needed: one payment row shows the picker. */
  function mount() {
    return renderWithRouter(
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
  const answer = (wallet: unknown) =>
    vi.mocked(api.get).mockImplementation((async (url: string) =>
      url.includes('/ledger')
        ? wallet
        : {
            success: true,
            data: {
              lines: [{ id: 'l1', description: 'Scaling', quantity: 1, lineTotal: 50000 }],
            },
          }) as never)
  const loaded = () => screen.findByText('Scaling')

  it('leaves Wallet credit out when the wallet is read and empty', async () => {
    answer({ success: true, data: { walletBalance: 0 } })
    mount()
    await loaded()
    await waitFor(() =>
      expect(vi.mocked(api.get)).toHaveBeenCalledWith('/api/patients/pat-1/ledger')
    )

    await waitFor(async () => expect(await optionsOfMethod()).toEqual(['Cash', 'Mobile Money']))
  })

  it('offers Wallet credit when the wallet holds something', async () => {
    answer({ success: true, data: { walletBalance: 2500 } })
    mount()
    await loaded()

    await waitFor(async () =>
      expect(await optionsOfMethod()).toEqual(['Cash', 'Mobile Money', 'Wallet credit'])
    )
  })

  it('offers Wallet credit when the ledger could not be read', async () => {
    answer({ success: false, error: 'down' })
    mount()
    await loaded()

    expect(await optionsOfMethod()).toContain('Wallet credit')
  })

  it('never leaves a source that is already on the wallet blank when the wallet turns out to be empty', async () => {
    let resolveLedger: (v: unknown) => void = () => {}
    vi.mocked(api.get).mockImplementation((async (url: string) =>
      url.includes('/ledger')
        ? new Promise((resolve) => {
            resolveLedger = resolve
          })
        : {
            success: true,
            data: { lines: [{ id: 'l1', description: 'Scaling', quantity: 1, lineTotal: 50000 }] },
          }) as never)
    mount()
    await loaded()

    // Wallet credit is chosen while the balance is still being read ...
    fireEvent.click(methodTrigger())
    fireEvent.click(await screen.findByRole('option', { name: 'Wallet credit' }))
    expect(methodTrigger()).toHaveTextContent('Wallet credit')

    // ... and then it is found to be empty. A row added now no longer offers Wallet credit, which shows the
    // answer has been taken in (the sheet shows nothing else of it) ...
    await act(async () => resolveLedger({ success: true, data: { walletBalance: 0 } }))
    fireEvent.click(screen.getByRole('button', { name: /add method/i }))
    await waitFor(async () => expect(await optionsOfMethod(1)).toEqual(['Cash', 'Mobile Money']))

    // ... and the row that was already on the wallet stays readable.
    expect(methodTrigger()).toHaveTextContent('Wallet credit')
  })

  it('offers Wallet credit when the ledger answers a wallet of null: nothing known is not nothing held', async () => {
    answer({ success: true, data: { walletBalance: null } })
    mount()
    await loaded()
    await waitFor(() =>
      expect(vi.mocked(api.get)).toHaveBeenCalledWith('/api/patients/pat-1/ledger')
    )

    expect(await optionsOfMethod()).toContain('Wallet credit')
  })
})
