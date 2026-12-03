/**
 * G02 — the one-time payment sheet builds its lines with the shared service-line editor.
 * See project-docs/DENEL_FRAMADA_AUDIT_2026-10-25.md (G02) and step-10-handover.md.
 *
 * The sheet used to take a free amount for each "treatment". It now prices each line from the
 * catalogue and pricing matrix, with an optional surcharge or discount, exactly as an estimate does.
 * Since Task 8.1 the lines travel WITH the payment (`lines`): the server prices them again, raises an
 * invoice for them and pays it, and refuses a payment that does not equal what that invoice comes to,
 * tax included. So these tests pin the amount the sheet sends (the figure the server will accept),
 * the lines it sends beside it, the itemisation it keeps for the receipt wording, and the guards on
 * it. How the sheet takes a payment at check-in is pinned in `one-time-payment-check-in.test.tsx`,
 * and Create invoice mode in `one-time-payment-create-invoice.test.tsx`.
 *
 * The sheet and the editor are real. Only the network, the payment-method lookup and the receipt
 * are stubbed.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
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

import { OneTimePaymentSheet } from '@/features/payments/components/one-time-payment-sheet'
import { checkInAppointment } from '@/lib/actions/appointments'
import { getPatient, getPatientLedger } from '@/lib/actions/patients'
import { createPayment } from '@/lib/actions/payments'
import { getServiceMatrix, getServices } from '@/lib/actions/services'
import { listSpecialistDirectory } from '@/lib/actions/specialists'
import { createVisitInvoice } from '@/lib/actions/worklist'
import { formatCurrency } from '@/shared/utils/currency'
import { generatePaymentReceipt } from '@/shared/utils/receipt'
import { browserAsks } from './_browser-asks'
import {
  addService,
  choose,
  group,
  installRadixPolyfills,
  matrixFor,
  CATALOGUE as SERVICES,
} from './_service-lines-kit'
import { SERVER_TAX } from './_tax-fixtures'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')

/** A consultation that costs nothing: it can be on an estimate, but there is nothing to take for it. */
const FREE_REVIEW = { id: 'svc-free', name: 'Free review', amount: 0, category: 'preventive' }

/**
 * Two taxed services, as `GET /api/services` lists them (`taxRatePct`: the percent the server bills
 * the service at, worked out on the server). The figures are the shared server-tax fixtures
 * (`./_tax-fixtures`, the other half of the backend test `visit-invoice.test.ts`): 100.00 at 15% is an
 * invoice of 115.00, and 100.00 of a standard-rated service at the blended 20.75% is 120.75.
 */
const VAT_SERVICE = {
  id: 'svc-vat',
  name: 'Whitening',
  amount: SERVER_TAX.vat.base,
  category: 'cosmetic',
  taxRatePct: SERVER_TAX.vat.ratePct,
}
const STANDARD_SERVICE = {
  id: 'svc-std',
  name: 'Bleaching',
  amount: SERVER_TAX.standard.base,
  category: 'cosmetic',
  taxRatePct: SERVER_TAX.standard.ratePct,
}
const VAT_TOTAL = SERVER_TAX.vat.total
const STANDARD_TOTAL = SERVER_TAX.standard.total

const CATALOGUE = [...SERVICES, FREE_REVIEW, VAT_SERVICE, STANDARD_SERVICE]

beforeAll(installRadixPolyfills)

beforeEach(() => {
  lookup.methods = [{ id: 'm1', name: 'cash', displayName: 'Cash', isActive: true }]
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
  vi.mocked(createPayment).mockResolvedValue({ success: true, data: { id: 'pay-1' } } as never)
  // Create invoice mode asks which doctors a line can be given to (Task 8.3).
  vi.mocked(listSpecialistDirectory).mockResolvedValue({
    success: true,
    data: [],
    error: undefined,
  } as never)
})
afterEach(() => vi.resetAllMocks())

