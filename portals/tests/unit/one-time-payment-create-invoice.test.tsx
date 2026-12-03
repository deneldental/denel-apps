/**
 * Task 8.1 — "Create invoice": the one-time payment sheet told which visit to invoice
 * (`invoiceForVisitId`).
 *
 * A visit that came without an estimate is billed by reception from the day's list. The sheet takes
 * the services as it always does, but the server raises the invoice for the VISIT
 * (`POST /api/worklist/:id/invoice`, through `createVisitInvoice`): taking the payment is optional
 * ("Take payment now", on by default), it may be less than the total (a part payment: the rest stays
 * due on the invoice) and may never be more.
 *
 *  • What the sheet sends and what it says for each choice: pay now, pay later, a part payment.
 *  • A 409 from the server (a pending estimate, an invoice already there, a visit that has not
 *    arrived) means the day's list on screen is stale: the server's sentence is shown, the sheet
 *    closes, and the caller is asked to reload the list.
 *  • Two quick clicks make one request. `POST /api/payments` with services is NOT safe against a
 *    double submit on the server (two requests would raise two invoices), so the sheet's submit guard
 *    is the protection, on every submit path.
 *  • A warning before invoicing again what was already received at check-in (the word reception's day
 *    list uses: Task 8.22-E fix round 1, M-2), silent when the figure is not the viewer's to know
 *    (`null`, a doctor) and never shown as zero.
 *
 * The sheet and the editor are real. Only the network, the payment-method lookup and the receipt are
 * stubbed.
 */
