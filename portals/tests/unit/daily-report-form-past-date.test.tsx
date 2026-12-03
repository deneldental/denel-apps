/**
 * Task 8.22-D, D-4 (P2-215) — the Store draft belongs to today's report only.
 *
 * The form opens on today and puts today's sales draft (the browser-kept cart of retail sales) into "Products
 * sold". Moving the date to a PAST day left those lines where they were, so a report for a day with no payments
 * at all still showed GH₵30.00 under "Retail sales (cash)", counted it in what the till must add up to and sent
 * the lines as that day's sales. The draft is today's: for any other report date the form takes the lines it
 * handed over back out, shows no retail from the draft and sends no sales lines for it; moving back to today
 * puts them in again.
 *
 * What the person picked by hand is theirs and stays (a report for a missed day can list what was sold), and so
 * does a legacy draft sale the SERVER holds for that day (it is dated that day, not today's cart).
 *
 * The form is real; its network calls and its heavy pickers are stubbed (the harness of
 * `daily-report-form-retail.test.tsx`).
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/appointments', () => ({ getAppointments: vi.fn() }))
vi.mock('@/lib/actions/expenses', () => ({ getExpenses: vi.fn() }))
vi.mock('@/lib/actions/labs', () => ({
  clearLabExpense: vi.fn(),
  getLabExpenseReadyCases: vi.fn(),
}))
vi.mock('@/lib/actions/patients', () => ({ getPatients: vi.fn() }))
vi.mock('@/lib/actions/products', () => ({ getProducts: vi.fn() }))
vi.mock('@/lib/actions/reports', () => ({
  getDailyExpenseTotal: vi.fn(),
  getDailyPayments: vi.fn(),
  getRestockDrafts: vi.fn(),
  removeRestockDraft: vi.fn(),
}))
vi.mock('@/lib/actions/sales', () => ({ getSales: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
// The role can read products (and nothing else).
vi.mock('@/lib/permissions-context', () => ({
  useCan: (module: string) => module === 'products',
}))
// Today's sales draft, one object per test, the same on every render (as the real store's snapshot is).
const cart = vi.hoisted(() => ({
  value: {
    date: '1970-01-01',
    items: [] as Array<{ productId: string; name: string; unitPrice: number; quantity: number }>,
  },
}))
vi.mock('@/features/products/hooks/use-today-sales-cart', () => ({
  useTodaySalesCart: () => cart.value,
}))
vi.mock('@/shared/components/ui/inventory-multiselect', () => ({
  InventoryMultiSelect: () => <div>inventory picker</div>,
}))
vi.mock('@/shared/components/ui/products-multiselect', () => ({
  ProductsMultiSelect: (props: {
    value: Array<{ id: string; quantity: number }>
    onChange: (value: Array<{ id: string; quantity: number }>) => void
  }) => (
    <div>
      <output data-testid="products-chosen">
        {props.value.map((p) => `${p.id}x${p.quantity}`).join(',')}
      </output>
      <button
        type="button"
        onClick={() => props.onChange([...props.value, { id: 'prod-2', quantity: 1 }])}
      >
        pick one soap by hand
      </button>
    </div>
  ),
}))
vi.mock('@/shared/components/payment-method-select', () => ({
  PaymentMethodSelect: (props: { value: string; onValueChange: (value: string) => void }) => (
    <input
      aria-label="method"
      value={props.value}
      onChange={(e) => props.onValueChange(e.target.value)}
    />
  ),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { DailyReportForm } from '@/features/reports/components/daily-report-form'
import { getAppointments } from '@/lib/actions/appointments'
import { getExpenses } from '@/lib/actions/expenses'
import { getLabExpenseReadyCases } from '@/lib/actions/labs'
import { getPatients } from '@/lib/actions/patients'
import { getProducts } from '@/lib/actions/products'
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

/** A day long gone: always before today, whatever the machine's date is. */
const PAST_DAY = '2020-01-01'

/** GHS 700.00 received in one payment. */
const DAY: DailyPayments = {
  totalPayments: 70000,
  paymentCount: 1,
  refundsTotal: 0,
  refundCount: 0,
  payments: [
    {
      id: 'p1',
      patientName: 'Efua Mensah',
      methodLabel: 'Cash',
      amount: 70000,
      at: '2026-11-10T09:00:00.000Z',
    },
  ],
  paymentsHidden: false,
}

const FLOSS = { id: 'prod-1', name: 'Floss', price: 500, stockQuantity: 60 }
const SOAP = { id: 'prod-2', name: 'Soap', price: 700, stockQuantity: 10 }

/** Today's sales draft holds three flosses (GHS 15.00 at the list's price). */
function cartHoldsThreeFlosses() {
  cart.value = {
    date: localDateISO(),
    items: [{ productId: 'prod-1', name: 'Floss', unitPrice: 300, quantity: 3 }],
  }
}

beforeEach(() => {
  cart.value = { date: '1970-01-01', items: [] }
  vi.mocked(getExpenses).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getPatients).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getAppointments).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getSales).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getRestockDrafts).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getLabExpenseReadyCases).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getDailyPayments).mockResolvedValue({ success: true, data: DAY } as never)
  vi.mocked(getDailyExpenseTotal).mockResolvedValue({
    success: true,
    data: { totalExpenses: 10000, expenseCount: 1 },
  } as never)
  vi.mocked(getProducts).mockResolvedValue({ success: true, data: [FLOSS, SOAP] } as never)
})
afterEach(() => vi.resetAllMocks())

