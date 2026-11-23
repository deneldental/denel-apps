/**
 * Settings → Clinic Profile → Clinic Info (walk problem P1-06).
 *
 * The text sender name could be set in two places — Hubtel's page and a "SMS Sender ID" box here —
 * and Hubtel's silently won whenever it was filled, so editing the box here did nothing. It is now
 * set on the Hubtel page only; this form says so instead of offering a second box.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { toast } from 'sonner'
import { BrandingConfigCard } from '@/features/integrations/components/branding-config-card'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const SENTENCE = 'The name text messages come from is set on the Hubtel page.'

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
}

afterEach(() => vi.clearAllMocks())
beforeEach(() => serve())

/** The element that holds the whole sentence, whatever markup the link inside it uses. */
const sentence = () =>
  screen.getByText((_, el) => el?.tagName === 'P' && el.textContent?.trim() === SENTENCE, {
    selector: 'p',
  })

describe('Clinic Info — outbound channels', () => {
  it('Clinic Info has no SMS Sender ID box and links to the Hubtel page', async () => {
    renderWithRouter(<BrandingConfigCard mode="info" />)

    await screen.findByLabelText('Email From — display')
    // The three that remain are the e-mail ones.
    expect(screen.queryByLabelText(/sms sender id/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/sms sender id/i)).not.toBeInTheDocument()
    expect(screen.getByLabelText('Email From — address')).toBeInTheDocument()

    expect(sentence()).toBeInTheDocument()
    const link = screen.getByRole('link', { name: /hubtel page/i })
    expect(link).toHaveAttribute('href', '/integrations/hubtel')
    expect(sentence()).toContainElement(link)
  })

  it('the e-mail From boxes are still there and still save', async () => {
    renderWithRouter(<BrandingConfigCard mode="info" />)

    fireEvent.change(await screen.findByLabelText('Email From — display'), {
      target: { value: 'Denel Dental Care' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save clinic info' }))

    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1))
    expect(api.put).toHaveBeenCalledWith(
      '/api/integrations/branding',
      expect.objectContaining({ emailFromName: 'Denel Dental Care' })
    )
  })

  it('a stored sender name that is too long no longer stops Save', async () => {
    // A value written before this change (or taken from the environment) can be longer than the
    // 11 characters Hubtel allows; the form used to refuse every save because of it.
    serve({ smsSenderId: 'A legacy name of more than eleven characters' })
    renderWithRouter(<BrandingConfigCard mode="info" />)

    fireEvent.click(await screen.findByRole('button', { name: 'Save clinic info' }))

    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1))
    expect(toast.error).not.toHaveBeenCalled()
    expect(toast.success).toHaveBeenCalledWith('Saved')
  })

  it('Brand Assets does not carry the sender line', async () => {
    renderWithRouter(<BrandingConfigCard mode="assets" />)

    await screen.findByText('Logos')
    expect(screen.queryByText(/text messages come from/i)).not.toBeInTheDocument()
  })
})

// Task 4.4 fix round 2, part B (review M6): patient texts begin with the Short name, and the
// built-in one is now "Denel Dental" — the box no longer suggests the old "Denel".
describe('Clinic Info — the Short name', () => {
  it('suggests "Denel Dental" and says that patient texts use it', async () => {
    serve({ shortName: '' })
    renderWithRouter(<BrandingConfigCard mode="info" />)

    const box = await screen.findByLabelText('Short name')
    expect(box).toHaveAttribute('placeholder', 'Denel Dental')
    expect(
      screen.getByText(
        'Patient texts use this name, e.g. "Denel Dental: your code is …". Also shown where space is short.'
      )
    ).toBeInTheDocument()
  })
})