import type { QueryClient } from '@tanstack/react-query'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/appointments', () => ({ checkInAppointment: vi.fn() }))
vi.mock('@/lib/actions/payments', () => ({ createPayment: vi.fn() }))
vi.mock('@/lib/actions/patients', () => ({ getPatient: vi.fn(), getPatientLedger: vi.fn() }))
vi.mock('@/lib/actions/services', () => ({ getServices: vi.fn(), getServiceMatrix: vi.fn() }))
vi.mock('@/lib/actions/specialists', () => ({ listSpecialistDirectory: vi.fn() }))
vi.mock('@/lib/actions/worklist', () => ({ createVisitInvoice: vi.fn() }))
const lookup = vi.hoisted(() => ({
  methods: [] as Array<{ id: string; name: string; displayName: string; isActive: boolean }>,
}))
vi.mock('@/shared/hooks/use-payment-methods', () => ({
  usePaymentMethods: () => ({ methods: lookup.methods, isLoading: false, error: null }),
}))
vi.mock('@/shared/utils/receipt', () => ({ generatePaymentReceipt: vi.fn() }))
vi.mock('@/shared/components/patient-picker', () => ({
  PatientPicker: () => <div>patient picker</div>,
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { patientMoneyKeys } from '@/features/patients/lib/patient-money-keys'
import { OneTimePaymentSheet } from '@/features/payments/components/one-time-payment-sheet'
import { checkInAppointment } from '@/lib/actions/appointments'
import { getPatient, getPatientLedger } from '@/lib/actions/patients'
import { createPayment } from '@/lib/actions/payments'
import { getServiceMatrix, getServices } from '@/lib/actions/services'
import { listSpecialistDirectory } from '@/lib/actions/specialists'
import { createVisitInvoice } from '@/lib/actions/worklist'
import { queryKeys } from '@/lib/query-keys'
import { formatCurrency } from '@/shared/utils/currency'
import { generatePaymentReceipt } from '@/shared/utils/receipt'
import { addService, CATALOGUE, installRadixPolyfills, matrixFor } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')

beforeAll(installRadixPolyfills)

const CASH = { id: 'm1', name: 'cash', displayName: 'Cash', isActive: true }
const CARD = { id: 'm2', name: 'card', displayName: 'Card', isActive: true }

/** What the invoice route answers: the invoice raised for the visit, and the payments it took. */
const invoiceAnswer = (over: Record<string, unknown> = {}, smsError?: string) =>
  ({
    success: true,
    ...(smsError ? { smsError } : {}),
    data: {
      invoiceId: 'inv-1',
      invoiceNumber: 'INV-2026-00007',
      total: 15000,
      status: 'paid',
      paymentIds: ['pay-7'],
      paymentGroupId: null,
      ...over,
    },
  }) as never

beforeEach(() => {
  lookup.methods = [CASH, CARD]
  vi.mocked(getServices).mockResolvedValue({ success: true, data: CATALOGUE })
  vi.mocked(getServiceMatrix).mockImplementation(async (id: string) => ({
    success: true,
    data: matrixFor(id),
  }))
  vi.mocked(getPatient).mockResolvedValue({
    success: true,
    data: { id: 'pat-1', name: 'Ama Mensah', patientId: 'P-001' },
  } as never)
  vi.mocked(getPatientLedger).mockResolvedValue({
    success: true,
    data: { outstandingInvoices: [], outstandingBalance: 0 },
  })
  vi.mocked(createVisitInvoice).mockResolvedValue(invoiceAnswer())
  vi.mocked(createPayment).mockResolvedValue({ success: true, data: { id: 'pay-1' } } as never)
  vi.mocked(listSpecialistDirectory).mockResolvedValue({
    success: true,
    data: [
      { id: 'sp-mensah', name: 'Dr. Mensah', isActive: true },
      { id: 'sp-boateng', name: 'Dr. Boateng', isActive: true },
    ],
    error: undefined,
  } as never)
})
afterEach(() => vi.resetAllMocks())

function mount(extra: Record<string, unknown> = {}) {
  const onSuccess = vi.fn()
  const onOpenChange = vi.fn()
  const onStale = vi.fn()
  const props = {
    onOpenChange,
    onSuccess,
    onStale,
    presetPatientId: 'pat-1',
    invoiceForVisitId: 'visit-1',
    ...extra,
  }
  const view = renderWithRouter(<OneTimePaymentSheet open {...props} />)
  return {
    onSuccess,
    onOpenChange,
    onStale,
    queryClient: view.queryClient,
    setOpen: (open: boolean) => view.rerender(<OneTimePaymentSheet {...props} open={open} />),
  }
}

const createButton = () => screen.getByRole('button', { name: /^create invoice/i })
const takePaymentBox = () => screen.getByLabelText(/take payment now/i)
const amountBox = (n = 1) => screen.getByLabelText(`Amount for payment method ${n}`)
const formOfSheet = () => createButton().closest('form') as HTMLFormElement

/** Add Scaling (150.00) and wait until the first method has taken its total. */
async function startWithScaling() {
  await addService(/^Scaling/)
  await waitFor(() => expect(amountBox()).toHaveValue(150))
}

async function create() {
  await waitFor(() => expect(createButton()).toBeEnabled())
  // The sheet carries on a microtask after the click (the server's answer, the form reset). Inside an
  // async act that all lands inside it; after a bare click it would land between two of the test's
  // statements, where React warns that it was not wrapped in act(...).
  await act(async () => {
    fireEvent.click(createButton())
  })
}

const SCALING_LINE = {
  serviceId: 'svc-scale',
  variantName: null,
  toothClassId: null,
  quantity: 1,
  surcharge: null,
  discount: null,
}

describe('what the sheet looks like', () => {
  it('is titled Create invoice and offers to take the payment now, ticked', async () => {
    mount()

    expect(await screen.findByRole('heading', { name: 'Create invoice' })).toBeInTheDocument()
    expect(screen.queryByText('One-time Payment')).not.toBeInTheDocument()
    expect(takePaymentBox()).toBeChecked()
  })

  it('leaves the ordinary sheet alone: no Create invoice wording, no choice to defer the payment', async () => {
    mount({ invoiceForVisitId: undefined })

    expect(await screen.findByText('One-time Payment')).toBeInTheDocument()
    expect(screen.queryByLabelText(/take payment now/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /record payment/i })).toBeInTheDocument()
  })

  it('offers Cancel, not Back: there is no earlier step to go back to', async () => {
    mount()

    expect(await screen.findByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /back/i })).not.toBeInTheDocument()
  })

  it('lets the cashier add a second method, unlike a payment taken at check-in', async () => {
    mount()
    await startWithScaling()

    expect(screen.getByRole('button', { name: /add payment method/i })).toBeEnabled()
  })
})

