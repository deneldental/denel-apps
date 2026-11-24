/**
 * Task 8.20-B3 — who is offered Archive and Restore in the patient table's row menu, and what the archive
 * confirmation tells the person who is.
 *
 * The owner decided (2026-11-23) that an archived patient is visible only to an Administrator. The server
 * now refuses archive and restore to anyone else (`403 ADMINISTRATOR_ONLY`), a custom role that holds
 * `patients:delete` included, so a button that can only be refused is not offered: the items need the
 * administrator AND the permission (the server asks both). "Permanently delete" keeps its own rule (the
 * administrator, and the admin password).
 *
 * The table and the real confirmation dialog are drawn; the network, the edit sheet and the password dialog
 * are stubbed.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArchiveConfirmationDialog } from '@/features/patients/components/archive-confirmation-dialog'
import { type PatientRow, PatientTable } from '@/features/patients/components/patient-table'
import { renderWithRouter } from './_test-utils'

vi.mock('@/features/patients/components/edit-patient-sheet', () => ({
  EditPatientSheet: () => null,
}))
vi.mock('@/shared/components/ui/admin-password-dialog', () => ({
  AdminPasswordDialog: () => null,
}))
vi.mock('@/lib/actions/patients', () => ({
  archivePatient: vi.fn(),
  unarchivePatient: vi.fn(),
  permanentlyDeletePatient: vi.fn(),
}))
vi.mock('@/lib/permissions-context', () => ({ useCan: vi.fn() }))

import { archivePatient, unarchivePatient } from '@/lib/actions/patients'
import { useCan } from '@/lib/permissions-context'

/** The one sentence the archive confirmation adds (the owner's rule, said where it is chosen). */
const ARCHIVE_NOTE =
  'Archived patients disappear from every list except for administrators. Their booked visits stay booked.'

/** The person holds exactly these `patients` actions (the permission payload, as `useCan` reads it). */
function holds(...actions: string[]) {
  vi.mocked(useCan).mockImplementation(
    (module, action) => module === 'patients' && actions.includes(action)
  )
}

function patient(): PatientRow {
  return {
    id: 'p-1',
    patientId: 'FD-2609-0001',
    name: 'Ama Mensah',
    phone: '+233201234567',
    gender: 'female',
    dob: new Date('1990-01-01'),
    isChild: false,
    nationality: 'Ghanaian',
    profileImage: null,
    guardianName: null,
    guardianPhone: null,
    guardianEmail: null,
    guardianAddress: null,
    guardianOccupation: null,
    email: null,
    address: null,
    occupation: null,
    createdAt: new Date('2026-01-01'),
  }
}

afterEach(() => vi.resetAllMocks())

async function openRowMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Open menu' }))
  // The menu is open: View is there for everyone.
  expect(await screen.findByRole('menuitem', { name: 'View' })).toBeInTheDocument()
}

const item = (name: string) => screen.queryByRole('menuitem', { name })

describe('the row menu’s Archive and Restore', () => {
  const cases: Array<{
    who: string
    isAdmin: boolean
    holding: string[]
    view: 'active' | 'archived'
    archive: boolean
    restore: boolean
    permanent: boolean
  }> = [
    {
      who: 'a role that holds patients:delete but is not an administrator (Active)',
      isAdmin: false,
      holding: ['delete', 'update'],
      view: 'active',
      archive: false,
      restore: false,
      permanent: false,
    },
    {
      who: 'a role that holds patients:delete but is not an administrator (Archived)',
      isAdmin: false,
      holding: ['delete', 'update'],
      view: 'archived',
      archive: false,
      restore: false,
      permanent: false,
    },
    {
      who: 'an administrator (Active)',
      isAdmin: true,
      holding: ['delete', 'update'],
      view: 'active',
      archive: true,
      restore: false,
      permanent: false,
    },
    {
      who: 'an administrator (Archived)',
      isAdmin: true,
      holding: ['delete', 'update'],
      view: 'archived',
      archive: false,
      restore: true,
      permanent: true,
    },
    {
      // The server asks the permission as well as the administrator rule, so the item follows both.
      who: 'an administrator whose role does not hold patients:delete (Active)',
      isAdmin: true,
      holding: ['update'],
      view: 'active',
      archive: false,
      restore: false,
      permanent: false,
    },
    {
      who: 'an administrator whose role does not hold patients:delete (Archived)',
      isAdmin: true,
      holding: ['update'],
      view: 'archived',
      archive: false,
      restore: false,
      permanent: false,
    },
  ]

  // `%s`, not `$who`: vitest cuts a `$` value at 40 characters, and these names differ only after that.
  it.each(cases.map((c) => [c.who, c] as const))('%s', async (_who, {
    isAdmin,
    holding,
    view,
    archive,
    restore,
    permanent,
  }) => {
    holds(...holding)
    const user = userEvent.setup()
    renderWithRouter(<PatientTable data={[patient()]} view={view} isAdmin={isAdmin} />)

    await openRowMenu(user)

    expect(!!item('Archive')).toBe(archive)
    expect(!!item('Restore')).toBe(restore)
    expect(!!item('Permanently delete')).toBe(permanent)
  })

  it('Restore, offered to an administrator, restores that patient and reloads the list', async () => {
    holds('delete')
    vi.mocked(unarchivePatient).mockResolvedValue({ success: true } as never)
    const onReload = vi.fn()
    const user = userEvent.setup()
    renderWithRouter(
      <PatientTable data={[patient()]} view="archived" isAdmin onReload={onReload} />
    )

    await openRowMenu(user)
    await user.click(screen.getByRole('menuitem', { name: 'Restore' }))

    await waitFor(() => expect(unarchivePatient).toHaveBeenCalledWith('p-1'))
    await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1))
  })
})

