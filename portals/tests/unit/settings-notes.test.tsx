/**
 * Two plain notes on settings screens (walk problems P1-08 and the line added at flow 1.07).
 *
 *  - Operating hours are information only: the calendar does not refuse bookings outside them and
 *    reminders do not follow them. The page used to say "Nothing schedules or sends reminders
 *    against them yet", which reads as a promise; it now says plainly what they are.
 *  - The General Taxes screen shows rates nobody here has checked against the Ghana Revenue
 *    Authority's. It now says, in a note, that the clinic's accountant must confirm them before the
 *    clinic goes live, also while the rates are still loading, and the HR app's copy carries the
 *    same line.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), put: vi.fn() },
}))
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}))

import { OperatingHoursSection } from '@/features/settings/components/operating-hours-section'
import TaxConfigurationPage from '@/features/tax-config/pages/index'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const mockApiGet = vi.mocked(api.get)

const ACCOUNTANT_NOTE =
  "The rates shown must be confirmed by the clinic's accountant before the clinic goes live."

afterEach(() => vi.clearAllMocks())

describe('Operating hours', () => {
  it('operating hours say for information only', async () => {
    mockApiGet.mockResolvedValue({ success: true, data: null })
    renderWithRouter(<OperatingHoursSection />)

    const note = await screen.findByText(/for information only/i)

    expect(note).toHaveTextContent(
      /Nothing in the system uses them: they do not limit bookings or decide when reminders are sent/
    )
    // "yet" promised something that is not coming.
    expect(note.textContent).not.toMatch(/\byet\b/i)
  })
})

describe('General Taxes', () => {
  it('General Taxes carries the accountant note, also while loading', async () => {
    let release: (value: unknown) => void = () => {}
    mockApiGet.mockReturnValue(new Promise((resolveGet) => (release = resolveGet)) as never)
    renderWithRouter(<TaxConfigurationPage />)

    // The rates are still on their way: the note does not wait for them.
    expect(screen.getByRole('note')).toHaveTextContent(ACCOUNTANT_NOTE)
    expect(screen.queryByText('No active rates.')).not.toBeInTheDocument()

    release({ success: true, data: [] })
    await screen.findByText('No active rates.')
    expect(screen.getByRole('note')).toHaveTextContent(ACCOUNTANT_NOTE)
  })

  it("the HR app's copy of the page carries the same note", () => {
    const source = readFileSync(
      resolve(__dirname, '../../../hr/src/features/tax-config/pages/index.tsx'),
      'utf8'
    )
    // JSX text wraps at the formatter's line width; compare it as one line.
    expect(source).toContain('role="note"')
    expect(source.replace(/\s+/g, ' ')).toContain(ACCOUNTANT_NOTE)
  })
})