describe('creating the invoice and taking the payment now', () => {
  it('sends the lines, the method and the receipt wording, then prints the receipt of the payment', async () => {
    const { onSuccess, onOpenChange } = mount()
    await startWithScaling()
    fireEvent.change(screen.getByLabelText(/additional notes/i), {
      target: { value: 'Paid in full' },
    })
    await create()

    await waitFor(() => expect(createVisitInvoice).toHaveBeenCalledTimes(1))
    expect(createVisitInvoice).toHaveBeenCalledWith('visit-1', {
      lines: [SCALING_LINE],
      sources: [{ method: 'cash', amount: 15000 }],
      description: 'Scaling - Paid in full',
      sendSms: true,
    })
    expect(toast.success).toHaveBeenCalledWith('Invoice INV-2026-00007 created and paid')
    // The receipt is the one of the payment the invoice route took, not of a payment of its own.
    await waitFor(() =>
      expect(generatePaymentReceipt).toHaveBeenCalledWith(
        expect.objectContaining({
          paymentId: 'pay-7',
          patientName: 'Ama Mensah',
          amountPaid: 15000,
          paymentMethod: 'Cash',
          paymentType: 'one-time',
        })
      )
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onSuccess).toHaveBeenCalledTimes(1)
    expect(createPayment).not.toHaveBeenCalled()
    expect(checkInAppointment).not.toHaveBeenCalled()
  })

  it('does not text the patient when the box is unticked', async () => {
    mount()
    await startWithScaling()
    fireEvent.click(screen.getByLabelText(/send payment notification/i))
    await create()

    await waitFor(() => expect(createVisitInvoice).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createVisitInvoice).mock.calls[0][1]).toMatchObject({ sendSms: false })
  })

  it('names a split across two methods, each in pesewas', async () => {
    mount()
    await startWithScaling()
    fireEvent.click(screen.getByRole('button', { name: /add payment method/i }))
    fireEvent.change(amountBox(1), { target: { value: '100' } })
    fireEvent.change(amountBox(2), { target: { value: '50' } })
    await create()

    await waitFor(() => expect(createVisitInvoice).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createVisitInvoice).mock.calls[0][1]).toMatchObject({
      sources: [
        { method: 'cash', amount: 10000 },
        { method: 'card', amount: 5000 },
      ],
    })
  })

  // The invoice WAS raised (and the money taken); only the text failed. The warning is the success
  // wording plus that the text failed and why, so the cashier still hears which invoice it was and what
  // is still due. An ordinary payment and a check-in have no invoice number to name: they keep theirs.
  it('says the text failed beside the success, not as a failure, and names the invoice', async () => {
    vi.mocked(createVisitInvoice).mockResolvedValue(
      invoiceAnswer({}, 'Hubtel credentials not configured')
    )
    const { onSuccess } = mount()
    await startWithScaling()
    await create()

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(toast.warning).toHaveBeenCalledWith(
      'Invoice INV-2026-00007 created and paid, but SMS failed: Hubtel credentials not configured'
    )
    expect(toast.error).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('names what is still due too, when a part payment was taken and the text failed', async () => {
    vi.mocked(createVisitInvoice).mockResolvedValue(
      invoiceAnswer({ status: 'partially_paid', total: 15000 }, 'Gateway down')
    )
    const { onSuccess } = mount()
    await startWithScaling()
    fireEvent.change(amountBox(), { target: { value: '50' } })
    await create()

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(toast.warning).toHaveBeenCalledWith(
      `Invoice INV-2026-00007 created and ${formatCurrency(10000)} is still due, but SMS failed: Gateway down`
    )
    expect(toast.success).not.toHaveBeenCalled()
  })

  it.each([
    ['an ordinary one-time payment', {}],
    ['a payment taken by the check-in request', { appointmentId: 'appt-1' }],
  ])('keeps its own wording when the text of %s fails: there is no invoice number to name', async (_what, extra) => {
    vi.mocked(createPayment).mockResolvedValue({
      success: true,
      smsError: 'Gateway down',
      data: { id: 'pay-1' },
    } as never)
    vi.mocked(checkInAppointment).mockResolvedValue({
      success: true,
      smsError: 'Gateway down',
      data: { alreadyCheckedIn: false, payment: { id: 'pay-3' }, appointment: {} },
    } as never)
    const { onSuccess } = mount({ invoiceForVisitId: undefined, ...extra })
    await addService(/^Scaling/)
    await waitFor(() => expect(amountBox()).toHaveValue(150))
    fireEvent.click(screen.getByRole('button', { name: /record payment/i }))

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(toast.warning).toHaveBeenCalledWith('Payment recorded, but SMS failed: Gateway down')
  })

  it('starts clean when it is opened again: no services, and the payment is taken again by default', async () => {
    const { setOpen } = mount()
    await startWithScaling()
    fireEvent.click(takePaymentBox())
    expect(takePaymentBox()).not.toBeChecked()

    setOpen(false)
    setOpen(true)

    expect(await screen.findByText('No services added yet.')).toBeInTheDocument()
    expect(takePaymentBox()).toBeChecked()
  })
})

