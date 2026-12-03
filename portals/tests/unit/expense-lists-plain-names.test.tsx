/**
 * Task 8.22-D, D-3 (P2-214) — the Expenses screens show the clinic's own names, not the stored slugs.
 *
 * The Expenses list wrote the category as "Lab_work" (the stored word under a `capitalize` class) and the
 * details, the Top Expense Categories card and the delete question did the same. A category is now the Expense
 * Categories lookup's display name ("Lab Work", "Communications (SMS / Email)"), a payment method the Payment
 * Methods lookup's ("Mobile Money"), and a name the lookup does not hold is written in plain words
 * ("Office rent", "Bank wire"), never as the slug.
 *
 * The screens are real and the lookups are what the server would answer; only the network is stubbed.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({
    permissions: {},
    menuItems: [],
    isAdmin: false,
    roleId: 'receptionist',
    roleName: 'Receptionist',
    isLoading: false,
    error: null,
    hasPermission: () => true,
    canAccess: () => true,
    refetch: async () => {},
  }),
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { TopExpensesCard } from '@/features/expenses/components/top-expenses-card'
import { ExpensesClient } from '@/features/expenses/pages/expenses-client'
import { api } from '@/lib/api-client'
import { type PermissionsPayload, PermissionsProvider } from '@/lib/permissions-context'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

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
})
afterEach(() => vi.resetAllMocks())

const expense = (id: string, category: string, paymentMethod: string, paidTo: string) =>
  ({
    id,
    category,
    paymentMethod,
    amount: 40000,
    date: '2026-11-20',
    paidTo,
    description: 'Paid out',
    attachmentUrl: null,
    dailyReportId: null,
    createdAt: '2026-11-20T10:00:00Z',
    updatedAt: '2026-11-20T10:00:00Z',
  }) as never

const EXPENSES = [
  expense('e-1', 'lab_work', 'mobile_money', 'Dental Lab Ltd'),
  expense('e-2', 'office_rent', 'bank_wire', 'Landlord'),
  expense('e-3', 'communications', 'cash', 'Starlink'),
] as never[]

const rowOf = (paidTo: string) => screen.getByText(paidTo).closest('tr') as HTMLElement

const grants = (permissions: Record<string, string[]>): PermissionsPayload => ({
  isAdmin: false,
  scopes: ['portal'],
  accessibleModules: ['expenses'],
  permissions,
})

describe('the Expenses list', () => {
  it('writes the category and the payment method as the clinic names them', async () => {
    renderWithRouter(<ExpensesClient expenses={EXPENSES} />)

    const labRow = within(rowOf('Dental Lab Ltd'))
    await waitFor(() => expect(labRow.getByText('Lab Work')).toBeInTheDocument())
    expect(labRow.getByText('Mobile Money')).toBeInTheDocument()

    const commsRow = within(rowOf('Starlink'))
    expect(commsRow.getByText('Communications (SMS / Email)')).toBeInTheDocument()
    expect(commsRow.getByText('Cash')).toBeInTheDocument()
  })

  it('writes a category and a method the lookups do not hold in plain words', async () => {
    renderWithRouter(<ExpensesClient expenses={EXPENSES} />)

    const row = within(rowOf('Landlord'))
    await waitFor(() => expect(row.getByText('Office rent')).toBeInTheDocument())
    expect(row.getByText('Bank wire')).toBeInTheDocument()
  })

  it('shows no stored slug anywhere on the screen', async () => {
    renderWithRouter(<ExpensesClient expenses={EXPENSES} />)
    await waitFor(() => expect(screen.getByText('Lab Work')).toBeInTheDocument())

    expect(document.body.textContent).not.toMatch(/lab_work|mobile_money|office_rent|bank_wire/i)
  })

  it('does not draw the category through a class that would capitalise every word of it', async () => {
    renderWithRouter(<ExpensesClient expenses={EXPENSES} />)

    expect(await screen.findByText('Communications (SMS / Email)')).not.toHaveClass('capitalize')
  })

  it('asks "Delete Expense" about the category by its name', async () => {
    const user = userEvent.setup()
    renderWithRouter(
      <PermissionsProvider value={grants({ expenses: ['read', 'update', 'delete'] })}>
        <ExpensesClient expenses={EXPENSES} />
      </PermissionsProvider>
    )
    await waitFor(() => expect(screen.getByText('Lab Work')).toBeInTheDocument())

    await user.click(within(rowOf('Dental Lab Ltd')).getByRole('button', { name: /open menu/i }))
    await user.click(await screen.findByRole('menuitem', { name: /delete/i }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Lab Work - GH₵400\.00/)).toBeInTheDocument()
    expect(within(dialog).queryByText(/lab_work/i)).not.toBeInTheDocument()
  })
})

describe('Expense Details', () => {
  it('writes the category and the payment method as the clinic names them', async () => {
    renderWithRouter(<ExpensesClient expenses={EXPENSES} />)
    await waitFor(() => expect(screen.getByText('Lab Work')).toBeInTheDocument())

    fireEvent.click(screen.getByText('Dental Lab Ltd'))

    const details = within(await screen.findByRole('dialog'))
    expect(await details.findByText('Lab Work')).toBeInTheDocument()
    expect(details.getByText('Mobile Money')).toBeInTheDocument()
    expect(details.queryByText(/lab_work|mobile_money/i)).not.toBeInTheDocument()
  })

  it('writes a payment method the lookup does not hold in plain words', async () => {
    renderWithRouter(<ExpensesClient expenses={EXPENSES} />)
    await waitFor(() => expect(screen.getByText('Lab Work')).toBeInTheDocument())

    fireEvent.click(screen.getByText('Landlord'))

    const details = within(await screen.findByRole('dialog'))
    expect(await details.findByText('Bank wire')).toBeInTheDocument()
    expect(details.getByText('Office rent')).toBeInTheDocument()
  })

  it('asks "Delete Expense" about the category by its name when Delete is pressed in the details sheet', async () => {
    const user = userEvent.setup()
    renderWithRouter(
      <PermissionsProvider value={grants({ expenses: ['read', 'update', 'delete'] })}>
        <ExpensesClient expenses={EXPENSES} />
      </PermissionsProvider>
    )
    await waitFor(() => expect(screen.getByText('Lab Work')).toBeInTheDocument())

    await user.click(screen.getByText('Dental Lab Ltd'))
    const details = within(await screen.findByRole('dialog'))
    await user.click(await details.findByRole('button', { name: /^delete$/i }))

    // The question is a second dialog over the sheet.
    const question = await screen.findByText('Delete Expense')
    const confirmation = within(question.closest('[role="dialog"]') as HTMLElement)
    expect(confirmation.getByText(/Lab Work - GH₵400\.00/)).toBeInTheDocument()
    expect(confirmation.queryByText(/lab_work/i)).not.toBeInTheDocument()
  })
})

describe('Top Expense Categories', () => {
  it('names each category as the clinic does, in plain words when the lookup has none', async () => {
    renderWithRouter(<TopExpensesCard expenses={EXPENSES} />)

    expect(await screen.findByText('Lab Work')).toBeInTheDocument()
    expect(screen.getByText('Office rent')).toBeInTheDocument()
    expect(screen.getByText('Communications (SMS / Email)')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/lab_work|office_rent/i)
  })
})
