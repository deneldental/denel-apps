/**
 * Task 8.22-B fix round 2 (I-3, P2-206) — the money actions of the patient's Invoices tab refresh the patient's
 * money screens too.
 *
 * Fix round 1 made a created plan, a received payment, a refund and a confirmed estimate tell every cache entry
 * that draws a patient's money (`patientMoneyKeys`: the ledger, the side pin's summary, the plan lists). The
 * invoice actions on the Ledger tab itself did not: archiving an invoice refreshed only the ledger, and voiding
 * an invoice or issuing a credit note from the invoice sheet refreshed nothing, so the Outstanding card, the
 * side pin's Outstanding Balance and the plan lists read the money from before the action until a reload.
 *
 * The real Ledger tab is mounted here with the real invoice sheet and the real dialogs; only the network is
 * stubbed. What is asserted is the outbound effect: which cache entries the query client is told are out of date.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))
// One function for every render: the invoice sheet's load effect depends on it.
const { printNow } = vi.hoisted(() => ({ printNow: vi.fn() }))
vi.mock('react-to-print', () => ({ useReactToPrint: () => printNow }))

import { PatientLedgerTab } from '@/features/patients/components/patient-ledger-tab'
import { api } from '@/lib/api-client'
import { PermissionsProvider } from '@/lib/permissions-context'
import { queryKeys } from '@/lib/query-keys'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const INVOICE_ID = '11111111-1111-4111-8111-111111111111'

const LEDGER = {
  patientName: 'Ama Mensah',
  walletBalance: 0,
  walletCreditTransactions: [],
  outstandingBalance: 31000,
  outstandingInvoices: [
    {
      id: INVOICE_ID,
      invoiceNumber: 'INV-2026-00031',
      amount: 31000,
      paidAmount: 0,
      balance: 31000,
      status: 'issued',
      dueDate: null,
      description: null,
      type: 'master',
      createdAt: '2026-12-03T09:00:00Z',
    },
  ],
  completedPayments: [],
}

/** The invoice as `GET /api/invoices/:id` returns it. */
const INVOICE = {
  id: INVOICE_ID,
  invoiceNumber: 'INV-2026-00031',
  patientId: 'p-1',
  status: 'issued',
  currency: 'GHS',
  subtotal: 31000,
  discountTotal: 0,
  surchargeTotal: 0,
  taxTotal: 0,
  total: 31000,
  balance: 31000,
  issueDate: '2026-12-03',
}

const LINE = {
  id: 'l1',
  invoiceId: INVOICE_ID,
  lineNumber: 1,
  description: 'Night Guard',
  quantity: 1,
  unitPrice: 31000,
  discountAmount: 0,
  lineSubtotal: 31000,
  lineTotal: 31000,
}

const answers = { archive: true, void: true, creditNote: true }

beforeEach(() => {
  answers.archive = true
  answers.void = true
  answers.creditNote = true
  vi.mocked(api.get).mockImplementation((async (url: string) => {
    if (url === '/api/patients/p-1/ledger') return { success: true, data: LEDGER }
    if (url === `/api/invoices/${INVOICE_ID}`) return { success: true, data: INVOICE }
    if (url === `/api/invoices/${INVOICE_ID}/lines`) return { success: true, data: [LINE] }
    if (url.startsWith('/api/integrations/branding')) {
      return { success: true, data: { name: 'Denel Dental Clinic' } }
    }
    return { success: true, data: [] }
  }) as never)
  vi.mocked(api.post).mockImplementation((async (url: string) => {
    if (url === `/api/invoices/${INVOICE_ID}/archive`) {
      return answers.archive
        ? { success: true, data: INVOICE }
        : { success: false, error: 'The invoice could not be archived' }
    }
    if (url === `/api/invoices/${INVOICE_ID}/void`) {
      return answers.void
        ? { success: true, data: { invoice: { ...INVOICE, status: 'void' } } }
        : { success: false, error: 'Payments are allocated to this invoice' }
    }
    if (url === '/api/credit-notes/create-and-post') {
      return answers.creditNote
        ? {
            success: true,
            data: {
              creditNote: { creditNoteNumber: 'CN-0001' },
              journalEntry: { entryNumber: 'JE-0001' },
            },
          }
        : { success: false, error: 'The credit note was refused' }
    }
    return { success: true, data: {} }
  }) as never)
})
afterEach(() => vi.resetAllMocks())

