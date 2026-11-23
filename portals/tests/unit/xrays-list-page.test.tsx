/**
 * Task 8.4 (P2-14) — the X-rays list page.
 *
 * - "X-rays today" is its own query, keyed `['xrays', 'today-count', date]`. Saving an X-ray refetched
 *   only the list, so the counter stayed at 0 until the page was reloaded.
 * - The Add X-ray sheet sends `capturedAt` as the LOCAL MIDNIGHT of the chosen day, and the list printed
 *   that instant's time, so every row read "12:00 AM". The row shows the date taken and, as its own
 *   line, the time the X-ray was added (`uploadedAt`).
 *
 * The pages are real; only the network, the upload and the toasts are stubbed.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/lib/actions/upload', () => ({ uploadFile: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

import XrayDetailPage from '@/features/xrays/pages/detail'
import XraysListPage from '@/features/xrays/pages/index'
import { uploadFile } from '@/lib/actions/upload'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const TYPES = [{ id: 'type-1', name: 'periapical', displayName: 'Periapical', active: true }]

/** How many X-rays "today" the server counts; the save below raises it. */
let todayTotal = 0
let rows: Array<Record<string, unknown>> = []

beforeEach(() => {
  todayTotal = 0
  rows = []
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path.startsWith('/api/xrays/types')) return { success: true, data: TYPES }
    if (path.startsWith('/api/xrays?')) {
      // The counter asks for one row (`limit=1`) and reads only the total; the table asks for a page.
      return path.includes('limit=1&')
        ? { success: true, data: [], total: todayTotal }
        : { success: true, data: rows, total: rows.length }
    }
    if (path.startsWith('/api/doctors')) return { success: true, data: [] }
    if (path.startsWith('/api/patients')) {
      return { success: true, data: [{ id: 'pat-1', name: 'Ama Boateng', patientId: 'P-001' }] }
    }
    return { success: true, data: [] }
  }) as never)
  vi.mocked(uploadFile).mockResolvedValue({ success: true, url: 'https://files.test/bite.png' })
})
afterEach(() => vi.resetAllMocks())

const counterRequests = () =>
  vi
    .mocked(api.get)
    .mock.calls.map(([path]) => String(path))
    .filter((path) => path.startsWith('/api/xrays?') && path.includes('limit=1&'))

/** What "X-rays today" shows: the number under the heading. */
const todayShown = () => screen.getByText('X-rays today').nextElementSibling?.textContent

describe('XraysListPage — "X-rays today"', () => {
  it('after the sheet saves, the today-count query is requested again', async () => {
    const user = userEvent.setup()
    renderWithRouter(<XraysListPage />)
    await waitFor(() => expect(todayShown()).toBe('0'))
    expect(counterRequests()).toHaveLength(1)

    // The server now counts the X-ray that is about to be saved.
    vi.mocked(api.post).mockImplementation((async () => {
      todayTotal = 1
      return { success: true, data: { id: 'x-1' }, charge: null }
    }) as never)

    await user.click(screen.getByRole('button', { name: /add new x-ray/i }))
    await user.type(await screen.findByLabelText('Patient *'), 'Ama')
    await user.click(await screen.findByRole('button', { name: /Ama Boateng/ }))
    await user.upload(
      document.getElementById('xray-file') as HTMLInputElement,
      new File(['x'], 'bite.png', { type: 'image/png' })
    )
    await user.click(screen.getByRole('button', { name: 'Save X-ray' }))

    await waitFor(() => expect(counterRequests().length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(todayShown()).toBe('1'))
  })
})

describe('X-ray dates', () => {
  // The Add X-ray sheet sends the chosen day at local midnight; the X-ray was added at 2:05 PM.
  const record = {
    id: 'x-1',
    patientId: 'pat-1',
    xrayTypeId: 'type-1',
    origin: 'internal',
    imageUrl: 'https://files.test/bite.png',
    capturedAt: new Date(2026, 10, 12, 0, 0, 0).toISOString(),
    uploadedAt: new Date(2026, 10, 12, 14, 5, 0).toISOString(),
    notes: null,
    type: { id: 'type-1', name: 'periapical', displayName: 'Periapical' },
    patient: { id: 'pat-1', name: 'Ama Boateng' },
  }

  it('a row captured at midnight shows its date and the upload time, not 12:00 AM', async () => {
    rows = [record]
    renderWithRouter(<XraysListPage />)

    const row = (await screen.findByText('Ama Boateng')).closest('tr') as HTMLElement
    expect(within(row).getByText(/Nov 12, 2026/)).toBeInTheDocument()
    expect(within(row).getByText('Added 2:05 PM')).toBeInTheDocument()
    expect(within(row).queryByText(/12:00 AM/)).toBeNull()
  })

  it('an older row with no capture date shows the day it was added and when', async () => {
    rows = [{ ...record, capturedAt: null }]
    renderWithRouter(<XraysListPage />)

    const row = (await screen.findByText('Ama Boateng')).closest('tr') as HTMLElement
    expect(within(row).getByText(/Nov 12, 2026/)).toBeInTheDocument()
    expect(within(row).getByText('Added 2:05 PM')).toBeInTheDocument()
  })

  it('the X-ray page shows the same: the date taken and, apart from it, when it was added', async () => {
    vi.mocked(api.get).mockImplementation((async (path: string) => {
      if (path === '/api/xrays/x-1') return { success: true, data: record }
      return { success: true, data: [] }
    }) as never)
    renderWithRouter(
      <Routes>
        <Route path="/xrays/:id" element={<XrayDetailPage />} />
      </Routes>,
      { initialRoute: '/xrays/x-1' }
    )

    const header = await screen.findByRole('heading', { name: 'Periapical' })
    const line = header.nextElementSibling as HTMLElement
    expect(line).toHaveTextContent(/Nov 12, 2026/)
    expect(line).toHaveTextContent('Added 2:05 PM')
    expect(line).not.toHaveTextContent('12:00 AM')
  })
})
