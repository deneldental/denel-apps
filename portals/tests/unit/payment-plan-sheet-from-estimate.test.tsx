/**
 * Review of Step 10 (§8.16) — a payment plan built from an estimate schedules what the server bills.
 *
 * Converting an estimate, the server bills it exactly: the plan's total is what the estimate still
 * owes (`balance`), and the installments are that total divided by the number the sheet sends. The
 * sheet worked the total out again from each line's unit price × quantity, which drops a surcharge,
 * a discount, tax and the first-unit / additional-unit step (G01), and it did not subtract a deposit
 * already paid. So the plan it showed, and the number of installments it sent, disagreed with the
 * plan the server made: the patient's installments were not the amount reception typed.
 *
 * The sheet is real; its network calls are stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/payment-plans', () => ({
  createPaymentPlanWithLines: vi.fn(),
  updatePaymentPlan: vi.fn(),
}))
vi.mock('@/lib/actions/services', () => ({
  getServices: vi.fn(async () => ({ success: true, data: [] })),
  getServiceDoctors: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/lib/actions/specialists', () => ({
  listSpecialistDirectory: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { PaymentPlanSheet } from '@/features/payment-plans/components/payment-plan-sheet'
import { createPaymentPlanWithLines } from '@/lib/actions/payment-plans'
import { api } from '@/lib/api-client'
import { formatAmount, formatCurrency } from '@/shared/utils/currency'
import { browserAsks } from './_browser-asks'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

/** A 3-unit stepped line billed 220.00 (100.00 + 2 × 60.00), plus a 100.00 line less 10%. */
const ESTIMATE = {
  total: 31000,
  paidAmount: 0,
  balance: 31000,
  lines: [
    {
      serviceId: null,
      description: 'Night Guard',
      quantity: 3,
      unitPrice: 10000,
      lineTotal: 22000,
    },
    { serviceId: null, description: 'Scaling', quantity: 1, unitPrice: 10000, lineTotal: 9000 },
  ],
}

let estimate: typeof ESTIMATE

beforeEach(() => {
  estimate = structuredClone(ESTIMATE)
  vi.mocked(api.get).mockImplementation((async () => ({ success: true, data: estimate })) as never)
  vi.mocked(createPaymentPlanWithLines).mockResolvedValue({ success: true, data: {} } as never)
})
afterEach(() => vi.resetAllMocks())

function mount() {
  renderWithRouter(
    <PaymentPlanSheet patientId="pat-1" sourceInvoiceId="inv-1" open onOpenChange={() => {}} />
  )
}

/** An amount as the line editor prints it (without the currency), escaped for a pattern. */
const formatAmountIn = (cents: number) => formatAmount(cents).replace(/[.,]/g, '\\$&')

const perInstallment = () => screen.getByLabelText(/per installment/i)
const installments = () => screen.getByLabelText(/no\. of installments/i)

describe('a plan built from an estimate', () => {
  it('shows the estimate’s own total, not unit price × quantity', async () => {
    mount()
    await screen.findByText('Night Guard')

    // 220.00 + 90.00, not 300.00 + 100.00 — in the line editor's footer and the plan's summary.
    const totals = await screen.findAllByText(/plan total/i)
    expect(totals.length).toBeGreaterThan(0)
    for (const t of totals) {
      // The editor prints "GHS 310.00", the summary "GH₵310.00": the amount is what matters.
      expect(t.parentElement).toHaveTextContent(formatAmount(31000))
    }
    expect(screen.queryByText(new RegExp(formatAmountIn(40000)))).not.toBeInTheDocument()
  })

  it('sends the number of installments that the estimate’s total makes', async () => {
    mount()
    await screen.findByText('Night Guard')
    fireEvent.change(perInstallment(), { target: { value: '100' } })

    // 310.00 at 100.00 each is 4 installments (the old 400.00 made it 4 as well, so check 155.00).
    fireEvent.change(perInstallment(), { target: { value: '155' } })
    expect(installments()).toHaveValue(2)
    fireEvent.click(screen.getByRole('button', { name: /create|save/i }))

    await waitFor(() => expect(createPaymentPlanWithLines).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createPaymentPlanWithLines).mock.calls[0][0]).toMatchObject({
      sourceInvoiceId: 'inv-1',
      numberOfInstallments: 2,
    })
  })

  it('schedules only what is still owed when a deposit was paid', async () => {
    estimate.paidAmount = 11000
    estimate.balance = 20000
    mount()
    await screen.findByText('Night Guard')
    fireEvent.change(perInstallment(), { target: { value: '100' } })

    expect(installments()).toHaveValue(2)
    expect(screen.getByText(/plan total/i)).toHaveTextContent(formatCurrency(20000))
  })

  it('refuses an installment above what is still owed', async () => {
    estimate.paidAmount = 11000
    estimate.balance = 20000
    mount()
    await screen.findByText('Night Guard')
    fireEvent.change(perInstallment(), { target: { value: '250' } })
    fireEvent.click(screen.getByRole('button', { name: /create|save/i }))

    const { toast } = await import('sonner')
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/cannot exceed the plan total/i)
      )
    )
    expect(createPaymentPlanWithLines).not.toHaveBeenCalled()
  })
})