describe('the archive confirmation', () => {
  it('tells the administrator that archived patients are the administrators’ and booked visits stay booked', async () => {
    holds('delete')
    const user = userEvent.setup()
    renderWithRouter(<PatientTable data={[patient()]} isAdmin />)

    await openRowMenu(user)
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }))

    const dialog = await screen.findByRole('dialog', { name: 'Archive Patient' })
    // What the dialog said before is still there…
    expect(within(dialog).getByText(/The patient moves to the Archived tab/)).toBeInTheDocument()
    expect(within(dialog).getByText(/You can restore it any time from the/)).toBeInTheDocument()
    // …and the one sentence the rule needs said, in the dialog's own muted style.
    const note = within(dialog).getByText(ARCHIVE_NOTE)
    expect(note.className.split(/\s+/)).toContain('text-muted-foreground')
  })

  // Review M-8: the brief asks for the sentence "under the existing text". Present and muted is not enough:
  // above the restore line it would still be there. In the dialog's own order the note FOLLOWS the line.
  it('puts the sentence under the restore line, not above it', async () => {
    holds('delete')
    const user = userEvent.setup()
    renderWithRouter(<PatientTable data={[patient()]} isAdmin />)

    await openRowMenu(user)
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }))

    const dialog = await screen.findByRole('dialog', { name: 'Archive Patient' })
    const restoreLine = within(dialog).getByText(/You can restore it any time from the/)
    const note = within(dialog).getByText(ARCHIVE_NOTE)

    expect(
      restoreLine.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it('Archive in the dialog archives that patient and reloads the list', async () => {
    holds('delete')
    vi.mocked(archivePatient).mockResolvedValue({ success: true } as never)
    const onReload = vi.fn()
    const user = userEvent.setup()
    renderWithRouter(<PatientTable data={[patient()]} isAdmin onReload={onReload} />)

    await openRowMenu(user)
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }))
    const dialog = await screen.findByRole('dialog', { name: 'Archive Patient' })
    await user.click(within(dialog).getByRole('button', { name: 'Archive' }))

    await waitFor(() => expect(archivePatient).toHaveBeenCalledWith('p-1'))
    await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1))
  })

  // The dialog is shared: the patient's ledger archives an invoice and a payment plan with it. The sentence
  // is about PATIENTS, so it is the patient table's to pass in, never the dialog's own text.
  it('draws a note only when it is given: the ledger’s archives say nothing about patients', () => {
    const props = {
      open: true,
      onOpenChange: () => {},
      onConfirm: async () => {},
      title: 'Archive Invoice',
      description: 'The invoice moves to the Archived tab.',
    }
    const { rerender } = render(<ArchiveConfirmationDialog {...props} />)

    expect(screen.getByRole('dialog', { name: 'Archive Invoice' })).toBeInTheDocument()
    expect(screen.queryByText(ARCHIVE_NOTE)).not.toBeInTheDocument()
    expect(screen.queryByText(/administrators/)).not.toBeInTheDocument()

    rerender(<ArchiveConfirmationDialog {...props} note="A sentence the caller wrote." />)
    expect(screen.getByText('A sentence the caller wrote.')).toBeInTheDocument()
  })
})
