/**
 * Task 8.5 (P2-35) — the report detail page lists the day's payments from the same endpoint as the
 * daily report form (the books' one definition of money received), under the total the report was
 * submitted with. It used to list the first 100 payments the browser could fetch that fell on the
 * day: reversed rows, wallet payments and refunds among them, and an old day missing.
 *
 * The page is real; its network calls are stubbed.
 */
import { screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/expenses', () => ({ getExpenses: vi.fn() }))
vi.mock('@/lib/actions/inventory', () => ({ getInventoryItems: vi.fn() }))
vi.mock('@/lib/actions/products', () => ({ getProducts: vi.fn() }))
vi.mock('@/lib/actions/reports', () => ({ getDailyPayments: vi.fn() }))
// The page names a payment method and an expense category from the lookups (P2-214): stubbed like the rest.
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))

import { ReportDetailContent } from '@/features/reports/components/report-detail-content'
import type { DailyReport } from '@/features/reports/pages/columns'
import { getExpenses } from '@/lib/actions/expenses'
import { getInventoryItems } from '@/lib/actions/inventory'
import { getProducts } from '@/lib/actions/products'
import { type DailyPayments, getDailyPayments } from '@/lib/actions/reports'
import { api } from '@/lib/api-client'
import { formatCurrency } from '@/shared/utils/currency'
import { renderWithRouter } from './_test-utils'

const report = {
  id: 'r-1',
  reportDate: new Date('2026-11-10T00:00:00.000Z'),
  createdAt: new Date('2026-11-10T18:30:00.000Z'),
  checkedInCount: 5,
  newPatientsCount: 1,
  totalPayments: 70000,
  totalExpenses: 0,
  balances: [{ method: 'cash', amount: 70000 }],
  inventoryUsed: [],
  productsSold: [],
  restockedItems: [],
  moduleSummaries: [],
  isMissedReport: false,
  submittedBy: { name: 'Ama' },
} as unknown as DailyReport

const FIGURES: DailyPayments = {
  totalPayments: 70000,
  paymentCount: 2,
  refundsTotal: 0,
  refundCount: 0,
  payments: [
    {
      id: 'p1',
      patientName: 'Efua Mensah',
      methodLabel: 'Cash',
      amount: 40000,
      at: '2026-11-10T09:00:00.000Z',
    },
    {
      id: 'p2',
      patientName: null,
      methodLabel: 'Mobile Money',
      amount: 30000,
      at: '2026-11-10T10:00:00.000Z',
    },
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

beforeEach(() => {
  vi.mocked(api.get).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getExpenses).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getInventoryItems).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getProducts).mockResolvedValue({ success: true, data: [] } as never)
  answer(FIGURES)
})
afterEach(() => vi.resetAllMocks())

describe('the payments on the report detail page', () => {
  it('asks the endpoint for the report’s own day and lists what it answers', async () => {
    renderWithRouter(<ReportDetailContent report={report} />)

    expect(await screen.findByText('Efua Mensah')).toBeInTheDocument()
    expect(getDailyPayments).toHaveBeenCalledWith('2026-11-10')
    expect(screen.getByText('Walk-in')).toBeInTheDocument()
    expect(screen.getByText('Mobile Money')).toBeInTheDocument()
    expect(screen.getByText(formatCurrency(40000))).toBeInTheDocument()
    // The total is the report's own, and the live day agrees: no note about a change.
    expect(
      screen.queryByText(/have changed since this report was submitted/i)
    ).not.toBeInTheDocument()
  })

  it.each([
    ['is still loading', 'pending' as const, /loading the payments/i],
    ['could not be loaded', 'failed' as const, /payments for this date could not be loaded/i],
  ])('says so while the day %s, never that there were none', async (_what, state, sentence) => {
    answer(state)
    renderWithRouter(<ReportDetailContent report={report} />)

    expect(await screen.findByText(sentence)).toBeInTheDocument()
    expect(screen.queryByText(/no payments recorded/i)).not.toBeInTheDocument()
  })

  it('says the list is not available to a viewer without payments:read, and keeps the total', async () => {
    answer({ ...FIGURES, payments: [], paymentsHidden: true })
    renderWithRouter(<ReportDetailContent report={report} />)

    expect(await screen.findByText(/list of payments is not available to you/i)).toBeInTheDocument()
    expect(screen.queryByText(/no payments recorded/i)).not.toBeInTheDocument()
    expect(screen.getAllByText(formatCurrency(70000)).length).toBeGreaterThan(0)
  })

  it('says there were none only for a day the server answered with none', async () => {
    answer({ ...FIGURES, totalPayments: 0, paymentCount: 0, payments: [] })
    renderWithRouter(
      <ReportDetailContent report={{ ...report, totalPayments: 0 } as DailyReport} />
    )

    expect(await screen.findByText(/no payments recorded for this date/i)).toBeInTheDocument()
  })

  it('shows the refunds paid out that day', async () => {
    answer({ ...FIGURES, refundsTotal: 5000, refundCount: 1 })
    renderWithRouter(<ReportDetailContent report={report} />)

    expect(await screen.findByText(/refunds paid out that day/i)).toHaveTextContent(
      formatCurrency(5000)
    )
  })

  it('says when the day has moved since the report was submitted', async () => {
    answer({ ...FIGURES, totalPayments: 75000 })
    renderWithRouter(<ReportDetailContent report={report} />)

    await waitFor(() =>
      expect(screen.getByText(/have changed since this report was submitted/i)).toHaveTextContent(
        formatCurrency(75000)
      )
    )
  })
})