// Task 8.13 (P2-23, P1-59) — the sheet reset its fields only when it was opened again, so after the
// plan was created, or the form thrown away with Discard, what had been typed still counted as
// unsaved and the browser asked "Leave site?". Here `open` stays true (the parent has not closed the
// sheet yet), so the fields themselves must be clean.
describe('the leave-page prompt (Task 8.13)', () => {
  function mountWithSpies() {
    const onOpenChange = vi.fn()
    const onSuccess = vi.fn()
    renderWithRouter(
      <PaymentPlanSheet
        patientId="pat-1"
        sourceInvoiceId="inv-1"
        open
        onOpenChange={onOpenChange}
        onSuccess={onSuccess}
      />
    )
    return { onOpenChange, onSuccess }
  }

  it('after success the browser does not ask', async () => {
    const { onOpenChange, onSuccess } = mountWithSpies()
    await screen.findByText('Night Guard')
    fireEvent.change(perInstallment(), { target: { value: '155' } })
    expect(browserAsks()).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /create|save/i }))

    await waitFor(() => expect(createPaymentPlanWithLines).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    await waitFor(() => expect(browserAsks()).toBe(false))
  })

  // P1-59: "After choosing Discard on a portal form the browser can still ask Leave site?".
  it('after Discard the browser does not ask', async () => {
    const { onOpenChange } = mountWithSpies()
    await screen.findByText('Night Guard')
    fireEvent.change(perInstallment(), { target: { value: '155' } })
    fireEvent.change(screen.getByLabelText(/additional notes/i), {
      target: { value: 'Pays on the 5th' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    await waitFor(() => expect(browserAsks()).toBe(false))
    expect(createPaymentPlanWithLines).not.toHaveBeenCalled()
  })

  it('keeps asking when the plan was refused: what was typed is still unsaved', async () => {
    vi.mocked(createPaymentPlanWithLines).mockResolvedValue({
      success: false,
      error: 'The estimate was already converted.',
    } as never)
    const { onOpenChange, onSuccess } = mountWithSpies()
    await screen.findByText('Night Guard')
    fireEvent.change(perInstallment(), { target: { value: '155' } })

    fireEvent.click(screen.getByRole('button', { name: /create|save/i }))

    await waitFor(() => expect(createPaymentPlanWithLines).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: /create|save/i })).toBeEnabled())
    expect(onSuccess).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(perInstallment()).toHaveValue(155)
    expect(browserAsks()).toBe(true)
  })
})

// Task 8.13, fix round 1 — the guard asks about what the PERSON changed. A plan opened from an estimate
// starts with the estimate's lines (read-only: it bills the estimate exactly), which are where the form
// starts, not work; the "Create plan" button still reads `isDirty`, which also counts them (a flexible
// plan from an estimate needs nothing typed, so that button must stay enabled).
describe('the leave-page prompt on a plan opened from an estimate (Task 8.13, fix round 1)', () => {
  function mountWithClose() {
    const onOpenChange = vi.fn()
    renderWithRouter(
      <PaymentPlanSheet
        patientId="pat-1"
        sourceInvoiceId="inv-1"
        open
        onOpenChange={onOpenChange}
      />
    )
    return { onOpenChange }
  }

  it('an untouched plan sheet opened from an estimate does not ask', async () => {
    const { onOpenChange } = mountWithClose()
    await screen.findByText('Night Guard')
    expect(browserAsks()).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument()
    expect(createPaymentPlanWithLines).not.toHaveBeenCalled()
  })

  it('notes typed on it are work: the browser asks, and so does Cancel', async () => {
    const { onOpenChange } = mountWithClose()
    await screen.findByText('Night Guard')

    fireEvent.change(screen.getByLabelText(/additional notes/i), {
      target: { value: 'Pays on the 5th' },
    })
    expect(browserAsks()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('an installment amount, a start date and a flexible total typed on it are work too', async () => {
    mountWithClose()
    await screen.findByText('Night Guard')
    expect(browserAsks()).toBe(false)

    fireEvent.change(perInstallment(), { target: { value: '100' } })
    expect(browserAsks()).toBe(true)
    fireEvent.change(perInstallment(), { target: { value: '' } })
    expect(browserAsks()).toBe(false)

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2099-01-05' } })
    expect(browserAsks()).toBe(true)
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '' } })
    expect(browserAsks()).toBe(false)

    fireEvent.click(screen.getByLabelText('Flexible Installments'))
    fireEvent.change(await screen.findByLabelText(/total amount/i), { target: { value: '310' } })
    expect(browserAsks()).toBe(true)
  })

  it('a treatment added to a new plan is work: its lines differ from where the form started', async () => {
    renderWithRouter(<PaymentPlanSheet patientId="pat-1" open onOpenChange={() => {}} />)
    const add = await screen.findByRole('button', { name: /add treatment/i })
    expect(browserAsks()).toBe(false)

    fireEvent.click(add)

    expect(browserAsks()).toBe(true)
  })

  it('the Create plan button does not read the guard: a flexible plan from an estimate needs nothing typed', async () => {
    mountWithClose()
    await screen.findByText('Night Guard')
    expect(browserAsks()).toBe(false)

    fireEvent.click(screen.getByLabelText('Flexible Installments'))

    const create = screen.getByRole('button', { name: /create|save/i })
    await waitFor(() => expect(create).toBeEnabled())
    fireEvent.click(create)
    await waitFor(() => expect(createPaymentPlanWithLines).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createPaymentPlanWithLines).mock.calls[0][0]).toMatchObject({
      sourceInvoiceId: 'inv-1',
      scheduleType: 'flexible',
    })
  })
})