function mount(extra: Record<string, unknown> = {}) {
  const onSuccess = vi.fn()
  const onOpenChange = vi.fn()
  renderWithRouter(
    <OneTimePaymentSheet
      open
      onOpenChange={onOpenChange}
      onSuccess={onSuccess}
      presetPatientId="pat-1"
      {...extra}
    />
  )
  return { onSuccess, onOpenChange }
}

const recordButton = () => screen.getByRole('button', { name: /record payment/i })

async function record() {
  await waitFor(() => expect(recordButton()).toBeEnabled())
  fireEvent.click(recordButton())
}

describe('what the sheet records', () => {
  it('records the amount the lines come to, and each line as a treatment named with its variant', async () => {
    mount()
    await addService(/^Acrylic Denture/)
    await choose('Variant', 'Standard')
    fireEvent.change(
      await screen.findByRole('spinbutton', { name: 'Quantity of Acrylic Denture' }),
      {
        target: { value: '2' },
      }
    )
    await record()

    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    // 2 x 800.00 (the Standard variant, not the 700.00 catalogue price).
    expect(createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        patientId: 'pat-1',
        sources: [{ method: 'cash', amount: 160000 }],
        description: 'Acrylic Denture (Standard)',
        sendNotification: true,
        treatments: [
          { treatmentId: 'svc-denture', name: 'Acrylic Denture (Standard)', amount: 160000 },
        ],
      })
    )
    expect(generatePaymentReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentId: 'pay-1',
        amountPaid: 160000,
        description: 'Acrylic Denture (Standard)',
      })
    )
  })

  it('names the tooth class on the line as well as the variant', async () => {
    mount()
    await addService(/^Crown/)
    await choose('Tooth class', 'Molar')
    await record()

    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    expect(createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        sources: [{ method: 'cash', amount: 90000 }],
        description: 'Crown (Molar)',
        treatments: [{ treatmentId: 'svc-crown', name: 'Crown (Molar)', amount: 90000 }],
      })
    )
  })

  it('names a line by its service alone once its variant and tooth class are put back', async () => {
    mount()
    await addService(/^Acrylic Denture/)
    await choose('Variant', 'Standard')
    await choose('Variant', 'Default')
    await addService(/^Crown/)
    await choose('Tooth class', 'Molar')
    await choose('Tooth class', 'Any')
    await record()

    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    // Back at the catalogue prices, with nothing but the service names on the receipt.
    expect(createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        sources: [{ method: 'cash', amount: 70000 + 60000 }],
        description: 'Acrylic Denture, Crown',
        treatments: [
          { treatmentId: 'svc-denture', name: 'Acrylic Denture', amount: 70000 },
          { treatmentId: 'svc-crown', name: 'Crown', amount: 60000 },
        ],
      })
    )
  })

  it('puts the notes after the service names in the description', async () => {
    mount()
    await addService(/^Scaling/)
    await addService(/^Acrylic Denture/)
    fireEvent.change(screen.getByLabelText(/additional notes/i), {
      target: { value: 'Paid in full' },
    })
    await record()

    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    expect(createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        sources: [{ method: 'cash', amount: 15000 + 70000 }],
        description: 'Scaling, Acrylic Denture - Paid in full',
        treatments: [
          { treatmentId: 'svc-scale', name: 'Scaling', amount: 15000 },
          { treatmentId: 'svc-denture', name: 'Acrylic Denture', amount: 70000 },
        ],
      })
    )
  })

  it('takes a surcharge and a discount into the amount and into the line it is recorded on', async () => {
    mount()
    await addService(/^Scaling/)
    await choose('Surcharge Type', 'Percent (%)')
    fireEvent.change(
      (await group('Surcharge Type')).querySelector('input[type="number"]') as HTMLElement,
      { target: { value: '10' } }
    )
    await choose('Discount Type', 'Amount (GHS)')
    fireEvent.change(
      (await group('Discount Type')).querySelector('input[type="number"]') as HTMLElement,
      { target: { value: '5' } }
    )
    await record()

    // 150.00 + 10% surcharge (15.00) - 5.00 discount.
    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    expect(createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        sources: [{ method: 'cash', amount: 16000 }],
        treatments: [{ treatmentId: 'svc-scale', name: 'Scaling', amount: 16000 }],
      })
    )
  })

  it('shows the total of the lines before anything is recorded', async () => {
    mount()
    await addService(/^Scaling/)
    await addService(/^Acrylic Denture/)

    expect(screen.getByText('Total').nextElementSibling).toHaveTextContent(formatCurrency(85000))
    expect(createPayment).not.toHaveBeenCalled()
  })

  it('names the visit when told which one, as before', async () => {
    mount({ linkAppointmentId: 'walk-1' })
    await addService(/^Scaling/)
    await record()

    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    expect(createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        patientId: 'pat-1',
        appointmentId: 'walk-1',
        sources: [{ method: 'cash', amount: 15000 }],
      })
    )
  })
})