describe('a part payment', () => {
  it('lets the first method be less than the total, and says what stays due', async () => {
    mount()
    await startWithScaling()
    expect(amountBox()).toBeEnabled()
    fireEvent.change(amountBox(), { target: { value: '50' } })

    expect(screen.getByText(`${formatCurrency(10000)} will stay due on the invoice`)).toBeVisible()
  })

  it('sends the part that was typed, and says in the toast what is still due', async () => {
    vi.mocked(createVisitInvoice).mockResolvedValue(
      invoiceAnswer({ status: 'partially_paid', total: 15000 })
    )
    mount()
    await startWithScaling()
    fireEvent.change(amountBox(), { target: { value: '50' } })
    await create()

    await waitFor(() => expect(createVisitInvoice).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createVisitInvoice).mock.calls[0][1]).toMatchObject({
      sources: [{ method: 'cash', amount: 5000 }],
    })
    expect(toast.success).toHaveBeenCalledWith(
      `Invoice INV-2026-00007 created. ${formatCurrency(10000)} is still due.`
    )
    // A payment was taken, so it has a receipt.
    await waitFor(() =>
      expect(generatePaymentReceipt).toHaveBeenCalledWith(
        expect.objectContaining({ paymentId: 'pay-7', amountPaid: 5000 })
      )
    )
  })

  it('stops following the total once the cashier has typed an amount', async () => {
    mount()
    await startWithScaling()
    fireEvent.change(amountBox(), { target: { value: '50' } })

    await addService(/^Acrylic Denture/)
    // A service added later does not rewrite what the cashier typed.
    expect(amountBox()).toHaveValue(50)
    expect(screen.getByText('Total').nextElementSibling).toHaveTextContent(formatCurrency(85000))
  })

  it('goes back to following the total when a second method is added and put away again', async () => {
    mount()
    await startWithScaling()
    fireEvent.change(amountBox(), { target: { value: '50' } })
    fireEvent.click(screen.getByRole('button', { name: /add payment method/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove payment method 2' }))

    // One method again: it follows the total, as an ordinary payment's only method does.
    await waitFor(() => expect(amountBox()).toHaveValue(150))
  })

  it('goes on following the total while the cashier has typed nothing', async () => {
    mount()
    await startWithScaling()
    await addService(/^Acrylic Denture/)

    await waitFor(() => expect(amountBox()).toHaveValue(850))
  })

  it('refuses more than the services come to, before anything is sent', async () => {
    mount()
    await startWithScaling()
    fireEvent.change(amountBox(), { target: { value: '200' } })
    fireEvent.submit(formOfSheet())

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        `Payment methods total ${formatCurrency(20000)} but services total ${formatCurrency(15000)}`
      )
    )
    expect(createVisitInvoice).not.toHaveBeenCalled()
  })

  it('refuses a method with nothing against it', async () => {
    mount()
    await startWithScaling()
    fireEvent.change(amountBox(), { target: { value: '0' } })
    fireEvent.submit(formOfSheet())

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Each payment method needs an amount above 0')
    )
    expect(createVisitInvoice).not.toHaveBeenCalled()
  })

  it('refuses no services at all', async () => {
    mount()
    expect(await screen.findByText('No services added yet.')).toBeInTheDocument()
    expect(createButton()).toBeDisabled()
    fireEvent.submit(formOfSheet())

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Please add at least one service'))
    expect(createVisitInvoice).not.toHaveBeenCalled()
  })
})

// Check-in and an ordinary payment are REFUSED by the server when the payment methods differ from its
// price, so the cashier hears of a disagreement. Create invoice takes a part payment, so it cannot be
// refused for that: a screen that priced a line below the server (a catalogue price cached before a
// change, a line it could only price at the catalogue rate) would end in "… is still due" with no word
// that the invoice came to another amount. The answer carries the invoice's own total (in pesewas, like
// the sheet's); when it is not the figure the sheet showed, the message names both. When the two agree
// the message is exactly what it always was (the three shapes tested above and below, all at 150.00),
// and a total that cannot be read adds no figure at all: none is ever made up.
describe('an invoice that came to another amount than the screen showed', () => {
  it('names both figures when the server priced it higher, and what is still due', async () => {
    vi.mocked(createVisitInvoice).mockResolvedValue(
      invoiceAnswer({ status: 'partially_paid', total: 16000 })
    )
    mount()
    await startWithScaling()
    await create()

    // The sheet showed 150.00 and took all of it; the invoice came to 160.00, so 10.00 is still due.
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        `Invoice INV-2026-00007 created for ${formatCurrency(16000)} (the screen showed ${formatCurrency(15000)}). ${formatCurrency(1000)} is still due.`
      )
    )
  })

  it('names both figures when the server priced it lower and the typed amount settled it', async () => {
    vi.mocked(createVisitInvoice).mockResolvedValue(invoiceAnswer({ total: 10000, status: 'paid' }))
    mount()
    await startWithScaling()
    fireEvent.change(amountBox(), { target: { value: '100' } })
    await create()

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        `Invoice INV-2026-00007 created for ${formatCurrency(10000)} (the screen showed ${formatCurrency(15000)}) and paid`
      )
    )
  })

  it('names both figures when the invoice was only billed, to collect later', async () => {
    vi.mocked(createVisitInvoice).mockResolvedValue(
      invoiceAnswer({ total: 16000, status: 'issued', paymentIds: [] })
    )
    mount()
    await startWithScaling()
    fireEvent.click(takePaymentBox())
    await create()

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        `Invoice INV-2026-00007 created for ${formatCurrency(16000)} (the screen showed ${formatCurrency(15000)}). ${formatCurrency(16000)} is due.`
      )
    )
  })

  it('names both figures in the warning for a failed text too', async () => {
    vi.mocked(createVisitInvoice).mockResolvedValue(
      invoiceAnswer({ total: 16000, status: 'partially_paid' }, 'Gateway down')
    )
    mount()
    await startWithScaling()
    await create()

    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        `Invoice INV-2026-00007 created for ${formatCurrency(16000)} (the screen showed ${formatCurrency(15000)}) and ${formatCurrency(1000)} is still due, but SMS failed: Gateway down`
      )
    )
  })

  it('says what it always said for a paid invoice whose total the answer left out', async () => {
    vi.mocked(createVisitInvoice).mockResolvedValue(invoiceAnswer({ total: undefined }))
    mount()
    await startWithScaling()
    await create()

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Invoice INV-2026-00007 created and paid')
    )
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['not a number', Number.NaN],
    ['text', '16000'],
  ])('makes up no figure when the invoice total is %s: it names the invoice and no amount', async (_what, total) => {
    vi.mocked(createVisitInvoice).mockResolvedValue(
      invoiceAnswer({ total, status: 'partially_paid' })
    )
    mount()
    await startWithScaling()
    await create()

    // Not "GH₵0.00 is still due", and not "created for GH₵0.00 (the screen showed GH₵150.00)".
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Invoice INV-2026-00007 created.')
    )
    expect(toast.success).toHaveBeenCalledTimes(1)
  })
})

