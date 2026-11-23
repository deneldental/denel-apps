/**
 * Settings → Brand Assets and Clinic Info: nothing is live until Save, and the page says so (fix
 * batch F2b, UX-16).
 *
 * An upload only changes what is on screen. The toast used to read "logo horizontal dark uploaded"
 * (the file's internal name) as if it were done, there was no sign that anything was unsaved, and
 * closing the tab or choosing another Settings tab threw the pictures away silently. Now: the toast
 * names the asset the way a person does and says to press Save; an "Unsaved changes" chip sits beside
 * the Save button; closing or reloading the tab asks first; and the card tells its page when it holds
 * unsaved changes (the page asks before it changes tab: settings-tab-guard.test.tsx).
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { toast } from 'sonner'
import { BrandingConfigCard } from '@/features/integrations/components/branding-config-card'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const DARK = 'https://pub-test.r2.dev/SYS/branding/logo-horizontal-dark.png'
const PNG = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'wide.png', { type: 'image/png' })

function branding(overrides: Record<string, unknown> = {}) {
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

beforeEach(() => {
  vi.resetAllMocks()
  serve()
})
afterEach(() => vi.clearAllMocks())

/** The slot a label belongs to: the label's parent holds its hint, preview and buttons. */
async function slot(label: string) {
  const heading = await screen.findByText(label)
  return heading.parentElement as HTMLElement
}
const fileInput = (container: HTMLElement) =>
  container.querySelector('input[type="file"]') as HTMLInputElement
/** The polite line beside the Save button. */
const chip = () => screen.getByTestId('unsaved-changes')

describe('the upload toast', () => {
  it.each([
    ['Logo Horizontal — dark backgrounds', 'Logo Horizontal — dark backgrounds'],
    ['Logo Horizontal — light backgrounds', 'Logo Horizontal — light backgrounds'],
    ['Logo Icon', 'Logo Icon'],
    ['General / fallback logo', 'General / fallback logo'],
    ['Favicon', 'Favicon'],
  ])('%s: "%s uploaded. Press Save brand assets to use it."', async (label, name) => {
    renderWithRouter(<BrandingConfigCard mode="assets" />)

    await userEvent.upload(fileInput(await slot(label)), PNG)

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        `${name} uploaded. Press Save brand assets to use it.`
      )
    )
    // Never the file's internal name.
    expect(toast.success).not.toHaveBeenCalledWith(
      expect.stringMatching(/logo horizontal dark|logo-horizontal|logo icon uploaded/)
    )
  })

  it('a patient-app picture is named too', async () => {
    renderWithRouter(<BrandingConfigCard mode="assets" />)
    // The section is the block that holds the heading, the picture and its upload box.
    const section = (await screen.findByText(/^Patient app/)).closest('div') as HTMLElement

    await userEvent.upload(fileInput(section), PNG)

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Patient app picture uploaded. Press Save brand assets to use it.'
      )
    )
  })

  it('a sign-in photo says it is added, not live', async () => {
    renderWithRouter(<BrandingConfigCard mode="assets" />)
    await screen.findByText('Add photos')
    const input = document.querySelector('input[type="file"][multiple]') as HTMLInputElement

    await userEvent.upload(input, PNG)

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Photo added. Press Save brand assets to use it.')
    )
  })
})