describe('what the sheet refuses to record', () => {
  const formOfSheet = () => recordButton().closest('form') as HTMLFormElement

  it('records nothing for no services', async () => {
    mount()
    expect(await screen.findByText('No services added yet.')).toBeInTheDocument()
    expect(recordButton()).toBeDisabled()

    // A programmatic submit still reaches the refusal (a browser does not submit a form whose button is greyed).
    fireEvent.submit(formOfSheet())
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Please add at least one service'))
    expect(createPayment).not.toHaveBeenCalled()
  })

  it('records nothing for a service that comes to nothing', async () => {
    mount()
    await addService(/^Free review/)
    await record()

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'All services must have a valid amount greater than 0'
      )
    )
    expect(createPayment).not.toHaveBeenCalled()
  })

  it('records nothing when no payment method is available', async () => {
    lookup.methods = []
    mount()
    await addService(/^Scaling/)
    expect(recordButton()).toBeDisabled()

    fireEvent.submit(formOfSheet())
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Please select a payment method'))
    expect(createPayment).not.toHaveBeenCalled()
  })

  it('records nothing for a patient who has not been chosen', async () => {
    mount({ presetPatientId: undefined })
    await addService(/^Scaling/)
    await record()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Please select a patient'))
    expect(createPayment).not.toHaveBeenCalled()
  })

  it('asks first about a surcharge that more than doubles a line, and records nothing until agreed', async () => {
    mount()
    await addService(/^Scaling/)
    await choose('Surcharge Type', 'Percent (%)')
    // 150% of the line: more than the line itself, so it is probably a mistyped value.
    fireEvent.change(
      (await group('Surcharge Type')).querySelector('input[type="number"]') as HTMLElement,
      { target: { value: '150' } }
    )
    await record()

    expect(await screen.findByText('Large surcharge')).toBeInTheDocument()
    expect(createPayment).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Add anyway' }))
    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    expect(createPayment).toHaveBeenCalledWith(
      expect.objectContaining({ sources: [{ method: 'cash', amount: 15000 + 22500 }] })
    )
  })

  it('leaves a payment that the server refused unrecorded: the sheet stays open and says why', async () => {
    vi.mocked(createPayment).mockResolvedValue({
      success: false,
      error: 'No such patient',
    } as never)
    const { onOpenChange, onSuccess } = mount()
    await addService(/^Scaling/)
    await record()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('No such patient'))
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    expect(onSuccess).not.toHaveBeenCalled()
    expect(generatePaymentReceipt).not.toHaveBeenCalled()
  })
})

