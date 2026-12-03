/**
 * Task 8.22-D, D-1 (P2-212) — a patient refund is not listed like a payment.
 *
 * Finance -> Payments & Ledger -> One-time Payments listed a refund (a payment whose direction is outgoing)
 * exactly like a payment received: a positive amount, the status "posted", Cash; only the last column's note
 * told them apart. A refund now reads "Refund" where the row's kind is shown (the Status cell: the table keeps
 * its columns) and its amount carries a minus sign in red, the way the patient's Transactions list marks one
 * (`patient-ledger-tab.tsx`: "Refund" badge, "−" and `text-red-500`). A payment is unchanged.
 *
 * The table and its columns are real (a refund and a payment side by side); the server is stubbed.
 */
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('@/lib/actions/payment-plans', () => ({ getPaymentPlanByPatientId: vi.fn() }))
vi.mock('@/lib/actions/payments', () => ({
  deletePayment: vi.fn(),
  getPaymentsByPatientId: vi.fn(),
  reversePayment: vi.fn(),
}))
// Only `useCan` is overridden (the row menu's Delete): the rest of the module stays real, because a row's
// Reverse dialog reads `usePermissions` from it too.
vi.mock('@/lib/permissions-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/permissions-context')>()),
  useCan: () => false,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import {
  getOneTimePaymentColumns,
  getPlanPaymentColumns,
  type Payment,
} from '@/features/payments/pages/columns'
import { DataTable } from '@/shared/components/data-table/data-table'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
afterEach(() => vi.resetAllMocks())

const base = {
  patientId: 'pat-1',
  paymentPlanId: null,
  method: 'cash',
  status: 'posted',
  direction: 'incoming',
  treatments: [],
  description: null,
  balance: null,
  createdAt: new Date('2026-11-03T18:05:00.000Z'),
}

/** GH₵200.00 received from Ama Mensah. */
const payment = {
  ...base,
  id: 'pay-1',
  patient: { id: 'pat-1', name: 'Ama Mensah', phone: null },
  amount: 20000,
  paymentNumber: 'PMT-2026-000001',
} as unknown as Payment

/** GH₵10.00 paid back to Kojo Boateng: an OUTGOING payment, its amount positive (`postRefund`). */
const refund = {
  ...base,
  id: 'pay-2',
  patientId: 'pat-2',
  patient: { id: 'pat-2', name: 'Kojo Boateng', phone: null },
  amount: 1000,
  direction: 'outgoing',
  paymentNumber: 'PMT-2026-000002',
  description: 'Guide test refund of the test deposit',
} as unknown as Payment

const rowOf = (patientName: string) => screen.getByText(patientName).closest('tr') as HTMLElement

function oneTimeTable(...rows: Payment[]) {
  return renderWithRouter(<DataTable columns={getOneTimePaymentColumns(vi.fn())} data={rows} />)
}

