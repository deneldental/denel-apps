/**
 * Task 8.22-D, D-6 (P2-217) — the Expenses row menu's "View Details" opens the details.
 *
 * Clicking a row opens the Expense Details sheet; the row's three-dots menu -> View Details did nothing (the
 * walk tried it three times). The item sent the browser to `/expenses/view/:id`, which has been a redirect back
 * to the list since the details moved into a slide-in sheet, so the page the person was on just drew again.
 * The item now asks the table to open the same sheet a row click opens, for that row.
 *
 * Where a table is given no row-click handler (the week page's placeholder list) the item goes where it did.
 *
 * The screen is real; only the network is stubbed.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useLocation } from 'react-router-dom'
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

import { columns } from '@/features/expenses/pages/columns'
import { ExpensesClient } from '@/features/expenses/pages/expenses-client'
import { api } from '@/lib/api-client'
import { DataTable } from '@/shared/components/data-table/data-table'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
beforeEach(() => vi.mocked(api.get).mockResolvedValue({ success: true, data: [] } as never))
afterEach(() => vi.resetAllMocks())

const expense = (id: string, paidTo: string, description: string) =>
  ({
    id,
    category: 'supplies',
    paymentMethod: 'cash',
    amount: 5000,
    date: '2026-11-20',
    paidTo,
    description,
    attachmentUrl: null,
    dailyReportId: null,
    createdAt: '2026-11-20T10:00:00Z',
    updatedAt: '2026-11-20T10:00:00Z',
  }) as never

const EXPENSES = [
  expense('e-1', 'Kofi Store', 'Gloves'),
  expense('e-2', 'Ama Pharmacy', 'Masks'),
] as never[]

const rowOf = (paidTo: string) => screen.getByText(paidTo).closest('tr') as HTMLElement

/** Shows where the router is, so a test can see whether the page was left. */
function WhereAmI() {
  return <output data-testid="where">{useLocation().pathname}</output>
}

async function chooseFromTheRowMenu(paidTo: string, item: RegExp) {
  const user = userEvent.setup()
  await user.click(within(rowOf(paidTo)).getByRole('button', { name: /open menu/i }))
  await user.click(await screen.findByRole('menuitem', { name: item }))
}

describe('Expenses -> row menu -> View Details', () => {
  it('opens the Expense Details sheet', async () => {
    renderWithRouter(<ExpensesClient expenses={EXPENSES} />)

    await chooseFromTheRowMenu('Kofi Store', /view details/i)

    const sheet = within(await screen.findByRole('dialog'))
    expect(sheet.getByText('Expense Details')).toBeInTheDocument()
    expect(sheet.getByText('Complete information about this expense')).toBeInTheDocument()
  })

  it('opens the details of the row whose menu it is, not another', async () => {
    renderWithRouter(<ExpensesClient expenses={EXPENSES} />)

    await chooseFromTheRowMenu('Ama Pharmacy', /view details/i)

    const sheet = within(await screen.findByRole('dialog'))
    expect(await sheet.findByText('Masks')).toBeInTheDocument()
    expect(sheet.queryByText('Gloves')).not.toBeInTheDocument()
  })

  it('shows what clicking the row shows', async () => {
    const view = renderWithRouter(<ExpensesClient expenses={EXPENSES} />)
    fireEvent.click(screen.getByText('Kofi Store'))
    const fromTheRow = (await screen.findByRole('dialog')).textContent
    view.unmount()

    renderWithRouter(<ExpensesClient expenses={EXPENSES} />)
    await chooseFromTheRowMenu('Kofi Store', /view details/i)

    expect((await screen.findByRole('dialog')).textContent).toBe(fromTheRow)
  })

  it('stays on the list: it does not send the browser to the old details address', async () => {
    renderWithRouter(
      <>
        <WhereAmI />
        <ExpensesClient expenses={EXPENSES} />
      </>,
      { initialRoute: '/expenses' }
    )

    await chooseFromTheRowMenu('Kofi Store', /view details/i)
    await screen.findByRole('dialog')

    expect(screen.getByTestId('where')).toHaveTextContent('/expenses')
    expect(screen.getByTestId('where')).not.toHaveTextContent('/expenses/view/')
  })

  it('can be used again after the sheet is closed, for another row', async () => {
    renderWithRouter(<ExpensesClient expenses={EXPENSES} />)

    await chooseFromTheRowMenu('Kofi Store', /view details/i)
    expect(await within(await screen.findByRole('dialog')).findByText('Gloves')).toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    await chooseFromTheRowMenu('Ama Pharmacy', /view details/i)

    expect(await within(await screen.findByRole('dialog')).findByText('Masks')).toBeInTheDocument()
  })

  it('leaves the Edit item as it was: it opens the edit sheet', async () => {
    renderWithRouter(<ExpensesClient expenses={EXPENSES} />)

    await chooseFromTheRowMenu('Kofi Store', /^edit$/i)

    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(screen.queryByText('Expense Details')).not.toBeInTheDocument()
  })
})

describe('a table with no row-click handler', () => {
  it('sends View Details to the details address, as it did', async () => {
    renderWithRouter(
      <>
        <WhereAmI />
        <DataTable columns={columns} data={EXPENSES} />
      </>,
      { initialRoute: '/expenses/2026/november/1' }
    )

    await chooseFromTheRowMenu('Kofi Store', /view details/i)

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/expenses/view/e-1'))
  })
})