describe('starting clean', () => {
  it('has no services left over once a payment has been recorded', async () => {
    mount()
    await addService(/^Scaling/)
    await record()

    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('No services added yet.')).toBeInTheDocument()
    expect(screen.getByText('Total').nextElementSibling).toHaveTextContent(formatCurrency(0))
  })

  it('has no services left over when it is opened again', async () => {
    const props = { onOpenChange: vi.fn(), onSuccess: vi.fn(), presetPatientId: 'pat-1' }
    const { rerender } = renderWithRouter(<OneTimePaymentSheet open {...props} />)
    await addService(/^Scaling/)

    rerender(<OneTimePaymentSheet open={false} {...props} />)
    rerender(<OneTimePaymentSheet open {...props} />)

    expect(await screen.findByText('No services added yet.')).toBeInTheDocument()
  })
})

describe('closing the sheet', () => {
  it('asks before throwing away services that were added', async () => {
    // No preset patient, so the services are the only thing there is to lose.
    const { onOpenChange } = mount({ presetPatientId: undefined })
    await addService(/^Scaling/)

    fireEvent.click(screen.getByRole('button', { name: /back/i }))
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })

  it('closes without asking when nothing was chosen or added', async () => {
    const { onOpenChange } = mount({ presetPatientId: undefined })
    await screen.findByText('No services added yet.')

    fireEvent.click(screen.getByRole('button', { name: /back/i }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument()
  })

  // CHANGED ON PURPOSE (Task 8.13, P2-26): the comment here used to say "with a preset patient the form
  // counts as started from the first moment, as it always did", and pinned it. The patient a payment is
  // locked to (check-in, a walk-in, Create invoice) is where the form STARTS, not something the cashier
  // did, so Back on it asks nothing and the browser does not ask "Leave site?".
  it('a preset patient alone is not changed work', async () => {
    const { onOpenChange } = mount()
    await screen.findByText('No services added yet.')
    expect(browserAsks()).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: /back/i }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument()
  })

  // Fix round 1: the notes box ("Additional Notes (Optional)") is the payment's wording for the receipt and
  // the text; what was typed there with no service added was lost silently on Back or Escape.
  it('notes typed on a preset form count as work', async () => {
    const { onOpenChange } = mount()
    await screen.findByText('No services added yet.')
    expect(browserAsks()).toBe(false)

    fireEvent.change(screen.getByLabelText('Additional Notes (Optional)'), {
      target: { value: 'Paid by cheque' },
    })
    expect(browserAsks()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /back/i }))

    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })

  it('services added to a preset form are work: the browser asks, and so does Back', async () => {
    const { onOpenChange } = mount()
    await addService(/^Scaling/)
    expect(browserAsks()).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /back/i }))
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })

  it('does not ask once the payment is recorded', async () => {
    mount()
    await addService(/^Scaling/)
    expect(browserAsks()).toBe(true)
    await record()

    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(browserAsks()).toBe(false))
  })
})

