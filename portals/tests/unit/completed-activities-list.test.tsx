/**
 * Task 8.22-E-7 (P2-225) — Activities -> Completed names what was done, and offers Undo only to a role the server
 * would accept.
 *
 * Seen live as the receptionist (Overview and Scheduling -> Reminders & Activities share this list): a completed
 * row read only "Reminder / Reminder · Sarah Sackuah · less than a minute ago" (no patient, no job), and its
 * Undo answered 403 "Unauthorized" with the toast "Failed to undo". The server asks `patients:delete` for it
 * (`DELETE /api/activities/completed/:id`), which the receptionist does not hold, so the control is drawn only
 * when the viewer has that permission, failing closed while permissions load. What the row says is the label the
 * completion stored (see `completion-label.test.ts` and `activities-completion-labels.test.tsx`).
 *
 * The list is real; the network, the toasts and the permissions are stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const perms = vi.hoisted(() => ({ canDelete: false }))
vi.mock('@/lib/permissions-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/permissions-context')>()),
  useCan: (module: string, action: string) =>
    module === 'patients' && action === 'delete' ? perms.canDelete : false,
}))
vi.mock('@/lib/actions/activities', () => ({
  getCompletedActivities: vi.fn(),
  uncompleteActivity: vi.fn(),
  completeActivity: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { CompletedActivitiesList } from '@/features/dashboard/components/completed-activities-list'
import { getCompletedActivities, uncompleteActivity } from '@/lib/actions/activities'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')

const NAMED = {
  id: 'c1',
  activityType: 'patient_reminder',
  refId: 'rem-1',
  label: 'Akosua Boateng — LC-000002 · Zirconia crown → Dispatched',
  completedAt: new Date().toISOString(),
  completedByName: 'Sarah Sackuah',
}
/** A row completed before the label was kept: it has nothing but its type. */
const OLD = { ...NAMED, id: 'c2', refId: 'rem-2', label: null }

beforeEach(() => {
  perms.canDelete = false
  vi.mocked(getCompletedActivities).mockResolvedValue({
    success: true,
    data: [NAMED, OLD],
    total: 2,
  } as never)
  vi.mocked(uncompleteActivity).mockResolvedValue({ success: true } as never)
})
afterEach(() => vi.clearAllMocks())

const mount = async () => {
  renderWithRouter(<CompletedActivitiesList />)
  await screen.findByText(NAMED.label)
}

describe('what a completed row says', () => {
  it('names the patient and the job: the label the completion stored', async () => {
    await mount()

    expect(
      screen.getByText('Akosua Boateng — LC-000002 · Zirconia crown → Dispatched')
    ).toBeInTheDocument()
    // The second line still says what kind of activity it was, who closed it, and when.
    expect(screen.getAllByText(/Reminder · Sarah Sackuah/)).toHaveLength(2)
  })

  it('still shows the type for a row completed before the label was kept', async () => {
    await mount()

    // Its first line is the type, as it always was: nothing is invented for it.
    expect(screen.getAllByText('Reminder')).toHaveLength(1)
  })
})

describe('Undo (the server asks patients:delete)', () => {
  it('is not drawn for a role without that permission, on any row', async () => {
    perms.canDelete = false
    await mount()

    expect(screen.queryByRole('button', { name: /undo/i })).not.toBeInTheDocument()
  })

  it('is drawn for a role with it, on every row', async () => {
    perms.canDelete = true
    await mount()

    expect(screen.getAllByRole('button', { name: /undo/i })).toHaveLength(2)
  })

  it('moves the row back to pending when it is pressed', async () => {
    perms.canDelete = true
    await mount()

    fireEvent.click(screen.getAllByRole('button', { name: /undo/i })[0])

    await waitFor(() => expect(uncompleteActivity).toHaveBeenCalledWith('c1'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Moved back to pending'))
    expect(screen.queryByText(NAMED.label)).not.toBeInTheDocument()
  })

  it('does not hide the rows themselves from a role that cannot undo them', async () => {
    perms.canDelete = false
    await mount()

    expect(screen.getByText(NAMED.label)).toBeInTheDocument()
    expect(screen.getByText('Reminder')).toBeInTheDocument()
  })
})