describe('the "Unsaved changes" chip', () => {
  it('is in the page from the start, empty, so a screen reader hears it when it fills', async () => {
    renderWithRouter(<BrandingConfigCard mode="assets" />)
    await screen.findByText('Logo Horizontal — dark backgrounds')

    expect(chip()).toHaveTextContent('')
    expect(chip()).toHaveAttribute('role', 'status')
  })

  it('appears beside the Save button after an upload, and goes when Save worked', async () => {
    const user = userEvent.setup()
    renderWithRouter(<BrandingConfigCard mode="assets" />)

    await user.upload(fileInput(await slot('Logo Horizontal — dark backgrounds')), PNG)

    await waitFor(() => expect(chip()).toHaveTextContent('Unsaved changes'))
    const save = screen.getByRole('button', { name: 'Save brand assets' })
    expect(save.parentElement).toContainElement(chip())

    await user.click(save)

    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(chip()).toHaveTextContent(''))
  })

  it('stays when Save did not work', async () => {
    vi.mocked(api.put).mockResolvedValue({ success: false, error: 'Request failed (500)' })
    const user = userEvent.setup()
    renderWithRouter(<BrandingConfigCard mode="assets" />)
    await user.upload(fileInput(await slot('Logo Horizontal — dark backgrounds')), PNG)
    await waitFor(() => expect(chip()).toHaveTextContent('Unsaved changes'))

    await user.click(screen.getByRole('button', { name: 'Save brand assets' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(chip()).toHaveTextContent('Unsaved changes')
  })

  it('appears after Remove too, not only after an upload', async () => {
    serve({ logoHorizontalDarkUrl: DARK })
    renderWithRouter(<BrandingConfigCard mode="assets" />)
    const dark = await slot('Logo Horizontal — dark backgrounds')

    fireEvent.click(within(dark).getByRole('button', { name: /remove/i }))

    await waitFor(() => expect(chip()).toHaveTextContent('Unsaved changes'))
  })

  it('appears in Clinic Info after a text is edited', async () => {
    renderWithRouter(<BrandingConfigCard mode="info" />)

    fireEvent.change(await screen.findByLabelText('Clinic name (long)'), {
      target: { value: 'Denel Dental & Orthodontics' },
    })

    await waitFor(() => expect(chip()).toHaveTextContent('Unsaved changes'))
  })

  it('an empty phone box that Save would drop is not a change', async () => {
    renderWithRouter(<BrandingConfigCard mode="info" />)
    fireEvent.click(await screen.findByRole('button', { name: /add phone/i }))

    expect(chip()).toHaveTextContent('')
  })

  it('is amber-700 with a dark variant, which reads at 4.5:1 (not amber-600)', async () => {
    renderWithRouter(<BrandingConfigCard mode="assets" />)
    await screen.findByText('Logo Horizontal — dark backgrounds')

    expect(chip()).toHaveClass('text-amber-700')
    expect(chip()).toHaveClass('dark:text-amber-400')
  })
})

describe('closing or reloading the tab', () => {
  /** Does the browser get asked "Leave site?"? */
  function leaveIsAsked(): boolean {
    const event = new Event('beforeunload', { cancelable: true })
    act(() => {
      window.dispatchEvent(event)
    })
    return event.defaultPrevented
  }

  it('is not asked while nothing is unsaved', async () => {
    renderWithRouter(<BrandingConfigCard mode="assets" />)
    await screen.findByText('Logo Horizontal — dark backgrounds')

    expect(leaveIsAsked()).toBe(false)
  })

  it('is asked while an upload is unsaved, and not any more once it is saved', async () => {
    const user = userEvent.setup()
    renderWithRouter(<BrandingConfigCard mode="assets" />)
    await user.upload(fileInput(await slot('Logo Horizontal — dark backgrounds')), PNG)
    await waitFor(() => expect(chip()).toHaveTextContent('Unsaved changes'))
    expect(leaveIsAsked()).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Save brand assets' }))

    await waitFor(() => expect(chip()).toHaveTextContent(''))
    expect(leaveIsAsked()).toBe(false)
  })

  it('is not asked after the card is gone (another tab was chosen)', async () => {
    const user = userEvent.setup()
    const view = renderWithRouter(<BrandingConfigCard mode="assets" />)
    await user.upload(fileInput(await slot('Logo Horizontal — dark backgrounds')), PNG)
    await waitFor(() => expect(chip()).toHaveTextContent('Unsaved changes'))

    view.unmount()

    expect(leaveIsAsked()).toBe(false)
  })
})

describe('telling the page', () => {
  it('onDirtyChange: true while something is unsaved, false when saved, and false when the card goes', async () => {
    const onDirtyChange = vi.fn()
    const user = userEvent.setup()
    const view = renderWithRouter(
      <BrandingConfigCard mode="assets" onDirtyChange={onDirtyChange} />
    )
    await user.upload(fileInput(await slot('Logo Horizontal — dark backgrounds')), PNG)
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))

    await user.click(screen.getByRole('button', { name: 'Save brand assets' }))
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))

    await user.upload(fileInput(await slot('Logo Icon')), PNG)
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))
    view.unmount()
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })
})
