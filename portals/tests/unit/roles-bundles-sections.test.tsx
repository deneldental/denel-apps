/**
 * Access Management → Roles and Bundles (portal): one name for each app (fix batch F2a, UX-10).
 *
 * The "PWA → Team app" sweep missed these two tables: the Roles table badge read "Pwa" (the key with
 * a capital), the Application Access check boxes "Portal" / "Pwa", the bundle badges "Pwa", while the
 * Bundles screen's own select said "Team app". The role editor also offered only two of the three
 * apps (the HR app, which the server accepts, was missing), and the copy spoke of "scopes". Every
 * badge, check box and select now takes its name from `appScopeLabel` in `@denel/rbac`.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/lib/actions/hr-phase2-4', () => ({ setBundleParent: vi.fn() }))

import { BundlesSection } from '@/features/users/components/bundles-section'
import { RolesSection } from '@/features/users/components/roles-section'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const mockGet = vi.mocked(api.get)
const mockPut = vi.mocked(api.put)

const BUNDLES = [
  { id: 'b-portal', name: 'Front Desk', description: null, scope: 'portal', isSystem: true },
  { id: 'b-pwa', name: 'Team Basics', description: null, scope: 'pwa', isSystem: true },
  { id: 'b-all', name: 'Everyone', description: null, scope: 'all', isSystem: false },
]

const ROLES = [
  {
    id: 'receptionist',
    name: 'Receptionist',
    description: null,
    isSystem: true,
    scopes: ['portal', 'pwa'],
    bundleCount: 2,
  },
  {
    id: 'hr_admin',
    name: 'HR Administrator',
    description: null,
    isSystem: true,
    scopes: ['hr'],
    bundleCount: 1,
  },
  {
    id: 'custom',
    name: 'Cleaner',
    description: null,
    isSystem: false,
    scopes: [],
    bundleCount: 0,
  },
  {
    id: 'lead',
    name: 'Front Desk Lead',
    description: null,
    isSystem: false,
    scopes: ['pwa'],
    bundleCount: 1,
  },
]

beforeEach(() => {
  mockGet.mockImplementation(async (url: string) => {
    if (url === '/api/roles') return { success: true, data: ROLES } as never
    if (url === '/api/roles/bundles/all') return { success: true, data: BUNDLES } as never
    if (url === '/api/roles/permissions/all') return { success: true, data: [] } as never
    const role = ROLES.find((r) => url === `/api/roles/${r.id}`)
    if (role) return { success: true, data: { ...role, bundles: [BUNDLES[1]] } } as never
    const bundle = BUNDLES.find((b) => url === `/api/roles/bundles/${b.id}`)
    if (bundle) return { success: true, data: { ...bundle, permissions: [] } } as never
    return { success: false } as never
  })
  mockPut.mockResolvedValue({ success: true } as never)
})

afterEach(() => vi.clearAllMocks())

/** The table row for a name. */
const rowOf = async (name: string) =>
  (await screen.findByText(name)).closest('tr') as HTMLTableRowElement

describe('Roles — the table', () => {
  it('names the apps a role signs in to: Portal, Team app, HR app — never the key', async () => {
    renderWithRouter(<RolesSection />)

    expect(within(await rowOf('Receptionist')).getByText('Portal')).toBeInTheDocument()
    expect(within(await rowOf('Receptionist')).getByText('Team app')).toBeInTheDocument()
    expect(within(await rowOf('HR Administrator')).getByText('HR app')).toBeInTheDocument()
    const text = document.body.textContent ?? ''
    expect(text).not.toMatch(/\bpwa\b/i)
  })

  it('a role with no apps says "No apps", and the column is "Apps" not "Scopes"', async () => {
    renderWithRouter(<RolesSection />)
    expect(within(await rowOf('Cleaner')).getByText('No apps')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Apps' })).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/scope/i)
  })
})

describe('Roles — the editor', () => {
  async function openEditor(name: string) {
    renderWithRouter(<RolesSection />)
    const row = await rowOf(name)
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }))
    return await screen.findByRole('dialog')
  }

  it('offers all three apps under "Apps this role can sign in to", the HR app included', async () => {
    const dialog = await openEditor('Receptionist')

    expect(within(dialog).getByText('Apps this role can sign in to')).toBeInTheDocument()
    for (const app of ['Portal', 'Team app', 'HR app']) {
      expect(within(dialog).getByRole('checkbox', { name: app })).toBeInTheDocument()
    }
    expect(within(dialog).getByRole('checkbox', { name: 'Portal' })).toBeChecked()
    expect(within(dialog).getByRole('checkbox', { name: 'Team app' })).toBeChecked()
    expect(within(dialog).getByRole('checkbox', { name: 'HR app' })).not.toBeChecked()
    expect(dialog.textContent).not.toMatch(/interface|scope|Application Access/i)
  })

  // The server accepts the HR app in a role's apps (PUT /api/roles/:id/scopes: portal | pwa | hr), for a
  // role the clinic made; a built-in role keeps the apps it comes with (see the next describe).
  it('ticking the HR app on a role the clinic made saves it with the other app', async () => {
    const dialog = await openEditor('Front Desk Lead')
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'HR app' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }))

    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith('/api/roles/lead/scopes', { scopes: ['pwa', 'hr'] })
    )
  })

  it('the pending changes name the apps by their names', async () => {
    const dialog = await openEditor('Front Desk Lead')
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'HR app' }))
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Team app' }))

    expect(await within(dialog).findByText('Apps added:')).toBeInTheDocument()
    expect(within(dialog).getByText('Apps removed:')).toBeInTheDocument()
    const pending = within(dialog).getByText('Pending changes').parentElement as HTMLElement
    expect(within(pending).getByText('HR app')).toBeInTheDocument()
    expect(within(pending).getByText('Team app')).toBeInTheDocument()
    // The keys the API uses ("hr", "portal") are not what anyone reads; "HR app" is.
    expect(pending.textContent).not.toMatch(/\b(hr|portal)\b|pwa|scope/)
    expect(pending.textContent).not.toMatch(/pwa|scope/i)
  })

  it('the bundles listed in the editor carry the same app names', async () => {
    const dialog = await openEditor('Receptionist')
    // "Team app" twice: the check box, and the badge on the Team Basics bundle.
    expect(within(dialog).getAllByText('Team app')).toHaveLength(2)
    expect(within(dialog).getByText('All apps')).toBeInTheDocument()
    expect(dialog.textContent).not.toMatch(/\bpwa\b/i)
  })

  it('a new role offers the same three apps', async () => {
    renderWithRouter(<RolesSection />)
    await rowOf('Receptionist')
    fireEvent.click(screen.getByRole('button', { name: /new role/i }))
    const dialog = await screen.findByRole('dialog')
    for (const app of ['Portal', 'Team app', 'HR app']) {
      expect(within(dialog).getByRole('checkbox', { name: app })).toBeInTheDocument()
      expect(within(dialog).getByRole('checkbox', { name: app })).toBeEnabled()
    }
  })
})

