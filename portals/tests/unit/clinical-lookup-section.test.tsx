/**
 * settings-domain-audit B7 (client half) for the generic lookup section that
 * backs nine clinical lookups plus compliance tags: editing must send the
 * new display name only — the slug is set at creation and is what every
 * case-stage snapshot references.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}))

import { toast } from 'sonner'
import { ClinicalLookupSection } from '@/features/settings/components/clinical-lookup-section'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const mockApiGet = vi.mocked(api.get)
const mockApiPost = vi.mocked(api.post)
const mockApiPatch = vi.mocked(api.patch)

const PAIN = { id: 'pc-1', name: 'tooth_pain', displayName: 'Tooth Pain', isActive: true }

function renderSection() {
  return renderWithRouter(
    <ClinicalLookupSection
      type="presenting-complaints"
      title="Presenting Complaints"
      description="Options shown in the Presenting Complaint stage."
      noun="Complaint"
    />
  )
}

describe('ClinicalLookupSection', () => {
  beforeEach(() => {
    mockApiGet.mockResolvedValue({ success: true, data: [PAIN] })
    mockApiPost.mockResolvedValue({ success: true })
    mockApiPatch.mockResolvedValue({ success: true })
  })
  afterEach(() => vi.clearAllMocks())

  it('creates with a slug derived from the display name', async () => {
    renderSection()
    await screen.findByText('Tooth Pain')
    fireEvent.click(screen.getByRole('button', { name: /add complaint/i }))
    fireEvent.change(screen.getByLabelText(/display name/i), {
      target: { value: 'Bleeding Gums / Gingivitis' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^create$/i }))
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1))
    expect(mockApiPost).toHaveBeenCalledWith('/api/lookups/presenting-complaints', {
      name: 'bleeding_gums_gingivitis',
      displayName: 'Bleeding Gums / Gingivitis',
    })
  })

  it('edits the display name without touching the slug', async () => {
    renderSection()
    const row = (await screen.findByText('Tooth Pain')).closest('tr') as HTMLElement
    fireEvent.click(within(row).getAllByRole('button')[0])

    fireEvent.change(screen.getByLabelText(/display name/i), {
      target: { value: 'Toothache' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^update$/i }))

    await waitFor(() => expect(mockApiPatch).toHaveBeenCalledTimes(1))
    expect(mockApiPatch).toHaveBeenCalledWith('/api/lookups/presenting-complaints/pc-1', {
      displayName: 'Toothache',
    })
  })

  // Task 8.14 (P2-08): the loader was built once, for the first `type`. One instance serves every tab.
  it('re-rendered with another type loads that type', async () => {
    const DIABETES = { id: 'pm-1', name: 'diabetes', displayName: 'Diabetes', isActive: true }
    mockApiGet.mockImplementation((async (path: string) => ({
      success: true,
      data: path === '/api/lookups/past-medical-history/all' ? [DIABETES] : [PAIN],
    })) as never)
    const { rerender } = renderSection()
    await screen.findByText('Tooth Pain')

    rerender(
      <ClinicalLookupSection
        type="past-medical-history"
        title="Past Medical History"
        description="Conditions and surgical history."
        noun="History item"
      />
    )

    expect(await screen.findByText('Diabetes')).toBeInTheDocument()
    expect(screen.queryByText('Tooth Pain')).toBeNull()
    expect(mockApiGet).toHaveBeenLastCalledWith('/api/lookups/past-medical-history/all')
  })
})

/**
 * Task 8.14 (P2-08): the pickers that read the same list through `useLookup` keep it for five
 * minutes. A change made here refreshes them at once, as the other Settings lookups do.
 */
describe('ClinicalLookupSection tells the pickers a list changed', () => {
  const KEY = { queryKey: ['settings', 'lookup', 'presenting-complaints'] }
  const INACTIVE = { id: 'pc-2', name: 'old_pain', displayName: 'Old Pain', isActive: false }

  beforeEach(() => {
    mockApiGet.mockResolvedValue({ success: true, data: [PAIN, INACTIVE] })
    mockApiPost.mockResolvedValue({ success: true })
    mockApiPatch.mockResolvedValue({ success: true })
    vi.mocked(api.delete).mockResolvedValue({ success: true })
  })
  afterEach(() => vi.clearAllMocks())

  function watch() {
    const { queryClient } = renderSection()
    return vi.spyOn(queryClient, 'invalidateQueries')
  }

  it("adding invalidates that list's query", async () => {
    const invalidate = watch()
    await screen.findByText('Tooth Pain')
    expect(invalidate).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /add complaint/i }))
    fireEvent.change(screen.getByLabelText(/display name/i), { target: { value: 'Swelling' } })
    fireEvent.click(screen.getByRole('button', { name: /^create$/i }))

    await waitFor(() => expect(invalidate).toHaveBeenCalledWith(KEY))
  })

  it('a refused add leaves the pickers alone', async () => {
    mockApiPost.mockResolvedValue({ success: false, error: 'Already exists' })
    const invalidate = watch()
    await screen.findByText('Tooth Pain')

    fireEvent.click(screen.getByRole('button', { name: /add complaint/i }))
    fireEvent.change(screen.getByLabelText(/display name/i), { target: { value: 'Swelling' } })
    fireEvent.click(screen.getByRole('button', { name: /^create$/i }))

    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1))
    expect(invalidate).not.toHaveBeenCalled()
  })

  it('editing, deleting and reactivating do too', async () => {
    const invalidate = watch()
    const active = (await screen.findByText('Tooth Pain')).closest('tr') as HTMLElement

    // edit
    fireEvent.click(within(active).getAllByRole('button')[0])
    fireEvent.change(screen.getByLabelText(/display name/i), { target: { value: 'Toothache' } })
    fireEvent.click(screen.getByRole('button', { name: /^update$/i }))
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1))
    expect(invalidate).toHaveBeenLastCalledWith(KEY)
    await waitFor(() => expect(screen.queryByLabelText(/display name/i)).toBeNull())

    // delete
    fireEvent.click(within(active).getByTitle('Delete'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(2))
    expect(invalidate).toHaveBeenLastCalledWith(KEY)

    // reactivate
    const inactive = (await screen.findByText('Old Pain')).closest('tr') as HTMLElement
    fireEvent.click(within(inactive).getByRole('button', { name: 'Reactivate' }))
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(3))
    expect(invalidate).toHaveBeenLastCalledWith(KEY)
    expect(mockApiPatch).toHaveBeenLastCalledWith('/api/lookups/presenting-complaints/pc-2', {
      isActive: true,
    })
  })

  it('deactivating, offered when a delete is refused because the row is in use, does too', async () => {
    vi.mocked(api.delete).mockResolvedValue({
      success: false,
      error: 'In use',
      code: 'LOOKUP_IN_USE',
    })
    const invalidate = watch()
    const active = (await screen.findByText('Tooth Pain')).closest('tr') as HTMLElement
    fireEvent.click(within(active).getByTitle('Delete'))
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' })
    )
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(invalidate).not.toHaveBeenCalled()

    const offer = vi.mocked(toast.error).mock.calls[0][1] as unknown as {
      action: { onClick: () => void }
    }
    await act(async () => {
      offer.action.onClick()
    })

    await waitFor(() => expect(invalidate).toHaveBeenCalledWith(KEY))
    expect(mockApiPatch).toHaveBeenLastCalledWith('/api/lookups/presenting-complaints/pc-1', {
      isActive: false,
    })
  })
})