describe('billing now and collecting later', () => {
  it('sends the lines alone when "Take payment now" is unticked: no methods, no wording, no text', async () => {
    vi.mocked(createVisitInvoice).mockResolvedValue(
      invoiceAnswer({ status: 'issued', paymentIds: [] })
    )
    const { onSuccess, onOpenChange } = mount()
    await startWithScaling()
    fireEvent.click(takePaymentBox())
    await create()

    await waitFor(() => expect(createVisitInvoice).toHaveBeenCalledTimes(1))
    expect(createVisitInvoice).toHaveBeenCalledWith('visit-1', { lines: [SCALING_LINE] })
    // Not merely undefined: the keys are absent, so the server hears "bill now, collect later".
    const body = vi.mocked(createVisitInvoice).mock.calls[0][1]
    for (const key of ['sources', 'description', 'sendSms']) expect(body).not.toHaveProperty(key)
    expect(toast.success).toHaveBeenCalledWith(
      `Invoice INV-2026-00007 created. ${formatCurrency(15000)} is due.`
    )
    // No payment, so no receipt to print.
    expect(generatePaymentReceipt).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onSuccess).toHaveBeenCalledTimes(1)
  })

  it('hides what only a payment needs: the methods, the notes and the text message', async () => {
    mount()
    await startWithScaling()
    expect(screen.getByLabelText(/send payment notification/i)).toBeInTheDocument()
    fireEvent.click(takePaymentBox())

    expect(screen.queryByLabelText('Amount for payment method 1')).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/additional notes/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/send payment notification/i)).not.toBeInTheDocument()
    // The button says what it will do now.
    expect(screen.getByRole('button', { name: 'Create invoice' })).toBeInTheDocument()
  })

  it('needs no payment method at all to bill: an unticked box ignores the method rules', async () => {
    lookup.methods = []
    mount()
    await addService(/^Scaling/)
    fireEvent.click(takePaymentBox())
    await create()

    await waitFor(() => expect(createVisitInvoice).toHaveBeenCalledTimes(1))
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('puts the methods back, with what was typed, when the box is ticked again', async () => {
    mount()
    await startWithScaling()
    fireEvent.change(amountBox(), { target: { value: '50' } })
    fireEvent.click(takePaymentBox())
    fireEvent.click(takePaymentBox())

    expect(amountBox()).toHaveValue(50)
  })
})

describe('when the server says the list on screen is out of date', () => {
  it.each([
    ['ESTIMATE_PENDING', 'This visit has an estimate that is not confirmed yet.'],
    ['VISIT_ALREADY_INVOICED', 'This visit already has invoice INV-2026-00003.'],
    [
      'VISIT_NOT_BILLABLE',
      'Only a patient who has arrived can be invoiced here: check them in first.',
    ],
  ])('%s: shows the server’s sentence, closes, and asks the list to reload', async (code, sentence) => {
    // A 409 has no `success` flag: the body is `{ error, code }`.
    vi.mocked(createVisitInvoice).mockResolvedValue({ error: sentence, code } as never)
    const { onSuccess, onOpenChange, onStale } = mount()
    await startWithScaling()
    await create()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onStale).toHaveBeenCalledTimes(1)
    expect(onSuccess).not.toHaveBeenCalled()
    expect(generatePaymentReceipt).not.toHaveBeenCalled()
  })

  it('any other refusal keeps the sheet open, says what the server said, and does not call the list stale', async () => {
    vi.mocked(createVisitInvoice).mockResolvedValue({
      success: false,
      error:
        'The services come to GHS 150.00 (tax included); the payment methods add up to GHS 160.00',
    } as never)
    const { onSuccess, onOpenChange, onStale } = mount()
    await startWithScaling()
    await create()

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'The services come to GHS 150.00 (tax included); the payment methods add up to GHS 160.00'
      )
    )
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    expect(onStale).not.toHaveBeenCalled()
    expect(onSuccess).not.toHaveBeenCalled()
  })

  it('shows a refusal that is not the cashier’s typing as the server worded it, without special-casing', async () => {
    vi.mocked(createVisitInvoice).mockResolvedValue({
      success: false,
      error: 'Failed to create the invoice',
    } as never)
    mount()
    await startWithScaling()
    await create()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to create the invoice'))
  })
})

