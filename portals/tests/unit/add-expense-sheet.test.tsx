/**
 * Task 8.11 (P2-42, P2-65) — what the Add expense and Edit expense sheets offer.
 *
 *  - P2-42. The payment-method list offered Wallet credit and Insurance beside the methods an expense
 *    is paid by. An expense "paid" by either was posted as cash that never left the till. An expense is
 *    a pay-out, so both sheets ask for `purpose="cash_methods"`: cash, card, mobile money and bank
 *    transfer, and nothing else, whatever the Insurance switch says.
 *
 *  - P2-65 (the controller's ruling). A lab bill is paid from "Lab bills to pay" on the daily report,
 *    which books the cost once and clears the case. Typed as an expense in the `lab_work` category it
 *    would be expensed a second time, so the server refuses it and the Add sheet does not offer the
 *    category. The Edit sheet offers it only for an expense that already has it (the expense the
 *    Record button made): leaving the category alone must stay possible, and so must correcting it.
 *    The category is told apart by the lookup row's NAME, `lab_work`, never by what it is called on
 *    screen.
 *
 * A refusal from the server reaches the person as the server's own sentence.
 *
 * The sheets are real; the network (the two lookups and the save) is stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { AddExpenseSheet } from '@/features/expenses/components/add-expense-sheet'
import { EditExpenseSheet } from '@/features/expenses/components/edit-expense-sheet'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')
const mockGet = vi.mocked(api.get)

beforeAll(installRadixPolyfills)

const CATEGORIES = [
  { id: 'c1', name: 'supplies', displayName: 'Supplies', isActive: true },
  { id: 'c2', name: 'lab_work', displayName: 'Lab work', isActive: true },
  { id: 'c3', name: 'rent', displayName: 'Rent', isActive: true },
]

const METHODS = [
  { id: 'm1', name: 'cash', displayName: 'Cash', isActive: true },
  { id: 'm2', name: 'card', displayName: 'Card', isActive: true },
  { id: 'm3', name: 'momo', displayName: 'Mobile Money', isActive: true },
  { id: 'm4', name: 'bank_transfer', displayName: 'Bank Transfer', isActive: true },
  { id: 'm5', name: 'insurance', displayName: 'Insurance', isActive: true },
  { id: 'm6', name: 'wallet', displayName: 'Wallet credit', isActive: true },
]

beforeEach(() => {
  mockGet.mockImplementation((async (path: string) => {
    if (path === '/api/lookups/expense-categories') return { success: true, data: CATEGORIES }
    if (path === '/api/lookups/payment-methods') return { success: true, data: METHODS }
    return { success: true, data: [] }
  }) as never)
})

afterEach(() => vi.clearAllMocks())

/** Open the Radix Select labelled `name` and read the options it lists, then close it with a choice. */
async function optionsOf(name: RegExp, choose?: string): Promise<string[]> {
  // The payment-method trigger is drawn disabled while its lookup loads: wait until it can be opened.
  await waitFor(() => expect(screen.getByRole('combobox', { name })).toBeEnabled())
  fireEvent.click(screen.getByRole('combobox', { name }))
  const options = await screen.findAllByRole('option')
  const listed = options.map((o) => o.textContent ?? '')
  const picked = choose ? options.find((o) => o.textContent === choose) : options[0]
  fireEvent.click(picked as HTMLElement)
  return listed
}

const expense = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 'e-1',
    category: 'supplies',
    paymentMethod: 'cash',
    amount: 5000,
    date: '2026-09-20',
    paidTo: 'Kofi Store',
    description: 'Gloves',
    attachmentUrl: null,
    ...overrides,
  }) as never

function openAddSheet() {
  const view = renderWithRouter(<AddExpenseSheet />)
  fireEvent.click(screen.getByRole('button', { name: /add expense/i }))
  return view
}

describe('the payment methods of an expense', () => {
  it('the form offers cash, card, mobile money, bank transfer — not wallet or insurance', async () => {
    const OFFERED = ['Cash', 'Card', 'Mobile Money', 'Bank Transfer']

    // The Add sheet.
    const add = openAddSheet()
    expect(await optionsOf(/payment method/i)).toEqual(OFFERED)
    add.unmount()

    // The Edit sheet, for an expense that holds one of them.
    renderWithRouter(<EditExpenseSheet expense={expense()} open onOpenChange={vi.fn()} />)
    expect(await optionsOf(/payment method/i)).toEqual(OFFERED)
  })

  it('asks no module setting for it: an expense never lists Insurance, so the list does not wait on the switch', async () => {
    openAddSheet()
    await optionsOf(/payment method/i)

    const asked = mockGet.mock.calls.map((call) => call[0])
    expect(asked).toContain('/api/lookups/payment-methods')
    expect(asked).not.toContain('/api/settings/kv/module_visibility')
  })
})

