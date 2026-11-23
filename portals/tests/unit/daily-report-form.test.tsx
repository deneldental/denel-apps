/**
 * Task 8.5 (P2-35) — the daily report form counts only the money that came in, and never submits
 * from a figure it could not read.
 *
 * The form used to add up the first 100 rows of `GET /api/payments` that fell on the browser's day:
 * reversed rows, drafts, wallet payments and refunds counted as receipts, an old day was missed, and a
 * failed load read as "No payments recorded" and let the form submit zeros. It now reads the day's
 * figures from `GET /api/reports/daily-payments` (the books' one definition of money received, the
 * refunds paid out of the till, and the rows), shows an em dash and disables Submit until it has them,
 * and checks the counted balances against what should be in the till: payments received, less refunds
 * paid out, less expenses.
 *
 * The form is real; its network calls and its heavy pickers are stubbed.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/appointments', () => ({ getAppointments: vi.fn() }))
vi.mock('@/lib/actions/expenses', () => ({ getExpenses: vi.fn() }))
vi.mock('@/lib/actions/labs', () => ({
  clearLabExpense: vi.fn(),
  getLabExpenseReadyCases: vi.fn(),
}))
vi.mock('@/lib/actions/patients', () => ({ getPatients: vi.fn() }))
vi.mock('@/lib/actions/payments', () => ({ getPayments: vi.fn() }))
vi.mock('@/lib/actions/reports', () => ({
  getDailyExpenseTotal: vi.fn(),
  getDailyPayments: vi.fn(),
  getRestockDrafts: vi.fn(),
  removeRestockDraft: vi.fn(),
}))
vi.mock('@/lib/actions/sales', () => ({ getSales: vi.fn() }))
// The role can read labs (so the lab bills are listed) and nothing else; a test takes labs:read away.
const can = vi.hoisted(() => ({ labs: true }))
vi.mock('@/lib/permissions-context', () => ({
  useCan: (module: string) => module === 'labs' && can.labs,
}))
vi.mock('@/features/products/hooks/use-today-sales-cart', () => ({
  useTodaySalesCart: () => ({ date: '1970-01-01', items: [] }),
}))
vi.mock('@/shared/components/ui/inventory-multiselect', () => ({
  InventoryMultiSelect: () => <div>inventory picker</div>,
}))
vi.mock('@/shared/components/ui/products-multiselect', () => ({
  ProductsMultiSelect: () => <div>products picker</div>,
}))
// The method dropdown. Almost every test here is about the figures and takes a typed method, so it is a stub
// that records what the form asks of it: its `purpose` and the methods it leaves out. The two tests of what a
// person is OFFERED (task 8.11) switch to the real dropdown, fed by a stubbed payment-method lookup and a
// stubbed Insurance switch.
const methodPicker = vi.hoisted(() => ({
  real: false,
  insuranceOn: false,
  lookup: [
    { id: 'm1', name: 'cash', displayName: 'Cash', isActive: true },
    { id: 'm2', name: 'card', displayName: 'Card', isActive: true },
    { id: 'm3', name: 'momo', displayName: 'Mobile Money', isActive: true },
    { id: 'm4', name: 'insurance', displayName: 'Insurance', isActive: true },
    { id: 'm5', name: 'wallet', displayName: 'Wallet credit', isActive: true },
  ],
}))
vi.mock('@/shared/hooks/use-payment-methods', () => ({
  usePaymentMethods: () => ({ methods: methodPicker.lookup, isLoading: false, error: null }),
}))
vi.mock('@/shared/hooks/use-insurance-enabled', () => ({
  useInsuranceEnabled: (_enabled?: boolean) => methodPicker.insuranceOn,
}))
vi.mock('@/shared/components/payment-method-select', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/components/payment-method-select')>()
  return {
    PaymentMethodSelect: (props: React.ComponentProps<typeof actual.PaymentMethodSelect>) =>
      methodPicker.real ? (
        <actual.PaymentMethodSelect {...props} />
      ) : (
        <input
          aria-label="method"
          data-purpose={props.purpose ?? ''}
          data-excluded={(props.excludeMethods ?? []).join(',')}
          value={props.value}
          onChange={(e) => props.onValueChange(e.target.value)}
        />
      ),
  }
})
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { toast } from 'sonner'
import { DailyReportForm } from '@/features/reports/components/daily-report-form'
import { getAppointments } from '@/lib/actions/appointments'
import { getExpenses } from '@/lib/actions/expenses'
import { getLabExpenseReadyCases } from '@/lib/actions/labs'
import { getPatients } from '@/lib/actions/patients'
import { getPayments } from '@/lib/actions/payments'
import {
  type DailyPayments,
  getDailyExpenseTotal,
  getDailyPayments,
  getRestockDrafts,
} from '@/lib/actions/reports'
import { getSales } from '@/lib/actions/sales'
import { localDateISO } from '@/shared/lib/dates'
import { formatCurrency } from '@/shared/utils/currency'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const row = (id: string, patientName: string | null, amount: number, methodLabel = 'Cash') => ({
  id,
  patientName,
  methodLabel,
  amount,
  at: '2026-11-10T09:00:00.000Z',
})

/** The walk's 10 November: cash 100, 120, 80, 300 and the walk-in 100 = GHS 700.00, five payments. */
const WALK_DAY: DailyPayments = {
  totalPayments: 70000,
  paymentCount: 5,
  refundsTotal: 0,
  refundCount: 0,
  payments: [
    row('p1', 'Efua Mensah', 10000),
    row('p2', 'Efua Mensah', 12000, 'Mobile Money'),
    row('p3', 'Efua Mensah', 8000),
    row('p4', 'Efua Mensah', 30000),
    row('p5', null, 10000),
  ],
  paymentsHidden: false,
}

