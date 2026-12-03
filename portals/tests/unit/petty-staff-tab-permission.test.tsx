/**
 * Task 8.22-D fix round (Minor 3, P2-218) — Petty Cash -> Staff offers only the buttons the server would accept.
 *
 * It is the neighbour of Service Providers on the same page and had the same defect: the tab drew "Add staff"
 * and a Remove button on every row for everyone who can read it. The server's staff routes
 * (`routes/petty-cash.ts`) answer `GET /staff` and `GET /staff/available` to `expenses:read` and `POST /staff` and
 * `DELETE /staff/:id` to `expenses:update`, so a role that can only read expenses was shown two buttons that
 * answer "Unauthorized". Each is now drawn only with `expenses:update`, the way the Service Providers tab does it.
 *
 * The front desk holds `expenses:update` (`bundle_expenses_manage`), so the receptionist keeps both. The tab is
 * real and reads the permission payload through the app's own provider; only the network is stubbed.
 */
import { screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/petty-cash', () => ({
  addPettyCashStaff: vi.fn(),
  getAvailableStaff: vi.fn(),
  getPettyCashStaff: vi.fn(),
  removePettyCashStaff: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { PettyStaffTab } from '@/features/petty-cash/components/petty-staff-tab'
import { getAvailableStaff, getPettyCashStaff } from '@/lib/actions/petty-cash'
import { type PermissionsPayload, PermissionsProvider } from '@/lib/permissions-context'
import { renderWithRouter } from './_test-utils'

beforeEach(() => {
  vi.mocked(getPettyCashStaff).mockResolvedValue({
    success: true,
    data: [
      {
        id: 'ps-1',
        staffId: 's-1',
        staffCode: 'FDM-S0001',
        fullName: 'Akosua Mensah',
        phone: '0244000111',
        position: 'Cleaner',
      },
      {
        id: 'ps-2',
        staffId: 's-2',
        staffCode: 'FDM-S0002',
        fullName: 'Yaw Boateng',
        phone: null,
        position: null,
      },
    ],
  } as never)
  vi.mocked(getAvailableStaff).mockResolvedValue({ success: true, data: [] } as never)
})
afterEach(() => vi.resetAllMocks())

const payload = (permissions: Record<string, string[]>, isAdmin = false): PermissionsPayload => ({
  isAdmin,
  scopes: ['portal'],
  accessibleModules: Object.keys(permissions),
  permissions,
})

async function openTabAs(permissions: Record<string, string[]>, isAdmin = false) {
  const ui: ReactElement = (
    <PermissionsProvider value={payload(permissions, isAdmin)}>
      <PettyStaffTab />
    </PermissionsProvider>
  )
  renderWithRouter(ui)
  await screen.findByText('Akosua Mensah')
}

describe('Petty Cash -> Staff', () => {
  it('lists the errand staff and draws no button for someone who can only read expenses', async () => {
    await openTabAs({ expenses: ['read'] })

    expect(screen.getByText('Yaw Boateng')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /add staff/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument()
  })

  it('draws Add staff and a Remove button on each row for someone who holds expenses:update', async () => {
    await openTabAs({ expenses: ['read', 'update'] })

    expect(screen.getByRole('button', { name: /add staff/i })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(2)
  })

  it('keeps both for the front desk, which holds expenses:read, create and update', async () => {
    await openTabAs({ expenses: ['read', 'create', 'update'] })

    expect(screen.getByRole('button', { name: /add staff/i })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(2)
  })

  it('draws them for an administrator', async () => {
    await openTabAs({}, true)

    expect(screen.getByRole('button', { name: /add staff/i })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(2)
  })

  it('does not take them for expenses:create alone, which the staff routes do not ask for', async () => {
    await openTabAs({ expenses: ['read', 'create'] })

    expect(screen.queryByRole('button', { name: /add staff/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument()
  })

  it('fails closed while the permissions have not arrived', async () => {
    renderWithRouter(<PettyStaffTab />)
    await screen.findByText('Akosua Mensah')

    expect(screen.queryByRole('button', { name: /add staff/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument()
  })
})
