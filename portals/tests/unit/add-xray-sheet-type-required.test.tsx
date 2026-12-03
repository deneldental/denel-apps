/**
 * Task 8.22-B (P2-205) — the Add X-ray sheet no longer saves an X-ray with no X-ray type.
 *
 * Seen in the chapter 3 review: the sheet marked only Patient and Image as required, and "Save X-ray" was
 * enabled without a type. An X-ray with no type is charged nothing (the price comes from the one service
 * linked to its type), the X-ray's page has no way to add a type afterwards, and a service linked to an
 * X-ray type is not offered in any manual billing screen, so the money was simply lost. The type is now
 * required: marked like Patient and Image, Save stays off until one is chosen, and a clinic with no X-ray
 * types is told where to add them. The server route is unchanged (the kiosk may still send no type).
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

import { AddXraySheet } from '@/features/xrays/components/add-xray-sheet'
import { uploadFile } from '@/lib/actions/upload'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const TYPES = [
  { id: 'type-1', name: 'periapical', displayName: 'Periapical', active: true },
  { id: 'type-2', name: 'panoramic', displayName: 'Panoramic', active: true },
]
const NO_TYPES_SENTENCE =
  'No X-ray types yet. Ask an administrator to add them in Settings → Imaging → X-ray Types.'

/** What `GET /api/xrays/types` answers in the test; a function so a test can change it. */
let typesAnswer: () => Promise<unknown>

beforeEach(() => {
  typesAnswer = async () => ({ success: true, data: TYPES })
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path.startsWith('/api/xrays/types')) return typesAnswer()
    if (path.startsWith('/api/doctors')) return { success: true, data: [] }
    if (path.startsWith('/api/patients')) {
      return { success: true, data: [{ id: 'pat-1', name: 'Ama Boateng', patientId: 'P-001' }] }
    }
    return { success: true, data: [] }
  }) as never)
  vi.mocked(uploadFile).mockResolvedValue({ success: true, url: 'https://files.test/bite.png' })
  vi.mocked(api.post).mockResolvedValue({
    success: true,
    data: { id: 'x-1' },
    charge: { charged: true, kind: 'invoice', invoiceNumber: 'INV-2026-00007', amount: 4000 },
  } as never)
})
afterEach(() => vi.resetAllMocks())

/** The type box, by its id, so the behaviour tests below do not depend on its label's wording. */
const typeBox = () => document.getElementById('xray-type') as HTMLElement
const saveButton = () => screen.getByRole('button', { name: 'Save X-ray' })

/** Open the sheet and give it a patient and an image; the type is left to the test. */
async function fillIn() {
  const user = userEvent.setup()
  renderWithRouter(<AddXraySheet open onOpenChange={() => {}} />)
  await user.type(await screen.findByLabelText('Patient *'), 'Ama')
  await user.click(await screen.findByRole('button', { name: /Ama Boateng/ }))
  await user.upload(
    document.getElementById('xray-file') as HTMLInputElement,
    new File(['x'], 'bite.png', { type: 'image/png' })
  )
  return user
}

async function choose(name: string) {
  fireEvent.click(typeBox())
  fireEvent.click(await screen.findByRole('option', { name }))
}

describe('Save X-ray needs a type', () => {
  it('with a patient and an image but no type it is disabled, and pressing it sends nothing', async () => {
    const user = await fillIn()

    expect(saveButton()).toBeDisabled()
    await user.click(saveButton())

    expect(api.post).not.toHaveBeenCalled()
    // And no image was stored for an X-ray that cannot be saved.
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it('choosing a type enables it, and the request carries the type id', async () => {
    const user = await fillIn()
    expect(saveButton()).toBeDisabled()

    await choose('Periapical')
    expect(saveButton()).toBeEnabled()
    await user.click(saveButton())

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.post).mock.calls[0][1]).toMatchObject({
      patientId: 'pat-1',
      xrayTypeId: 'type-1',
    })
  })

  it('a type alone is not enough: the patient and the image are still needed', async () => {
    const user = userEvent.setup()
    renderWithRouter(<AddXraySheet open onOpenChange={() => {}} />)
    await screen.findByLabelText('Patient *')

    await choose('Panoramic')

    expect(saveButton()).toBeDisabled()
    await user.click(saveButton())
    expect(api.post).not.toHaveBeenCalled()
  })
})

