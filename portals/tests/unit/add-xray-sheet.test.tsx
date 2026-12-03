/**
 * Task 8.4 (P2-12, P2-13, P2-14) — the Add X-ray sheet.
 *
 * - The charge: `POST /api/xrays` answers with what it charged (or why it charged nothing) and the sheet
 *   threw the answer away, so an X-ray with no price saved and charged nothing in silence. It now says
 *   what happened (P2-13).
 * - "Taken by" listed blank names, because `/api/doctors` rows carry the name in `user.name`, and saved
 *   the doctor's raw id into the notes when it could not find a name (P2-12).
 * - What a save refreshes: a charged save raised an invoice, so the patient's ledger and the invoice lists
 *   are refetched as well; a save that charged nothing refreshes only the X-ray screens (fix round 1).
 *
 * The sheet is real; only the network, the upload and the toasts are stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/lib/actions/upload', () => ({ uploadFile: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

import { toast } from 'sonner'
import { AddXraySheet } from '@/features/xrays/components/add-xray-sheet'
import { uploadFile } from '@/lib/actions/upload'
import { api } from '@/lib/api-client'
import { queryKeys } from '@/lib/query-keys'
import { browserAsks } from './_browser-asks'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const TYPES = [
  { id: 'type-1', name: 'periapical', displayName: 'Periapical', active: true },
  { id: 'type-2', name: 'panoramic', displayName: 'Panoramic', active: true },
]

let doctors: Array<Record<string, unknown>> = []

beforeEach(() => {
  doctors = [{ id: 'doc-1', user: { name: 'Dr. Mensah' } }]
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path.startsWith('/api/xrays/types')) return { success: true, data: TYPES }
    if (path.startsWith('/api/doctors')) return { success: true, data: doctors }
    if (path.startsWith('/api/patients')) {
      return { success: true, data: [{ id: 'pat-1', name: 'Ama Boateng', patientId: 'P-001' }] }
    }
    return { success: true, data: [] }
  }) as never)
  vi.mocked(uploadFile).mockResolvedValue({ success: true, url: 'https://files.test/bite.png' })
})
afterEach(() => vi.resetAllMocks())

/** The server's answer to a saved X-ray: the record, and `charge` beside it (outside `data`). */
function answerWith(charge: unknown) {
  vi.mocked(api.post).mockResolvedValue({ success: true, data: { id: 'x-1' }, charge } as never)
}

/** Open the sheet, pick the patient and an image; the type and doctor are chosen by the test. */
async function fillIn({ type }: { type?: string } = {}) {
  const user = userEvent.setup()
  const onSaved = vi.fn()
  const view = renderWithRouter(<AddXraySheet open onOpenChange={() => {}} onSaved={onSaved} />)
  // What the save tells the query cache to refetch.
  const invalidate = vi.spyOn(view.queryClient, 'invalidateQueries')

  await user.type(await screen.findByLabelText('Patient *'), 'Ama')
  await user.click(await screen.findByRole('button', { name: /Ama Boateng/ }))
  await user.upload(
    document.getElementById('xray-file') as HTMLInputElement,
    new File(['x'], 'bite.png', { type: 'image/png' })
  )
  if (type) {
    // The label carries the required mark since Task 8.22-B (P2-205), like "Patient *" and "Image *".
    fireEvent.click(screen.getByRole('combobox', { name: 'X-ray type *' }))
    fireEvent.click(await screen.findByRole('option', { name: type }))
  }
  return { user, onSaved, invalidate }
}

async function save(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Save X-ray' }))
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
}