function answer(figures: DailyPayments | 'pending' | 'failed') {
  vi.mocked(getDailyPayments).mockImplementation((() => {
    if (figures === 'pending') return new Promise(() => {})
    if (figures === 'failed') return Promise.resolve({ success: false, error: 'Network down' })
    return Promise.resolve({ success: true, data: figures })
  }) as never)
}

function expensesAre(totalExpenses: number | 'failed') {
  vi.mocked(getDailyExpenseTotal).mockResolvedValue(
    (totalExpenses === 'failed'
      ? { success: false, error: 'Network down' }
      : { success: true, data: { totalExpenses, expenseCount: 1 } }) as never
  )
}

beforeEach(() => {
  can.labs = true
  vi.mocked(getPayments).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getExpenses).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getPatients).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getAppointments).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getSales).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getRestockDrafts).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getLabExpenseReadyCases).mockResolvedValue({ success: true, data: [] } as never)
  answer(WALK_DAY)
  expensesAre(0)
})
afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
  methodPicker.real = false
  methodPicker.insuranceOn = false
})

function mount(props: Partial<React.ComponentProps<typeof DailyReportForm>> = {}) {
  const onSubmit = vi.fn()
  const view = renderWithRouter(
    <DailyReportForm submittedBy="Ama" onSubmit={onSubmit} isAdmin {...props} />
  )
  return { onSubmit, ...view }
}

/** The figure on the right of a section's heading, e.g. the "Total payment received" amount. */
const figureBeside = (heading: string) =>
  (screen.getByRole('heading', { name: heading }).nextElementSibling as HTMLElement).textContent

const submitButton = () => screen.getByRole('button', { name: /submit report/i })

/** Count `amount` cedis in the till under `method` and press Submit. */
function countAndSubmit(amount: string, method = 'cash') {
  fireEvent.change(screen.getByLabelText('method'), { target: { value: method } })
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: amount } })
  fireEvent.click(submitButton())
}

describe('the day the report is for', () => {
  it('the date starts at localDateISO()', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-10T12:00:00'))
    mount()

    expect(screen.getByLabelText('Date')).toHaveValue(localDateISO())
    expect(screen.getByLabelText('Date')).toHaveValue('2026-11-10')
    await waitFor(() => expect(getDailyPayments).toHaveBeenCalledWith('2026-11-10'))
    // The figures are the endpoint's, not a sum over the first 100 payments the browser can list.
    expect(getPayments).not.toHaveBeenCalled()
  })

  it('reads the figures again for another day', async () => {
    mount()
    await waitFor(() => expect(figureBeside('Total payment received')).toBe(formatCurrency(70000)))

    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-11-03' } })

    await waitFor(() => expect(getDailyPayments).toHaveBeenCalledWith('2026-11-03'))
    await waitFor(() => expect(getDailyExpenseTotal).toHaveBeenCalledWith('2026-11-03'))
  })
})

