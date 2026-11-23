/**
 * Final review R1 / F4 — the Ledger Adjustments expense form says its amount in PESEWAS.
 *
 * The single-entry form is labelled "Amount (GHS)" and used to post `parseFloat(typed)` as it was typed, so
 * 500.00 was recorded as GHS 5.00 (the API's `expenses.amount` is integer pesewas) and 12.34 reached an
 * integer column as a fraction and came back as an error. The form converts once, before it posts, and its
 * "at least GHS 0.01" check is unchanged.
 *
 * The page is real; the network is stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { expenseAmountInPesewas } from '@/features/ledger-adjustments/lib/expense-amount'
import LedgerAdjustmentsPage from '@/features/ledger-adjustments/pages/index'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')

beforeAll(installRadixPolyfills)

beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path === '/api/lookups/expense-categories') {
      return {
        success: true,
        data: [{ id: 'c1', name: 'supplies', displayName: 'Supplies', isActive: true }],
      }
    }
    return { success: true, data: [] }
  }) as never)
  vi.mocked(api.post).mockResolvedValue({ success: true, data: { id: 'e-1' } } as never)
})

afterEach(() => vi.clearAllMocks())

/**
 * Open the Expenses tab, choose the category and type the amount, and press Record Expense. A browser
 * stops a number below the box's `min` before the form's own code runs, so `submitTheForm` sends the
 * form's submit event itself, which is what reaches the code when an amount slips past that check.
 */
async function recordExpense(typed: string, { submitTheForm = false } = {}) {
  const user = userEvent.setup()
  renderWithRouter(<LedgerAdjustmentsPage />)

  await user.click(await screen.findByRole('tab', { name: 'Expenses' }))
  fireEvent.click(await screen.findByRole('combobox', { name: /^category/i }))
  fireEvent.click(await screen.findByRole('option', { name: 'supplies' }))
  fireEvent.change(screen.getByLabelText(/amount \(ghs\)/i), { target: { value: typed } })
  const record = screen.getByRole('button', { name: /record expense/i })
  if (submitTheForm) fireEvent.submit(record.closest('form') as HTMLFormElement)
  else fireEvent.click(record)
}

describe('the single expense form sends pesewas', () => {
  it('typing 500.00 posts 50000, not 500', async () => {
    await recordExpense('500.00')

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(api.post).toHaveBeenCalledWith(
      '/api/ledger-adjustments/expense',
      expect.objectContaining({ category: 'supplies', amount: 50000 })
    )
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Expense recorded successfully.')
    )
  })

  it('typing 12.34 posts 1234, a whole number of pesewas', async () => {
    await recordExpense('12.34')

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    const body = vi.mocked(api.post).mock.calls[0][1] as { amount: number }
    expect(body.amount).toBe(1234)
    expect(Number.isInteger(body.amount)).toBe(true)
  })

  it('typing 0.001 is refused on the form, as an amount under GHS 0.01 always was', async () => {
    await recordExpense('0.001', { submitTheForm: true })

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Enter a valid amount of at least GHS 0.01.')
    )
    expect(api.post).not.toHaveBeenCalled()
  })
})

describe('expenseAmountInPesewas — what the box holds, as pesewas', () => {
  it.each([
    ['500.00', 50000],
    ['12.34', 1234],
    ['0.01', 1],
    ['1', 100],
    ['19.99', 1999], // 19.99 * 100 is 1998.9999999999998 in floating point
    ['4.35', 435], // and 4.35 * 100 is 434.99999999999994
    ['1e3', 100000], // a number box accepts an exponent
  ])('%s is %i pesewas', (typed, pesewas) => {
    expect(expenseAmountInPesewas(typed)).toBe(pesewas)
  })

  it.each([
    '',
    'abc',
    '0',
    '0.00',
    '0.009',
    '-5',
  ])('%s is not an amount of at least GHS 0.01', (typed) => {
    expect(expenseAmountInPesewas(typed)).toBeNull()
  })
})