// A built-in role keeps the apps it comes with: the server answers PUT /api/roles/:id/scopes for one with
// "System role scopes cannot be modified", and seed-rbac sets them again on every deploy. The editor
// used to offer the boxes anyway, and the portal dropped the refusal without a word (the dialog closed
// as if it had saved). The boxes are shown, switched off, with the reason beside them, and nothing
// is sent for them.
describe('Roles — a built-in role keeps its apps', () => {
  async function openBuiltIn() {
    renderWithRouter(<RolesSection />)
    fireEvent.click(within(await rowOf('Receptionist')).getByRole('button', { name: 'Edit' }))
    return await screen.findByRole('dialog')
  }

  it('shows the apps it has, switched off, and says why', async () => {
    const dialog = await openBuiltIn()
    for (const app of ['Portal', 'Team app', 'HR app']) {
      expect(within(dialog).getByRole('checkbox', { name: app })).toBeDisabled()
    }
    expect(within(dialog).getByRole('checkbox', { name: 'Portal' })).toBeChecked()
    expect(within(dialog).getByRole('checkbox', { name: 'HR app' })).not.toBeChecked()
    expect(within(dialog).getByText('Built-in roles keep the apps they come with.')).toBeVisible()
  })

  it('saving its bundles does not send its apps', async () => {
    const dialog = await openBuiltIn()
    // (a bundle's box is named by its whole row: "Front Desk Portal System")
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Front Desk/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }))

    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith('/api/roles/receptionist/bundles', {
        bundleIds: ['b-pwa', 'b-portal'],
      })
    )
    expect(mockPut).not.toHaveBeenCalledWith('/api/roles/receptionist/scopes', expect.anything())
  })

  it('a role the clinic made can change its apps', async () => {
    renderWithRouter(<RolesSection />)
    fireEvent.click(within(await rowOf('Front Desk Lead')).getByRole('button', { name: 'Edit' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('checkbox', { name: 'HR app' })).toBeEnabled()
    expect(within(dialog).queryByText('Built-in roles keep the apps they come with.')).toBeNull()
  })
})

describe('Bundles — the table and the editor', () => {
  it('the column is "App", and each bundle says Portal, Team app or All apps', async () => {
    renderWithRouter(<BundlesSection />)

    expect(await screen.findByRole('columnheader', { name: 'App' })).toBeInTheDocument()
    expect(within(await rowOf('Front Desk')).getByText('Portal')).toBeInTheDocument()
    expect(within(await rowOf('Team Basics')).getByText('Team app')).toBeInTheDocument()
    expect(within(await rowOf('Everyone')).getByText('All apps')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\bpwa\b|scope/i)
  })

  it('the editor’s select offers Portal, Team app and All apps, and is labelled "App"', async () => {
    renderWithRouter(<BundlesSection />)
    const row = await rowOf('Everyone')
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }))
    const dialog = await screen.findByRole('dialog')

    fireEvent.click(within(dialog).getByRole('combobox', { name: 'App' }))
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent)
    expect(options).toEqual(['Portal', 'Team app', 'All apps'])
  })
})
