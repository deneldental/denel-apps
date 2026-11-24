/**
 * Task 8.21-D2 (P2-176, P2-177, P2-179) — the daily report's till includes the day's retail takings.
 *
 * A retail sale puts cash in the drawer with no payment behind it, so the till the form asked the cashier to
 * count (payments − refunds paid out − expenses) left it out, and the cash in the drawer could not be
 * declared. The server now expects that plus the retail it prices itself, so the form does the same sum:
 *
 *     expected till = payments − refunds − expenses + retail
 *     retail        = the products sold at the LIVE product list's prices
 *                     + the totals of the legacy draft sales the report finalises
 *
 * It shows the retail as its own line ("Retail sales (cash)"), counts the till against the new figure (a
 * count without the retail is refused with the new amount), and keeps Submit off while the prices that figure
 * needs have not been read: a figure that could not be read is never zero. A product the list no longer holds
 * stops the report with the server's own sentence, a legacy draft sale already covers its product (the
 * product is sent once), and the part of today's sales draft that goes to the report leaves out a product
 * that is no longer sold.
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
vi.mock('@/lib/actions/products', () => ({ getProducts: vi.fn() }))
vi.mock('@/lib/actions/reports', () => ({
  getDailyExpenseTotal: vi.fn(),
  getDailyPayments: vi.fn(),
  getRestockDrafts: vi.fn(),
  removeRestockDraft: vi.fn(),
}))
vi.mock('@/lib/actions/sales', () => ({ getSales: vi.fn() }))
// The role can read products (and nothing else); a test takes products:read away.
const can = vi.hoisted(() => ({ products: true }))
vi.mock('@/lib/permissions-context', () => ({
  useCan: (module: string) => module === 'products' && can.products,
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
        onClick={() => props.onChange([...props.value, { id: 'prod-gone', quantity: 1 }])}
      >
        choose a product that is gone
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

import { toast } from 'sonner'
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

/** GHS 700.00 received in one payment. */
const WALK_DAY: DailyPayments = {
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

/** The product list as the server serves it now: the floss sells at GHS 5.00 an item. */
const FLOSS = { id: 'prod-1', name: 'Floss', price: 500, stockQuantity: 60 }
const SOAP = { id: 'prod-2', name: 'Soap', price: 700, stockQuantity: 10 }

const productsAre = (list: unknown[]) =>
  vi.mocked(getProducts).mockResolvedValue({ success: true, data: list } as never)

/** Today's sales draft holds `quantity` of a product, copied at a price the list no longer says. */
function cartHolds(...lines: Array<[id: string, quantity: number]>) {
  cart.value = {
    date: localDateISO(),
    items: lines.map(([productId, quantity]) => ({
      productId,
      name: productId,
      unitPrice: 300,
      quantity,
    })),
  }
}

const expensesAre = (totalExpenses: number) =>
  vi
    .mocked(getDailyExpenseTotal)
    .mockResolvedValue({ success: true, data: { totalExpenses, expenseCount: 1 } } as never)

const paymentsAre = (figures: DailyPayments) =>
  vi.mocked(getDailyPayments).mockResolvedValue({ success: true, data: figures } as never)

beforeEach(() => {
  can.products = true
  cart.value = { date: '1970-01-01', items: [] }
  vi.mocked(getExpenses).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getPatients).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getAppointments).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getSales).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getRestockDrafts).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getLabExpenseReadyCases).mockResolvedValue({ success: true, data: [] } as never)
  paymentsAre(WALK_DAY)
  expensesAre(10000)
  productsAre([FLOSS, SOAP])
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

/** Count `amount` cedis in the till under `method` and press Submit. */
function countAndSubmit(amount: string, method = 'cash') {
  fireEvent.change(screen.getByLabelText('method'), { target: { value: method } })
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: amount } })
  fireEvent.click(submitButton())
}