describe('AddXraySheet — what the save tells about the charge', () => {
  it("AddXraySheet shows 'Charged GH₵40.00' / 'Nothing was charged' after save", async () => {
    answerWith({
      charged: true,
      kind: 'invoice',
      invoiceId: 'inv-1',
      invoiceNumber: 'INV-2026-00007',
      amount: 4000,
    })
    const first = await fillIn({ type: 'Periapical' })
    await save(first.user)

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    const said = vi.mocked(toast.success).mock.calls[0][0] as string
    expect(said).toMatch(/^X-ray saved\./)
    expect(said).toContain('Charged GH₵40.00')
    expect(said).toContain('INV-2026-00007')
    expect(toast.warning).not.toHaveBeenCalled()
    expect(first.onSaved).toHaveBeenCalled()
  })

  it('warns that nothing was charged when the chosen type has no price', async () => {
    answerWith({ charged: false, kind: 'skipped', reason: 'no_price' })
    const { user } = await fillIn({ type: 'Panoramic' })
    await save(user)

    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
    const said = vi.mocked(toast.warning).mock.calls[0][0] as string
    expect(said).toMatch(/^X-ray saved\. Nothing was charged/)
    expect(said).toMatch(/administrator must price it/i)
    expect(toast.success).not.toHaveBeenCalled()
  })

  // Task 8.22-B (P2-205): the type is required, so this sheet can no longer save an X-ray with none (the
  // old test saved one and read a "choose the type" warning, a sentence that is gone). What is pinned
  // here is that nothing is sent without a type (`add-xray-sheet-type-required.test.tsx` has the rest).
  it('saves nothing when no type was chosen: Save X-ray is off, so no X-ray is left unpriced', async () => {
    const { user } = await fillIn()

    expect(screen.getByRole('button', { name: 'Save X-ray' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Save X-ray' }))

    expect(api.post).not.toHaveBeenCalled()
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('warns when the charge itself failed (the server answered charge: null)', async () => {
    answerWith(null)
    const { user } = await fillIn({ type: 'Periapical' })
    await save(user)

    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
    expect(vi.mocked(toast.warning).mock.calls[0][0]).toMatch(/^X-ray saved\./)
    expect(vi.mocked(toast.warning).mock.calls[0][0]).toMatch(/could not be charged/i)
  })

  it('only says the X-ray was saved when the answer carries no charge field at all: no claim about money', async () => {
    vi.mocked(api.post).mockResolvedValue({ success: true, data: { id: 'x-1' } } as never)
    const { user } = await fillIn({ type: 'Periapical' })
    await save(user)

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('X-ray saved'))
    expect(toast.warning).not.toHaveBeenCalled()
  })
})

describe('AddXraySheet — what a save refreshes', () => {
  const xrays = { queryKey: queryKeys.xrays.all }
  const ledger = { queryKey: queryKeys.patients.balance('pat-1') }
  const invoices = { queryKey: queryKeys.invoices.all }

  it("a charged save also refreshes the patient's ledger and the invoice lists", async () => {
    answerWith({
      charged: true,
      kind: 'invoice',
      invoiceId: 'inv-1',
      invoiceNumber: 'INV-2026-00007',
      amount: 4000,
    })
    const { user, invalidate } = await fillIn({ type: 'Periapical' })
    await save(user)

    // The new invoice is on the patient's account: the ledger tab and the "already has unpaid
    // invoices" notice (one cache entry per patient) and the invoice lists are out of date.
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith(ledger))
    expect(invalidate).toHaveBeenCalledWith(invoices)
    expect(invalidate).toHaveBeenCalledWith(xrays)
  })

  it.each([
    ['nothing was charged (no price)', { charged: false, kind: 'skipped', reason: 'no_price' }],
    ['the charge itself failed', null],
    ['the answer carries no charge at all', undefined],
  ])('a save where %s refreshes only the X-ray screens', async (_what, charge) => {
    answerWith(charge)
    const { user, invalidate } = await fillIn({ type: 'Periapical' })
    await save(user)

    await waitFor(() => expect(invalidate).toHaveBeenCalledWith(xrays))
    expect(invalidate).not.toHaveBeenCalledWith(ledger)
    expect(invalidate).not.toHaveBeenCalledWith(invoices)
  })
})

describe('AddXraySheet — "Taken by"', () => {
  it("Taken by lists 'Dr. Mensah' from user.name; choosing it saves 'Doctor: Dr. Mensah', never an id", async () => {
    answerWith({ charged: false, kind: 'skipped', reason: 'no_price' })
    const { user } = await fillIn({ type: 'Periapical' })

    fireEvent.click(screen.getByRole('combobox', { name: 'Taken by' }))
    expect(await screen.findByRole('option', { name: 'Dr. Mensah' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: 'Dr. Mensah' }))
    await save(user)

    const payload = vi.mocked(api.post).mock.calls[0][1] as Record<string, unknown>
    expect(payload.notes).toBe('Doctor: Dr. Mensah')
    expect(String(payload.notes)).not.toContain('doc-1')
  })

  it('keeps the typed notes and puts the doctor on a line of their own', async () => {
    answerWith({ charged: false, kind: 'skipped', reason: 'no_price' })
    const { user } = await fillIn({ type: 'Periapical' })
    await user.type(screen.getByLabelText('Notes'), 'Upper left molar')
    fireEvent.click(screen.getByRole('combobox', { name: 'Taken by' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Dr. Mensah' }))
    await save(user)

    expect((vi.mocked(api.post).mock.calls[0][1] as Record<string, unknown>).notes).toBe(
      'Upper left molar\nDoctor: Dr. Mensah'
    )
  })

  it('lists a doctor with no name as "Unknown doctor" and saves no doctor at all, never the id', async () => {
    doctors = [{ id: 'doc-9' }]
    answerWith({ charged: false, kind: 'skipped', reason: 'no_price' })
    const { user } = await fillIn({ type: 'Periapical' })

    fireEvent.click(screen.getByRole('combobox', { name: 'Taken by' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Unknown doctor' }))
    await save(user)

    const payload = vi.mocked(api.post).mock.calls[0][1] as Record<string, unknown>
    expect(payload.notes).toBeNull()
  })

  it("falls back to the row's own name when a doctor row carries one there", async () => {
    doctors = [{ id: 'doc-2', name: 'Dr. Owusu' }]
    answerWith({ charged: false, kind: 'skipped', reason: 'no_price' })
    const { user } = await fillIn({ type: 'Periapical' })

    fireEvent.click(screen.getByRole('combobox', { name: 'Taken by' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Dr. Owusu' }))
    await save(user)

    expect((vi.mocked(api.post).mock.calls[0][1] as Record<string, unknown>).notes).toBe(
      'Doctor: Dr. Owusu'
    )
  })
})

// Task 8.13 — the sheet starts with today's date in its "Captured on" box (the form's own seed) and no
// patient is preset: the sheet always searches for one. Neither the date nor the lists loading is work,
// so an untouched sheet closes without a question and the browser does not ask.
describe('AddXraySheet — the leave-page prompt (Task 8.13)', () => {
  it('a seeded date or preset patient does not arm the guard', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    renderWithRouter(<AddXraySheet open onOpenChange={onOpenChange} />)

    expect(await screen.findByLabelText('Captured on')).not.toHaveValue('')
    await screen.findByRole('combobox', { name: 'X-ray type *' })
    expect(browserAsks()).toBe(false)

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument()
  })

  it('a note typed is work: the browser asks, and so does Cancel', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    renderWithRouter(<AddXraySheet open onOpenChange={onOpenChange} />)

    await user.type(await screen.findByLabelText('Notes'), 'Upper left molar')
    expect(browserAsks()).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })
})
