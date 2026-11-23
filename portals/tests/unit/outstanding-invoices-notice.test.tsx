/**
 * Task 8.1 — the one-time payment sheet's soft notice for a patient who already owes.
 *
 * A one-time payment for services is an invoice, paid. With no visit behind it the server cannot tell
 * "the patient is paying for a new service" from "the patient is paying an invoice they already owe":
 * a receptionist who picks the services of an old unpaid invoice here raises a second invoice and
 * leaves the first open. So, once a patient is chosen, the sheet says when they have unpaid invoices
 * and where to pay one of those instead. It is a notice, not a block (it is often a new service), and it
 * is quiet when there is nothing to say: no patient, nothing owed, or a ledger that could not be read
 * (never "nothing owed" by default).
 *
 * A payment that HAS a visit (a check-in, a walk-in's, Create invoice) knows what it is for: no notice,
 * and the ledger is not even read.
 *
 * The sheet and the editor are real. Only the network, the payment-method lookup and the receipt are
 * stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/appointments', () => ({ checkInAppointment: vi.fn() }))
vi.mock('@/lib/actions/payments', () => ({ createPayment: vi.fn() }))
vi.mock('@/lib/actions/patients', () => ({ getPatient: vi.fn(), getPatientLedger: vi.fn() }))
vi.mock('@/lib/actions/services', () => ({ getServices: vi.fn(), getServiceMatrix: vi.fn() }))
vi.mock('@/lib/actions/specialists', () => ({ listSpecialistDirectory: vi.fn() }))
vi.mock('@/lib/actions/worklist', () => ({ createVisitInvoice: vi.fn() }))
vi.mock('@/shared/hooks/use-payment-methods', () => ({
  usePaymentMethods: () => ({
    methods: [{ id: 'm1', name: 'cash', displayName: 'Cash', isActive: true }],
    isLoading: false,
    error: null,
  }),
}))
vi.mock('@/shared/utils/receipt', () => ({ generatePaymentReceipt: vi.fn() }))
// The picker is a stub with one button, so a test can choose a patient the way a cashier would.
vi.mock('@/shared/components/patient-picker', () => ({
  PatientPicker: ({ onChange }: { onChange: (id: string) => void }) => (
    <button type="button" onClick={() => onChange('pat-9')}>
      Pick patient
    </button>
  ),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { OneTimePaymentSheet } from '@/features/payments/components/one-time-payment-sheet'
import { outstandingOf } from '@/features/payments/components/outstanding-invoices-notice'
import { getPatient, getPatientLedger } from '@/lib/actions/patients'
import { getServiceMatrix, getServices } from '@/lib/actions/services'
import { listSpecialistDirectory } from '@/lib/actions/specialists'
import { formatCurrency } from '@/shared/utils/currency'
import { addService, CATALOGUE, installRadixPolyfills, matrixFor } from './_service-lines-kit'
import { renderWithRouter, settled } from './_test-utils'

beforeAll(installRadixPolyfills)

const invoice = (n: number, balance: number) => ({
  id: `inv-${n}`,
  invoiceNumber: `INV-2026-0000${n}`,
  balance,
  status: 'issued',
})

/** What the ledger answers when the patient owes `invoices`: the server's own total beside the list. */
const ledgerOwing = (...invoices: ReturnType<typeof invoice>[]) => ({
  success: true,
  data: {
    outstandingInvoices: invoices,
    outstandingBalance: invoices.reduce((sum, i) => sum + i.balance, 0),
    walletBalance: 0,
  },
})

beforeEach(() => {
  vi.mocked(getServices).mockResolvedValue({ success: true, data: CATALOGUE })
  vi.mocked(getServiceMatrix).mockImplementation(async (id: string) => ({
    success: true,
    data: matrixFor(id),
  }))
  vi.mocked(getPatient).mockResolvedValue({
    success: true,
    data: { id: 'pat-1', name: 'Ama Mensah', patientId: 'P-001' },
  } as never)
  vi.mocked(getPatientLedger).mockResolvedValue(ledgerOwing())
  // Create invoice mode asks which doctors a line can be given to (Task 8.3).
  vi.mocked(listSpecialistDirectory).mockResolvedValue({
    success: true,
    data: [],
    error: undefined,
  } as never)
})
afterEach(() => vi.resetAllMocks())

function mount(extra: Record<string, unknown> = {}) {
  return renderWithRouter(
    <OneTimePaymentSheet
      open
      onOpenChange={vi.fn()}
      onSuccess={vi.fn()}
      presetPatientId="pat-1"
      {...extra}
    />
  )
}

