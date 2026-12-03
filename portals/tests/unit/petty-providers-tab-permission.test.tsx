/**
 * Task 8.22-D, D-7 (P2-218) — Petty Cash -> Service Providers offers only the buttons the server would accept.
 *
 * The tab drew Add provider, Edit and Delete for everyone who can read it. The server's provider routes
 * (`routes/petty-cash.ts`) answer `GET /providers` to `expenses:read` and `POST`, `PATCH` and `DELETE` to
 * `expenses:update`, so a role that can only read expenses was shown three buttons that answer
 * "Unauthorized". Each is now drawn only with `expenses:update` (the portal's rule: a control the server
 * would refuse is not offered).
 *
 * The front desk DOES hold `expenses:update` (`bundle_expenses_manage`: it logs, views and edits expenses), so
 * the receptionist keeps all three: the server allows it, and whether it should is the owner's to decide.
 *
 * The tab is real and reads the permission payload through the app's own provider; only the network is stubbed.
 */
import { screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/petty-cash', () => ({
  createServiceProvider: vi.fn(),
  deleteServiceProvider: vi.fn(),
  getServiceProviders: vi.fn(),
  updateServiceProvider: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { PettyProvidersTab } from '@/features/petty-cash/components/petty-providers-tab'
import { getServiceProviders } from '@/lib/actions/petty-cash'
import { type PermissionsPayload, PermissionsProvider } from '@/lib/permissions-context'
import { renderWithRouter } from './_test-utils'

beforeEach(() => {
  vi.mocked(getServiceProviders).mockResolvedValue({
    success: true,
    data: [
      { id: 'p-1', name: 'Kwame — plumber', contact: '0244000111', isActive: true },
      { id: 'p-2', name: 'Esi — electrician', contact: null, isActive: true },
    ],
  } as never)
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
      <PettyProvidersTab />
    </PermissionsProvider>
  )
  renderWithRouter(ui)
  await screen.findByText('Kwame — plumber')
}

describe('Petty Cash -> Service Providers', () => {
  it('lists the providers and draws no button for someone who can only read expenses', async () => {
    await openTabAs({ expenses: ['read'] })

    expect(screen.getByText('Esi — electrician')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /add provider/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('draws Add provider, Edit and Delete for someone who holds expenses:update', async () => {
    await openTabAs({ expenses: ['read', 'update'] })

    expect(screen.getByRole('button', { name: /add provider/i })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(2)
  })

  it('keeps all three for the front desk, which holds expenses:read, create and update', async () => {
    await openTabAs({ expenses: ['read', 'create', 'update'] })

    expect(screen.getByRole('button', { name: /add provider/i })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(2)
  })

  it('draws them for an administrator', async () => {
    await openTabAs({}, true)

    expect(screen.getByRole('button', { name: /add provider/i })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(2)
  })

  it('does not take them for expenses:create alone, which the provider routes do not ask for', async () => {
    await openTabAs({ expenses: ['read', 'create'] })

    expect(screen.queryByRole('button', { name: /add provider/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('fails closed while the permissions have not arrived', async () => {
    renderWithRouter(<PettyProvidersTab />)
    await screen.findByText('Kwame — plumber')

    expect(screen.queryByRole('button', { name: /add provider/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
  })
})