describe('the till with retail', () => {
  // 700.00 received, 100.00 spent, and 3 flosses sold at 5.00 (the list's price: the draft copied 3.00).
  const RETAIL = 1500
  const EXPECTED = 70000 - 10000 + RETAIL

  it('expects payments − refunds − expenses + retail, with the retail at the list’s price', async () => {
    cartHolds(['prod-1', 3])
    mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    expect(screen.getByText(/must add up to/i)).toHaveTextContent(formatCurrency(EXPECTED))
    expect(screen.getByText(/must add up to/i)).toHaveTextContent(
      /payments received and retail sales/i
    )
    expect(screen.getByText(/must add up to/i)).toHaveTextContent(
      /less refunds paid out and expenses/i
    )
  })

  it('shows the retail as its own line', async () => {
    cartHolds(['prod-1', 3])
    mount()

    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(RETAIL)))
  })

  it('shows GHS 0.00 on a day with no retail, once the figures are read', async () => {
    mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(0))
  })

  it('refuses a count that leaves the retail out, and says what it should be', async () => {
    cartHolds(['prod-1', 3])
    const { onSubmit } = mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    countAndSubmit('600')

    expect(onSubmit).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining(formatCurrency(EXPECTED)))
  })

  it('sends a count that includes the retail, with the products and the payments figure', async () => {
    cartHolds(['prod-1', 3])
    const { onSubmit } = mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    countAndSubmit('615')

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      // The report's `totalPayments` stays the payments: the retail is in the sales.
      totalPayments: 70000,
      totalExpenses: 10000,
      balances: [{ method: 'cash', amount: EXPECTED }],
      productsSold: [{ id: 'prod-1', quantity: 3 }],
    })
  })

  it('a day of retail turns a day that spent more than it took into one that did not', async () => {
    // 100.00 received, 120.00 spent, 50.00 of retail: 30.00 should be in the till, not a deficit of 20.00.
    paymentsAre({ ...WALK_DAY, totalPayments: 10000 })
    expensesAre(12000)
    cartHolds(['prod-1', 10])
    mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    expect(screen.queryByText(/exceed payments/i)).not.toBeInTheDocument()
    // The extra note a deficit asks for ("who do we owe") is not asked: the retail covers the spending.
    expect(screen.queryByLabelText(/additional note/i)).not.toBeInTheDocument()
    expect(screen.getByText(/must add up to/i)).toHaveTextContent(formatCurrency(3000))
  })

  it('a deficit that retail does not cover says retail was counted', async () => {
    // 100.00 received, 160.00 spent, 20.00 of retail: still 40.00 short.
    paymentsAre({ ...WALK_DAY, totalPayments: 10000 })
    expensesAre(16000)
    productsAre([{ ...FLOSS, price: 500 }])
    cartHolds(['prod-1', 4])
    mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    expect(screen.getByText(/exceed payments and retail sales by/i)).toHaveTextContent(
      formatCurrency(4000)
    )
  })

  it('the deficit note is asked for from the till with retail in it, and a deficit sends no balances', async () => {
    // 100.00 received, 160.00 spent, 20.00 of retail: 40.00 short, so the note is required.
    paymentsAre({ ...WALK_DAY, totalPayments: 10000 })
    expensesAre(16000)
    cartHolds(['prod-1', 4])
    const { onSubmit } = mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    fireEvent.click(submitButton())
    expect(onSubmit).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/who we owe/i))

    fireEvent.change(screen.getByPlaceholderText('Who do we owe?'), {
      target: { value: 'The lab, GHS 40.00' },
    })
    fireEvent.click(submitButton())

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      totalPayments: 10000,
      balances: [],
      productsSold: [{ id: 'prod-1', quantity: 4 }],
      additionalNote: 'The lab, GHS 40.00',
    })
  })
})

describe('Reload figures', () => {
  it('asks for the product prices again: a price edited since the page loaded is counted next', async () => {
    cartHolds(['prod-1', 3])
    mount()
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1500)))
    expect(getProducts).toHaveBeenCalledTimes(1)

    // The clinic raised the floss to 6.00 after this page loaded: the server counts 18.00 of retail.
    productsAre([{ ...FLOSS, price: 600 }, SOAP])
    fireEvent.click(screen.getByRole('button', { name: /reload figures/i }))

    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1800)))
    expect(getProducts).toHaveBeenCalledTimes(2)
    expect(screen.getByText(/must add up to/i)).toHaveTextContent(
      formatCurrency(70000 - 10000 + 1800)
    )
  })

  // Review minor 6: a legacy draft sale someone else submitted after the form loaded is not in the server's retail.
  it('asks for the sales list again, so a draft sale that has since been submitted drops out', async () => {
    mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())
    expect(getSales).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: /reload figures/i }))

    await waitFor(() => expect(getSales).toHaveBeenCalledTimes(2))
  })

  it('a role that is not asked for products is not asked on Reload figures either', async () => {
    can.products = false
    mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    fireEvent.click(screen.getByRole('button', { name: /reload figures/i }))

    await waitFor(() => expect(getDailyPayments).toHaveBeenCalledTimes(2))
    expect(getProducts).not.toHaveBeenCalled()
  })
})

describe('legacy draft sales', () => {
  const draft = (id: string, itemId: string, totalAmount: number) => ({
    sale: {
      id,
      itemId,
      status: 'draft',
      saleDate: new Date().toISOString(),
      quantity: 2,
      totalAmount,
    },
    product: { name: itemId },
  })

  it('a draft sale of the day adds its own total, and goes with the report', async () => {
    vi.mocked(getSales).mockResolvedValue({
      success: true,
      data: [draft('s1', 'prod-2', 1400)],
    } as never)
    const { onSubmit } = mount()
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1400)))
    await waitFor(() => expect(submitButton()).toBeEnabled())

    countAndSubmit('614')

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      saleIds: ['s1'],
      balances: [{ method: 'cash', amount: 70000 - 10000 + 1400 }],
    })
  })

  it('a product a draft sale already covers is sent once: by the draft, not again by the list', async () => {
    cartHolds(['prod-2', 1])
    vi.mocked(getSales).mockResolvedValue({
      success: true,
      data: [draft('s1', 'prod-2', 1400)],
    } as never)
    const { onSubmit } = mount()
    // The draft's 14.00 only: the cart's 7.00 for the same product is not added on top of it.
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1400)))
    await waitFor(() => expect(submitButton()).toBeEnabled())

    countAndSubmit('614')

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ saleIds: ['s1'], productsSold: [] })
  })
})