// Task 8.1 — the lines travel with the payment. A payment that names the services it is for is priced on
// the server, raised as an invoice and paid, so the sheet sends the same lines an estimate would and the
// server refuses a payment that is not the invoice's total.
describe('the services travel with the payment (Task 8.1)', () => {
  const DENTURE_LINES = [
    {
      serviceId: 'svc-denture',
      variantName: 'Standard',
      toothClassId: null,
      quantity: 2,
      surcharge: null,
      discount: null,
    },
  ]

  async function addTwoStandardDentures() {
    await addService(/^Acrylic Denture/)
    await choose('Variant', 'Standard')
    fireEvent.change(
      await screen.findByRole('spinbutton', { name: 'Quantity of Acrylic Denture' }),
      { target: { value: '2' } }
    )
  }

  it('the sheet sends lines in both modes', async () => {
    // An ordinary payment…
    mount()
    await addTwoStandardDentures()
    await record()
    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    expect(createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        sources: [{ method: 'cash', amount: 160000 }],
        lines: DENTURE_LINES,
      })
    )
    expect(checkInAppointment).not.toHaveBeenCalled()
    cleanup()

    // …and a payment taken by the check-in request, which raises its invoice the same way.
    vi.mocked(checkInAppointment).mockResolvedValue({
      success: true,
      data: { alreadyCheckedIn: false, payment: { id: 'pay-2' }, appointment: {} },
    } as never)
    mount({ appointmentId: 'appt-1' })
    await addTwoStandardDentures()
    await record()
    await waitFor(() => expect(checkInAppointment).toHaveBeenCalledTimes(1))
    const [, body] = vi.mocked(checkInAppointment).mock.calls[0] as unknown as [
      string,
      { payment: Record<string, unknown> },
    ]
    expect(body.payment).toMatchObject({ amount: 160000, method: 'cash', lines: DENTURE_LINES })
    expect(createPayment).toHaveBeenCalledTimes(1)
  })

  it('sends each line as an estimate would: variant, tooth class, quantity, a surcharge and a discount in pesewas', async () => {
    mount()
    await addService(/^Crown/)
    await choose('Tooth class', 'Molar')
    await choose('Surcharge Type', 'Amount (GHS)')
    fireEvent.change(
      (await group('Surcharge Type')).querySelector('input[type="number"]') as HTMLElement,
      { target: { value: '10' } }
    )
    await choose('Discount Type', 'Percent (%)')
    const discount = await group('Discount Type')
    fireEvent.change(discount.querySelector('input[type="number"]') as HTMLElement, {
      target: { value: '10' },
    })
    fireEvent.change(within(discount).getByPlaceholderText('e.g. VIP'), {
      target: { value: 'VIP' },
    })
    await record()

    // Molar crown 900.00 + 10.00 surcharge = 910.00, less 10% (91.00) = 819.00.
    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    expect(createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        sources: [{ method: 'cash', amount: 81900 }],
        lines: [
          {
            serviceId: 'svc-crown',
            variantName: null,
            toothClassId: 'tc-molar',
            quantity: 1,
            surcharge: { type: 'amount', value: 1000 },
            discount: { type: 'percent', value: 10, reason: 'VIP' },
          },
        ],
      })
    )
  })

  it('never sends the tax: the server works it out from the service', async () => {
    mount()
    await addService(/^Whitening/)
    await record()

    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    const sent = vi.mocked(createPayment).mock.calls[0][0] as unknown as {
      lines: Array<Record<string, unknown>>
    }
    expect(sent.lines).toHaveLength(1)
    expect(sent.lines[0]).not.toHaveProperty('taxRatePct')
  })
})

