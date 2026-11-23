/**
 * Task 8.14 (P2-08, P2-09): Settings → Clinical & Charting. One component serves nine lookup tabs, and
 * it froze the first tab's list: switching to Past Medical went on showing the Presenting rows, Add
 * and Edit on the new tab sent to the new tab's URL (the list the row belongs to only in name) while
 * the screen reloaded the first tab's list, and a dialog left open on one tab was still open on the
 * next. The five descriptions that named stages the lists do not feed are the other half of it.
 *
 * The page is real. Only the network (answering per URL) and the permissions are stubbed.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({ isAdmin: true, isLoading: false }),
}))

import SettingsDetailPage from '@/features/settings/pages/detail'
import { api } from '@/lib/api-client'

type Row = { id: string; name: string; displayName: string; isActive: boolean }
const row = (id: string, displayName: string, isActive = true): Row => ({
  id,
  name: displayName.toLowerCase().replace(/\W+/g, '_'),
  displayName,
  isActive,
})

/** What each list holds: no two lists share a row, so a row on screen says whose list it is. */
const LISTS: Record<string, Row[]> = {
  'presenting-complaints': [row('pc-1', 'Tooth Pain'), row('pc-2', 'Bleeding Gums')],
  'past-medical-history': [row('pm-1', 'Diabetes'), row('pm-2', 'Asthma', false)],
}

const getUrls = () => vi.mocked(api.get).mock.calls.map((call) => call[0] as string)

beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    const list = /^\/api\/lookups\/([^/]+)\/all$/.exec(path)
    return { success: true, data: list ? (LISTS[list[1]] ?? []) : null }
  }) as never)
  vi.mocked(api.post).mockResolvedValue({ success: true } as never)
  vi.mocked(api.patch).mockResolvedValue({ success: true } as never)
  vi.mocked(api.delete).mockResolvedValue({ success: true } as never)
})
afterEach(() => vi.resetAllMocks())

function renderClinical() {
  return renderWithRouter(
    <Routes>
      <Route path="/settings/:groupId" element={<SettingsDetailPage />} />
    </Routes>,
    { initialRoute: '/settings/clinical?section=presenting-complaints' }
  )
}

const tab = (name: string) => screen.getByRole('button', { name })

describe('switching Clinical & Charting tabs (P2-08)', () => {
  it('switching to Past Medical shows its rows and none of the Presenting rows', async () => {
    const user = userEvent.setup()
    renderClinical()
    await screen.findByText('Tooth Pain')

    await user.click(tab('Past Medical'))

    expect(await screen.findByText('Diabetes')).toBeInTheDocument()
    expect(screen.getByText('Asthma')).toBeInTheDocument()
    expect(screen.queryByText('Tooth Pain')).toBeNull()
    expect(screen.queryByText('Bleeding Gums')).toBeNull()
    expect(getUrls()).toContain('/api/lookups/past-medical-history/all')
  })

  it('Add on the second tab then lists the second tab (the last GET is /api/lookups/past-medical-history/all)', async () => {
    const user = userEvent.setup()
    renderClinical()
    await screen.findByText('Tooth Pain')
    await user.click(tab('Past Medical'))
    await user.click(await screen.findByRole('button', { name: /add history item/i }))
    await user.type(screen.getByLabelText(/display name/i), 'Hypertension')
    const readsBefore = getUrls().length

    await user.click(screen.getByRole('button', { name: /^create$/i }))

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(api.post).toHaveBeenCalledWith('/api/lookups/past-medical-history', {
      name: 'hypertension',
      displayName: 'Hypertension',
    })
    await waitFor(() => expect(getUrls().length).toBeGreaterThan(readsBefore))
    expect(getUrls().at(-1)).toBe('/api/lookups/past-medical-history/all')
  })

  it("Edit and Delete on a shown row call the shown list's URL", async () => {
    const user = userEvent.setup()
    renderClinical()
    await screen.findByText('Tooth Pain')
    await user.click(tab('Past Medical'))
    const shown = (await screen.findByText('Diabetes')).closest('tr') as HTMLElement

    fireEvent.click(within(shown).getAllByRole('button')[0])
    fireEvent.change(screen.getByLabelText(/display name/i), {
      target: { value: 'Diabetes mellitus' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^update$/i }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(api.patch).toHaveBeenCalledWith('/api/lookups/past-medical-history/pm-1', {
      displayName: 'Diabetes mellitus',
    })
    await waitFor(() => expect(screen.queryByLabelText(/display name/i)).toBeNull())

    fireEvent.click(within(shown).getByTitle('Delete'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(1))
    expect(api.delete).toHaveBeenCalledWith('/api/lookups/past-medical-history/pm-1')
  })

  it('a dialog left open on one tab is gone on the next, and what it held reaches no other list', async () => {
    renderClinical()
    const first = (await screen.findByText('Tooth Pain')).closest('tr') as HTMLElement
    fireEvent.click(within(first).getAllByRole('button')[0])
    expect(screen.getByLabelText(/display name/i)).toHaveValue('Tooth Pain')

    // The open dialog hides the tab strip from the accessibility tree: reach the tab by its text.
    fireEvent.click(screen.getByText('Past Medical'))

    expect(await screen.findByText('Diabetes')).toBeInTheDocument()
    expect(screen.queryByLabelText(/display name/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /^update$/i })).toBeNull()
    expect(api.patch).not.toHaveBeenCalled()
  })
})

/**
 * What each list really feeds, checked against `add-stage-sheet.tsx` (Task 8.14, P2-09). The Review
 * stage the picker offers has free text only and reads no lookup, so "Dental Review Items" feeds
 * nothing a doctor can add: its entries show only when an old Dental Review stage is edited.
 */
const DESCRIPTIONS: Array<[tab: string, description: string]> = [
  [
    'Presenting',
    'Options shown in the Presenting Complaint and History of Presenting Complaints stages.',
  ],
  ['Past Medical', 'Conditions and surgical history shown in the medical history stage.'],
  [
    'Drug History',
    'Medicines the patient already takes, offered in the Drug History & Allergies stage.',
  ],
  ['Allergies', 'Allergies offered in the drug history & allergies stage.'],
  ['Social History', 'Smoking, alcohol, occupation factors offered in the social history stage.'],
  [
    'Dental Review',
    'Feedback options for the old Dental Review stage. The Review stage no longer uses this list; entries appear only when an older Dental Review stage is edited.',
  ],
  [
    'Ortho',
    'Treatments offered when a Review is recorded as Ortho (current / next); orthodontic patients only.',
  ],
  [
    'Drug Frequencies',
    'The frequency choices offered when a doctor writes a prescription (for example Twice daily).',
  ],
  [
    'Specialties',
    'The clinical specialisation a doctor is created with (Orthodontics, Oral Surgery, …). Inactive entries stay on existing doctors but drop out of the picker on the Add specialist form.',
  ],
]

describe('what each tab says it is for (P2-09)', () => {
  it('each tab shows its description', async () => {
    const user = userEvent.setup()
    renderClinical()
    await screen.findByText('Tooth Pain')

    for (const [name, description] of DESCRIPTIONS) {
      await user.click(tab(name))
      expect(await screen.findByText(description)).toBeInTheDocument()
    }
  })
})
