/**
 * Task 8.22-G (G-2, P2-238) — Record Payment is greyed while the methods do not add up to the services.
 *
 * Seen live: the one-time payment sheet's "Record Payment" stayed enabled while the methods said
 * "GH₵10.00 remaining"; pressing it answered with a message and sent nothing. The sheet already KNOWS the
 * methods do not add up (it says so, in red, under them), so the button now waits for them, the way
 * "Confirm check-in" waits for its reason. The refusal sentence stays, as the second line of defence: a browser
 * does not submit a form whose button is greyed (Enter does nothing), so only a programmatic submit reaches it.
 *
 * What counts as "adds up" is the sheet's own rule (`balanceIsProblem`), not a new one:
 *  - an ordinary payment and a payment taken at check-in: the methods equal the services (tax included)
 *    exactly, so short and over both wait;
 *  - Create invoice taking the payment now: a part payment is allowed (the rest stays due), so only over
 *    waits; with "take payment now" ticked off no method is in play and nothing waits.
 * "Confirm estimate" (a part payment is allowed there by the owner's decision) is another sheet, not touched.
 *
 * The sheet and the editor are real. Only the network, the payment-method lookup and the receipt are stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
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
import { addService, CATALOGUE, installRadixPolyfills, matrixFor } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')

beforeAll(installRadixPolyfills)

const CASH = { id: 'm1', name: 'cash', displayName: 'Cash', isActive: true }
const CARD = { id: 'm2', name: 'card', displayName: 'Card', isActive: true }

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
  vi.mocked(createPayment).mockResolvedValue({ success: true, data: { id: 'pay-1' } } as never)
  vi.mocked(listSpecialistDirectory).mockResolvedValue({
    success: true,
    data: [],
    error: undefined,
  } as never)
})
afterEach(() => vi.resetAllMocks())

function mount(extra: Record<string, unknown> = {}) {
  const onSuccess = vi.fn()
  renderWithRouter(
    <OneTimePaymentSheet
      open
      onOpenChange={vi.fn()}
      onSuccess={onSuccess}
      presetPatientId="pat-1"
      {...extra}
    />
  )
  return { onSuccess }
}

/** The submit button, whatever the sheet calls it: "Record Payment", or "Create invoice…" in Create invoice. */
const submitButton = () =>
  screen.getByRole('button', { name: /^(record payment|create invoice)/i }) as HTMLButtonElement
const formOfSheet = () => submitButton().closest('form') as HTMLFormElement
const addMethodButton = () => screen.getByRole('button', { name: /add payment method/i })
const amountBox = (n = 1) => screen.getByLabelText(`Amount for payment method ${n}`)
const typeAmount = (n: number, text: string) =>
  fireEvent.change(amountBox(n), { target: { value: text } })

/** Add Scaling (150.00) and wait until the first method has taken its total. */
async function startWithScaling() {
  await addService(/^Scaling/)
  await waitFor(() => expect(amountBox()).toHaveValue(150))
}

/** Two methods on a 150.00 total, the cashier's amounts typed in (the first stops following the total). */
async function splitScaling(first: string, second: string) {
  await startWithScaling()
  fireEvent.click(addMethodButton())
  typeAmount(1, first)
  typeAmount(2, second)
}

