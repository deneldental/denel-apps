// @vitest-environment jsdom
/**
 * Add Staff's saved draft (found in the browser re-check, 2026-11-09).
 *
 * The sheet keeps what has been typed, so a closed tab or a reload does not lose it, and offers it
 * back the next time it opens. Three things were wrong, all seen on a form nobody had typed in:
 *  - as soon as the lists arrive the sheet fills in the employment type (the first one), and the
 *    form compared itself with an EMPTY employment type, so an untouched sheet counted as changed:
 *    Cancel asked "Discard unsaved changes?" and the browser's leave-page warning was armed;
 *  - that untouched form was saved as a draft too, so the NEXT open said "Restored your unsaved
 *    draft. Re-enter the password…" above a blank form;
 *  - "Discard" said the changes would be lost but left the draft in the browser, which offered them
 *    again (a name, an e-mail and a Ghana Card number, kept on a shared computer for a day).
 * Typing something, then losing the tab, must still bring the draft back.
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/lookups', () => ({
  listStaffTitles: vi.fn(),
  listHrDepartments: vi.fn(),
  listEmploymentTypes: vi.fn(),
}))
vi.mock('@/shared/hooks/use-role-authority', () => ({ useCanAssignAnyRole: () => true }))
// Not what is under test: the photo cropper.
vi.mock('@/shared/components/avatar-cropper-dialog', () => ({ AvatarCropperDialog: () => null }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

import { TeamMemberSheet } from '@/features/staff/components/team-member-sheet'
import { listEmploymentTypes, listHrDepartments, listStaffTitles } from '@/lib/actions/lookups'

const DRAFT_KEY = 'denel:hr:staff-wizard:draft'
const DISCARD_TITLE = 'Discard unsaved changes?'
const RESTORED = /Restored your unsaved draft/

const lookup = (name: string) => ({
  id: name,
  name,
  displayName: name,
  isActive: true,
})

beforeEach(() => {
  window.localStorage.clear()
  vi.mocked(listStaffTitles).mockResolvedValue({ success: true, data: [lookup('nurse')] } as never)
  vi.mocked(listHrDepartments).mockResolvedValue({
    success: true,
    data: [lookup('front_desk')],
  } as never)
  vi.mocked(listEmploymentTypes).mockResolvedValue({
    success: true,
    data: [
      { ...lookup('permanent'), kind: 'permanent' },
      { ...lookup('contract'), kind: 'contract' },
    ],
  } as never)
})
afterEach(() => vi.restoreAllMocks())

/** The page's own state: a button that opens the sheet, as the staff list does. */
function Page() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open the staff sheet
      </button>
      <TeamMemberSheet open={open} onOpenChange={setOpen} onSave={vi.fn()} />
    </>
  )
}

/** Let the three lists arrive and the effects that follow them run. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

async function openSheet(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Open the staff sheet' }))
  await screen.findByRole('heading', { name: 'Add Staff' })
  await settle()
}

const storedDraft = () => JSON.parse(window.localStorage.getItem(DRAFT_KEY) ?? 'null')
const unloadWarnings = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.filter(([type]) => type === 'beforeunload')

describe('Add Staff, a form nobody has typed in', () => {
  it('closes with Cancel without a discard question, and keeps no draft', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await openSheet(user)

    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByText(DISCARD_TITLE)).not.toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull()
  })

  it('does not ask the browser to warn before leaving the page', async () => {
    const user = userEvent.setup()
    const addListener = vi.spyOn(window, 'addEventListener')
    render(<Page />)
    await openSheet(user)

    expect(unloadWarnings(addListener)).toHaveLength(0)
  })

  it('opens the next time without a "restored" note', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await openSheet(user)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    await openSheet(user)

    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument()
  })

  it('ignores, and removes, a blank draft an earlier version left in the browser', async () => {
    window.localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        name: '',
        email: '',
        isActive: true,
        nationality: 'Ghanaian',
        employmentType: 'permanent',
        timestamp: Date.now(),
      })
    )
    const user = userEvent.setup()
    render(<Page />)

    await openSheet(user)

    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument()
    expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull()
  })
})

describe('Add Staff, a form with something typed in', () => {
  it('asks before closing, arms the browser warning, and saves the draft', async () => {
    const user = userEvent.setup()
    const addListener = vi.spyOn(window, 'addEventListener')
    render(<Page />)
    await openSheet(user)

    await user.type(screen.getByLabelText(/Full name/), 'Ama Test')

    expect(unloadWarnings(addListener).length).toBeGreaterThan(0)
    await waitFor(() => expect(storedDraft()?.name).toBe('Ama Test'))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText(DISCARD_TITLE)).toBeInTheDocument()
  })

  it('"Keep editing" keeps the form and the draft', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await openSheet(user)
    await user.type(screen.getByLabelText(/Full name/), 'Ama Test')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    await user.click(await screen.findByRole('button', { name: 'Keep editing' }))

    expect(screen.queryByText(DISCARD_TITLE)).not.toBeInTheDocument()
    expect(screen.getByLabelText(/Full name/)).toHaveValue('Ama Test')
    expect(storedDraft()?.name).toBe('Ama Test')
  })

  it('"Discard" really discards: no draft is left, none is written again, the next form is blank', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await openSheet(user)
    await user.type(screen.getByLabelText(/Full name/), 'Ama Test')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    await user.click(await screen.findByRole('button', { name: 'Discard' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull()

    // The commit in which the sheet opens again still holds the discarded fields; they must not be
    // written back as a draft.
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    await openSheet(user)
    expect(setItem.mock.calls.some(([, value]) => String(value).includes('Ama Test'))).toBe(false)
    expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull()
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument()
    expect(screen.getByLabelText(/Full name/)).toHaveValue('')
  })

  it('brings the draft back after a reload, and says so', async () => {
    const user = userEvent.setup()
    const first = render(<Page />)
    await openSheet(user)
    await user.type(screen.getByLabelText(/Full name/), 'Ama Test')
    await waitFor(() => expect(storedDraft()?.name).toBe('Ama Test'))
    first.unmount() // the tab was closed: nothing was discarded

    render(<Page />)
    await openSheet(user)

    expect(screen.getByText(RESTORED)).toBeInTheDocument()
    expect(screen.getByLabelText(/Full name/)).toHaveValue('Ama Test')
  })
})