// The patient's ledger (`queryKeys.patients.balance`) is what the patient's Ledger tab and the notice
// "this patient already has N unpaid invoices" read. Once money moved or an invoice was raised, what they
// show is out of date, so the sheet tells the client which patient it was for (Receive Payment does the
// same when it posts). A refusal, a stale list and the "already checked in, no payment taken" answer
// changed nothing, so nothing is refreshed then.
describe('the patient’s ledger is refreshed once money moved or an invoice was raised', () => {
  /** A counter of how many times the ledger of patient pat-1 was told it is out of date. */
  function watchLedger(queryClient: QueryClient) {
    const spy = vi.spyOn(queryClient, 'invalidateQueries')
    const ledger = JSON.stringify(queryKeys.patients.balance('pat-1'))
    return () =>
      spy.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey) === ledger).length
  }

  /** The ordinary and the check-in sheet: one Scaling line, all of it taken in cash. */
  async function recordPayment() {
    await addService(/^Scaling/)
    await waitFor(() => expect(amountBox()).toHaveValue(150))
    // Inside an async act, as in `create()`: the sheet carries on a microtask after the click.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /record payment/i }))
    })
  }

  it('after a Create invoice that took a payment', async () => {
    const { queryClient, onSuccess } = mount()
    const refreshes = watchLedger(queryClient)
    await startWithScaling()
    await create()

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(refreshes()).toBe(1)
  })

  it('after a Create invoice left to collect later: an invoice was raised, so what is owed changed', async () => {
    vi.mocked(createVisitInvoice).mockResolvedValue(
      invoiceAnswer({ status: 'issued', paymentIds: [] })
    )
    const { queryClient, onSuccess } = mount()
    const refreshes = watchLedger(queryClient)
    await startWithScaling()
    fireEvent.click(takePaymentBox())
    await create()

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(refreshes()).toBe(1)
  })

  it('after an ordinary one-time payment', async () => {
    const { queryClient, onSuccess } = mount({ invoiceForVisitId: undefined })
    const refreshes = watchLedger(queryClient)
    await recordPayment()

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(refreshes()).toBe(1)
  })

  it('after a payment taken by the check-in request', async () => {
    vi.mocked(checkInAppointment).mockResolvedValue({
      success: true,
      data: { alreadyCheckedIn: false, payment: { id: 'pay-3' }, appointment: {} },
    } as never)
    const { queryClient, onSuccess } = mount({
      invoiceForVisitId: undefined,
      appointmentId: 'appt-1',
    })
    const refreshes = watchLedger(queryClient)
    await recordPayment()

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(refreshes()).toBe(1)
  })

  it('after a payment whose text failed: the money moved all the same', async () => {
    vi.mocked(createVisitInvoice).mockResolvedValue(invoiceAnswer({}, 'Gateway down'))
    const { queryClient, onSuccess } = mount()
    const refreshes = watchLedger(queryClient)
    await startWithScaling()
    await create()

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(refreshes()).toBe(1)
  })

  // Fix round 2 (I-3, P2-206): the ledger is one of the three places the patient's money is drawn (the side
  // pin's Outstanding Balance and the plan lists are the others, `patientMoneyKeys`). A one-time payment, a
  // Create invoice and a payment taken by the check-in request moved or raised it, so all three are told.
  describe('the side pin’s summary and the plan lists too (the whole set of the patient’s money)', () => {
    /** Every key that was told it is out of date, as text. */
    function watchMoney(queryClient: QueryClient) {
      const spy = vi.spyOn(queryClient, 'invalidateQueries')
      return () => spy.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey))
    }
    const moneyKeys = patientMoneyKeys('pat-1').map((key) => JSON.stringify(key))

    it('after a Create invoice that took a payment', async () => {
      const { queryClient, onSuccess } = mount()
      const told = watchMoney(queryClient)
      await startWithScaling()
      await create()

      await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
      expect(told()).toEqual(expect.arrayContaining(moneyKeys))
    })

    it('after a Create invoice left to collect later', async () => {
      vi.mocked(createVisitInvoice).mockResolvedValue(
        invoiceAnswer({ status: 'issued', paymentIds: [] })
      )
      const { queryClient, onSuccess } = mount()
      const told = watchMoney(queryClient)
      await startWithScaling()
      fireEvent.click(takePaymentBox())
      await create()

      await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
      expect(told()).toEqual(expect.arrayContaining(moneyKeys))
    })

    it('after an ordinary one-time payment', async () => {
      const { queryClient, onSuccess } = mount({ invoiceForVisitId: undefined })
      const told = watchMoney(queryClient)
      await recordPayment()

      await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
      expect(told()).toEqual(expect.arrayContaining(moneyKeys))
    })

    it('after a payment taken by the check-in request', async () => {
      vi.mocked(checkInAppointment).mockResolvedValue({
        success: true,
        data: { alreadyCheckedIn: false, payment: { id: 'pay-3' }, appointment: {} },
      } as never)
      const { queryClient, onSuccess } = mount({
        invoiceForVisitId: undefined,
        appointmentId: 'appt-1',
      })
      const told = watchMoney(queryClient)
      await recordPayment()

      await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
      expect(told()).toEqual(expect.arrayContaining(moneyKeys))
    })

    it('not after a payment the server refused', async () => {
      vi.mocked(createPayment).mockResolvedValue({
        success: false,
        error: 'No such method',
      } as never)
      const { queryClient } = mount({ invoiceForVisitId: undefined })
      const told = watchMoney(queryClient)
      await recordPayment()

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('No such method'))
      for (const key of moneyKeys) expect(told()).not.toContain(key)
    })
  })

  it.each([
    [
      'a refusal',
      { success: false, error: 'The services come to GHS 150.00 (tax included)' },
      'The services come to GHS 150.00 (tax included)',
    ],
    [
      'a stale list (409)',
      { error: 'This visit already has invoice INV-2026-00003.', code: 'VISIT_ALREADY_INVOICED' },
      'This visit already has invoice INV-2026-00003.',
    ],
  ])('not after %s: nothing was made', async (_what, answer, sentence) => {
    vi.mocked(createVisitInvoice).mockResolvedValue(answer as never)
    const { queryClient } = mount()
    const refreshes = watchLedger(queryClient)
    await startWithScaling()
    await create()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence))
    expect(refreshes()).toBe(0)
  })

  it('not when the patient was already checked in and no payment was taken', async () => {
    vi.mocked(checkInAppointment).mockResolvedValue({
      success: true,
      data: { alreadyCheckedIn: true, payment: null, appointment: {} },
    } as never)
    const { queryClient, onSuccess } = mount({
      invoiceForVisitId: undefined,
      appointmentId: 'appt-1',
    })
    const refreshes = watchLedger(queryClient)
    await recordPayment()

    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith({ checkedIn: true }))
    expect(toast.warning).toHaveBeenCalledWith(
      'This patient was already checked in — no payment was taken.'
    )
    expect(refreshes()).toBe(0)
  })

  it('not for an ordinary payment the server refused', async () => {
    vi.mocked(createPayment).mockResolvedValue({ success: false, error: 'No such method' } as never)
    const { queryClient } = mount({ invoiceForVisitId: undefined })
    const refreshes = watchLedger(queryClient)
    await recordPayment()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('No such method'))
    expect(refreshes()).toBe(0)
  })
})

