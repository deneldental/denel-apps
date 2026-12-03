/**
 * P2-147 — the real daily report form tells the sheet when the person has put something in, and the real
 * sheet asks "Discard unsaved changes?" only then.
 *
 * `daily-report-has-work.test.ts` pins what counts (the pure helper) and `add-report-sheet-dirty-guard.test.tsx`
 * the sheet's own rules with a stand-in form. This is the wiring between them: the real form, with its
 * network calls and its heavy pickers stubbed (the pickers by buttons that choose something), reports through
 * `onDirtyChange`, and the real sheet closes or asks. What the form starts as is not work: the day's figures
 * it reads, the day itself, and the products it fills in from the on-device sales cart. Restock entries and a
 * lab bill's Record are saved by their own calls.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/appointments', () => ({ getAppointments: vi.fn() }))
vi.mock('@/lib/actions/expenses', () => ({ getExpenses: vi.fn() }))
vi.mock('@/lib/actions/labs', () => ({
  clearLabExpense: vi.fn(),
  getLabExpenseReadyCases: vi.fn(),
}))
vi.mock('@/lib/actions/patients', () => ({ getPatients: vi.fn() }))
vi.mock('@/lib/actions/reports', () => ({
  createDailyReport: vi.fn(),
  getDailyExpenseTotal: vi.fn(),
  getDailyPayments: vi.fn(),
  getRestockDrafts: vi.fn(),
  removeRestockDraft: vi.fn(),
}))
vi.mock('@/lib/actions/sales', () => ({ getSales: vi.fn() }))
// The role can read labs (so a lab bill can be listed) and nothing else.
vi.mock('@/lib/permissions-context', () => ({
  useCan: (module: string) => module === 'labs',
}))
// The on-device sales cart: the form reads it through the hook and the sheet empties it after a submit. One
// object per test, the same on every render (as the real store's snapshot is).
const cart = vi.hoisted(() => ({
  value: {
    date: '1970-01-01',
    items: [] as Array<{
      productId: string
      name: string
      unitPrice: number
      costPrice: number
      quantity: number
    }>,
  },
}))
vi.mock('@/features/products/hooks/use-today-sales-cart', () => ({
  useTodaySalesCart: () => cart.value,
  todaySalesCart: { clearForDay: vi.fn() },
}))
vi.mock('@/shared/components/ui/inventory-multiselect', () => ({
  InventoryMultiSelect: (props: {
    onChange: (value: Array<{ id: string; quantity: number }>) => void
  }) => (
    <button type="button" onClick={() => props.onChange([{ id: 'inv-1', quantity: 2 }])}>
      choose inventory
    </button>
  ),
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
        onClick={() => props.onChange([...props.value, { id: 'prod-9', quantity: 1 }])}
      >
        choose a product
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

import { AddReportSheet } from '@/features/reports/components/add-report-sheet'
import { DailyReportForm } from '@/features/reports/components/daily-report-form'
import { getAppointments } from '@/lib/actions/appointments'
import { getExpenses } from '@/lib/actions/expenses'
import { clearLabExpense, getLabExpenseReadyCases } from '@/lib/actions/labs'
import { getPatients } from '@/lib/actions/patients'
import {
  createDailyReport,
  type DailyPayments,
  getDailyExpenseTotal,
  getDailyPayments,
  getRestockDrafts,
  removeRestockDraft,
} from '@/lib/actions/reports'
import { getSales } from '@/lib/actions/sales'
import { localDateISO } from '@/shared/lib/dates'
import { formatCurrency } from '@/shared/utils/currency'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

/** GHS 700.00 received in one payment: with no expenses the till must hold GHS 700.00. */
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

const expensesAre = (totalExpenses: number) =>
  vi
    .mocked(getDailyExpenseTotal)
    .mockResolvedValue({ success: true, data: { totalExpenses, expenseCount: 1 } } as never)