describe('a figure that has not been read', () => {
  it.each([
    ['pending', 'pending' as const],
    ['failed', 'failed' as const],
  ])('the payments endpoint %s shows — and Submit is disabled', async (_what, state) => {
    answer(state)
    // The expenses are read and are not nothing, so a zero on screen could only be the payments'.
    expensesAre(2500)
    mount()

    if (state === 'failed') await waitFor(() => expect(toast.error).toHaveBeenCalled())
    else await waitFor(() => expect(getDailyPayments).toHaveBeenCalled())

    expect(figureBeside('Total payment received')).toBe('—')
    expect(figureBeside('Refunds paid out')).toBe('—')
    expect(submitButton()).toBeDisabled()
    // Not read is not "none": the empty-day sentence is never shown for a load that did not come back.
    expect(screen.queryByText(/no payments recorded/i)).not.toBeInTheDocument()
    expect(screen.queryByText(formatCurrency(0))).not.toBeInTheDocument()
    // The balance is not worked out from a payments figure that is not there.
    expect(figureBeside('Balance')).toBe('—')
  })

  it('the expenses total failing shows — and Submit is disabled too', async () => {
    expensesAre('failed')
    mount()

    // The payments are read and drawn; the expenses failed, and that was said.
    await waitFor(() => expect(figureBeside('Total payment received')).toBe(formatCurrency(70000)))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())

    expect(figureBeside('Total expenses made')).toBe('—')
    expect(screen.getByText(/expenses for this date could not be loaded/i)).toBeInTheDocument()
    expect(screen.queryByText(/no expenses recorded/i)).not.toBeInTheDocument()
    expect(submitButton()).toBeDisabled()
  })

  it('Reload figures asks for both again', async () => {
    answer('failed')
    mount()
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    answer(WALK_DAY)

    fireEvent.click(screen.getByRole('button', { name: /reload figures/i }))

    await waitFor(() => expect(figureBeside('Total payment received')).toBe(formatCurrency(70000)))
    expect(submitButton()).toBeEnabled()
  })
})

describe('the day’s payments', () => {
  it('with data it shows 700.00 and 5 cards', async () => {
    mount()

    await waitFor(() => expect(figureBeside('Total payment received')).toBe(formatCurrency(70000)))
    expect(formatCurrency(70000)).toContain('700.00')
    const section = screen.getByRole('heading', { name: 'Total payment received' }).parentElement
      ?.parentElement as HTMLElement
    expect(within(section).getAllByText('Efua Mensah')).toHaveLength(4)
    expect(within(section).getByText('Walk-in')).toBeInTheDocument()
    expect(within(section).getByText('Mobile Money')).toBeInTheDocument()
    // five payments, five cards: each carries its own amount
    for (const amount of [10000, 12000, 8000, 30000]) {
      expect(within(section).getAllByText(formatCurrency(amount)).length).toBeGreaterThan(0)
    }
    expect(screen.queryByText(/no payments recorded/i)).not.toBeInTheDocument()
  })

  it('says there were none only for a day the server answered with none', async () => {
    answer({ ...WALK_DAY, totalPayments: 0, paymentCount: 0, payments: [] })
    mount()

    expect(await screen.findByText(/no payments recorded for this date/i)).toBeInTheDocument()
    expect(figureBeside('Total payment received')).toBe(formatCurrency(0))
  })

  it('does not list who paid what to a viewer without payments:read, but still counts it', async () => {
    answer({ ...WALK_DAY, payments: [], paymentsHidden: true })
    mount()

    await waitFor(() => expect(figureBeside('Total payment received')).toBe(formatCurrency(70000)))
    expect(screen.queryByText('Efua Mensah')).not.toBeInTheDocument()
    expect(screen.queryByText(/no payments recorded/i)).not.toBeInTheDocument()
    expect(screen.getByText(/not shown to your role/i)).toBeInTheDocument()
  })

  it('shows the refunds paid out as their own line', async () => {
    answer({ ...WALK_DAY, refundsTotal: 5000, refundCount: 1 })
    mount()

    await waitFor(() => expect(figureBeside('Refunds paid out')).toBe(formatCurrency(5000)))
  })
})