// `POST /api/payments` with services is not safe against a double submit on the server (two requests
// raise two invoices and take two payments); Create invoice and check-in are. The sheet's submit guard
// is the protection on every path, so a second submission while the first is in flight sends nothing.
describe('two quick clicks make one request', () => {
  /** A request that stays open until the test lets it finish, as a slow network does. */
  function held<T>() {
    let finish: (value: T) => void = () => {}
    const promise = new Promise<T>((resolve) => {
      finish = resolve
    })
    return { promise, finish }
  }

  it('Create invoice: the second submission is ignored while the first is in flight', async () => {
    const slow = held<unknown>()
    vi.mocked(createVisitInvoice).mockReturnValue(slow.promise as never)
    const { onSuccess } = mount()
    await startWithScaling()

    // Submitted as the form, so the button being disabled by the first cannot be what saves it.
    fireEvent.submit(formOfSheet())
    fireEvent.submit(formOfSheet())
    fireEvent.submit(formOfSheet())

    await waitFor(() => expect(createVisitInvoice).toHaveBeenCalledTimes(1))
    slow.finish(invoiceAnswer())
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(createVisitInvoice).toHaveBeenCalledTimes(1)
  })

  it('the ordinary payment: the second submission is ignored while the first is in flight', async () => {
    const slow = held<unknown>()
    vi.mocked(createPayment).mockReturnValue(slow.promise as never)
    const { onSuccess } = mount({ invoiceForVisitId: undefined })
    await addService(/^Scaling/)
    await waitFor(() => expect(amountBox()).toHaveValue(150))
    const form = screen.getByRole('button', { name: /record payment/i }).closest('form')

    fireEvent.submit(form as HTMLFormElement)
    fireEvent.submit(form as HTMLFormElement)

    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    slow.finish({ success: true, data: { id: 'pay-1' } })
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(createPayment).toHaveBeenCalledTimes(1)
  })

  it('a payment taken at check-in: the second submission is ignored too', async () => {
    const slow = held<unknown>()
    vi.mocked(checkInAppointment).mockReturnValue(slow.promise as never)
    const { onSuccess } = mount({ invoiceForVisitId: undefined, appointmentId: 'appt-1' })
    await addService(/^Scaling/)
    await waitFor(() => expect(amountBox()).toHaveValue(150))
    const form = screen.getByRole('button', { name: /record payment/i }).closest('form')

    fireEvent.submit(form as HTMLFormElement)
    fireEvent.submit(form as HTMLFormElement)

    await waitFor(() => expect(checkInAppointment).toHaveBeenCalledTimes(1))
    slow.finish({
      success: true,
      data: { alreadyCheckedIn: false, payment: { id: 'pay-3' }, appointment: {} },
    })
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(checkInAppointment).toHaveBeenCalledTimes(1)
  })
})

