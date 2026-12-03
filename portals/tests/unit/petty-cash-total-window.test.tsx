/**
 * Task 8.22-D, D-5 (P2-216) — Petty Cash -> Transactions: "Total spent" says which rows it counts.
 *
 * The page showed "Total spent GHS 695.00" next to a box card that said "Default float GHS 5,000.00, spend
 * since 01 Nov 26": the box balance fell by only the one new GHS 5.00 because it counts the disbursements since
 * its own start date, while "Total spent" adds up the rows the table below lists, which by default are every row
 * there is (a row of 30 October included). Both figures are right; they count different windows and nothing
 * said so. The smaller honest change is to say it: the card names its window ("Total spent (all dates, flagged
 * included)", "(from 01 Nov 26, flagged included)"), following the From, To and Status filters that decide what
 * the table lists, so a reader sees the two figures count different things and which one this is.
 *
 * Fix round (Minor 4): the box balance also leaves out the rows a manager FLAGGED, and "Total spent" counts them
 * unless one review status is chosen, so with no status chosen the card says "flagged included"; with one chosen
 * it keeps saying which ("flagged only", "pending only").
 *
 * The tab and the pure wording (`pettyTotalsWindow`) are real; the server is stubbed, and answers the totals of
 * the rows inside the range it is asked for, as the real route does.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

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
import { pettyTotalsWindow } from '@/features/petty-cash/lib/totals-window'
import { getPettyBalance, getPettyTransactions } from '@/lib/actions/petty-cash'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

describe('pettyTotalsWindow', () => {
  const day = (iso: string) => `<${iso}>`

  it('is "all dates, flagged included" when nothing narrows the table', () => {
    expect(pettyTotalsWindow({ from: '', to: '', status: 'all' }, day)).toBe(
      'all dates, flagged included'
    )
  })

  it('names a start date, an end date, or both, and still says the flagged rows are counted', () => {
    expect(pettyTotalsWindow({ from: '2026-11-01', to: '', status: 'all' }, day)).toBe(
      'from <2026-11-01>, flagged included'
    )
    expect(pettyTotalsWindow({ from: '', to: '2026-10-30', status: 'all' }, day)).toBe(
      'up to <2026-10-30>, flagged included'
    )
    expect(pettyTotalsWindow({ from: '2026-11-01', to: '2026-11-30', status: 'all' }, day)).toBe(
      '<2026-11-01> to <2026-11-30>, flagged included'
    )
  })

  it('treats a status that is not chosen at all (an empty one) as no status', () => {
    expect(pettyTotalsWindow({ from: '', to: '', status: '' }, day)).toBe(
      'all dates, flagged included'
    )
  })

  it('says when only one review status is counted, and then does not say flagged is included', () => {
    expect(pettyTotalsWindow({ from: '', to: '', status: 'confirmed' }, day)).toBe(
      'all dates, confirmed only'
    )
    expect(pettyTotalsWindow({ from: '', to: '', status: 'flagged' }, day)).toBe(
      'all dates, flagged only'
    )
    expect(pettyTotalsWindow({ from: '2026-11-01', to: '', status: 'pending' }, day)).toBe(
      'from <2026-11-01>, pending only'
    )
  })
})

describe('Petty Cash -> Transactions: Total spent and the box balance', () => {
  /** One row from before the box's start date (30 Oct, GHS 690.00) and one since it (2 Nov, GHS 5.00). */
  const OUTSIDE = 69000
  const INSIDE = 500
  const rows = [
    { id: 'old', date: '2026-10-30T10:00:00.000Z', amount: OUTSIDE, paidTo: 'Old errand' },
    { id: 'new', date: '2026-11-02T10:00:00.000Z', amount: INSIDE, paidTo: 'New errand' },
  ]
  const transaction = (row: (typeof rows)[number]) => ({
    ...row,
    category: 'communications',
    categoryDisplay: 'Communications (SMS / Email)',
    pettyRefType: null,
    pettyRefName: null,
    pettyRefContact: null,
    attachmentUrl: null,
    paymentMethod: 'cash',
    description: null,
    confirmationStatus: 'pending',
    confirmationNote: null,
    confirmationProofUrl: null,
    confirmedAt: null,
    submittedBy: 'Sarah',
    confirmedBy: null,
  })

  beforeEach(() => {
    // The box started on 1 Nov: only the GHS 5.00 row has been spent from it.
    vi.mocked(getPettyBalance).mockResolvedValue({
      success: true,
      data: {
        source: 'default',
        floatAmount: 500000,
        since: '2026-11-01T00:00:00.000Z',
        spentSince: INSIDE,
        balance: 500000 - INSIDE,
        warningThreshold: 50000,
        belowWarning: false,
        approvalLimit: 20000,
        maxActiveIousPerStaff: 1,
        lastReplenishment: null,
      },
    } as never)
    vi.mocked(getPettyTransactions).mockImplementation((async (params?: {
      from?: string
      to?: string
    }) => {
      const inRange = rows.filter(
        (row) =>
          (!params?.from || row.date.slice(0, 10) >= params.from) &&
          (!params?.to || row.date.slice(0, 10) <= params.to)
      )
      return {
        success: true,
        data: {
          transactions: inRange.map(transaction),
          totals: {
            count: inRange.length,
            amount: inRange.reduce((sum, row) => sum + row.amount, 0),
            byStatus: { pending: inRange.length },
          },
        },
      }
    }) as never)
  })
  afterEach(() => vi.resetAllMocks())

  /** The stat card (a rounded box holding a big figure) whose label matches: "Pending" is also a status badge. */
  const card = (label: RegExp) => {
    const root = screen
      .getAllByText(label)
      .map((element) => element.closest('div.rounded-lg'))
      .find((box) => box?.querySelector('p.text-2xl'))
    if (!root) throw new Error(`no stat card for ${label}`)
    return root as HTMLElement
  }

  it('names its window beside the box card that names another: all dates against since 1 Nov', async () => {
    renderWithRouter(<PettyTransactionsTab />)

    await waitFor(() => expect(card(/total spent/i)).toHaveTextContent('GHS 695.00'))
    expect(screen.getByText(/total spent \(all dates, flagged included\)/i)).toBeInTheDocument()
    // The box counts only what was spent since its start: the same GHS 5.00 its balance fell by.
    expect(screen.getByText(/spend since 01 Nov 26/)).toBeInTheDocument()
    expect(screen.getByText('GHS 4,995.00')).toBeInTheDocument()
  })

  it('follows the From filter: the total then counts only the row inside the box’s window', async () => {
    renderWithRouter(<PettyTransactionsTab />)
    await waitFor(() => expect(card(/total spent/i)).toHaveTextContent('GHS 695.00'))

    const [from] = Array.from(document.querySelectorAll('input[type="date"]'))
    fireEvent.change(from, { target: { value: '2026-11-01' } })

    await waitFor(() => expect(card(/total spent/i)).toHaveTextContent('GHS 5.00'))
    expect(
      screen.getByText(/total spent \(from 01 Nov 26, flagged included\)/i)
    ).toBeInTheDocument()
    expect(getPettyTransactions).toHaveBeenLastCalledWith(
      expect.objectContaining({ from: '2026-11-01' })
    )
    // The one figure now agrees with the box's own spending.
    expect(card(/total spent/i)).toHaveTextContent('GHS 5.00')
    expect(screen.queryByText('Old errand')).not.toBeInTheDocument()
  })

  it('follows the To filter too', async () => {
    renderWithRouter(<PettyTransactionsTab />)
    await waitFor(() => expect(card(/total spent/i)).toHaveTextContent('GHS 695.00'))

    const dates = Array.from(document.querySelectorAll('input[type="date"]'))
    fireEvent.change(dates[1], { target: { value: '2026-10-30' } })

    await waitFor(() => expect(card(/total spent/i)).toHaveTextContent('GHS 690.00'))
    expect(
      screen.getByText(/total spent \(up to 30 Oct 26, flagged included\)/i)
    ).toBeInTheDocument()
  })

  it('says so when only one review status is counted', async () => {
    renderWithRouter(<PettyTransactionsTab />)
    await waitFor(() => expect(card(/total spent/i)).toHaveTextContent('GHS 695.00'))

    const user = userEvent.setup()
    await user.click(screen.getByRole('combobox'))
    await user.click(await screen.findByRole('option', { name: 'Flagged' }))

    await waitFor(() =>
      expect(screen.getByText(/total spent \(all dates, flagged only\)/i)).toBeInTheDocument()
    )
    // With one status chosen the card says which, and no longer says the flagged rows are included.
    expect(screen.queryByText(/flagged included/i)).not.toBeInTheDocument()
  })

  it('leaves the other cards as they were: the transaction count and the pending count', async () => {
    renderWithRouter(<PettyTransactionsTab />)

    await waitFor(() => expect(card(/^transactions$/i)).toHaveTextContent('2'))
    expect(card(/^pending$/i)).toHaveTextContent('2')
  })
})