describe('the type box is marked as required', () => {
  it('its label carries the same asterisk as Patient and Image', async () => {
    renderWithRouter(<AddXraySheet open onOpenChange={() => {}} />)

    expect(await screen.findByText('Patient *')).toBeInTheDocument()
    expect(screen.getByText('Image *')).toBeInTheDocument()
    expect(screen.getByText('X-ray type *')).toBeInTheDocument()
    // The label names its box: the box is found by it.
    expect(screen.getByRole('combobox', { name: 'X-ray type *' })).toBe(typeBox())
  })

  it('says where the price comes from', async () => {
    renderWithRouter(<AddXraySheet open onOpenChange={() => {}} />)

    expect(await screen.findByText('The price comes from the type.')).toBeInTheDocument()
    expect(screen.queryByText(NO_TYPES_SENTENCE)).not.toBeInTheDocument()
  })
})

describe('a clinic with no X-ray types', () => {
  it('says where to add them, and Save X-ray stays disabled', async () => {
    typesAnswer = async () => ({ success: true, data: [] })
    const user = await fillIn()

    expect(await screen.findByText(NO_TYPES_SENTENCE)).toBeInTheDocument()
    expect(screen.queryByText('The price comes from the type.')).not.toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
    await user.click(saveButton())
    expect(api.post).not.toHaveBeenCalled()
  })

  it('counts only types that are switched on: all of them off is the same sentence', async () => {
    typesAnswer = async () => ({
      success: true,
      data: TYPES.map((t) => ({ ...t, active: false })),
    })
    await fillIn()

    expect(await screen.findByText(NO_TYPES_SENTENCE)).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
  })

  it('does not say it while the types are still being read', async () => {
    typesAnswer = () => new Promise(() => {})
    await fillIn()

    expect(screen.getByText('The price comes from the type.')).toBeInTheDocument()
    expect(screen.queryByText(NO_TYPES_SENTENCE)).not.toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
  })

  it('says the types could not be read, never that there are none, and tries again on request', async () => {
    typesAnswer = async () => ({ success: false, error: 'Network down' })
    const user = await fillIn()

    expect(await screen.findByText('Could not load the X-ray types.')).toBeInTheDocument()
    expect(screen.queryByText(NO_TYPES_SENTENCE)).not.toBeInTheDocument()
    expect(saveButton()).toBeDisabled()

    typesAnswer = async () => ({ success: true, data: TYPES })
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    await waitFor(() => expect(screen.queryByText('Could not load the X-ray types.')).toBeNull())
    await choose('Periapical')
    expect(saveButton()).toBeEnabled()
  })
})

// Task 8.22-B fix round 2 (M-2): the dropdown's "No types configured" item said there were no types while
// the list was still being read or could not be read, against the field's own rule never to say "none"
// when the answer is not known. It is drawn only for a list that came back empty.
describe('the "No types configured" item in the dropdown', () => {
  const NONE = 'No types configured'

  it('is drawn when the list came back empty', async () => {
    typesAnswer = async () => ({ success: true, data: [] })
    await fillIn()
    await screen.findByText(NO_TYPES_SENTENCE)

    fireEvent.click(typeBox())

    expect(await screen.findByRole('option', { name: NONE })).toBeInTheDocument()
  })

  it('is not drawn while the types are still being read', async () => {
    typesAnswer = () => new Promise(() => {})
    await fillIn()

    fireEvent.click(typeBox())

    await screen.findByRole('listbox')
    expect(screen.queryByRole('option', { name: NONE })).not.toBeInTheDocument()
  })

  it('is not drawn when the types could not be read', async () => {
    typesAnswer = async () => ({ success: false, error: 'Network down' })
    await fillIn()
    await screen.findByText('Could not load the X-ray types.')

    fireEvent.click(typeBox())

    await screen.findByRole('listbox')
    expect(screen.queryByRole('option', { name: NONE })).not.toBeInTheDocument()
  })

  it('is not drawn when there are types to choose', async () => {
    await fillIn()

    fireEvent.click(typeBox())

    expect(await screen.findByRole('option', { name: 'Periapical' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: NONE })).not.toBeInTheDocument()
  })
})