describe('an ordinary one-time payment', () => {
  it('is on offer while the one method takes the whole total (exact)', async () => {
    mount()
    await startWithScaling()

    expect(submitButton()).toBeEnabled()
    expect(submitButton()).toHaveTextContent('Record Payment')
  })

  it('is greyed while the methods fall short, and the words under them say by how much', async () => {
    mount()
    await splitScaling('100', '30')

    expect(screen.getByText(`${formatCurrency(2000)} remaining`)).toBeInTheDocument()
    expect(submitButton()).toBeDisabled()
  })

  it('is greyed while the methods run over', async () => {
    mount()
    await splitScaling('100', '60')

    expect(screen.getByText(`${formatCurrency(1000)} over`)).toBeInTheDocument()
    expect(submitButton()).toBeDisabled()
  })

  it('comes back the moment the methods add up exactly, and goes again when they stop', async () => {
    mount()
    await splitScaling('100', '30')
    expect(submitButton()).toBeDisabled()

    typeAmount(2, '50')
    expect(screen.getByText('Fully allocated')).toBeInTheDocument()
    expect(submitButton()).toBeEnabled()

    typeAmount(2, '49.99')
    expect(submitButton()).toBeDisabled()
  })

  it('a click on the greyed button records nothing and says nothing', async () => {
    mount()
    await splitScaling('100', '30')

    fireEvent.click(submitButton())

    expect(createPayment).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('keeps the refusal as the second line of defence: a form submitted anyway is refused, in words', async () => {
    mount()
    await splitScaling('100', '30')
    expect(submitButton()).toBeDisabled()

    // A programmatic submit can still reach a form whose button is greyed (a browser would not submit it).
    fireEvent.submit(formOfSheet())

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        `Payment methods total ${formatCurrency(13000)} but services total ${formatCurrency(15000)}`
      )
    )
    expect(createPayment).not.toHaveBeenCalled()
  })

  it('records an exact split with the one click', async () => {
    mount()
    await splitScaling('100', '50')
    await waitFor(() => expect(submitButton()).toBeEnabled())

    fireEvent.click(submitButton())

    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createPayment).mock.calls[0][0]).toMatchObject({
      sources: [
        { method: 'cash', amount: 10000 },
        { method: 'card', amount: 5000 },
      ],
    })
  })

  it('the double-submit guard is unchanged: two quick submissions make one request', async () => {
    let finish: (value: unknown) => void = () => {}
    vi.mocked(createPayment).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }) as never
    )
    const { onSuccess } = mount()
    await startWithScaling()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    fireEvent.submit(formOfSheet())
    fireEvent.submit(formOfSheet())

    await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1))
    finish({ success: true, data: { id: 'pay-1' } })
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(createPayment).toHaveBeenCalledTimes(1)
  })
})

describe('a payment taken at check-in', () => {
  it('keeps its one method on the total, so Record Payment is on offer and sends the check-in', async () => {
    // At check-in one method only is offered and its amount follows the total: there is no way to a
    // mismatch there, and the button must not be greyed for a payment that adds up.
    vi.mocked(checkInAppointment).mockResolvedValue({
      success: true,
      data: { alreadyCheckedIn: false, payment: { id: 'pay-5' }, appointment: {} },
    } as never)
    mount({ appointmentId: 'appt-1' })
    await startWithScaling()
    expect(screen.queryByRole('button', { name: /add payment method/i })).not.toBeInTheDocument()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    fireEvent.click(submitButton())

    await waitFor(() => expect(checkInAppointment).toHaveBeenCalledTimes(1))
  })
})

describe('Create invoice', () => {
  const invoiceMount = () => mount({ invoiceForVisitId: 'visit-1' })

  it('taking the payment now, a part payment is fine: the rest stays due', async () => {
    invoiceMount()
    await startWithScaling()

    typeAmount(1, '50')

    expect(
      screen.getByText(`${formatCurrency(10000)} will stay due on the invoice`)
    ).toBeInTheDocument()
    expect(submitButton()).toBeEnabled()
  })

  it('taking the payment now, more than the services come to is greyed', async () => {
    invoiceMount()
    await startWithScaling()

    typeAmount(1, '200')

    expect(screen.getByText(`${formatCurrency(5000)} over`)).toBeInTheDocument()
    expect(submitButton()).toBeDisabled()

    typeAmount(1, '150')
    expect(submitButton()).toBeEnabled()
  })

  it('with the payment left for later no method is in play, so nothing waits for them', async () => {
    invoiceMount()
    await startWithScaling()
    typeAmount(1, '200')
    expect(submitButton()).toBeDisabled()

    // "Take payment now" unticked: the methods are not part of the request any more.
    fireEvent.click(screen.getByLabelText(/take payment now/i))

    expect(screen.queryByLabelText('Amount for payment method 1')).not.toBeInTheDocument()
    expect(submitButton()).toBeEnabled()
    expect(submitButton()).toHaveTextContent(/^Create invoice$/)
  })

  it('refuses an overpayment in words when the form is submitted anyway', async () => {
    invoiceMount()
    await startWithScaling()
    typeAmount(1, '200')

    fireEvent.submit(formOfSheet())

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        `Payment methods total ${formatCurrency(20000)} but services total ${formatCurrency(15000)}`
      )
    )
    expect(createVisitInvoice).not.toHaveBeenCalled()
  })
})
