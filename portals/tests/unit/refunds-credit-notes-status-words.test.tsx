/**
 * Task 8.22-G (G-6, P2-242) — the Refunds page's "Credit notes & voids" tab writes an invoice's status in the
 * clinic's words.
 *
 * The tab listed each invoice's status as `String(inv.status).replace('_', ' ')` under a `capitalize` class:
 * the stored word with its underscore turned into a space ("partially paid"), which the class then drew as
 * "Partially Paid", while every other screen reads "Partially paid" (the helper `invoiceStatusLabel`, Task
 * 8.22-D). It was the last screen still doing it by hand (the guard `invoice-status-words-guard.test.ts` held
 * it back while Task 8.22-E was editing the file). It now calls the helper, and the word is drawn in no
 * element with a `capitalize` class.
 *
 * The page is real, as the administrator (the tab is the administrator's); the invoice list is stubbed.
 */
import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/permissions-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/permissions-context')>()),
  usePermissions: () => ({ isAdmin: true }),
  useCan: () => true,
}))
vi.mock('@/lib/actions/payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/actions/payments')>()),
  getPayments: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/lib/actions/payments-v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/actions/payments-v2')>()),
  getPatientsWithCredit: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/lib/actions/invoices-v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/actions/invoices-v2')>()),
  listInvoices: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import RefundsPage from '@/features/payments/pages/refunds'
import { listInvoices } from '@/lib/actions/invoices-v2'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

/** An invoice as the list answers it: the tab asks once for the issued ones and once for the part-paid. */
const invoice = (over: Record<string, unknown>) => ({
  id: 'inv-x',
  invoiceNumber: 'INV-2026-000100',
  status: 'issued',
  issueDate: '2026-12-01',
  total: 80000,
  taxTotal: 0,
  balance: 80000,
  patient: { id: 'pat-1', name: 'Ama Mensah' },
  ...over,
})

beforeEach(() => {
  vi.mocked(listInvoices).mockImplementation((async (params?: { status?: string }) => ({
    success: true,
    data:
      params?.status === 'issued'
        ? [invoice({ id: 'inv-1', invoiceNumber: 'INV-2026-000101', status: 'issued' })]
        : [
            invoice({
              id: 'inv-2',
              invoiceNumber: 'INV-2026-000102',
              status: 'partially_paid',
              issueDate: '2026-12-02',
              balance: 30000,
              patient: { id: 'pat-2', name: 'Kofi Boateng' },
            }),
          ],
  })) as never)
})
afterEach(() => vi.clearAllMocks())

/** The tab, opened (the tab is the administrator's) and its two invoices drawn. */
async function openTab() {
  renderWithRouter(<RefundsPage />)
  fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Credit notes & voids' }), {
    button: 0,
  })
  await screen.findByText('INV-2026-000102')
}

const rowOf = (invoiceNumber: string) =>
  screen.getByText(invoiceNumber).closest('tr') as HTMLElement

describe('the Credit notes & voids tab writes an invoice status in the helper’s words', () => {
  it('a part-paid invoice reads "Partially paid" and an issued one "Issued"', async () => {
    await openTab()

    expect(within(rowOf('INV-2026-000102')).getByText('Partially paid')).toBeInTheDocument()
    expect(within(rowOf('INV-2026-000101')).getByText('Issued')).toBeInTheDocument()
  })

  it('never the stored word with a space in it ("partially paid") or the slug', async () => {
    await openTab()

    expect(screen.queryByText('partially paid')).not.toBeInTheDocument()
    expect(screen.queryByText('issued')).not.toBeInTheDocument()
    expect(screen.queryByText(/partially_paid/i)).not.toBeInTheDocument()
  })

  it('draws the word in no element with a capitalize class (it would turn "Partially paid" into "Partially Paid")', async () => {
    await openTab()

    for (const [invoiceNumber, word] of [
      ['INV-2026-000101', 'Issued'],
      ['INV-2026-000102', 'Partially paid'],
    ] as const) {
      const cell = within(rowOf(invoiceNumber)).getByText(word)
      expect(cell).not.toHaveClass('capitalize')
      expect(cell.closest('.capitalize')).toBeNull()
    }
  })

  it('still lists the invoices with their balances and the Credit note and Void buttons', async () => {
    await openTab()

    const row = rowOf('INV-2026-000102')
    expect(within(row).getByText('Kofi Boateng')).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: 'Credit note' })).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: 'Void' })).toBeInTheDocument()
  })
})