describe('the till: what the counted balances must add up to', () => {
  /** 700.00 received, 50.00 refunded out of the till, 100.00 spent: 550.00 should be in the till. */
  function withARefund() {
    answer({ ...WALK_DAY, refundsTotal: 5000, refundCount: 1 })
    expensesAre(10000)
  }

  it('expects total − refunds paid out − expenses', async () => {
    withARefund()
    mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    expect(screen.getByText(/must add up to/i)).toHaveTextContent(formatCurrency(55000))
  })

  it('refuses a count that forgot the refund (payments − expenses) and says what it should be', async () => {
    withARefund()
    const { onSubmit } = mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    countAndSubmit('600')

    expect(onSubmit).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining(formatCurrency(55000)))
  })

  it('refuses a count that is short, and says what it should be', async () => {
    withARefund()
    const { onSubmit } = mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    countAndSubmit('500')

    expect(onSubmit).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining(formatCurrency(55000)))
  })

  it('submits a count that adds up, with the books’ total, in pesewas', async () => {
    withARefund()
    const { onSubmit } = mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    countAndSubmit('550')

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      totalPayments: 70000,
      totalExpenses: 10000,
      balances: [{ method: 'cash', amount: 55000 }],
    })
  })

  it('an expense and a refund bigger than the payments is a deficit: no balances, and a note', async () => {
    answer({
      ...WALK_DAY,
      totalPayments: 30000,
      paymentCount: 2,
      refundsTotal: 20000,
      refundCount: 1,
    })
    expensesAre(15000)
    const { onSubmit } = mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    // 300.00 - 200.00 refunded - 150.00 spent = a deficit of 50.00.
    expect(screen.getByText(/exceed payments by/i)).toHaveTextContent(formatCurrency(5000))
    fireEvent.click(submitButton())
    expect(onSubmit).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/who we owe/i))

    fireEvent.change(screen.getByPlaceholderText('Who do we owe?'), {
      target: { value: 'The lab, GHS 50.00' },
    })
    fireEvent.click(submitButton())

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      totalPayments: 30000,
      balances: [],
      additionalNote: 'The lab, GHS 50.00',
    })
  })

  it('refuses a balance typed with a minus sign, and says so', async () => {
    const { onSubmit } = mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    countAndSubmit('-700')

    expect(onSubmit).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/cannot be negative/i))
  })

  // Fix round 1 (review of Task 8.11). What is counted in the till is money RECEIVED, and the books' total
  // for the day (`receivedOn`, Task 8.5) counts a payment whose method is `insurance` and never a `wallet`
  // one. A row narrowed to cash methods would leave an insurance-method payment with no row to be counted
  // under once the clinic switches Insurance back on. So these rows follow the switch like every other
  // picker where money arrives, and never offer Wallet credit.
  it("the till's balance rows offer Insurance while the clinic has it switched on, never Wallet, and not Insurance while it is off", async () => {
    methodPicker.real = true

    for (const [insuranceOn, offered] of [
      [true, ['Cash', 'Card', 'Mobile Money', 'Insurance']],
      [false, ['Cash', 'Card', 'Mobile Money']],
    ] as const) {
      methodPicker.insuranceOn = insuranceOn
      const view = mount()
      const balance = (await screen.findByRole('heading', { name: 'Balance' })).parentElement
        ?.parentElement as HTMLElement

      fireEvent.click(within(balance).getByRole('combobox'))
      const options = (await screen.findAllByRole('option')).map((o) => o.textContent)
      expect(options, `insurance switched on: ${insuranceOn}`).toEqual(offered)
      view.unmount()
    }
  })
})

