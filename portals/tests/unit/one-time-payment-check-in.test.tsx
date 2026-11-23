/**
 * F10 / F11 — a one-time payment taken at check-in goes through the check-in
 * request, so payment, status and the doctor's note are all-or-nothing and the
 * payment names its visit.
 * See project-docs/DENEL_FRAMADA_AUDIT_2026-10-25.md (F10, F11).
 *
 * Task 8.1: the request also names the services (`lines`). The check-in raises an invoice for them
 * and pays it, and its `amount` is a check against the server's own price, tax included.
 *
 * The sheet itself is real. Only its leaves are stubbed: the service-line editor
 * (a catalogue-driven control with its own tests; its price arithmetic stays real),
 * the payment-method lookup, the patient lookup, the receipt and the network.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/appointments', () => ({ checkInAppointment: vi.fn() }))
vi.mock('@/lib/actions/payments', () => ({ createPayment: vi.fn() }))
vi.mock('@/lib/actions/patients', () => ({
  getPatient: vi.fn(async () => ({
    success: true,
    data: { id: 'pat-1', name: 'Ama Mensah', patientId: 'P-001' },
  })),
  getPatientLedger: vi.fn(async () => ({
    success: true,
    data: { outstandingInvoices: [], outstandingBalance: 0 },
  })),
}))
vi.mock('@/shared/hooks/use-payment-methods', () => ({
  usePaymentMethods: () => ({
    methods: [{ id: 'm1', name: 'cash', displayName: 'Cash', isActive: true }],
    isLoading: false,
    error: null,
  }),
}))
vi.mock('@/shared/utils/receipt', () => ({ generatePaymentReceipt: vi.fn() }))
vi.mock('@/shared/components/service-lines-editor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/components/service-lines-editor')>()
  const scaling: import('@/shared/components/service-lines-editor').ServiceLine = {
    key: 't-1-0',
    serviceId: 't-1',
    name: 'Scaling',
    baseAmount: 15000,
    matrix: null,
    variantName: '',
    toothClassId: '',
    quantity: 1,
    discountEligible: false,
    surchargeType: 'none',
    surchargeValue: 0,
    discountType: 'none',
    discountValue: 0,
    discountReason: '',
  }
  // A service the server bills 15% tax on (`taxRatePct`, as `GET /api/services` lists it): 100.00 is
  // an invoice of 115.00, the figure the shared server-tax fixtures hold (`./_tax-fixtures`, the other
  // half of the backend's `visit-invoice.test.ts`). Imported inside the factory: a factory runs
  // before this file's own imports have loaded.
  const { SERVER_TAX } = await import('./_tax-fixtures')
  const whitening: import('@/shared/components/service-lines-editor').ServiceLine = {
    ...scaling,
    key: 't-2-0',
    serviceId: 't-2',
    name: 'Whitening',
    baseAmount: SERVER_TAX.vat.base,
    taxRatePct: SERVER_TAX.vat.ratePct,
  }
  return {
    ...actual,
    useServiceCatalog: () => [],
    ServiceLinesEditor: ({ setLines }: { setLines: (lines: unknown[]) => void }) => (
      <>
        <button type="button" onClick={() => setLines([scaling])}>
          add scaling
        </button>
        <button type="button" onClick={() => setLines([whitening])}>
          add taxed line
        </button>
      </>
    ),
  }
})
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { OneTimePaymentSheet } from '@/features/payments/components/one-time-payment-sheet'
import { checkInAppointment } from '@/lib/actions/appointments'
import { createPayment } from '@/lib/actions/payments'
import { generatePaymentReceipt } from '@/shared/utils/receipt'
import { SERVER_TAX } from './_tax-fixtures'
import { renderWithRouter } from './_test-utils'

const mockCheckIn = vi.mocked(checkInAppointment)
const mockCreatePayment = vi.mocked(createPayment)
const { toast } = await import('sonner')

beforeAll(() => {
  // Radix Select/Sheet lean on pointer-capture, scrolling and ResizeObserver, which jsdom lacks.
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>
  proto.hasPointerCapture ??= () => false
  proto.setPointerCapture ??= () => {}
  proto.releasePointerCapture ??= () => {}
  proto.scrollIntoView ??= () => {}
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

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

async function fillAndSubmit(addLine = 'add scaling') {
  fireEvent.click(await screen.findByText(addLine))
  const submit = screen.getByRole('button', { name: /record payment/i })
  await waitFor(() => expect(submit).toBeEnabled())
  fireEvent.click(submit)
}

beforeEach(() => {
  mockCheckIn.mockReset()
  mockCreatePayment.mockReset()
})
afterEach(() => vi.clearAllMocks())

describe('at check-in (the sheet is told the visit)', () => {
  it('sends the payment THROUGH the check-in request and never to /payments directly', async () => {
    mockCheckIn.mockResolvedValue({
      success: true,
      data: { alreadyCheckedIn: false, payment: { id: 'pay-1' }, appointment: {} },
    } as never)
    const { onSuccess, onOpenChange } = mount({ appointmentId: 'appt-1' })
    await fillAndSubmit()

    await waitFor(() => expect(mockCheckIn).toHaveBeenCalledTimes(1))
    expect(mockCreatePayment).not.toHaveBeenCalled()

    const [id, body] = mockCheckIn.mock.calls[0] as [string, { payment: Record<string, unknown> }]
    expect(id).toBe('appt-1')
    expect(body.payment).toMatchObject({
      amount: 15000,
      method: 'cash',
      description: 'Scaling',
      sendNotification: true,
      treatments: [{ treatmentId: 't-1', name: 'Scaling', amount: 15000 }],
    })
    // The patient is the visit's own: the request does not name one.
    expect(body.payment).not.toHaveProperty('patientId')

    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith({ checkedIn: true }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(generatePaymentReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ paymentId: 'pay-1', amountPaid: 15000 })
    )
  })

  // Task 8.1: the check-in raises an invoice for the services and pays it, so the request has to name
  // them. The server refuses a payment that names none (CHECKIN_PAYMENT_NEEDS_SERVICES).
  it('names the services the payment is for, so the check-in can raise its invoice', async () => {
    mockCheckIn.mockResolvedValue({
      success: true,
      data: { alreadyCheckedIn: false, payment: { id: 'pay-1' }, appointment: {} },
    } as never)
    mount({ appointmentId: 'appt-1' })
    await fillAndSubmit()

    await waitFor(() => expect(mockCheckIn).toHaveBeenCalledTimes(1))
    const [, body] = mockCheckIn.mock.calls[0] as [string, { payment: Record<string, unknown> }]
    expect(body.payment.lines).toEqual([
      {
        serviceId: 't-1',
        variantName: null,
        toothClassId: null,
        quantity: 1,
        surcharge: null,
        discount: null,
      },
    ])
  })

  it('check-in pays a taxed line', async () => {
    mockCheckIn.mockResolvedValue({
      success: true,
      data: { alreadyCheckedIn: false, payment: { id: 'pay-3' }, appointment: {} },
    } as never)
    const { onSuccess } = mount({ appointmentId: 'appt-1' })
    await fillAndSubmit('add taxed line')

    await waitFor(() => expect(mockCheckIn).toHaveBeenCalledTimes(1))
    const [id, body] = mockCheckIn.mock.calls[0] as [string, { payment: Record<string, unknown> }]
    expect(id).toBe('appt-1')
    // 100.00 + 15% tax = 115.00. The amount is a check the server holds against its own price and
    // refuses any other figure, so it must be the tax-inclusive total, not the price before tax.
    expect(body.payment).toMatchObject({
      amount: SERVER_TAX.vat.total,
      method: 'cash',
      description: 'Whitening',
      treatments: [{ treatmentId: 't-2', name: 'Whitening', amount: SERVER_TAX.vat.total }],
      lines: [{ serviceId: 't-2', quantity: 1 }],
    })
    // The rate stays on the screen: the server works the tax out from the service itself.
    expect(JSON.stringify(body)).not.toContain('taxRatePct')
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith({ checkedIn: true }))
    expect(generatePaymentReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ paymentId: 'pay-3', amountPaid: SERVER_TAX.vat.total })
    )
  })

  it('a failed check-in request records nothing: the sheet stays open and reports the error', async () => {
    mockCheckIn.mockResolvedValue({
      success: false,
      error: 'This appointment is already cancelled and can’t be checked in.',
    } as never)
    const { onSuccess, onOpenChange } = mount({ appointmentId: 'appt-1' })
    await fillAndSubmit()

    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(onSuccess).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    expect(generatePaymentReceipt).not.toHaveBeenCalled()
  })

  it('a visit that was already checked in takes no payment, says so, and prints no receipt', async () => {
    mockCheckIn.mockResolvedValue({
      success: true,
      data: { alreadyCheckedIn: true, payment: null, appointment: {} },
    } as never)
    const { onSuccess } = mount({ appointmentId: 'appt-1' })
    await fillAndSubmit()

    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith({ checkedIn: true }))
    expect(toast.warning).toHaveBeenCalledWith(expect.stringMatching(/already checked in/i))
    expect(generatePaymentReceipt).not.toHaveBeenCalled()
  })

  it('a failed receipt SMS is reported next to the success, not as a failure', async () => {
    mockCheckIn.mockResolvedValue({
      success: true,
      smsError: 'Hubtel credentials not configured',
      data: { alreadyCheckedIn: false, payment: { id: 'pay-1' }, appointment: {} },
    } as never)
    const { onSuccess } = mount({ appointmentId: 'appt-1' })
    await fillAndSubmit()

    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith({ checkedIn: true }))
    expect(toast.warning).toHaveBeenCalledWith(expect.stringMatching(/SMS failed/i))
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('outside check-in (no visit given) nothing changes', () => {
  it('still records an ordinary payment through /payments, and never calls check-in', async () => {
    mockCreatePayment.mockResolvedValue({ success: true, data: { id: 'pay-9' } } as never)
    const { onSuccess } = mount()
    await fillAndSubmit()

    await waitFor(() => expect(mockCreatePayment).toHaveBeenCalledTimes(1))
    expect(mockCheckIn).not.toHaveBeenCalled()
    expect(mockCreatePayment.mock.calls[0][0]).toMatchObject({
      patientId: 'pat-1',
      sources: [{ method: 'cash', amount: 15000 }],
      lines: [{ serviceId: 't-1', quantity: 1 }],
    })
    await waitFor(() => expect(onSuccess).toHaveBeenCalled())
    expect(onSuccess.mock.calls[0][0]?.checkedIn).toBeFalsy()
  })

  it('pays a taxed line with the tax-inclusive total, the figure the server’s invoice comes to', async () => {
    mockCreatePayment.mockResolvedValue({ success: true, data: { id: 'pay-10' } } as never)
    mount()
    await fillAndSubmit('add taxed line')

    await waitFor(() => expect(mockCreatePayment).toHaveBeenCalledTimes(1))
    expect(mockCreatePayment.mock.calls[0][0]).toMatchObject({
      sources: [{ method: 'cash', amount: SERVER_TAX.vat.total }],
      lines: [{ serviceId: 't-2', quantity: 1 }],
    })
  })
})

// F33 — a walk-in is created already checked in, so its payment must not go through
// the check-in request (which would answer "already checked in" and take no money).
// The sheet is told only which visit to NAME, and records an ordinary payment.
describe('for a walk-in already checked in (F33: name the visit, no check-in)', () => {
  it('records an ordinary payment that names the visit, and never calls check-in', async () => {
    mockCreatePayment.mockResolvedValue({ success: true, data: { id: 'pay-7' } } as never)
    const { onSuccess } = mount({ linkAppointmentId: 'walk-1' })
    await fillAndSubmit()

    await waitFor(() => expect(mockCreatePayment).toHaveBeenCalledTimes(1))
    expect(mockCheckIn).not.toHaveBeenCalled()
    expect(mockCreatePayment.mock.calls[0][0]).toMatchObject({
      patientId: 'pat-1',
      appointmentId: 'walk-1',
      sources: [{ method: 'cash', amount: 15000 }],
    })
    await waitFor(() => expect(onSuccess).toHaveBeenCalled())
    // It was not a check-in, so it must not claim to be one.
    expect(onSuccess.mock.calls[0][0]?.checkedIn).toBeFalsy()
    expect(toast.success).toHaveBeenCalledWith('Payment recorded successfully')
  })

  it('an ordinary payment with no visit still names none', async () => {
    mockCreatePayment.mockResolvedValue({ success: true, data: { id: 'pay-8' } } as never)
    mount()
    await fillAndSubmit()
    await waitFor(() => expect(mockCreatePayment).toHaveBeenCalledTimes(1))
    expect(mockCreatePayment.mock.calls[0][0]).not.toHaveProperty('appointmentId')
  })
})