// Task 8.1 — tax is part of the total. The server prices the services AND adds their tax, and a payment
// for services has to equal that invoice total exactly. So the sheet's total, the first method's amount
// and what it sends all come from the tax-inclusive figure, worked out with the rate the server lists for
// each service.
describe('tax is part of what the sheet takes (Task 8.1)', () => {
  const amountBox = (n = 1) => screen.getByLabelText(`Amount for payment method ${n}`)

  it("a standard-rated line previews exactly the server's invoice total", async () => {
    mount()
    await addService(/^Bleaching/)

    // 100.00 + the blended 20.75% levy rate = 120.75: what the server's invoice comes to.
    expect(screen.getByText('Total').nextElementSibling).toHaveTextContent(
      formatCurrency(STANDARD_TOTAL)
    )
    await waitFor(() => expect(amountBox()).toHaveValue(STANDARD_TOTAL / 100))
    expect(screen.getByText(/^includes .* tax$/i)).toHaveTextContent(formatCurrency(2075))

    await record()
    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    expect(createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        sources: [{ method: 'cash', amount: STANDARD_TOTAL }],
        treatments: [{ treatmentId: 'svc-std', name: 'Bleaching', amount: STANDARD_TOTAL }],
      })
    )
  })

  it('shows the tax on the line it belongs to, and nothing for a service with none', async () => {
    mount()
    await addService(/^Whitening/)
    expect(await screen.findByText(`· tax: +${formatCurrency(1500)}`)).toBeInTheDocument()

    await addService(/^Scaling/)
    // Only the taxed line says it: one tax note, whatever the exempt line does.
    expect(screen.getAllByText(/· tax: \+/)).toHaveLength(1)
  })

  it('adds a taxed line to an exempt one with the tax in', async () => {
    mount()
    await addService(/^Whitening/)
    await addService(/^Scaling/)

    expect(screen.getByText('Total').nextElementSibling).toHaveTextContent(
      formatCurrency(VAT_TOTAL + 15000)
    )
    await waitFor(() => expect(amountBox()).toHaveValue((VAT_TOTAL + 15000) / 100))
  })

  it('says nothing about tax when no line carries any', async () => {
    mount()
    await addService(/^Scaling/)

    expect(screen.queryByText(/^includes .* tax$/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/· tax: \+/)).not.toBeInTheDocument()
  })

  it('does not record methods that add up to the price before tax: the services total includes the tax', async () => {
    lookup.methods = [
      { id: 'm1', name: 'cash', displayName: 'Cash', isActive: true },
      { id: 'm2', name: 'card', displayName: 'Card', isActive: true },
    ]
    mount()
    await addService(/^Whitening/)
    await waitFor(() => expect(amountBox()).toHaveValue(VAT_TOTAL / 100))
    fireEvent.click(screen.getByRole('button', { name: /add payment method/i }))
    // The price before tax is 100.00; the invoice is 115.00.
    fireEvent.change(amountBox(1), { target: { value: '60' } })
    fireEvent.change(amountBox(2), { target: { value: '40' } })
    // Task 8.22-G (G-2): the button waits for the methods to add up to the total WITH tax, so it is greyed
    // here; the refusal stays as the second line of defence and is reached by submitting the form.
    expect(recordButton()).toBeDisabled()
    fireEvent.submit(recordButton().closest('form') as HTMLFormElement)

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        `Payment methods total ${formatCurrency(10000)} but services total ${formatCurrency(VAT_TOTAL)}`
      )
    )
    expect(createPayment).not.toHaveBeenCalled()
  })
})

// Task 8.1 — "Create invoice": the same sheet, told which visit to invoice. Its behaviours are pinned in
// `one-time-payment-create-invoice.test.tsx`; this one is the tax rule, the same for both.
describe('Create invoice mode (Task 8.1)', () => {
  it('Create invoice defaults to the tax-inclusive total', async () => {
    vi.mocked(createVisitInvoice).mockResolvedValue({
      success: true,
      data: {
        invoiceId: 'inv-1',
        invoiceNumber: 'INV-2026-00001',
        total: VAT_TOTAL,
        status: 'paid',
        paymentIds: ['pay-7'],
        paymentGroupId: null,
      },
    } as never)
    mount({ invoiceForVisitId: 'visit-1' })
    await addService(/^Whitening/)

    // The first method starts at what the invoice will come to: 100.00 + 15% tax = 115.00.
    const amount = screen.getByLabelText('Amount for payment method 1')
    await waitFor(() => expect(amount).toHaveValue(VAT_TOTAL / 100))
    expect(screen.getByText('Total').nextElementSibling).toHaveTextContent(
      formatCurrency(VAT_TOTAL)
    )

    const create = screen.getByRole('button', { name: /create invoice/i })
    await waitFor(() => expect(create).toBeEnabled())
    fireEvent.click(create)

    await waitFor(() => expect(createVisitInvoice).toHaveBeenCalledTimes(1))
    expect(createVisitInvoice).toHaveBeenCalledWith('visit-1', {
      lines: [
        {
          serviceId: 'svc-vat',
          variantName: null,
          toothClassId: null,
          quantity: 1,
          surcharge: null,
          discount: null,
        },
      ],
      sources: [{ method: 'cash', amount: VAT_TOTAL }],
      description: 'Whitening',
      sendSms: true,
    })
    // It is not a payment of its own and not a check-in: the invoice route takes the payment.
    expect(createPayment).not.toHaveBeenCalled()
    expect(checkInAppointment).not.toHaveBeenCalled()
  })
})
