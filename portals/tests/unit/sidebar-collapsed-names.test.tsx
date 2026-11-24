/**
 * P2-149 — the collapsed side menu's icon links have a name.
 *
 * Collapsed, every menu entry was an icon in a square: a link (or, for a group, a button) holding only the
 * icon, with its words in a hover tooltip, so a screen reader said "link" eleven times. The entry now
 * carries its label as its accessible name, the active page says `aria-current="page"`, and the logo link
 * says where it goes. Expanded, the visible text already names everything, and stays the name.
 */
import { act, render, screen, within } from '@testing-library/react'
import { LayoutDashboard, Users, Wallet } from 'lucide-react'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NavItem } from '@/app/modules/types'
import { installRadixPolyfills } from './_service-lines-kit'

const state = vi.hoisted(() => ({
  branding: {} as Record<string, unknown>,
  navItems: [] as unknown[],
}))

vi.mock('@/lib/branding-context', () => ({ useBranding: () => state.branding }))
vi.mock('@/shared/hooks/use-module-visibility', () => ({
  useModuleVisibility: () => ({ hiddenIds: new Set(), isLoading: false }),
}))
vi.mock('@/app/modules/registry', () => ({ getAllNavItems: () => state.navItems }))

import { Sidebar } from '@/features/dashboard/components/sidebar'

const NAV: NavItem[] = [
  { label: 'Overview', to: '/dashboard', icon: LayoutDashboard },
  { label: 'Patient Records', to: '/patients', icon: Users },
  { label: 'Staff', to: '/staff', icon: Users },
  {
    label: 'Finance',
    to: '/payments',
    icon: Wallet,
    children: [
      { label: 'Payments', to: '/payments' },
      { label: 'Expenses', to: '/expenses' },
    ],
  },
  {
    label: 'Reports',
    to: '/reports',
    icon: Wallet,
    children: [{ label: 'Daily reports', to: '/reports' }],
  },
]

beforeAll(installRadixPolyfills)
beforeEach(() => {
  state.branding = { shortName: 'Denel Dental', logoIconUrl: null, logoHorizontalUrl: null }
  state.navItems = NAV
})

function renderSidebar(isCollapsed: boolean, at = '/patients') {
  return render(
    <MemoryRouter initialEntries={[at]}>
      <Sidebar
        isCollapsed={isCollapsed}
        toggleCollapse={() => {}}
        user={{ roleId: 'admin' }}
        permissions={{ isAdmin: true, accessibleModules: [], roleId: 'admin' }}
      />
    </MemoryRouter>
  )
}

/** What a screen reader would call each link and button that has no name (empty when all are named). */
function unnamed(container: HTMLElement): string[] {
  const missing: string[] = []
  for (const role of ['link', 'button'] as const) {
    const all = within(container).queryAllByRole(role)
    const named = new Set(within(container).queryAllByRole(role, { name: /\S/ }))
    for (const element of all) {
      if (!named.has(element)) missing.push(`${role}: ${element.outerHTML.slice(0, 120)}`)
    }
  }
  return missing
}

