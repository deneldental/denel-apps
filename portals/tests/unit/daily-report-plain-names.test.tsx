/**
 * Task 8.22-D, D-3 (P2-214) — the daily report shows the clinic's own names, not the stored slugs.
 *
 * The report form's expense cards and the report page wrote the category as "Lab_work" and the payment method
 * as "mobile_money" or "cash" (the stored words), and the page's Balances card wrote "Mobile_money". A category
 * is now the Expense Categories lookup's display name ("Lab Work"), a method the Payment Methods lookup's
 * ("Mobile Money"), and a name the lookup does not hold is written in plain words ("Bank wire"). The payments
 * list already carried the server's own label (`methodLabel`) and is untouched.
 *
 * The form and the page are real; the server and the heavy pickers are stubbed.
 */
import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('@/lib/actions/appointments', () => ({ getAppointments: vi.fn() }))
vi.mock('@/lib/actions/expenses', () => ({ getExpenses: vi.fn() }))
vi.mock('@/lib/actions/inventory', () => ({ getInventoryItems: vi.fn() }))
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
vi.mock('@/lib/permissions-context', () => ({ useCan: () => true }))
vi.mock('@/features/products/hooks/use-today-sales-cart', () => ({
  useTodaySalesCart: () => ({ date: '1970-01-01', items: [] }),
}))
vi.mock('@/shared/components/ui/inventory-multiselect', () => ({
  InventoryMultiSelect: () => <div>inventory picker</div>,
}))
vi.mock('@/shared/components/ui/products-multiselect', () => ({
  ProductsMultiSelect: () => <div>products picker</div>,
}))
vi.mock('@/shared/components/payment-method-select', () => ({
  PaymentMethodSelect: () => <div>method picker</div>,
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { DailyReportForm } from '@/features/reports/components/daily-report-form'
import { ReportDetailContent } from '@/features/reports/components/report-detail-content'
import { getAppointments } from '@/lib/actions/appointments'
import { getExpenses } from '@/lib/actions/expenses'
import { getInventoryItems } from '@/lib/actions/inventory'
import { getLabExpenseReadyCases } from '@/lib/actions/labs'
import { getPatients } from '@/lib/actions/patients'
import { getProducts } from '@/lib/actions/products'
import { getDailyExpenseTotal, getDailyPayments, getRestockDrafts } from '@/lib/actions/reports'
import { getSales } from '@/lib/actions/sales'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const ok = (data: unknown) => ({ success: true, data }) as never

beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path === '/api/lookups/payment-methods')
      return {
        success: true,
        data: [
          { id: 'm1', name: 'mobile_money', displayName: 'Mobile Money', isActive: true },
          { id: 'm2', name: 'cash', displayName: 'Cash', isActive: true },
        ],
      }
    if (path === '/api/lookups/expense-categories')
      return {
        success: true,
        data: [
          { id: 'c1', name: 'lab_work', displayName: 'Lab Work', isActive: true },
          {
            id: 'c2',
            name: 'communications',
            displayName: 'Communications (SMS / Email)',
            isActive: true,
          },
        ],
      }
    return { success: true, data: [] }
  }) as never)
  vi.mocked(getAppointments).mockResolvedValue(ok([]))
  vi.mocked(getPatients).mockResolvedValue(ok([]))
  vi.mocked(getSales).mockResolvedValue(ok([]))
  vi.mocked(getProducts).mockResolvedValue(ok([]))
  vi.mocked(getInventoryItems).mockResolvedValue(ok([]))
  vi.mocked(getRestockDrafts).mockResolvedValue(ok([]))
  vi.mocked(getLabExpenseReadyCases).mockResolvedValue(ok([]))
  vi.mocked(getDailyExpenseTotal).mockResolvedValue(ok({ totalExpenses: 40500, expenseCount: 3 }))
  vi.mocked(getDailyPayments).mockResolvedValue(
    ok({
      totalPayments: 0,
      paymentCount: 0,
      refundsTotal: 0,
      refundCount: 0,
      payments: [],
      paymentsHidden: false,
    })
  )
})
afterEach(() => vi.resetAllMocks())

/** Three expenses of one day: a lab bill paid by mobile money, a bill in a method nobody set up, a cash one. */
const expensesOn = (day: string) => [
  {
    id: 'e-1',
    category: 'lab_work',
    paymentMethod: 'mobile_money',
    amount: 40000,
    date: day,
    description: 'LC-000002',
  },
  {
    id: 'e-2',
    category: 'communications',
    paymentMethod: 'bank_wire',
    amount: 400,
    date: day,
    description: 'Airtime',
  },
  {
    id: 'e-3',
    category: 'office_rent',
    paymentMethod: 'cash',
    amount: 100,
    date: day,
    description: 'Tea',
  },
]

const cardOf = (text: string) => screen.getByText(text).closest('.rounded-lg') as HTMLElement