describe('One-time Payments: a refund beside a payment', () => {
  it('a refund reads "Refund" and carries a minus sign; the payment has neither', () => {
    oneTimeTable(payment, refund)

    const refundRow = within(rowOf('Kojo Boateng'))
    expect(refundRow.getByText('Refund')).toBeInTheDocument()
    expect(refundRow.getByText('−GH₵10.00')).toBeInTheDocument()
    expect(refundRow.queryByText('posted')).not.toBeInTheDocument()

    const paymentRow = within(rowOf('Ama Mensah'))
    expect(paymentRow.getByText('GH₵200.00')).toBeInTheDocument()
    expect(paymentRow.getByText('posted')).toBeInTheDocument()
    expect(paymentRow.queryByText('Refund')).not.toBeInTheDocument()
    expect(paymentRow.queryByText(/−/)).not.toBeInTheDocument()
  })

  it('writes the refund amount in red, the style the patient’s Transactions list uses, and the payment plain', () => {
    oneTimeTable(payment, refund)

    expect(within(rowOf('Kojo Boateng')).getByText('−GH₵10.00')).toHaveClass('text-red-500')
    expect(within(rowOf('Ama Mensah')).getByText('GH₵200.00')).not.toHaveClass('text-red-500')
  })

  it('keeps every column the table had', () => {
    oneTimeTable(payment, refund)

    for (const title of ['Date', 'Patient', 'Amount', 'Method', 'Status', 'Service Categories']) {
      expect(screen.getByRole('button', { name: title })).toBeInTheDocument()
    }
    // The refund's own note is still in the last column.
    expect(within(rowOf('Kojo Boateng')).getByText(/Guide test refund/)).toBeInTheDocument()
  })

  it('reads an old row with a negative amount as a refund too, as the patient’s ledger does', () => {
    oneTimeTable({ ...refund, direction: 'incoming', amount: -1000 } as Payment)

    expect(within(rowOf('Kojo Boateng')).getByText('Refund')).toBeInTheDocument()
    expect(within(rowOf('Kojo Boateng')).getByText('−GH₵10.00')).toBeInTheDocument()
  })

  it('keeps a refund’s own status beside the word when it is not a posted one', () => {
    oneTimeTable({ ...refund, status: 'draft' } as Payment)

    const row = within(rowOf('Kojo Boateng'))
    expect(row.getByText('Refund')).toBeInTheDocument()
    expect(row.getByText('draft')).toBeInTheDocument()
  })

  it('the refund row’s menu offers what it did: the receipts, and no Reverse payment', async () => {
    oneTimeTable(payment, refund)
    const user = userEvent.setup()

    await user.click(within(rowOf('Kojo Boateng')).getByRole('button', { name: /open menu/i }))

    expect(await screen.findByRole('menuitem', { name: /print receipt/i })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /view receipt/i })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /reverse payment/i })).not.toBeInTheDocument()
  })
})

/**
 * `GET /api/payments` lists every row of `payments`, and money also leaves the till for a supplier bill
 * (`payBill`, party `supplier`) and for a specialist's payout (`commission-service`, party `specialist`): both
 * are OUTGOING rows with no patient. Only a payment paid back to a PATIENT is a refund (the backend's own
 * `refundedOn` asks `partyType = 'patient'`), so the other two keep the minus sign, because money left, and the
 * status words they had, with no "Refund" word (fix round I-1).
 */
