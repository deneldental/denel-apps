/**
 * Settings → Clinic Profile → Brand Assets: two wide-logo slots (walk problem P1-07).
 *
 * One wide logo had to serve two backgrounds: the full-colour mark with navy lettering suits the
 * light sidebar, and vanishes on the navy sign-in panel. There is now a slot for each — one for
 * light backgrounds (the sidebar), one for dark backgrounds (the sign-in page and the kiosk) —
 * and the dark one can stay empty, in which case the built-in gold logo shows.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { BrandingConfigCard } from '@/features/integrations/components/branding-config-card'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const LIGHT = 'https://pub-test.r2.dev/SYS/branding/logo-horizontal.png'
const DARK = 'https://pub-test.r2.dev/SYS/branding/logo-horizontal-dark.png'
const PNG = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'wide.png', { type: 'image/png' })

function branding(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Denel Dental Clinic',
    shortName: 'Denel',
    logoUrl: null,
    faviconUrl: null,
    logoIconUrl: null,
    logoHorizontalUrl: LIGHT,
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
    ...overrides,
  }
}

function serve(overrides: Record<string, unknown> = {}) {
  vi.mocked(api.get).mockResolvedValue({ success: true, data: branding(overrides) })
  vi.mocked(api.put).mockResolvedValue({ success: true })
  vi.mocked(api.post).mockImplementation((async (_path: string, body: FormData) => ({
    success: true,
    data: {
      url: `https://pub-test.r2.dev/SYS/branding/${body.get('kind')}.png`,
      kind: body.get('kind'),
    },
  })) as never)
}

beforeEach(() => serve())
afterEach(() => vi.clearAllMocks())

/** The slot a label belongs to: the label's parent holds its hint, preview and buttons. */
async function slot(label: string) {
  const heading = await screen.findByText(label)
  return heading.parentElement as HTMLElement
}

const fileInput = (container: HTMLElement) =>
  container.querySelector('input[type="file"]') as HTMLInputElement

const uploadedKinds = () =>
  vi.mocked(api.post).mock.calls.map((call) => (call[1] as FormData).get('kind'))

describe('Brand Assets — wide logos', () => {
  it('two wide-logo slots, labelled for light and for dark', async () => {
    renderWithRouter(<BrandingConfigCard mode="assets" />)

    const light = within(await slot('Logo Horizontal — light backgrounds'))
    const dark = within(await slot('Logo Horizontal — dark backgrounds'))

    expect(light.getByText('Wide mark for light backgrounds — the sidebar.')).toBeInTheDocument()
    expect(
      dark.getByText(
        'Wide mark for dark backgrounds — the sign-in page and the kiosk. Leave it empty to use the built-in gold logo.'
      )
    ).toBeInTheDocument()
    // The old, ambiguous label is gone.
    expect(screen.queryByText('Logo Horizontal')).not.toBeInTheDocument()
  })

  it('shows the light logo in the light slot and an empty dark slot as none', async () => {
    renderWithRouter(<BrandingConfigCard mode="assets" />)

    const light = within(await slot('Logo Horizontal — light backgrounds'))
    const dark = within(await slot('Logo Horizontal — dark backgrounds'))

    expect(light.getByAltText('Horizontal')).toHaveAttribute('src', LIGHT)
    expect(dark.queryByRole('img')).not.toBeInTheDocument()
    expect(dark.getByText('none')).toBeInTheDocument()
    // Nothing to remove yet.
    expect(dark.queryByRole('button', { name: /remove/i })).not.toBeInTheDocument()
  })

  it('previews the dark logo on a navy swatch', async () => {
    serve({ logoHorizontalDarkUrl: DARK })
    renderWithRouter(<BrandingConfigCard mode="assets" />)

    const dark = within(await slot('Logo Horizontal — dark backgrounds'))
    const preview = dark.getByAltText('Horizontal (dark)')

    expect(preview).toHaveAttribute('src', DARK)
    expect(preview.parentElement?.className).toContain('bg-[#24296A]')
    // The light slot's swatch stays plain.
    const light = within(await slot('Logo Horizontal — light backgrounds'))
    expect(light.getByAltText('Horizontal').parentElement?.className).not.toContain('bg-[#24296A]')
  })

  it('uploading in the dark slot posts kind logo-horizontal-dark', async () => {
    renderWithRouter(<BrandingConfigCard mode="assets" />)
    const dark = await slot('Logo Horizontal — dark backgrounds')

    await userEvent.upload(fileInput(dark), PNG)

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.post).mock.calls[0][0]).toBe('/api/integrations/branding/logo')
    expect(uploadedKinds()).toEqual(['logo-horizontal-dark'])
    // It shows in the dark slot, and the light slot is untouched.
    await waitFor(() =>
      expect(within(dark).getByAltText('Horizontal (dark)').getAttribute('src')).toContain(DARK)
    )
    const light = within(await slot('Logo Horizontal — light backgrounds'))
    expect(light.getByAltText('Horizontal')).toHaveAttribute('src', LIGHT)
  })

  it('uploading in the light slot still posts kind logo-horizontal', async () => {
    renderWithRouter(<BrandingConfigCard mode="assets" />)
    const light = await slot('Logo Horizontal — light backgrounds')

    await userEvent.upload(fileInput(light), PNG)

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(uploadedKinds()).toEqual(['logo-horizontal'])
  })

  it('Save sends the dark logo with the rest of the assets, and Remove empties the slot', async () => {
    serve({ logoHorizontalDarkUrl: DARK })
    renderWithRouter(<BrandingConfigCard mode="assets" />)
    const dark = await slot('Logo Horizontal — dark backgrounds')

    fireEvent.click(within(dark).getByRole('button', { name: /remove/i }))
    expect(within(dark).queryByAltText('Horizontal (dark)')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save brand assets' }))

    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1))
    expect(api.put).toHaveBeenCalledWith(
      '/api/integrations/branding',
      expect.objectContaining({ logoHorizontalDarkUrl: null, logoHorizontalUrl: LIGHT })
    )
  })
})