beforeEach(() => {
  cart.value = { date: '1970-01-01', items: [] }
  vi.mocked(getExpenses).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getPatients).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getAppointments).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getSales).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getRestockDrafts).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getLabExpenseReadyCases).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getDailyPayments).mockResolvedValue({ success: true, data: WALK_DAY } as never)
  expensesAre(0)
})
afterEach(() => vi.resetAllMocks())

/**
 * The form has read the day's figures and drawn them: the "Total payment received" figure holds the day's
 * takings. Found by the figure's own test id, not by where it sits beside a heading.
 */
const figuresDrawn = () =>
  waitFor(() =>
    expect(screen.getByTestId('total-payments-received')).toHaveTextContent(formatCurrency(70000))
  )

const DIALOG_TITLE = 'Discard unsaved changes?'

/** The sales cart holds three of one product for today, so the form fills "Products sold" in from it. */
function cartHoldsGloves() {
  cart.value = {
    date: localDateISO(),
    items: [{ productId: 'prod-1', name: 'Gloves', unitPrice: 500, costPrice: 300, quantity: 3 }],
  }
}

// ── The form's report ──────────────────────────────────────────────────────────────────────────────

describe('DailyReportForm tells its parent whether the person has put anything in', () => {
  function mountForm() {
    const onDirtyChange = vi.fn()
    renderWithRouter(
      <DailyReportForm submittedBy="Ama" isAdmin onSubmit={vi.fn()} onDirtyChange={onDirtyChange} />
    )
    return onDirtyChange
  }
  /** Every answer the form has given so far. */
  const answers = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls.map(([work]) => work)
  const lastAnswer = (spy: ReturnType<typeof vi.fn>) => answers(spy).at(-1)
  /** The form has answered (a form that never says anything would pass for the wrong reason) and never "work". */
  const neverWork = (spy: ReturnType<typeof vi.fn>) => {
    expect(answers(spy).length).toBeGreaterThan(0)
    expect(answers(spy)).not.toContain(true)
  }

  it('says there is no work for a form nobody has touched, once its figures have loaded', async () => {
    const onDirtyChange = mountForm()
    await figuresDrawn()

    // It answers on mount too, so a parent is never left holding the last form's answer.
    neverWork(onDirtyChange)
  })

  it('the day alone is not work, a past day and its empty reason box included', async () => {
    const onDirtyChange = mountForm()
    await figuresDrawn()

    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-11-03' } })
    await waitFor(() => expect(getDailyPayments).toHaveBeenCalledWith('2026-11-03'))

    expect(screen.getByLabelText(/reason for late submission/i)).toHaveValue('')
    neverWork(onDirtyChange)
  })

  it.each([
    [
      'a payment method for the till count',
      () => fireEvent.change(screen.getByLabelText('method'), { target: { value: 'cash' } }),
    ],
    [
      'an amount for the till count',
      () => fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '120' } }),
    ],
    [
      'an inventory item',
      () => fireEvent.click(screen.getByRole('button', { name: 'choose inventory' })),
    ],
    ['a product', () => fireEvent.click(screen.getByRole('button', { name: 'choose a product' }))],
  ])('%s is work', async (_what, doIt) => {
    const onDirtyChange = mountForm()
    await figuresDrawn()
    expect(lastAnswer(onDirtyChange)).toBe(false)

    doIt()

    await waitFor(() => expect(lastAnswer(onDirtyChange)).toBe(true))
  })

  it('the reason a late report is late is work (and typed away again, it is not)', async () => {
    const onDirtyChange = mountForm()
    await figuresDrawn()
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-11-03' } })
    const reason = await screen.findByLabelText(/reason for late submission/i)

    fireEvent.change(reason, { target: { value: 'Internet outage' } })
    await waitFor(() => expect(lastAnswer(onDirtyChange)).toBe(true))

    fireEvent.change(reason, { target: { value: '' } })
    await waitFor(() => expect(lastAnswer(onDirtyChange)).toBe(false))
  })

  // Task 8.20-C (the review's M5): the reason box is drawn, and its text sent, only for a report for a past
  // day. Moving the day back to today takes the box away: the reason typed in it is not work any more.
  it('a reason typed for a late report stops being work once the day is back to today', async () => {
    const onDirtyChange = mountForm()
    await figuresDrawn()
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-11-03' } })
    fireEvent.change(await screen.findByLabelText(/reason for late submission/i), {
      target: { value: 'Internet outage' },
    })
    await waitFor(() => expect(lastAnswer(onDirtyChange)).toBe(true))

    fireEvent.change(screen.getByLabelText('Date'), { target: { value: localDateISO() } })

    await waitFor(() =>
      expect(screen.queryByLabelText(/reason for late submission/i)).not.toBeInTheDocument()
    )
    await waitFor(() => expect(lastAnswer(onDirtyChange)).toBe(false))

    // The text is still in the form's memory, so a past day brings the box back with it, and it is work again.
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-11-03' } })
    expect(await screen.findByLabelText(/reason for late submission/i)).toHaveValue(
      'Internet outage'
    )
    await waitFor(() => expect(lastAnswer(onDirtyChange)).toBe(true))
  })

  it('the note about who the clinic owes, on a day it spent more than it took, is work', async () => {
    expensesAre(80000)
    const onDirtyChange = mountForm()
    const owed = await screen.findByLabelText(/additional note/i)
    expect(lastAnswer(onDirtyChange)).toBe(false)

    fireEvent.change(owed, { target: { value: 'We owe the lab' } })

    await waitFor(() => expect(lastAnswer(onDirtyChange)).toBe(true))
  })

  it('the products the sales cart puts in are not work; one more on top of them is', async () => {
    cartHoldsGloves()
    const onDirtyChange = mountForm()
    await figuresDrawn()
    // The preload really happened (a guard that never sees it would pass for the wrong reason).
    await waitFor(() => expect(screen.getByTestId('products-chosen')).toHaveTextContent('prod-1x3'))
    neverWork(onDirtyChange)

    fireEvent.click(screen.getByRole('button', { name: 'choose a product' }))

    await waitFor(() => expect(lastAnswer(onDirtyChange)).toBe(true))
    expect(screen.getByTestId('products-chosen')).toHaveTextContent('prod-1x3,prod-9x1')
  })

  it('moving the day away from the cart’s takes the products it put in back out, and that is not work either', async () => {
    cartHoldsGloves()
    const onDirtyChange = mountForm()
    await waitFor(() => expect(screen.getByTestId('products-chosen')).toHaveTextContent('prod-1x3'))

    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-11-03' } })
    await waitFor(() => expect(getDailyPayments).toHaveBeenCalledWith('2026-11-03'))

    // The draft is today's (P2-215): a report for another day takes none of it, so the form takes back out the
    // lines it put in. Putting them in was not work, and taking them out is not either.
    await waitFor(() => expect(screen.getByTestId('products-chosen')).toBeEmptyDOMElement())
    neverWork(onDirtyChange)
  })

  it('a restock entry listed, then removed, is saved by its own call and is not work', async () => {
    vi.mocked(getRestockDrafts).mockResolvedValue({
      success: true,
      data: [
        {
          id: 'r1',
          date: localDateISO(),
          inventoryId: 'inv-1',
          inventoryType: 'inventory',
          name: 'Gauze',
          quantityAdded: 20,
          location: null,
          recordedById: null,
          recordedAt: '2026-11-23T08:00:00.000Z',
        },
      ],
    } as never)
    vi.mocked(removeRestockDraft).mockResolvedValue({ success: true } as never)
    const onDirtyChange = mountForm()

    fireEvent.click(await screen.findByRole('button', { name: 'Remove Gauze' }))

    await waitFor(() => expect(removeRestockDraft).toHaveBeenCalledWith('r1'))
    neverWork(onDirtyChange)
  })

  it('a lab bill’s Record is saved by its own call and is not work', async () => {
    vi.mocked(getLabExpenseReadyCases).mockResolvedValue({
      success: true,
      data: [
        {
          id: 'c1',
          caseNumber: 'LC-000041',
          serviceName: 'Zirconia crown',
          labCost: 40000,
          cost: 40000,
          expenseReadyAt: null,
          externalExpenseId: null,
          patient: { id: 'pt-1', name: 'Efua Mensah' },
          externalPatientName: null,
          vendor: { id: 'v-1', name: 'Accra Dental Lab', type: 'external' },
        },
      ],
    } as never)
    vi.mocked(clearLabExpense).mockResolvedValue({ success: true } as never)
    const onDirtyChange = mountForm()
    const section = await screen.findByTestId('lab-bills-section')
    await within(section).findByText(/LC-000041/)

    fireEvent.change(within(section).getByLabelText('method'), { target: { value: 'cash' } })
    fireEvent.click(within(section).getByRole('button', { name: 'Record' }))

    await waitFor(() =>
      expect(clearLabExpense).toHaveBeenCalledWith('c1', { amount: 40000, paymentMethod: 'cash' })
    )
    neverWork(onDirtyChange)
  })
})