describe('the daily report form', () => {
  async function formWithTheDaysExpenses() {
    vi.mocked(getExpenses).mockResolvedValue(ok(expensesOn(new Date().toISOString())))
    renderWithRouter(<DailyReportForm submittedBy="Ama" isAdmin />)
    await waitFor(() => expect(screen.getByText('Lab Work')).toBeInTheDocument())
  }

  it('writes each expense’s category and payment method as the clinic names them', async () => {
    await formWithTheDaysExpenses()

    const lab = within(cardOf('Lab Work'))
    expect(lab.getByText('Mobile Money')).toBeInTheDocument()
    const comms = within(cardOf('Communications (SMS / Email)'))
    expect(comms.getByText('Airtime')).toBeInTheDocument()
  })

  it('writes a category and a method the lookups do not hold in plain words', async () => {
    await formWithTheDaysExpenses()

    expect(
      within(cardOf('Communications (SMS / Email)')).getByText('Bank wire')
    ).toBeInTheDocument()
    const rent = within(cardOf('Office rent'))
    expect(rent.getByText('Cash')).toBeInTheDocument()
  })

  it('shows no stored slug anywhere in the day’s expenses', async () => {
    await formWithTheDaysExpenses()

    expect(document.body.textContent).not.toMatch(/lab_work|mobile_money|bank_wire|office_rent/i)
  })

  it('does not draw the category through a class that would capitalise every word of it', async () => {
    await formWithTheDaysExpenses()

    expect(screen.getByText('Communications (SMS / Email)')).not.toHaveClass('capitalize')
  })

  it('still says "Expense" for an expense that names no method', async () => {
    vi.mocked(getExpenses).mockResolvedValue(
      ok([{ ...expensesOn(new Date().toISOString())[0], paymentMethod: null }])
    )
    renderWithRouter(<DailyReportForm submittedBy="Ama" isAdmin />)

    await waitFor(() => expect(screen.getByText('Lab Work')).toBeInTheDocument())
    expect(within(cardOf('Lab Work')).getByText('Expense')).toBeInTheDocument()
  })

  // The category lookup is answered to a role that can read expenses (or Settings); the form asks it only once
  // there is an expense of the day to name, so a day with none makes no request at all for it. The payment
  // method's label hook waits the same way. (The method pickers are stubbed in this file, so nothing else on the
  // form asks the payment-methods lookup here; in the real form the till's pickers read the same cached list.)
  const lookupAsked = (name: 'expense-categories' | 'payment-methods') =>
    vi.mocked(api.get).mock.calls.some(([path]) => path === `/api/lookups/${name}`)

  it('asks no expense-category lookup and no payment-method lookup on a day with no expense to name', async () => {
    vi.mocked(getExpenses).mockResolvedValue(ok([]))
    renderWithRouter(<DailyReportForm submittedBy="Ama" isAdmin />)

    await screen.findByText('Total expenses made')
    await waitFor(() => expect(getExpenses).toHaveBeenCalled())
    expect(lookupAsked('expense-categories')).toBe(false)
    expect(lookupAsked('payment-methods')).toBe(false)
  })

  it('asks both once the day has an expense', async () => {
    await formWithTheDaysExpenses()

    expect(lookupAsked('expense-categories')).toBe(true)
    expect(lookupAsked('payment-methods')).toBe(true)
  })
})

describe('the daily report page', () => {
  const report = {
    id: 'r-1',
    reportDate: '2026-11-20T00:00:00.000Z',
    createdAt: '2026-11-20T18:00:00.000Z',
    checkedInCount: 3,
    newPatientsCount: 1,
    totalPayments: 70000,
    totalExpenses: 40500,
    inventoryUsed: [],
    productsSold: [],
    balances: [
      { method: 'mobile_money', amount: 12000 },
      { method: 'bank_wire', amount: 3000 },
    ],
  } as never

  async function page() {
    vi.mocked(getExpenses).mockResolvedValue(ok(expensesOn('2026-11-20T09:00:00')))
    renderWithRouter(<ReportDetailContent report={report} />)
    await waitFor(() => expect(screen.getByText('Lab Work')).toBeInTheDocument())
  }

  it('writes each expense’s category and payment method as the clinic names them', async () => {
    await page()

    expect(within(cardOf('Lab Work')).getByText('Mobile Money')).toBeInTheDocument()
    expect(within(cardOf('Office rent')).getByText('Cash')).toBeInTheDocument()
    expect(
      within(cardOf('Communications (SMS / Email)')).getByText('Bank wire')
    ).toBeInTheDocument()
  })

  it('writes the Balances card’s payment methods the same way', async () => {
    await page()

    const balances = within(
      screen.getByText('Payment method balances').closest('.rounded-lg') as HTMLElement
    )
    await waitFor(() => expect(balances.getByText('Mobile Money')).toBeInTheDocument())
    expect(balances.getByText('Bank wire')).toBeInTheDocument()
    expect(balances.queryByText(/mobile_money|bank_wire/i)).not.toBeInTheDocument()
  })

  it('shows no stored slug anywhere on the page', async () => {
    await page()

    expect(document.body.textContent).not.toMatch(
      /lab_work|mobile_money|bank_wire|office_rent|Mobile_money|Bank_wire/i
    )
  })
})