describe('prices that have not been read', () => {
  it('while the list is on its way: — on the line and the balance, and Submit is off', async () => {
    cartHolds(['prod-1', 3])
    vi.mocked(getProducts).mockReturnValue(new Promise(() => {}) as never)
    mount()

    await waitFor(() => expect(getProducts).toHaveBeenCalled())
    await waitFor(() => expect(getDailyPayments).toHaveBeenCalled())
    // Everything else is read (the payments figure shows), so the dash is the retail's alone.
    await waitFor(() =>
      expect(screen.getByTestId('total-payments-received')).toHaveTextContent(formatCurrency(70000))
    )
    expect(figureBeside('Retail sales (cash)')).toBe('—')
    expect(figureBeside('Balance')).toBe('—')
    expect(submitButton()).toBeDisabled()
    expect(screen.getByText(/submit is available once/i)).toHaveTextContent(/product prices/i)
  })

  it('a list that failed to load says so, keeps Submit off, and Reload figures asks again', async () => {
    cartHolds(['prod-1', 3])
    vi.mocked(getProducts).mockResolvedValue({ success: false, error: 'Network down' } as never)
    mount()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Network down'))
    expect(figureBeside('Retail sales (cash)')).toBe('—')
    expect(submitButton()).toBeDisabled()
    expect(screen.getByText(/product prices could not be loaded/i)).toBeInTheDocument()

    productsAre([FLOSS, SOAP])
    fireEvent.click(screen.getByRole('button', { name: /reload figures/i }))

    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1500)))
    expect(submitButton()).toBeEnabled()
  })

  // Review I-2: the hand-over is never run against a list that was not read, so no line can be dropped by it.
  it('a list that failed to read leaves the draft’s lines to be handed over once it is read', async () => {
    cartHolds(['prod-1', 3], ['prod-2', 1])
    vi.mocked(getProducts).mockResolvedValue({ success: false, error: 'Network down' } as never)
    mount()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Network down'))
    // Nothing was handed over (so nothing was dropped), the retail is not worked out, Submit is off.
    expect(screen.getByTestId('products-chosen')).toBeEmptyDOMElement()
    expect(figureBeside('Retail sales (cash)')).toBe('—')
    expect(submitButton()).toBeDisabled()

    productsAre([FLOSS, SOAP])
    fireEvent.click(screen.getByRole('button', { name: /reload figures/i }))

    // Both lines of the draft arrive, priced at the list: 3 x 5.00 + 1 x 7.00.
    await waitFor(() =>
      expect(screen.getByTestId('products-chosen')).toHaveTextContent('prod-1x3,prod-2x1')
    )
    await waitFor(() => expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(2200)))
    expect(submitButton()).toBeEnabled()
  })

  it('with nothing to price, a list that cannot be read does not stop the report', async () => {
    // A role that cannot read products has no products to sell either: the retail is a known zero.
    can.products = false
    const { onSubmit } = mount()

    await waitFor(() => expect(submitButton()).toBeEnabled())
    expect(getProducts).not.toHaveBeenCalled()
    expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(0))
    countAndSubmit('600')
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })
})

describe('a product the list no longer holds', () => {
  it('stops the report, in the server’s own sentence, until it is taken out', async () => {
    const { onSubmit } = mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    fireEvent.click(screen.getByRole('button', { name: 'choose a product that is gone' }))

    await waitFor(() => expect(submitButton()).toBeDisabled())
    expect(
      screen.getByText('A product in this report is no longer sold. Remove it and submit again.')
    ).toBeInTheDocument()
    expect(figureBeside('Retail sales (cash)')).toBe('—')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('is left out of what today’s sales draft hands to the report', async () => {
    cartHolds(['prod-1', 3], ['prod-gone', 2])
    mount()

    await waitFor(() => expect(screen.getByTestId('products-chosen')).toHaveTextContent('prod-1x3'))
    expect(screen.getByTestId('products-chosen')).not.toHaveTextContent('prod-gone')
    await waitFor(() => expect(submitButton()).toBeEnabled())
    expect(figureBeside('Retail sales (cash)')).toBe(formatCurrency(1500))
  })
})

describe('the report’s own wording', () => {
  it('names the balance by what it holds', async () => {
    mount()
    await waitFor(() => expect(submitButton()).toBeEnabled())

    const balance = screen.getByRole('heading', { name: 'Balance' }).parentElement
      ?.parentElement as HTMLElement
    expect(within(balance).getByText(/must add up to/i)).toBeInTheDocument()
  })
})