describe('the collapsed side menu', () => {
  it('names each direct link by its label', () => {
    renderSidebar(true)

    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('href', '/dashboard')
    expect(screen.getByRole('link', { name: 'Patient Records' })).toHaveAttribute(
      'href',
      '/patients'
    )
    expect(screen.getByRole('link', { name: 'Staff' })).toHaveAttribute('href', '/staff')
  })

  it('names the button of each group by its label', () => {
    renderSidebar(true)

    expect(screen.getByRole('button', { name: 'Finance' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reports' })).toBeInTheDocument()
  })

  it('says which direct link is the current page, and only that one', () => {
    renderSidebar(true, '/patients')

    expect(screen.getByRole('link', { name: 'Patient Records' })).toHaveAttribute(
      'aria-current',
      'page'
    )
    expect(screen.getByRole('link', { name: 'Overview' })).not.toHaveAttribute('aria-current')
    expect(screen.getByRole('link', { name: 'Staff' })).not.toHaveAttribute('aria-current')
  })

  it('names the logo link for where it goes, so it never reads as the Overview link', () => {
    renderSidebar(true)

    const logo = screen.getByRole('link', { name: 'Denel Dental home' })
    expect(logo).toHaveAttribute('href', '/dashboard')
    expect(screen.getByRole('link', { name: 'Overview' })).not.toBe(logo)
  })

  it('names the logo link even when a square logo has been uploaded, and when no name is set', () => {
    state.branding = { shortName: 'Denel Dental', logoIconUrl: 'https://cdn.test/icon.png' }
    const { unmount } = renderSidebar(true)
    expect(screen.getByRole('link', { name: 'Denel Dental home' })).toBeInTheDocument()
    unmount()

    state.branding = { shortName: '', logoIconUrl: null }
    renderSidebar(true)
    expect(screen.getByRole('link', { name: 'Clinic home' })).toBeInTheDocument()
  })

  it('has no link or button without a name', () => {
    const { container } = renderSidebar(true)

    // The four links (the logo and three direct entries) and the two group buttons: a loop over an
    // empty list would pass for the wrong reason.
    expect(within(container).getAllByRole('link')).toHaveLength(4)
    expect(within(container).getAllByRole('button')).toHaveLength(2)
    expect(unnamed(container)).toEqual([])
  })

  it('keeps the icon-only look and the tooltip: a focused entry still shows its label', async () => {
    const { container } = renderSidebar(true)
    const link = within(container).getByRole('link', { name: 'Patient Records' })

    // Nothing but the icon is drawn in the square; the words are not added to it.
    expect(link.querySelector('svg')).not.toBeNull()
    expect(link.textContent).toBe('')

    act(() => link.focus())

    expect(await screen.findByRole('tooltip')).toHaveTextContent('Patient Records')
  })
})

describe('the expanded side menu', () => {
  it('is still named by its visible text, and has no link or button without a name', () => {
    const { container } = renderSidebar(false)

    expect(screen.getByRole('link', { name: 'Patient Records' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Finance' })).toBeInTheDocument()
    expect(unnamed(container)).toEqual([])
  })

  it('names the logo link by the clinic name it shows, not by "home"', () => {
    renderSidebar(false)

    expect(screen.getByRole('link', { name: 'Denel Dental' })).toHaveAttribute('href', '/dashboard')
    expect(screen.queryByRole('link', { name: 'Denel Dental home' })).not.toBeInTheDocument()
  })

  // Task 8.20-C (the review's M4): the collapsed menu said which link is the current page, the expanded one
  // (what most people use) said nothing, so a screen-reader user heard no current-page cue there.
  it('says which direct link is the current page, and only that one', () => {
    renderSidebar(false, '/patients')

    expect(screen.getByRole('link', { name: 'Patient Records' })).toHaveAttribute(
      'aria-current',
      'page'
    )
    expect(screen.getByRole('link', { name: 'Overview' })).not.toHaveAttribute('aria-current')
    expect(screen.getByRole('link', { name: 'Staff' })).not.toHaveAttribute('aria-current')
  })

  it('says which entry of an open group is the current page, and only that one', () => {
    // On /expenses the Finance group is open (one of its entries is the page), and Reports is not.
    renderSidebar(false, '/expenses')

    expect(screen.getByRole('link', { name: 'Expenses' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: 'Payments' })).not.toHaveAttribute('aria-current')
    // No direct link is the page here.
    expect(screen.getByRole('link', { name: 'Overview' })).not.toHaveAttribute('aria-current')
  })

  it('says nothing of a current page on a page the menu does not list', () => {
    renderSidebar(false, '/somewhere-else')

    for (const link of screen.getAllByRole('link')) expect(link).not.toHaveAttribute('aria-current')
  })
})