describe('the categories of an expense', () => {
  it('the Add expense sheet does not offer lab_work; the Edit sheet offers it only for an expense that has it', async () => {
    // Add: the lookup holds lab_work ("Lab work"), and the sheet leaves it out.
    const add = openAddSheet()
    expect(await optionsOf(/^category/i)).toEqual(['Supplies', 'Rent'])
    add.unmount()

    // Edit an expense in another category: not offered either.
    const other = renderWithRouter(
      <EditExpenseSheet expense={expense({ category: 'supplies' })} open onOpenChange={vi.fn()} />
    )
    expect(await optionsOf(/^category/i, 'Supplies')).toEqual(['Supplies', 'Rent'])
    other.unmount()

    // Edit the expense the Record button made, which already has the category: it is offered, so it
    // can be left alone (and corrected, by choosing another).
    renderWithRouter(
      <EditExpenseSheet
        expense={expense({ category: 'lab_work', id: 'e-2' })}
        open
        onOpenChange={vi.fn()}
      />
    )
    expect(await optionsOf(/^category/i, 'Lab work')).toEqual(['Supplies', 'Lab work', 'Rent'])
  })

  it('finds lab_work by the row name, not by its words: a row called "Lab work" that is not lab_work stays', async () => {
    mockGet.mockImplementation((async (path: string) =>
      path === '/api/lookups/expense-categories'
        ? {
            success: true,
            data: [
              { id: 'c1', name: 'Lab work', displayName: 'Lab work', isActive: true },
              { id: 'c2', name: ' LAB_WORK ', displayName: 'Provider payments', isActive: true },
              { id: 'c3', name: 'rent', displayName: 'Rent', isActive: true },
            ],
          }
        : { success: true, data: [] }) as never)

    openAddSheet()

    // The row whose NAME is lab_work (in other capitals and with spaces) is gone, whatever it is called
    // on screen; the one that only reads "Lab work" is an ordinary category.
    expect(await optionsOf(/^category/i)).toEqual(['Lab work', 'Rent'])
  })
})

describe('a refusal from the server', () => {
  const SENTENCE =
    'A lab bill is paid from "Lab bills to pay" on the daily report, so its cost is booked once and the case is cleared. Choose another category, or open the daily report.'

  it('is shown to the person as the server wrote it, on the Edit sheet', async () => {
    vi.mocked(api.patch).mockResolvedValue({
      success: false,
      error: SENTENCE,
      code: 'LAB_BILL_USE_DAILY_REPORT',
    } as never)
    renderWithRouter(<EditExpenseSheet expense={expense()} open onOpenChange={vi.fn()} />)

    const paidTo = await screen.findByLabelText(/^paid to/i)
    await waitFor(() => expect(paidTo).toHaveValue('Kofi Store'))
    fireEvent.change(paidTo, { target: { value: 'Ama Pharmacy' } })
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(SENTENCE))
    expect(await screen.findByText(SENTENCE)).toBeInTheDocument()
  })

  it('is shown to the person as the server wrote it, on the Add sheet, and the sheet stays open', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: false,
      error: SENTENCE,
      code: 'LAB_BILL_USE_DAILY_REPORT',
    } as never)
    openAddSheet()

    await optionsOf(/^category/i, 'Supplies')
    fireEvent.change(await screen.findByLabelText(/^amount/i), { target: { value: '50' } })
    fireEvent.change(screen.getByLabelText(/^paid to/i), { target: { value: 'Kofi Store' } })
    await optionsOf(/payment method/i, 'Cash')
    fireEvent.click(screen.getByRole('button', { name: /create expense/i }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(SENTENCE))
    expect(await screen.findByText(SENTENCE)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /create expense/i })).toBeInTheDocument()
    expect(toast.success).not.toHaveBeenCalled()
  })
})

// The server refuses a method only when a request CHANGES it to Wallet credit or Insurance, so an old expense
// that already holds one stays editable for everything else. That works only because the Edit form sends the
// stored value back as it was, even though the list no longer offers it: pinned here, from the screen's side.
describe('an old expense that already holds wallet', () => {
  it('is saved with its method as it was, and the method list does not pretend to offer it', async () => {
    vi.mocked(api.patch).mockResolvedValue({ success: true, data: {} } as never)
    renderWithRouter(
      <EditExpenseSheet
        expense={expense({ paymentMethod: 'wallet' })}
        open
        onOpenChange={vi.fn()}
      />
    )

    const paidTo = await screen.findByLabelText(/^paid to/i)
    await waitFor(() => expect(paidTo).toHaveValue('Kofi Store'))
    fireEvent.change(paidTo, { target: { value: 'Ama Pharmacy' } })
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.patch).mock.calls[0][0]).toBe('/api/expenses/e-1')
    expect(vi.mocked(api.patch).mock.calls[0][1]).toMatchObject({
      paymentMethod: 'wallet',
      paidTo: 'Ama Pharmacy',
    })
    // The list is the four pay-out methods only: nothing in it is selected, so the trigger shows no text.
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: /payment method/i })).toBeEnabled()
    )
    expect(screen.getByRole('combobox', { name: /payment method/i })).toHaveTextContent(/^$/)
  })
})
