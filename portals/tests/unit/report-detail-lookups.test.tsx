/**
 * Task 8.22-D, D-3 (P2-214) — the report page reads a lookup only when it has something to name with it.
 *
 * The page names an expense's category and a payment method from the clinic's lookups. The category lookup is
 * answered to a role that can read expenses (or Settings); a role that only reads reports (the doctor) cannot,
 * and has no expense rows to name either (the expenses list is refused to it too). So the page asks the
 * category lookup only once there is an expense of the day to name, and the payment-method lookup once there
 * is an expense or a balance by method: no request that is certain to be refused, and none at all for a report
 * with nothing to name.
 *
 * The page is real; the server is stubbed.
 */
import { screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('@/lib/actions/expenses', () => ({ getExpenses: vi.fn() }))
vi.mock('@/lib/actions/inventory', () => ({ getInventoryItems: vi.fn() }))
vi.mock('@/lib/actions/products', () => ({ getProducts: vi.fn() }))
vi.mock('@/lib/actions/reports', () => ({ getDailyPayments: vi.fn() }))

import { ReportDetailContent } from '@/features/reports/components/report-detail-content'
import { getExpenses } from '@/lib/actions/expenses'
import { getInventoryItems } from '@/lib/actions/inventory'
import { getProducts } from '@/lib/actions/products'
import { getDailyPayments } from '@/lib/actions/reports'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const ok = (data: unknown) => ({ success: true, data }) as never

const reportWith = (balances: Array<{ method: string; amount: number }>) =>
  ({
    id: 'r-1',
    reportDate: '2026-11-20T00:00:00.000Z',
    createdAt: '2026-11-20T18:00:00.000Z',
    checkedInCount: 3,
    newPatientsCount: 1,
    totalPayments: 70000,
    totalExpenses: 0,
    inventoryUsed: [],
    productsSold: [],
    balances,
  }) as never

const lookupsAsked = () =>
  vi
    .mocked(api.get)
    .mock.calls.map(([path]) => path)
    .filter((path) => String(path).startsWith('/api/lookups/'))

beforeEach(() => {
  vi.mocked(api.get).mockResolvedValue(ok([]))
  vi.mocked(getExpenses).mockResolvedValue(ok([]))
  vi.mocked(getInventoryItems).mockResolvedValue(ok([]))
  vi.mocked(getProducts).mockResolvedValue(ok([]))
  vi.mocked(getDailyPayments).mockResolvedValue(
    ok({
      totalPayments: 70000,
      paymentCount: 0,
      refundsTotal: 0,
      refundCount: 0,
      payments: [],
      paymentsHidden: false,
    })
  )
})
afterEach(() => vi.resetAllMocks())

describe('the report page and the lookups', () => {
  it('asks no category lookup when the day has no expense to name, but names the balances’ methods', async () => {
    renderWithRouter(
      <ReportDetailContent report={reportWith([{ method: 'cash', amount: 70000 }])} />
    )

    await waitFor(() => expect(lookupsAsked()).toContain('/api/lookups/payment-methods'))
    await screen.findByText('Payment method balances')
    expect(lookupsAsked()).not.toContain('/api/lookups/expense-categories')
  })

  it('asks both once the day has an expense', async () => {
    vi.mocked(getExpenses).mockResolvedValue(
      ok([
        {
          id: 'e-1',
          category: 'lab_work',
          paymentMethod: 'cash',
          amount: 40000,
          date: '2026-11-20T09:00:00',
        },
      ])
    )
    renderWithRouter(<ReportDetailContent report={reportWith([])} />)

    await waitFor(() => expect(lookupsAsked()).toContain('/api/lookups/expense-categories'))
    expect(lookupsAsked()).toContain('/api/lookups/payment-methods')
  })

  it('asks no lookup at all for a report with nothing to name', async () => {
    renderWithRouter(<ReportDetailContent report={reportWith([])} />)

    await screen.findByText('Report Summary')
    await waitFor(() => expect(getExpenses).toHaveBeenCalled())
    expect(lookupsAsked()).toEqual([])
  })
})
