/**
 * Settings → Clinic Profile: switching tab does not silently throw away unsaved brand assets (fix
 * batch F2b, UX-16).
 *
 * The tab strip unmounts the card, so choosing another tab lost the pictures just uploaded, and
 * nothing said the upload was not saved yet. The card now tells the page when it holds unsaved
 * changes, and the page asks before it changes tab. (Closing or reloading the tab is guarded by the
 * card itself: branding-config-card-unsaved.test.tsx.)
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({ isAdmin: true, isLoading: false }),
}))
// The other tab of the group is not what this is about.
vi.mock('@/features/settings/components/module-visibility-section', () => ({
  ModuleVisibilitySection: () => <p>module visibility tab</p>,
}))
vi.mock('@/features/settings/components/operating-hours-section', () => ({
  OperatingHoursSection: () => <p>operating hours</p>,
}))

import SettingsDetailPage from '@/features/settings/pages/detail'
import { api } from '@/lib/api-client'

const PNG = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'wide.png', { type: 'image/png' })

function branding() {
  return {
    name: 'Denel Dental Clinic',
    shortName: 'Denel',
    logoUrl: null,
    faviconUrl: null,
    logoIconUrl: null,
    logoHorizontalUrl: null,
    logoHorizontalDarkUrl: null,
    portalLoginImageUrl: null,
    portalLoginImageUrls: [],
    portalLoginImagePosition: 'center center',
    pwaLoginImageUrl: null,
    pwaLoginImagePosition: 'center center',
    accentColor: '#B8873A',
    smsSenderId: 'Denel',
    emailFromName: 'Denel Dental',
    emailFromAddress: 'info@deneldental.com',
    phones: [],
    email: null,
    address: null,
    website: null,
    copyrightHolder: 'Denel Dental Clinic',
    themeColor: '#24296a',
    social: {},
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(api.get).mockResolvedValue({ success: true, data: branding() })
  vi.mocked(api.put).mockResolvedValue({ success: true })
  vi.mocked(api.post).mockImplementation((async (_path: string, body: FormData) => ({
    success: true,
    data: {
      url: `https://pub-test.r2.dev/SYS/branding/${body.get('kind')}.png`,
      kind: body.get('kind'),
    },
  })) as never)
})
afterEach(() => vi.clearAllMocks())

function renderBrandAssets() {
  return renderWithRouter(
    <Routes>
      <Route path="/settings" element={<p>all settings page</p>} />
      <Route path="/settings/:groupId" element={<SettingsDetailPage />} />
    </Routes>,
    { initialRoute: '/settings/system?section=brand-assets' }
  )
}

const tab = (name: string) => screen.getByRole('button', { name })

/** Uploads a dark-background logo: an unsaved change. */
async function uploadDarkLogo(user: ReturnType<typeof userEvent.setup>) {
  const label = await screen.findByText('Logo Horizontal — dark backgrounds')
  const slot = label.parentElement as HTMLElement
  await user.upload(slot.querySelector('input[type="file"]') as HTMLInputElement, PNG)
  await screen.findByText('Unsaved changes')
}

describe('switching tab with unsaved brand assets', () => {
  it('asks first, says what would be lost, and stays put on "Keep editing"', async () => {
    const user = userEvent.setup()
    renderBrandAssets()
    await uploadDarkLogo(user)

    await user.click(tab('Module Visibility'))

    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Leave without saving?')).toBeInTheDocument()
    expect(dialog).toHaveTextContent(
      'You have changes on this tab that are not saved yet. If you leave now, they are lost.'
    )
    expect(screen.queryByText('module visibility tab')).toBeNull()

    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    // Still on Brand Assets, with the upload and its chip.
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
    expect(screen.queryByText('module visibility tab')).toBeNull()
  })

  it('"Leave without saving" changes the tab and drops the changes', async () => {
    const user = userEvent.setup()
    renderBrandAssets()
    await uploadDarkLogo(user)

    await user.click(tab('Module Visibility'))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Leave without saving',
      })
    )

    expect(await screen.findByText('module visibility tab')).toBeInTheDocument()
    expect(api.put).not.toHaveBeenCalled()
    // Back on Brand Assets: fresh from the server, nothing unsaved.
    await user.click(tab('Brand Assets'))
    await screen.findByText('Logo Horizontal — dark backgrounds')
    expect(screen.queryByText('Unsaved changes')).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('the page’s own "All Settings" link asks too, and leaves when the person agrees', async () => {
    const user = userEvent.setup()
    renderBrandAssets()
    await uploadDarkLogo(user)

    await user.click(screen.getByRole('link', { name: 'All Settings' }))

    const dialog = await screen.findByRole('alertdialog')
    expect(screen.queryByText('all settings page')).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: 'Leave without saving' }))

    expect(await screen.findByText('all settings page')).toBeInTheDocument()
  })

  it('nothing to lose, nothing asked: a clean tab switches at once', async () => {
    const user = userEvent.setup()
    renderBrandAssets()
    await screen.findByText('Logo Horizontal — dark backgrounds')

    await user.click(tab('Module Visibility'))

    expect(await screen.findByText('module visibility tab')).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('after saving there is nothing to lose, so no question', async () => {
    const user = userEvent.setup()
    renderBrandAssets()
    await uploadDarkLogo(user)

    await user.click(screen.getByRole('button', { name: 'Save brand assets' }))
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull())

    await user.click(tab('Module Visibility'))

    expect(await screen.findByText('module visibility tab')).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})