// Task 8.7 (P2-36, owner answer 6): the lab's cost is booked when the case is ordered, so the report no
// longer waits for the lab to be paid. The section stays as a list of the bills still to pay: it names
// them and how to pay one, and it never stops the day from being closed.
describe('lab bills to pay', () => {
  const bill = (id: string, caseNumber: string, over: Record<string, unknown> = {}) => ({
    id,
    caseNumber,
    serviceName: 'Zirconia crown',
    labCost: 40000,
    cost: 40000,
    expenseReadyAt: null,
    externalExpenseId: null,
    patient: { id: 'pt-1', name: 'Efua Mensah' },
    externalPatientName: null,
    vendor: { id: 'v-1', name: 'Accra Dental Lab', type: 'external' },
    ...over,
  })
  const billsAre = (bills: unknown[]) =>
    vi.mocked(getLabExpenseReadyCases).mockResolvedValue({ success: true, data: bills } as never)
  /** Count `amount` cedis under cash in the Balance section and press Submit (each bill has boxes of its own). */
  function countTillAndSubmit(amount: string) {
    const balance = screen.getByRole('heading', { name: 'Balance' }).parentElement
      ?.parentElement as HTMLElement
    fireEvent.change(within(balance).getByLabelText('method'), { target: { value: 'cash' } })
    fireEvent.change(within(balance).getByRole('spinbutton'), { target: { value: amount } })
    fireEvent.click(submitButton())
  }
  /** The section, found from its heading (the heading and its count sit in a row inside it). */
  const sectionOf = async () =>
    (await screen.findByRole('heading', { name: 'Lab bills to pay' })).parentElement
      ?.parentElement as HTMLElement

  it('submit is not blocked by listed lab bills', async () => {
    billsAre([bill('c1', 'LC-000041'), bill('c2', 'LC-000042')])
    const { onSubmit } = mount()
    expect(await screen.findByText(/LC-000041/)).toBeInTheDocument()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    countTillAndSubmit('700')

    // The day is closed with two lab bills still unpaid, and nothing said otherwise.
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(toast.error).not.toHaveBeenCalled()
    expect(submitButton()).not.toHaveAttribute('title')
  })

  it('the section lists them without red and says what to do', async () => {
    billsAre([
      bill('c1', 'LC-000041'),
      bill('c2', 'LC-000042', { patient: null, externalPatientName: 'Kofi Boateng' }),
    ])
    mount()

    const section = await sectionOf()
    expect(await within(section).findByText('2 bills to pay')).toBeInTheDocument()
    // What it is, and what to do about it.
    expect(within(section).getByText(/already on the books/i)).toBeInTheDocument()
    expect(within(section).getByText(/press Record/i)).toBeInTheDocument()
    expect(
      within(section).getByText(/submit the report with bills still unpaid/i)
    ).toBeInTheDocument()
    // Each bill is named by its case, the lab and the patient.
    expect(within(section).getByText(/LC-000041 · Zirconia crown/)).toBeInTheDocument()
    expect(within(section).getAllByText(/To Accra Dental Lab/)).toHaveLength(2)
    expect(within(section).getByText(/for Kofi Boateng/)).toBeInTheDocument()
    // Nothing in it is drawn as an error: it is a list of bills to pay, not a problem.
    const red = [...section.querySelectorAll('[class]')].filter((el) =>
      /(^| )(text|bg|border)-(red|destructive)/.test(el.getAttribute('class') ?? '')
    )
    expect(red).toHaveLength(0)
    expect(screen.queryByText(/must be cleared/i)).not.toBeInTheDocument()
  })

  // Review M6, then Task 8.11 (P2-42): the server refuses Wallet credit and Insurance as the way a lab is
  // paid (a pay-out), but only after Record; the picker must not offer them in the first place. It says
  // so with `purpose="cash_methods"` (what the refund dialog does too), which holds whatever the
  // Insurance switch says. (The till's per-method balances are NOT a pay-out: see the fix round 1 tests.)
  it('the Record row does not offer Wallet credit or Insurance as a way to pay a lab', async () => {
    billsAre([bill('c1', 'LC-000041')])
    mount()

    const section = await sectionOf()
    await within(section).findByText(/LC-000041/)

    expect(within(section).getByLabelText('method')).toHaveAttribute('data-purpose', 'cash_methods')
  })

  // Fix round 1 (review): the till's rows are money RECEIVED, not paid out. The day's balances must add up
  // to `receivedOn`'s total, which counts an `insurance`-method payment and never a `wallet` one, so the
  // rows are not narrowed to cash methods: they leave `wallet` out and follow the Insurance switch.
  it("the till's balance rows are not narrowed to cash methods: they leave wallet out and ask nothing more", async () => {
    mount()

    const balance = (await screen.findByRole('heading', { name: 'Balance' })).parentElement
      ?.parentElement as HTMLElement
    const picker = within(balance).getByLabelText('method')
    expect(picker).toHaveAttribute('data-purpose', '')
    expect(picker).toHaveAttribute('data-excluded', 'wallet')
  })

  it('the lab-bill row never offers Wallet credit or Insurance, whatever the switch says', async () => {
    methodPicker.real = true
    billsAre([bill('c1', 'LC-000041')])

    for (const insuranceOn of [true, false]) {
      methodPicker.insuranceOn = insuranceOn
      const view = mount()
      const section = await sectionOf()
      await within(section).findByText(/LC-000041/)

      fireEvent.click(within(section).getByRole('combobox'))
      const options = (await screen.findAllByRole('option')).map((o) => o.textContent)
      // Paying a lab is money OUT: cash, card and mobile money, with the switch on and with it off.
      expect(options, `insurance switched on: ${insuranceOn}`).toEqual([
        'Cash',
        'Card',
        'Mobile Money',
      ])
      view.unmount()
    }
  })

  it('says so when no lab bill is waiting', async () => {
    billsAre([])
    mount()

    const section = await sectionOf()
    expect(await within(section).findByText('0 bills to pay')).toBeInTheDocument()
    expect(within(section).getByText(/no lab bills waiting to be paid/i)).toBeInTheDocument()
  })

  it('says so when the bills could not be loaded, instead of "none", and still lets the day close', async () => {
    vi.mocked(getLabExpenseReadyCases).mockResolvedValue({
      success: false,
      error: 'Network down',
    } as never)
    const { onSubmit } = mount()

    const section = await sectionOf()
    expect(await within(section).findByText(/lab bills could not be loaded/i)).toBeInTheDocument()
    expect(within(section).queryByText(/no lab bills waiting/i)).not.toBeInTheDocument()
    // No count is shown for a list that was not read.
    expect(figureBeside('Lab bills to pay')).toBe('—')
    await waitFor(() => expect(submitButton()).toBeEnabled())
    countAndSubmit('700')
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('a role that cannot read labs does not see the section and is not asked for the bills', async () => {
    can.labs = false
    const { onSubmit } = mount()

    await waitFor(() => expect(submitButton()).toBeEnabled())
    expect(screen.queryByRole('heading', { name: 'Lab bills to pay' })).not.toBeInTheDocument()
    expect(getLabExpenseReadyCases).not.toHaveBeenCalled()
    countAndSubmit('700')
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('Reload figures asks for the bills again', async () => {
    vi.mocked(getLabExpenseReadyCases).mockResolvedValue({
      success: false,
      error: 'Network down',
    } as never)
    mount()
    const section = await sectionOf()
    await within(section).findByText(/lab bills could not be loaded/i)
    billsAre([bill('c1', 'LC-000041')])

    fireEvent.click(screen.getByRole('button', { name: /reload figures/i }))

    expect(await within(section).findByText('1 bill to pay')).toBeInTheDocument()
    expect(within(section).getByText(/LC-000041/)).toBeInTheDocument()
  })
})

// Task 8.10 (flow 2.20): "Total checked-in patients" counted only `completed` visits, so a day whose
// patients were still in the clinic read 0 (and a day's report was filed with the wrong head count). It is
// the number of patients who ARRIVED: checked in, in the chair, or done.
describe('the checked-in head count', () => {
  const visitOn = (id: string, status: string, day: Date = new Date()) => ({
    id,
    date: day.toISOString(),
    status,
  })

  it("the daily report's Total checked-in patients counts checked_in, in_chair and completed visits", async () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)
    vi.mocked(getAppointments).mockResolvedValue({
      success: true,
      data: [
        // Arrived today: these three are the head count.
        visitOn('a1', 'checked_in'),
        visitOn('a2', 'in_chair'),
        visitOn('a3', 'completed'),
        // Booked today but not here: not counted.
        visitOn('b1', 'scheduled'),
        visitOn('b2', 'confirmed'),
        visitOn('b3', 'rescheduled'),
        visitOn('b4', 'cancelled'),
        visitOn('b5', 'no_show'),
        // Arrived, but another day: not counted.
        visitOn('c1', 'completed', yesterday),
        visitOn('c2', 'checked_in', yesterday),
      ],
    } as never)

    mount()

    const card = screen.getByText('Total checked-in patients').parentElement?.parentElement
    await waitFor(() => expect(card).toHaveTextContent(/Total checked-in patients\s*3$/))
  })
})
