/**
 * Access Management → Team app Matrix (portal): the page with two tabs, "Permissions" and "Enabled
 * Modules" (fix batch F2a, UX-23 and UX-11).
 *
 * UX-23: the Enabled Modules switches were named by the module's id plus "enabled" ("my_payslips
 * enabled") while the row beside each showed "Payslips". They are named by the label a person reads.
 *
 * UX-11: the two tabs unmounted each other, so ticks on the Permissions tab that were not saved were
 * thrown away by a look at Enabled Modules (and the other way round) without a word. Both tabs stay
 * mounted now, one of them hidden, so nothing typed or ticked is lost by going to the other.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import PwaMatrixPage from '@/features/access-management/pages/pwa-matrix'
import { api } from '@/lib/api-client'

const mockGet = vi.mocked(api.get)
const mockPut = vi.mocked(api.put)

const PERMS = [
  { id: 'p1', module: 'dashboard', action: 'read', description: null },
  { id: 'p2', module: 'my_requests', action: 'read', description: null },
  { id: 'p3', module: 'my_payslips', action: 'read', description: null },
]

beforeEach(() => {
  mockGet.mockImplementation(async (url: string) => {
    if (url === '/api/roles') {
      return {
        success: true,
        data: [
          { id: 'admin', name: 'Administrator' },
          { id: 'receptionist', name: 'Receptionist' },
        ],
      } as never
    }
    if (url === '/api/settings/kv/pwa_enabled_modules')
      return { success: true, data: null } as never
    if (url.startsWith('/api/roles/receptionist/permissions')) {
      return {
        success: true,
        data: {
          roleId: 'receptionist',
          scope: 'pwa',
          mode: 'matrix',
          appAccess: true,
          roleScopes: ['portal', 'pwa'],
          bundleCount: 1,
          isSystem: true,
          permissions: PERMS.map((p) => ({ ...p, granted: p.module === 'dashboard' })),
        },
      } as never
    }
    return { success: false } as never
  })
  mockPut.mockResolvedValue({ success: true } as never)
})

afterEach(() => vi.clearAllMocks())

const tab = (name: string) => screen.getByRole('tab', { name })

/** The page's own panel for a tab (the role tabs inside the matrix have panels of their own). */
const panelOf = (name: string) =>
  document.getElementById(tab(name).getAttribute('aria-controls') ?? '') as HTMLElement

describe('Enabled Modules — each switch is named by the module’s label', () => {
  async function openEnabledModules() {
    const user = userEvent.setup()
    render(<PwaMatrixPage />)
    await screen.findByRole('checkbox', { name: 'Home / Dashboard: Read' })
    await user.click(tab('Enabled Modules'))
    return user
  }

  it('"Payslips", "Requests", "Training"… — never "my_payslips enabled"', async () => {
    await openEnabledModules()

    for (const label of ['Payslips', 'Requests', 'Training', 'Home / Dashboard', 'Lab Jobs']) {
      expect(await screen.findByRole('switch', { name: label })).toBeInTheDocument()
    }
    expect(screen.queryByRole('switch', { name: /_/ })).toBeNull()
    expect(screen.queryByRole('switch', { name: /enabled$/ })).toBeNull()
  })

  it('turning one off says so beside it, and Save sends the modules that stay on', async () => {
    const user = await openEnabledModules()

    await user.click(await screen.findByRole('switch', { name: 'Payslips' }))
    expect(screen.getByText('Hidden from the Team app')).toBeInTheDocument()

    // Both tabs are in the page (one hidden), so each has its own Save changes.
    await user.click(
      within(panelOf('Enabled Modules')).getByRole('button', { name: /save changes/i })
    )
    await waitFor(() => expect(mockPut).toHaveBeenCalledTimes(1))
    const [url, body] = mockPut.mock.calls[0] as [string, { value: string[] }]
    expect(url).toBe('/api/settings/kv/pwa_enabled_modules')
    expect(body.value).not.toContain('my_payslips')
    expect(body.value).toContain('my_requests')
  })
})

describe('the two tabs do not throw away each other’s unsaved work', () => {
  it('ticks on Permissions are still there, and still unsaved, after a look at Enabled Modules', async () => {
    const user = userEvent.setup()
    render(<PwaMatrixPage />)
    const requestsRead = await screen.findByRole('checkbox', { name: 'Requests: Read' })
    fireEvent.click(requestsRead)
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()

    await user.click(tab('Enabled Modules'))
    expect(tab('Enabled Modules')).toHaveAttribute('aria-selected', 'true')
    await user.click(tab('Permissions'))

    expect(tab('Permissions')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('checkbox', { name: 'Requests: Read' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
  })

  it('a switch turned off on Enabled Modules is still off after a look at Permissions', async () => {
    const user = userEvent.setup()
    render(<PwaMatrixPage />)
    await screen.findByRole('checkbox', { name: 'Requests: Read' })
    await user.click(tab('Enabled Modules'))
    await user.click(await screen.findByRole('switch', { name: 'Payslips' }))
    expect(screen.getByText('Hidden from the Team app')).toBeInTheDocument()

    await user.click(tab('Permissions'))
    await user.click(tab('Enabled Modules'))

    expect(screen.getByRole('switch', { name: 'Payslips' })).toHaveAttribute(
      'aria-checked',
      'false'
    )
    expect(screen.getByText('Hidden from the Team app')).toBeInTheDocument()
  })

  it('the tab that is not shown is hidden from view and from a screen reader', async () => {
    render(<PwaMatrixPage />)
    await screen.findByRole('checkbox', { name: 'Requests: Read' })

    const shown = panelOf('Permissions')
    const parked = panelOf('Enabled Modules')
    expect(shown).not.toBeNull()
    expect(parked).not.toBeNull()
    expect(shown).toHaveAttribute('data-state', 'active')
    expect(parked).toHaveAttribute('data-state', 'inactive')
    // Tailwind's `hidden` on the inactive state is what takes it out of the page and the accessibility tree.
    expect(parked?.className).toContain('data-[state=inactive]:hidden')
    expect(shown?.className).toContain('data-[state=inactive]:hidden')
  })
})
