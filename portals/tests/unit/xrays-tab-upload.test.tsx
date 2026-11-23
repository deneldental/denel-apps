/**
 * Task 8.4 (P2-13, P2-14) — uploading an X-ray from a patient's record (the X-rays tab).
 *
 * Like the Add X-ray sheet, the tab threw away the charge the server answered with, and refetched only
 * the patient's X-rays and the list, never the "X-rays today" count. A charged upload also raised an
 * invoice, so the patient's ledger and the invoice lists are refetched too; an upload that charged
 * nothing refreshes only the X-ray screens (fix round 1).
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/lib/actions/upload', () => ({ uploadFile: vi.fn() }))
vi.mock('@/features/clinical/use-clinical-preferences', () => ({
  useToothNotation: () => ({ toothLabel: (n: number) => String(n) }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

import { toast } from 'sonner'
import { XraysTab } from '@/features/xrays/components/xrays-tab'
import { uploadFile } from '@/lib/actions/upload'
import { api } from '@/lib/api-client'
import { queryKeys } from '@/lib/query-keys'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const TYPES = [{ id: 'type-1', name: 'periapical', displayName: 'Periapical', active: true }]

beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path.startsWith('/api/xrays/types')) return { success: true, data: TYPES }
    return { success: true, data: [] }
  }) as never)
  vi.mocked(uploadFile).mockResolvedValue({ success: true, url: 'https://files.test/bite.png' })
})
afterEach(() => vi.resetAllMocks())

/** Open the upload dialog with an image chosen and the type picked (or not), then press Upload. */
async function upload({ type }: { type?: string } = {}) {
  const user = userEvent.setup()
  const view = renderWithRouter(<XraysTab patientId="pat-1" />)
  const invalidate = vi.spyOn(view.queryClient, 'invalidateQueries')
  const input = (
    await screen.findByRole('button', { name: /upload x-ray/i })
  ).parentElement?.querySelector('input[type="file"]') as HTMLInputElement
  await user.upload(input, new File(['x'], 'bite.png', { type: 'image/png' }))
  if (type) {
    fireEvent.click(await screen.findByRole('combobox'))
    fireEvent.click(await screen.findByRole('option', { name: type }))
  }
  await user.click(screen.getByRole('button', { name: 'Upload' }))
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
  return { invalidate }
}

describe('XraysTab — upload', () => {
  it('says what was charged, naming the amount and the invoice', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: true,
      data: { id: 'x-1' },
      charge: {
        charged: true,
        kind: 'invoice',
        invoiceId: 'inv-1',
        invoiceNumber: 'INV-2026-00007',
        amount: 4000,
      },
    } as never)

    await upload({ type: 'Periapical' })

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    const said = vi.mocked(toast.success).mock.calls[0][0] as string
    expect(said).toMatch(/^X-ray uploaded\./)
    expect(said).toContain('Charged GH₵40.00')
    expect(said).toContain('INV-2026-00007')
  })

  it('warns that nothing was charged when no type was chosen', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: true,
      data: { id: 'x-1' },
      charge: { charged: false, kind: 'skipped', reason: 'no_price' },
    } as never)

    await upload()

    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
    const said = vi.mocked(toast.warning).mock.calls[0][0] as string
    expect(said).toMatch(/^X-ray uploaded\. Nothing was charged/)
    expect(said).toMatch(/choose the type/i)
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('refetches everything under X-rays, the "X-rays today" count included', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: true,
      data: { id: 'x-1' },
      charge: null,
    } as never)

    const { invalidate } = await upload({ type: 'Periapical' })

    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: queryKeys.xrays.all })
      )
    )
  })

  it("a charged upload also refreshes the patient's ledger and the invoice lists", async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: true,
      data: { id: 'x-1' },
      charge: {
        charged: true,
        kind: 'invoice',
        invoiceId: 'inv-1',
        invoiceNumber: 'INV-2026-00007',
        amount: 4000,
      },
    } as never)

    const { invalidate } = await upload({ type: 'Periapical' })

    // The ledger tab and the "already has unpaid invoices" notice share one cache entry per patient.
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.balance('pat-1') })
    )
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.invoices.all })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.xrays.all })
  })

  it.each([
    ['nothing was charged (no price)', { charged: false, kind: 'skipped', reason: 'no_price' }],
    ['the charge itself failed', null],
    ['the answer carries no charge at all', undefined],
  ])('an upload where %s refreshes only the X-ray screens', async (_what, charge) => {
    vi.mocked(api.post).mockResolvedValue({ success: true, data: { id: 'x-1' }, charge } as never)

    const { invalidate } = await upload({ type: 'Periapical' })

    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.xrays.all }))
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.patients.balance('pat-1') })
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.invoices.all })
  })

  it('shows the server’s own words when the upload is refused, and no charge', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: false,
      error: 'patientId and imageUrl required',
    } as never)

    await upload({ type: 'Periapical' })

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('patientId and imageUrl required'))
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('deleting an X-ray refetches everything under X-rays too', async () => {
    const user = userEvent.setup()
    vi.mocked(api.get).mockImplementation((async (path: string) => {
      if (path.startsWith('/api/xrays/types')) return { success: true, data: TYPES }
      if (path.startsWith('/api/xrays/patient/')) {
        return {
          success: true,
          data: [
            {
              id: 'x-1',
              patientId: 'pat-1',
              xrayTypeId: 'type-1',
              origin: 'internal',
              toothNumber: null,
              imageUrl: 'https://files.test/bite.png',
              thumbnailUrl: null,
              uploadedAt: '2026-11-12T10:00:00.000Z',
              type: TYPES[0],
            },
          ],
        }
      }
      return { success: true, data: [] }
    }) as never)
    vi.mocked(api.delete).mockResolvedValue({ success: true } as never)
    const view = renderWithRouter(<XraysTab patientId="pat-1" />)
    const invalidate = vi.spyOn(view.queryClient, 'invalidateQueries')

    // The trash button only shows on hover, but it is on the page; it carries no name of its own.
    await screen.findByAltText('Periapical')
    await user.click(document.querySelector('button.bg-destructive') as HTMLElement)
    await user.click(await screen.findByRole('button', { name: 'Delete' }))

    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/api/xrays/x-1'))
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: queryKeys.xrays.all })
      )
    )
  })
})
