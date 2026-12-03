/**
 * Task 8.22-D, D-5 (P2-216) — the days "Total spent" names are the days the person typed, in any time zone.
 *
 * The card names its window from the From and To boxes ("Total spent (from 01 Nov 26)"). A box holds a day
 * ("2026-11-01"), and a bare day read as a moment is midnight UTC: written in a browser west of Greenwich it
 * would be the evening before ("from 31 Oct 26"). The label writes the day as noon of that day, so it reads
 * the same wherever the browser is. The clinic is on UTC, where nothing shifts; this pins the rest.
 *
 * The tab is real; the server is stubbed. The test sets the process's time zone to New York for its own run.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('@/lib/actions/petty-cash', () => ({
  confirmPettyTransaction: vi.fn(),
  flagPettyTransaction: vi.fn(),
  getPettyBalance: vi.fn(),
  getPettyTransactions: vi.fn(),
  recordPettyReplenishment: vi.fn(),
}))
vi.mock('@/lib/actions/upload', () => ({ uploadExpenseFile: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { PettyTransactionsTab } from '@/features/petty-cash/components/petty-transactions-tab'
import { getPettyBalance, getPettyTransactions } from '@/lib/actions/petty-cash'
import { renderWithRouter } from './_test-utils'

let zoneBefore: string | undefined
beforeAll(() => {
  zoneBefore = process.env.TZ
  process.env.TZ = 'America/New_York'
})
afterAll(() => {
  if (zoneBefore === undefined) delete process.env.TZ
  else process.env.TZ = zoneBefore
})

beforeEach(() => {
  vi.mocked(getPettyBalance).mockResolvedValue({ success: true, data: null } as never)
  vi.mocked(getPettyTransactions).mockResolvedValue({
    success: true,
    data: { transactions: [], totals: { count: 0, amount: 0, byStatus: {} } },
  } as never)
})
afterEach(() => vi.resetAllMocks())

const dateBoxes = () => Array.from(document.querySelectorAll('input[type="date"]'))

describe('Total spent names the days as typed, west of Greenwich too', () => {
  it('is a test of something: in New York midnight UTC is still the evening before', () => {
    expect(new Date('2026-11-01T00:00:00Z').getDate()).toBe(31)
  })

  it('writes the From day as typed, not the day before', async () => {
    renderWithRouter(<PettyTransactionsTab />)
    await screen.findByText(/total spent \(all dates, flagged included\)/i)

    fireEvent.change(dateBoxes()[0], { target: { value: '2026-11-01' } })

    await waitFor(() =>
      expect(
        screen.getByText(/total spent \(from 01 Nov 26, flagged included\)/i)
      ).toBeInTheDocument()
    )
  })

  it('writes the To day as typed, not the day before', async () => {
    renderWithRouter(<PettyTransactionsTab />)
    await screen.findByText(/total spent \(all dates, flagged included\)/i)

    fireEvent.change(dateBoxes()[1], { target: { value: '2026-11-30' } })

    await waitFor(() =>
      expect(
        screen.getByText(/total spent \(up to 30 Nov 26, flagged included\)/i)
      ).toBeInTheDocument()
    )
  })
})