/** The patient's Ledger tab as an administrator (who may archive, void and credit an invoice). */
function mountLedger() {
  const view = renderWithRouter(
    <PermissionsProvider
      value={{ isAdmin: true, roleId: 'admin', scopes: ['portal'], accessibleModules: [] }}
    >
      <PatientLedgerTab patientId="p-1" isAdmin />
    </PermissionsProvider>
  )
  return { ...view, invalidate: vi.spyOn(view.queryClient, 'invalidateQueries') }
}

const balanceKey = { queryKey: queryKeys.patients.balance('p-1') }
const summaryKey = { queryKey: queryKeys.patients.summary('p-1') }
const plansKey = { queryKey: queryKeys.paymentPlans.all }

/** Every key the patient's money is drawn from: the ledger, the side pin's summary and the plan lists. */
function expectMoneyKeysTold(invalidate: { mock: { calls: unknown[][] } }) {
  const told = invalidate.mock.calls.map((call) => JSON.stringify(call[0]))
  expect(told).toContain(JSON.stringify(balanceKey))
  expect(told).toContain(JSON.stringify(summaryKey))
  expect(told).toContain(JSON.stringify(plansKey))
}

/** Opens the row menu of the one invoice and returns the user that did it. */
async function openRowMenu() {
  const user = userEvent.setup()
  await screen.findByText('INV-2026-00031')
  await user.click(await screen.findByRole('button', { name: 'More options' }))
  return user
}

/** Opens the invoice sheet from the row menu; the "Reverse / Refund" menu is there once it has loaded. */
async function openInvoiceSheet() {
  const user = await openRowMenu()
  await user.click(await screen.findByRole('menuitem', { name: /View invoice/ }))
  await screen.findByText('Night Guard')
  return user
}

describe('archiving an invoice from the Invoices tab', () => {
  it('tells the ledger, the side pin’s summary and the plan lists, not only the ledger', async () => {
    const { invalidate } = mountLedger()
    const user = await openRowMenu()

    await user.click(await screen.findByRole('menuitem', { name: /Archive invoice/ }))
    await user.click(await screen.findByRole('button', { name: 'Archive' }))

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(`/api/invoices/${INVOICE_ID}/archive`, {})
    )
    await waitFor(() => expectMoneyKeysTold(invalidate))
  })

  it('a refused archive refreshes nothing', async () => {
    answers.archive = false
    const { invalidate } = mountLedger()
    const user = await openRowMenu()

    await user.click(await screen.findByRole('menuitem', { name: /Archive invoice/ }))
    await user.click(await screen.findByRole('button', { name: 'Archive' }))

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByText('Archive invoice?')).toBeInTheDocument())
    expect(invalidate).not.toHaveBeenCalled()
  })
})

describe('voiding an invoice from the invoice sheet the Invoices tab opens', () => {
  async function voidIt() {
    const user = await openInvoiceSheet()
    await user.click(await screen.findByRole('button', { name: /Reverse \/ Refund/ }))
    await user.click(await screen.findByRole('menuitem', { name: /Void invoice/ }))
    fireEvent.change(await screen.findByLabelText('Reason'), { target: { value: 'Wrong patient' } })
    await user.click(screen.getByRole('button', { name: 'Void invoice' }))
  }

  it('tells the ledger, the side pin’s summary and the plan lists', async () => {
    const { invalidate } = mountLedger()

    await voidIt()

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(`/api/invoices/${INVOICE_ID}/void`, {
        reason: 'Wrong patient',
      })
    )
    await waitFor(() => expectMoneyKeysTold(invalidate))
  })

  it('a refused void refreshes nothing', async () => {
    answers.void = false
    const { invalidate } = mountLedger()

    await voidIt()

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(invalidate).not.toHaveBeenCalled()
  })
})

describe('issuing a credit note from the invoice sheet the Invoices tab opens', () => {
  async function creditIt() {
    const user = await openInvoiceSheet()
    await user.click(await screen.findByRole('button', { name: /Reverse \/ Refund/ }))
    await user.click(await screen.findByRole('menuitem', { name: /Issue credit note/ }))
    await user.click(await screen.findByRole('button', { name: 'Post credit note' }))
  }

  it('tells the ledger, the side pin’s summary and the plan lists', async () => {
    const { invalidate } = mountLedger()

    await creditIt()

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        '/api/credit-notes/create-and-post',
        expect.objectContaining({ invoiceId: INVOICE_ID })
      )
    )
    await waitFor(() => expectMoneyKeysTold(invalidate))
  })

  it('a refused credit note refreshes nothing', async () => {
    answers.creditNote = false
    const { invalidate } = mountLedger()

    await creditIt()

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(invalidate).not.toHaveBeenCalled()
  })
})