describe('One-time Payments: every kind of outgoing row beside an ordinary payment', () => {
  /** The patient refund with its party spelled out, as the server sends it. */
  const patientRefund = { ...refund, partyType: 'patient' } as unknown as Payment
  /** GH₵500.00 paid to a supplier for a bill: outgoing, party `supplier`, no patient. */
  const supplierPayment = {
    ...base,
    id: 'pay-3',
    patientId: null,
    patient: null,
    amount: 50000,
    direction: 'outgoing',
    partyType: 'supplier',
    partyId: 'sup-1',
    paymentNumber: 'PMT-2026-000003',
    description: 'Bill SB-0042 dental supplies',
  } as unknown as Payment
  /** GH₵300.00 paid to a doctor as her commission: outgoing, party `specialist`, no patient. */
  const specialistPayout = {
    ...base,
    id: 'pay-4',
    patientId: null,
    patient: null,
    amount: 30000,
    direction: 'outgoing',
    partyType: 'specialist',
    partyId: 'spec-1',
    paymentNumber: 'PMT-2026-000004',
    description: 'Commission payout for October',
  } as unknown as Payment

  const rowByNote = (note: string) => screen.getByText(note).closest('tr') as HTMLElement

  it('a supplier payment and a specialist payout carry the minus sign and no "Refund"', () => {
    oneTimeTable(payment, patientRefund, supplierPayment, specialistPayout)

    const supplierRow = within(rowByNote('Bill SB-0042 dental supplies'))
    expect(supplierRow.getByText('−GH₵500.00')).toBeInTheDocument()
    expect(supplierRow.queryByText('Refund')).not.toBeInTheDocument()

    const payoutRow = within(rowByNote('Commission payout for October'))
    expect(payoutRow.getByText('−GH₵300.00')).toBeInTheDocument()
    expect(payoutRow.queryByText('Refund')).not.toBeInTheDocument()
  })

  it('writes their amounts in red as well, because money left the till, and keeps the status words they had', () => {
    oneTimeTable(payment, patientRefund, supplierPayment, specialistPayout)

    const supplierRow = within(rowByNote('Bill SB-0042 dental supplies'))
    expect(supplierRow.getByText('−GH₵500.00')).toHaveClass('text-red-500')
    expect(supplierRow.getByText('posted')).toBeInTheDocument()

    const payoutRow = within(rowByNote('Commission payout for October'))
    expect(payoutRow.getByText('−GH₵300.00')).toHaveClass('text-red-500')
    expect(payoutRow.getByText('posted')).toBeInTheDocument()
  })

  it('only the patient refund reads "Refund": it is the one such row, and the ordinary payment has none', () => {
    oneTimeTable(payment, patientRefund, supplierPayment, specialistPayout)

    expect(screen.getAllByText('Refund')).toHaveLength(1)
    expect(within(rowOf('Kojo Boateng')).getByText('Refund')).toBeInTheDocument()
    expect(within(rowOf('Kojo Boateng')).getByText('−GH₵10.00')).toBeInTheDocument()
    expect(within(rowOf('Kojo Boateng')).queryByText('posted')).not.toBeInTheDocument()

    const paymentRow = within(rowOf('Ama Mensah'))
    expect(paymentRow.getByText('GH₵200.00')).toBeInTheDocument()
    expect(paymentRow.getByText('posted')).toBeInTheDocument()
    expect(paymentRow.queryByText('Refund')).not.toBeInTheDocument()
  })

  it('a supplier payment that is not posted keeps its own status, with no "Refund" beside it', () => {
    oneTimeTable({ ...supplierPayment, status: 'draft' } as Payment)

    const row = within(rowByNote('Bill SB-0042 dental supplies'))
    expect(row.getByText('draft')).toBeInTheDocument()
    expect(row.queryByText('Refund')).not.toBeInTheDocument()
    expect(row.getByText('−GH₵500.00')).toBeInTheDocument()
  })

  it('the same cells draw Plan Transactions: a payout on a plan is no refund either', () => {
    renderWithRouter(
      <DataTable
        columns={getPlanPaymentColumns(vi.fn())}
        data={[
          { ...payment, paymentPlanId: 'plan-1' } as Payment,
          { ...patientRefund, paymentPlanId: 'plan-1' } as Payment,
          { ...specialistPayout, paymentPlanId: 'plan-1' } as Payment,
        ]}
      />
    )

    expect(screen.getAllByText('Refund')).toHaveLength(1)
    expect(
      within(rowByNote('Commission payout for October')).getByText('−GH₵300.00')
    ).toBeInTheDocument()
    expect(
      within(rowByNote('Commission payout for October')).getByText('posted')
    ).toBeInTheDocument()
  })
})

describe('Plan Transactions: the same cells', () => {
  it('a payment on a plan is unchanged, and a refund row would read the same way', () => {
    const planPayment = { ...payment, paymentPlanId: 'plan-1' } as Payment
    const planRefund = { ...refund, paymentPlanId: 'plan-1' } as Payment
    renderWithRouter(
      <DataTable columns={getPlanPaymentColumns(vi.fn())} data={[planPayment, planRefund]} />
    )

    expect(within(rowOf('Ama Mensah')).getByText('GH₵200.00')).toBeInTheDocument()
    expect(within(rowOf('Ama Mensah')).queryByText('Refund')).not.toBeInTheDocument()
    expect(within(rowOf('Kojo Boateng')).getByText('Refund')).toBeInTheDocument()
    expect(within(rowOf('Kojo Boateng')).getByText('−GH₵10.00')).toBeInTheDocument()
  })
})