// ── The sheet around the real form ─────────────────────────────────────────────────────────────────

describe('the sheet around the real form', () => {
  function mountSheet() {
    const onOpenChange = vi.fn()
    renderWithRouter(<AddReportSheet open onOpenChange={onOpenChange} submittedBy="Ama" isAdmin />)
    return { onOpenChange, user: userEvent.setup() }
  }
  const close = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: 'Close' }))

  it('an opened sheet nobody has touched closes at once, with no question', async () => {
    const { onOpenChange, user } = mountSheet()
    await figuresDrawn()

    await close(user)

    expect(onOpenChange).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(screen.queryByText(DIALOG_TITLE)).not.toBeInTheDocument()
  })

  it('so does one closed before its figures have come back', async () => {
    vi.mocked(getDailyPayments).mockReturnValue(new Promise(() => {}) as never)
    const { onOpenChange, user } = mountSheet()
    await waitFor(() => expect(getDailyPayments).toHaveBeenCalled())

    await close(user)

    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(screen.queryByText(DIALOG_TITLE)).not.toBeInTheDocument()
  })

  it('so does one whose products came from the sales cart', async () => {
    cartHoldsGloves()
    const { onOpenChange, user } = mountSheet()
    await figuresDrawn()
    await waitFor(() => expect(screen.getByTestId('products-chosen')).toHaveTextContent('prod-1x3'))

    await close(user)

    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(screen.queryByText(DIALOG_TITLE)).not.toBeInTheDocument()
  })

  it('and one whose day was only changed', async () => {
    const { onOpenChange, user } = mountSheet()
    await figuresDrawn()
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-11-03' } })
    await waitFor(() => expect(getDailyPayments).toHaveBeenCalledWith('2026-11-03'))

    await close(user)

    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(screen.queryByText(DIALOG_TITLE)).not.toBeInTheDocument()
  })

  it('a figure typed asks first; Keep editing stays, Discard leaves', async () => {
    const { onOpenChange, user } = mountSheet()
    await figuresDrawn()
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '700' } })

    await close(user)
    expect(await screen.findByText(DIALOG_TITLE)).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    await waitFor(() => expect(screen.queryByText(DIALOG_TITLE)).not.toBeInTheDocument())
    expect(onOpenChange).not.toHaveBeenCalled()

    await close(user)
    await screen.findByText(DIALOG_TITLE)
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(onOpenChange).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('after the report is submitted nothing is asked, though the typed figures are still on screen', async () => {
    vi.mocked(createDailyReport).mockResolvedValue({ success: true } as never)
    const { onOpenChange, user } = mountSheet()
    await figuresDrawn()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /submit report/i })).toBeEnabled()
    )
    fireEvent.change(screen.getByLabelText('method'), { target: { value: 'cash' } })
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '700' } })

    await user.click(screen.getByRole('button', { name: /submit report/i }))
    await waitFor(() => expect(createDailyReport).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))

    // The harness keeps the sheet open (its parent ignores onOpenChange): a later close is not asked.
    await close(user)
    expect(screen.queryByText(DIALOG_TITLE)).not.toBeInTheDocument()
    expect(onOpenChange).toHaveBeenCalledTimes(2)
  })
})
