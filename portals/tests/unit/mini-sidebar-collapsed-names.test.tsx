/**
 * Task 8.20-C (the review of Task 8.20-A, M3) — the mini sidebar's collapsed rail names its icon links.
 *
 * The rail that Finance, CRM, Inventory, Store, Analytics and the others use shows only an icon per entry when
 * it is collapsed (56px wide), and named the link by its `title` alone. A `title` is the weakest source of a
 * name (touch screens never show it, some readers skip it), and the 8.20-A guard for the row menus refuses it
 * for that reason. The link now carries its label as `aria-label` while the rail is collapsed, and says
 * `aria-current="page"` when it is the page being read, collapsed or not. Expanded, the visible text is the
 * name and nothing is added.
 *
 * The layout is real; only the permissions are stubbed. In jsdom no stylesheet hides the mobile chip row, so
 * the rail is picked out as the page's `complementary` landmark (the `<aside>`).
 */
import { render, screen, within } from '@testing-library/react'
import { Receipt, Wallet } from 'lucide-react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/permissions-context', () => ({
  usePermissions: () => ({ isAdmin: true, accessibleModules: [] }),
}))

import { MiniSidebarLayout } from '@/shared/components/mini-sidebar-layout'

const ITEMS = [
  { label: 'Payments', to: '/payments', icon: Wallet, description: 'Every payment taken' },
  { label: 'Expenses', to: '/expenses', icon: Receipt },
]

function rail(collapsed: boolean, at = '/payments') {
  render(
    <MemoryRouter initialEntries={[at]}>
      <MiniSidebarLayout title="Finance" items={ITEMS} defaultCollapsed={collapsed} />
    </MemoryRouter>
  )
  return within(screen.getByRole('complementary'))
}

describe('the collapsed rail', () => {
  it('names each icon link by its label, not by its title alone', () => {
    const view = rail(true)

    expect(view.getByRole('link', { name: 'Payments' })).toHaveAttribute('href', '/payments')
    expect(view.getByRole('link', { name: 'Expenses' })).toHaveAttribute('href', '/expenses')
    // The name is its own attribute, and the hover title is as it was.
    expect(view.getByRole('link', { name: 'Payments' })).toHaveAttribute('aria-label', 'Payments')
    expect(view.getByRole('link', { name: 'Payments' })).toHaveAttribute('title', 'Payments')
  })

  it('has no link without a name', () => {
    const view = rail(true)

    const links = view.getAllByRole('link')
    // Two entries: a loop over an empty list would pass for the wrong reason.
    expect(links).toHaveLength(2)
    for (const link of links) expect(link.getAttribute('aria-label')).toMatch(/\S/)
    expect(view.getAllByRole('link', { name: /\S/ })).toHaveLength(2)
  })

  it('draws only the icon: the words are not added to the square', () => {
    const view = rail(true)

    const link = view.getByRole('link', { name: 'Payments' })
    expect(link.querySelector('svg')).not.toBeNull()
    expect(link.textContent).toBe('')
  })

  it('says which link is the current page, and only that one', () => {
    const view = rail(true, '/expenses')

    expect(view.getByRole('link', { name: 'Expenses' })).toHaveAttribute('aria-current', 'page')
    expect(view.getByRole('link', { name: 'Payments' })).not.toHaveAttribute('aria-current')
  })
})

describe('the expanded rail', () => {
  it('is named by its visible text, with no label added on top', () => {
    const view = rail(false)

    const link = view.getByRole('link', { name: 'Payments' })
    expect(link).toHaveTextContent('Payments')
    expect(link).not.toHaveAttribute('aria-label')
    // The hover title is the entry's description, as it was.
    expect(link).toHaveAttribute('title', 'Every payment taken')
  })

  it('says which link is the current page, and only that one', () => {
    const view = rail(false, '/payments')

    expect(view.getByRole('link', { name: 'Payments' })).toHaveAttribute('aria-current', 'page')
    expect(view.getByRole('link', { name: 'Expenses' })).not.toHaveAttribute('aria-current')
  })
})
