/**
 * Task 8.22-D, D-2 (P2-213) and its fix round (I-2) — Payments & Ledger -> Outstanding Invoices lists only what
 * is outstanding, in words.
 *
 * The tab listed a VOID invoice (INV-2026-00006, GH₵100.00 in red) and wrote the status of a part-paid
 * invoice as "Partially_paid" (the stored word under a `capitalize` class). The server's list now holds only
 * the invoices that owe money, an allow-list (`routes/clinic-ledger.ts`, `lib/outstanding-invoice-statuses.ts`,
 * `clinic-ledger-outstanding-closed-invoices`): a void or written-off invoice and a DRAFT estimate (nothing is
 * posted to receivables, nobody owes it yet) are not on it. The tab also refuses to draw one if it ever arrives
 * (the frontends and the backend deploy in parallel, so a new portal can meet the old server for some
 * minutes), and writes each status through the one helper (`invoiceStatusLabel`).
 *
 * The page is real; the server and the sheets it opens are stubbed.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('@/lib/actions/payments', () => ({
  deletePayment: vi.fn(),
  getPayments: vi.fn(),
  getPaymentsByPatientId: vi.fn(),
  reversePayment: vi.fn(),
}))
vi.mock('@/lib/actions/payment-plans', () => ({ getPaymentPlanByPatientId: vi.fn() }))
vi.mock('@/lib/permissions-context', () => ({ useCan: () => false }))
vi.mock('@/features/app-payments/components/pending-confirmations-tab', () => ({
  PendingConfirmationsTab: () => null,
  usePendingConfirmations: () => ({ data: [] }),
}))
vi.mock('@/features/payments/components/accept-payment-sheet', () => ({
  AcceptPaymentSheet: () => null,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import ClinicLedgerPage from '@/features/clinic-ledger/pages'
import { getPayments } from '@/lib/actions/payments'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const invoice = (
  id: string,
  invoiceNumber: string,
  status: string,
  amount: number,
  paid: number
) => ({
  id,
  invoiceNumber,
  type: 'one_time',
  status,
  amount,
  paidAmount: paid,
  dueDate: null,
  patient: { id: `pat-${id}`, name: `Patient ${invoiceNumber}`, patientId: '#FDM1', phone: null },
  plan: null,
})

const VOID = invoice('inv-void', 'INV-2026-00006', 'void', 10000, 0)
const WRITTEN_OFF = invoice('inv-off', 'INV-2026-00008', 'written_off', 7000, 0)
/** A doctor's unconfirmed estimate: a draft invoice with an amount and nothing paid. */
const DRAFT = invoice('inv-draft', 'INV-2026-00011', 'draft', 45000, 0)
const ISSUED = invoice('inv-issued', 'INV-2026-00009', 'issued', 30000, 0)
const PART_PAID = invoice('inv-part', 'INV-2026-00010', 'partially_paid', 20000, 5000)

function theServerListsOutstanding(...rows: unknown[]) {
  vi.mocked(api.get).mockImplementation((async (path: string) =>
    path === '/api/clinic-ledger/outstanding'
      ? { success: true, data: rows }
      : { success: true, data: [] }) as never)
}

async function openOutstandingTab() {
  renderWithRouter(<ClinicLedgerPage />)
  const user = userEvent.setup()
  await user.click(screen.getByRole('tab', { name: 'Outstanding Invoices' }))
}

beforeEach(() => {
  vi.mocked(getPayments).mockResolvedValue({ success: true, data: [] } as never)
})
afterEach(() => vi.resetAllMocks())

describe('Outstanding Invoices', () => {
  it('lists the issued invoice and the part-paid one, and neither the void nor the written-off one', async () => {
    theServerListsOutstanding(VOID, WRITTEN_OFF, ISSUED, PART_PAID)

    await openOutstandingTab()

    expect(await screen.findByText('INV-2026-00009')).toBeInTheDocument()
    expect(screen.getByText('INV-2026-00010')).toBeInTheDocument()
    expect(screen.queryByText('INV-2026-00006')).not.toBeInTheDocument()
    expect(screen.queryByText('INV-2026-00008')).not.toBeInTheDocument()
  })

  it('does not list a draft estimate either: nothing is posted to receivables, nobody owes it yet', async () => {
    theServerListsOutstanding(DRAFT, VOID, WRITTEN_OFF, ISSUED, PART_PAID)

    await openOutstandingTab()

    expect(await screen.findByText('INV-2026-00009')).toBeInTheDocument()
    expect(screen.getByText('INV-2026-00010')).toBeInTheDocument()
    expect(screen.queryByText('INV-2026-00011')).not.toBeInTheDocument()
    expect(screen.queryByText('GH₵450.00')).not.toBeInTheDocument()
    expect(screen.queryByText('Draft')).not.toBeInTheDocument()
  })

  it('writes each status as words: "Issued" and "Partially paid", never "Partially_paid"', async () => {
    theServerListsOutstanding(VOID, WRITTEN_OFF, ISSUED, PART_PAID)

    await openOutstandingTab()

    const issuedRow = within(
      (await screen.findByText('INV-2026-00009')).closest('tr') as HTMLElement
    )
    const partRow = within(screen.getByText('INV-2026-00010').closest('tr') as HTMLElement)
    expect(issuedRow.getByText('Issued')).toBeInTheDocument()
    expect(partRow.getByText('Partially paid')).toBeInTheDocument()
    expect(screen.queryByText(/partially_paid/i)).not.toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\w_\w/)
  })

  it('does not draw the status word through a class that would capitalise every part of it', async () => {
    theServerListsOutstanding(PART_PAID)

    await openOutstandingTab()

    expect(await screen.findByText('Partially paid')).not.toHaveClass('capitalize')
  })

  it('says the invoices are settled when every invoice the server sent is closed', async () => {
    theServerListsOutstanding(VOID, WRITTEN_OFF)

    await openOutstandingTab()

    expect(await screen.findByText('All invoices are settled')).toBeInTheDocument()
    expect(screen.queryByText('INV-2026-00006')).not.toBeInTheDocument()
  })

  it('says the invoices are settled when the only thing the server sent is a draft estimate', async () => {
    theServerListsOutstanding(DRAFT)

    await openOutstandingTab()

    expect(await screen.findByText('All invoices are settled')).toBeInTheDocument()
    expect(screen.queryByText('INV-2026-00011')).not.toBeInTheDocument()
  })

  it('keeps the balance of the invoices it does list', async () => {
    theServerListsOutstanding(VOID, PART_PAID)

    await openOutstandingTab()

    const row = within((await screen.findByText('INV-2026-00010')).closest('tr') as HTMLElement)
    // GH₵200.00 invoiced, GH₵50.00 paid, GH₵150.00 still owed.
    expect(row.getByText('GH₵200.00')).toBeInTheDocument()
    expect(row.getByText('GH₵50.00')).toBeInTheDocument()
    expect(row.getByText('GH₵150.00')).toBeInTheDocument()
  })

  it('asks the server once for the list', async () => {
    theServerListsOutstanding(ISSUED)

    await openOutstandingTab()
    await screen.findByText('INV-2026-00009')

    await waitFor(() =>
      expect(
        vi.mocked(api.get).mock.calls.filter(([path]) => path === '/api/clinic-ledger/outstanding')
      ).toHaveLength(1)
    )
  })
})
