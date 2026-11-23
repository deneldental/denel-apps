/**
 * Integrations → Google Calendar and Google Contacts: the "already authorised" hint (Fix batch F1,
 * 3-27).
 *
 * When Google returns no refresh token the card tells the administrator to remove the app on Google's
 * permissions page and connect again. It named the app "Framada" — the old brand, and not what the
 * Google page lists. It now points to the app by what the administrator saw when they connected it.
 */
import { waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/lib/actions/google-calendar', () => ({
  getGoogleCalendarStatus: vi.fn(async () => ({ success: true, data: { configured: false } })),
  disconnectGoogleCalendar: vi.fn(),
  getConnectUrl: vi.fn(() => '/connect'),
}))
vi.mock('@/lib/actions/google-contacts', () => ({
  getGoogleContactsStatus: vi.fn(async () => ({ success: true, data: { configured: false } })),
  disconnectGoogleContacts: vi.fn(),
  syncGoogleContacts: vi.fn(),
  getConnectUrl: vi.fn(() => '/connect'),
}))

import { toast } from 'sonner'
import { GoogleCalendarConfigCard } from '@/features/integrations/components/google-calendar-config-card'
import { GoogleContactsConfigCard } from '@/features/integrations/components/google-contacts-config-card'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.clearAllMocks())

describe.each([
  ['Google Calendar', GoogleCalendarConfigCard],
  ['Google Contacts', GoogleContactsConfigCard],
])('%s — no refresh token', (_name, Card) => {
  it('tells the administrator what to remove without naming the old brand', async () => {
    renderWithRouter(<Card />, { initialRoute: '/?error=no_refresh_token' })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    const said = String(vi.mocked(toast.error).mock.calls[0][0])
    expect(said).toContain('https://myaccount.google.com/permissions')
    expect(said).toContain(
      "remove the app you connected here (look for the name on Google's sign-in screen)"
    )
    expect(said).not.toMatch(/framada/i)
  })
})