function mount() {
  const onSubmit = vi.fn()
  const view = renderWithRouter(<DailyReportForm submittedBy="Ama" onSubmit={onSubmit} isAdmin />)
  return { onSubmit, ...view }
}

/** The figure on the right of a heading, e.g. the "Retail sales (cash)" amount. */
const figureBeside = (heading: string) =>
  (screen.getByRole('heading', { name: heading }).nextElementSibling as HTMLElement).textContent

const submitButton = () => screen.getByRole('button', { name: /submit report/i })
const chosen = () => screen.getByTestId('products-chosen')
const changeDateTo = (day: string) =>
  fireEvent.change(screen.getByLabelText('Date'), { target: { value: day } })

/** Count `amount` cedis in the till under cash. */
function count(amount: string) {
  fireEvent.change(screen.getByLabelText('method'), { target: { value: 'cash' } })
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: amount } })
}

describe('today, with a draft in the Store cart', () => {
  it('counts the draft as retail and sends its lines, as it always did', async () => {
    cartHoldsThreeFlosses()
    const { onSubmit } = mount()
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1500)))
    await waitFor(() => expect(submitButton()).toBeEnabled())
    expect(chosen()).toHaveTextContent('prod-1x3')

    // 700.00 received, 100.00 spent, 15.00 of retail.
    count('615')
    fireEvent.click(submitButton())

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      productsSold: [{ id: 'prod-1', quantity: 3 }],
      balances: [{ method: 'cash', amount: 70000 - 10000 + 1500 }],
      isMissedReport: false,
    })
  })
})

describe('a report for a past date', () => {
  it('shows no retail from the draft: GHS 0.00, and none of its lines in Products sold', async () => {
    cartHoldsThreeFlosses()
    mount()
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1500)))

    changeDateTo(PAST_DAY)

    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(0)))
    expect(chosen()).toBeEmptyDOMElement()
  })

  it('expects a till of payments less expenses only: the draft is not in what must add up', async () => {
    cartHoldsThreeFlosses()
    mount()
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1500)))

    changeDateTo(PAST_DAY)

    await waitFor(() =>
      expect(screen.getByText(/must add up to/i)).toHaveTextContent(formatCurrency(70000 - 10000))
    )
    expect(screen.getByText(/must add up to/i)).not.toHaveTextContent(formatCurrency(61500))
  })

  it('sends no sales lines for the draft', async () => {
    cartHoldsThreeFlosses()
    const { onSubmit } = mount()
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1500)))

    changeDateTo(PAST_DAY)
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(0)))
    await waitFor(() => expect(submitButton()).toBeEnabled())
    fireEvent.change(screen.getByLabelText(/reason for late submission/i), {
      target: { value: 'Internet outage' },
    })
    count('600')
    fireEvent.click(submitButton())

    expect(onSubmit).toHaveBeenCalledTimes(1)
    const payload = onSubmit.mock.calls[0][0]
    expect(payload.productsSold).toEqual([])
    expect(payload).toMatchObject({
      balances: [{ method: 'cash', amount: 70000 - 10000 }],
      isMissedReport: true,
      adminNote: 'Internet outage',
    })
  })

  it('puts the draft’s lines back when the date moves to today again', async () => {
    cartHoldsThreeFlosses()
    mount()
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1500)))
    changeDateTo(PAST_DAY)
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(0)))

    changeDateTo(localDateISO())

    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1500)))
    expect(chosen()).toHaveTextContent('prod-1x3')
  })

  it('keeps what the person picked by hand, and counts it', async () => {
    cartHoldsThreeFlosses()
    const { onSubmit } = mount()
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1500)))

    // One soap by hand on today's report (7.00) beside the draft's three flosses, then the day moves.
    fireEvent.click(screen.getByRole('button', { name: 'pick one soap by hand' }))
    await waitFor(() => expect(chosen()).toHaveTextContent('prod-1x3,prod-2x1'))
    changeDateTo(PAST_DAY)

    await waitFor(() => expect(chosen()).toHaveTextContent(/^prod-2x1$/))
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(700)))
    await waitFor(() => expect(submitButton()).toBeEnabled())
    fireEvent.change(screen.getByLabelText(/reason for late submission/i), {
      target: { value: 'Internet outage' },
    })
    count('607')
    fireEvent.click(submitButton())

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0].productsSold).toEqual([{ id: 'prod-2', quantity: 1 }])
  })

  it('counts a legacy draft sale the server holds for THAT day, which is not today’s cart', async () => {
    vi.mocked(getSales).mockResolvedValue({
      success: true,
      data: [
        {
          sale: {
            id: 's1',
            itemId: 'prod-2',
            status: 'draft',
            saleDate: `${PAST_DAY}T10:00:00`,
            quantity: 2,
            totalAmount: 1400,
          },
          product: { name: 'Soap' },
        },
      ],
    } as never)
    cartHoldsThreeFlosses()
    mount()
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1500)))

    changeDateTo(PAST_DAY)

    // The server's draft of that day (14.00) is the only retail: the cart's 15.00 is gone.
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1400)))
    expect(chosen()).toBeEmptyDOMElement()
  })

  it('does not ask "Discard unsaved changes?" for lines the form put in and took back itself', async () => {
    cartHoldsThreeFlosses()
    const onDirtyChange = vi.fn()
    renderWithRouter(<DailyReportForm submittedBy="Ama" isAdmin onDirtyChange={onDirtyChange} />)
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1500)))

    changeDateTo(PAST_DAY)
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(0)))

    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })
})