describe('what was already received for the visit', () => {
  it('warns before invoicing again what was received at check-in', async () => {
    mount({ visitPaidTotal: 10000 })

    expect(
      await screen.findByText(
        new RegExp(`${formatCurrency(10000)} was already received for this visit at check-in`, 'i')
      )
    ).toBeInTheDocument()
    expect(screen.getByText(/charged for them twice/i)).toBeInTheDocument()
    // The day list says "received at check-in": money taken at check-in is not "paid" for anything until
    // an invoice exists (a plan installment is taken there too), so the warning uses the same word.
    expect(screen.queryByText(/already paid/i)).not.toBeInTheDocument()
  })

  it.each([
    ['nothing was received', 0],
    ['the figure is not the viewer’s to know (null)', null],
    ['no figure was given', undefined],
  ])('says nothing when %s: never a warning that reads as "GH₵0.00 received"', async (_what, visitPaidTotal) => {
    mount({ visitPaidTotal })
    await screen.findByRole('heading', { name: 'Create invoice' })

    expect(screen.queryByText(/already received/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/already paid/i)).not.toBeInTheDocument()
  })

  it('is a Create invoice thing: an ordinary payment is not told what a visit received', async () => {
    mount({ invoiceForVisitId: undefined, visitPaidTotal: 10000 })
    await screen.findByText('One-time Payment')

    expect(screen.queryByText(/already received/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/already paid/i)).not.toBeInTheDocument()
  })

  it('does not ask about the patient’s other invoices: the visit is known', async () => {
    vi.mocked(getPatientLedger).mockResolvedValue({
      success: true,
      data: {
        outstandingInvoices: [{ id: 'i-1', invoiceNumber: 'INV-1', balance: 5000 }],
        outstandingBalance: 5000,
      },
    })
    mount()
    await screen.findByRole('heading', { name: 'Create invoice' })

    expect(getPatientLedger).not.toHaveBeenCalled()
    expect(screen.queryByText(/unpaid invoice/i)).not.toBeInTheDocument()
  })
})

// Task 8.3 (P2-16, owner answer 4): the invoice is raised for a visit, and the server puts the visit's
// doctor on every line. Reception can give a line to another doctor (or none) here; the other ways of
// naming services (an ordinary one-time payment, the doctor's own estimate) offer no such choice.
describe('the doctor of each line', () => {
  const doctorSelect = (service: string) =>
    screen.getByRole('combobox', { name: `Doctor for ${service}` })

  it('is offered for each line in Create invoice, starting on the visit’s doctor', async () => {
    mount()
    await startWithScaling()

    expect(doctorSelect('Scaling')).toHaveTextContent(/visit’s doctor/i)
  })

  it('is not offered in an ordinary one-time payment', async () => {
    mount({ invoiceForVisitId: undefined })
    await addService(/^Scaling/)

    expect(screen.queryByRole('combobox', { name: /doctor for/i })).not.toBeInTheDocument()
    expect(listSpecialistDirectory).not.toHaveBeenCalled()
  })

  it('sends nothing about a doctor for a line left alone', async () => {
    mount()
    await startWithScaling()
    await create()

    await waitFor(() => expect(createVisitInvoice).toHaveBeenCalledTimes(1))
    const [, body] = vi.mocked(createVisitInvoice).mock.calls[0]
    expect(body.lines[0]).not.toHaveProperty('specialistId')
  })

  it('sends the doctor chosen for a line by specialist id, and null for no doctor', async () => {
    mount()
    await startWithScaling()

    fireEvent.click(doctorSelect('Scaling'))
    fireEvent.click(await screen.findByRole('option', { name: 'Dr. Boateng' }))
    await create()

    await waitFor(() => expect(createVisitInvoice).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createVisitInvoice).mock.calls[0][1].lines[0]).toMatchObject({
      serviceId: 'svc-scale',
      specialistId: 'sp-boateng',
    })
  })

  it('sends null when the line is given to no doctor', async () => {
    mount()
    await startWithScaling()

    fireEvent.click(doctorSelect('Scaling'))
    fireEvent.click(await screen.findByRole('option', { name: /no doctor/i }))
    await create()

    await waitFor(() => expect(createVisitInvoice).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createVisitInvoice).mock.calls[0][1].lines[0]).toHaveProperty(
      'specialistId',
      null
    )
  })
})