describe('outstandingOf — what the ledger says is owed', () => {
  it('reads how many invoices are unpaid and what they come to, as the server totals them', () => {
    expect(outstandingOf(ledgerOwing(invoice(1, 10000), invoice(2, 20000)).data)).toEqual({
      count: 2,
      total: 30000,
    })
  })

  it('is nothing when nothing is owed', () => {
    expect(outstandingOf(ledgerOwing().data)).toBeNull()
  })

  it.each([
    ['no answer', null],
    ['nothing at all', undefined],
    ['a string', 'owed'],
    ['a number', 3],
    ['an empty object', {}],
    ['a list that is not a list', { outstandingInvoices: 'two', outstandingBalance: 100 }],
  ])('is nothing for %s: an answer it cannot read is not a debt', (_what, data) => {
    expect(outstandingOf(data)).toBeNull()
  })

  it('keeps the count when the total could not be read, and never makes a total up', () => {
    expect(outstandingOf({ outstandingInvoices: [{}, {}] })).toEqual({ count: 2, total: null })
    expect(outstandingOf({ outstandingInvoices: [{}], outstandingBalance: 'abc' })).toEqual({
      count: 1,
      total: null,
    })
  })

  // JavaScript reads `Number('')`, `Number(false)` and `Number([])` as 0, and `Number(true)` as 1. A
  // total that arrived as one of those must not become "GH₵0.00 outstanding" beside a real count: an
  // unreadable total is said to be unread, never shown as zero.
  it.each([
    ['an empty string', ''],
    ['a blank string', '  '],
    ['false', false],
    ['true', true],
    ['an empty list', []],
    ['an object', {}],
    ['null', null],
    ['nothing', undefined],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['words', 'a lot'],
  ])('keeps the count and gives no total when the total is %s', (_what, outstandingBalance) => {
    expect(outstandingOf({ outstandingInvoices: [{}, {}], outstandingBalance })).toEqual({
      count: 2,
      total: null,
    })
  })

  it.each([
    ['a number', 30000, 30000],
    ['a real zero', 0, 0],
    ['a string of digits', '30000', 30000],
    ['a string of digits with spaces round it', ' 30000 ', 30000],
  ])('reads %s as the total', (_what, outstandingBalance, total) => {
    expect(outstandingOf({ outstandingInvoices: [{}], outstandingBalance })).toEqual({
      count: 1,
      total,
    })
  })
})

describe('the notice on the one-time payment sheet', () => {
  it('says how many unpaid invoices the patient has and what they come to', async () => {
    vi.mocked(getPatientLedger).mockResolvedValue(ledgerOwing(invoice(1, 10000), invoice(2, 20000)))
    mount()

    const notice = await screen.findByText(/already has 2 unpaid invoices/i)
    expect(notice).toHaveTextContent(formatCurrency(30000))
    expect(getPatientLedger).toHaveBeenCalledWith('pat-1')
  })

  it('says one invoice in the singular', async () => {
    vi.mocked(getPatientLedger).mockResolvedValue(ledgerOwing(invoice(1, 10000)))
    mount()

    expect(await screen.findByText(/already has 1 unpaid invoice\b(?!s)/i)).toBeInTheDocument()
  })

  it('says this raises a NEW invoice, and where to pay one of the old ones instead', async () => {
    vi.mocked(getPatientLedger).mockResolvedValue(ledgerOwing(invoice(1, 10000)))
    mount()

    const notice = await screen.findByText(/already has 1 unpaid invoice/i)
    expect(notice).toHaveTextContent(/new invoice/i)
    expect(notice).toHaveTextContent(/ledger/i)
  })

  it('says only the count when the total could not be read', async () => {
    vi.mocked(getPatientLedger).mockResolvedValue({
      success: true,
      data: { outstandingInvoices: [invoice(1, 10000), invoice(2, 20000)] },
    })
    mount()

    const notice = await screen.findByText(/already has 2 unpaid invoices/i)
    expect(notice).not.toHaveTextContent(/GH₵/)
  })

  it('says nothing for a patient who owes nothing', async () => {
    const { queryClient } = mount()
    await settled(queryClient, getPatientLedger)

    expect(screen.queryByText(/unpaid invoice/i)).not.toBeInTheDocument()
  })

  it('says nothing when the ledger could not be read, rather than claim anything about it', async () => {
    vi.mocked(getPatientLedger).mockResolvedValue({ success: false, error: 'down' })
    const { queryClient } = mount()
    await settled(queryClient, getPatientLedger)

    expect(screen.queryByText(/unpaid invoice/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/owes nothing/i)).not.toBeInTheDocument()
  })

  it('waits for a patient: none is chosen yet, so nothing is read', async () => {
    mount({ presetPatientId: undefined })
    expect(await screen.findByText('Pick patient')).toBeInTheDocument()

    expect(getPatientLedger).not.toHaveBeenCalled()
  })

  it('follows the patient the cashier picks', async () => {
    vi.mocked(getPatientLedger).mockResolvedValue(ledgerOwing(invoice(1, 10000)))
    mount({ presetPatientId: undefined })
    fireEvent.click(await screen.findByText('Pick patient'))

    expect(await screen.findByText(/already has 1 unpaid invoice/i)).toBeInTheDocument()
    expect(getPatientLedger).toHaveBeenCalledWith('pat-9')
  })

  it('is a notice, not a block: the services can still be added and the payment recorded', async () => {
    vi.mocked(getPatientLedger).mockResolvedValue(ledgerOwing(invoice(1, 10000)))
    mount()
    await screen.findByText(/already has 1 unpaid invoice/i)
    await addService(/^Scaling/)

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /record payment/i })).toBeEnabled()
    )
  })

  it.each([
    ['at check-in', { appointmentId: 'appt-1' }],
    ['for a walk-in’s payment', { linkAppointmentId: 'walk-1' }],
    ['in Create invoice mode', { invoiceForVisitId: 'visit-1' }],
  ])('is not shown %s: the visit says what the payment is for, and the ledger is not read', async (_what, visit) => {
    vi.mocked(getPatientLedger).mockResolvedValue(ledgerOwing(invoice(1, 10000)))
    mount(visit)
    await addService(/^Scaling/)

    expect(screen.queryByText(/unpaid invoice/i)).not.toBeInTheDocument()
    expect(getPatientLedger).not.toHaveBeenCalled()
  })
})
