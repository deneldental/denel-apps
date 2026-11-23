/**
 * Task 8.7, fix round 1 (review M1) — a lab case saved while the accounting month is closed says so.
 *
 * The server saves the case and answers with a `warning` when a closed (or not yet opened) accounting
 * month stopped the lab's cost from reaching the books. The portal used to ignore it: the person saw
 * only "Lab case updated" and the cost was missing from the books without a word. Every place that
 * saves a case now shows the warning as a warning: the case form (new or edit), the case page's
 * "Save updates" and the case dialog's status buttons. A save with no warning shows none.
 *
 * The screens are real; only the network and the toasts are stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/features/clinical/use-clinical-preferences', () => ({
  useClinicalPreferences: () => ({ charting: { defaultLabTurnaroundDays: 7 } }),
}))
vi.mock('@/lib/permissions-context', () => ({ useCan: () => true }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { toast } from 'sonner'
import { LabCaseDetailDialog } from '@/features/labs/components/lab-case-detail-dialog'
import { LabCaseFormDialog } from '@/features/labs/components/lab-case-form-dialog'
import LabCaseDetailPage from '@/features/labs/pages/case-detail'
import type { LabCase } from '@/features/labs/types'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const WARNING =
  "The case is cancelled, but the lab's cost is still on the books because the accounting month is closed or not open yet. It is taken back when the cancellation is saved again once the month is open."

const CATALOG = [
  {
    baseServiceId: 'base-1',
    name: 'Crown',
    unitType: 'per_tooth',
    scope: { name: 'tooth', displayName: 'Tooth', quantityMode: 'multi' },
    standardTurnaroundDays: 7,
    category: null,
    offerings: [
      {
        serviceId: 'off-priced',
        vendorId: 'v-1',
        vendorName: 'Priced Lab',
        vendorType: 'external',
        regularCost: 40000,
        clinicPrice: 90000,
        regularTurnaroundDays: 5,
        expressOptions: [],
      },
    ],
  },
]

const STAGES = [
  {
    id: 's1',
    name: 'sent',
    displayName: 'Dispatched',
    sortOrder: 2,
    color: null,
    isActive: true,
    smsTemplate: null,
  },
  {
    id: 's2',
    name: 'cancelled',
    displayName: 'Cancelled',
    sortOrder: 9,
    color: null,
    isActive: true,
    smsTemplate: null,
  },
]

/** The case as the case page and the case dialog read it. */
const CASE = {
  id: 'c-1',
  caseNumber: 'LC-000041',
  serviceName: 'Zirconia crown',
  status: 'sent',
  notes: null,
  delayReason: null,
  expectedReturn: null,
  patientId: 'p-1',
  patient: { id: 'p-1', name: 'Ama Mensah', phone: null },
  vendor: { id: 'v-1', name: 'Priced Lab', type: 'external' },
  units: [{ label: 'Tooth 1', cost: 40000 }],
  photos: [],
}

beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path.startsWith('/api/labs/service-catalog')) return { success: true, data: CATALOG }
    if (path.startsWith('/api/doctors')) {
      return { success: true, data: [{ id: 'doc-1', user: { name: 'Dr. Mensah' } }] }
    }
    if (path === '/api/labs/cases/c-1') return { success: true, data: CASE }
    if (path.includes('/status-history')) return { success: true, data: [], total: 0 }
    if (path.startsWith('/api/labs/case-statuses')) return { success: true, data: STAGES }
    return { success: true, data: [] }
  }) as never)
})
afterEach(() => vi.resetAllMocks())

/** What the server answers to a save: the case, and (when a closed month stopped the books) a warning. */
const saved = (warning?: string) =>
  ({ success: true, data: { id: 'c-1' }, ...(warning ? { warning } : {}) }) as never

describe('the case form', () => {
  const editable = {
    id: 'c-1',
    caseNumber: 'LC-000041',
    domain: 'internal',
    patientId: 'p-1',
    patient: { id: 'p-1', name: 'Ama Mensah' },
    vendorId: 'v-1',
    serviceId: 'off-priced',
    serviceName: 'Crown',
    status: 'draft',
    expressOptionId: null,
    units: [{ label: 'Tooth 1', cost: 40000 }],
    labCost: 40000,
    patientCharge: 90000,
    assignedDoctorId: 'doc-1',
    expectedReturn: '2026-12-01T00:00:00.000Z',
    notes: null,
  } as unknown as LabCase

  async function saveEdit(answer: unknown) {
    vi.mocked(api.patch).mockResolvedValue(answer as never)
    const onSaved = vi.fn()
    renderWithRouter(
      <LabCaseFormDialog
        open
        onOpenChange={() => {}}
        vendors={[]}
        initialCase={editable}
        onSaved={onSaved}
      />
    )
    const save = await screen.findByRole('button', { name: /save changes/i })
    await waitFor(() => expect(screen.getByDisplayValue('Tooth 1')).toBeInTheDocument())
    fireEvent.click(save)
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
  }

  it('shows the warning of a save as a warning, beside the success', async () => {
    await saveEdit(saved(WARNING))

    expect(toast.success).toHaveBeenCalledWith('Lab case updated')
    expect(toast.warning).toHaveBeenCalledWith(WARNING)
  })

  it('shows no warning when the server sent none', async () => {
    await saveEdit(saved())

    expect(toast.success).toHaveBeenCalledWith('Lab case updated')
    expect(toast.warning).not.toHaveBeenCalled()
  })
})

describe('the case page', () => {
  async function saveNotes(answer: unknown) {
    vi.mocked(api.patch).mockResolvedValue(answer as never)
    const user = userEvent.setup()
    renderWithRouter(
      <Routes>
        <Route path="/labs/cases/:id" element={<LabCaseDetailPage />} />
      </Routes>,
      { initialRoute: '/labs/cases/c-1' }
    )
    const notes = await screen.findByPlaceholderText(/add internal notes/i)
    await user.type(notes, 'Shade A3')
    fireEvent.click(screen.getByRole('button', { name: /save updates/i }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Submitted successfully'))
  }

  it('Save updates shows the warning of the save as a warning', async () => {
    await saveNotes(saved(WARNING))

    expect(toast.warning).toHaveBeenCalledWith(WARNING)
  })

  it('Save updates shows no warning when the server sent none', async () => {
    await saveNotes(saved())

    expect(toast.warning).not.toHaveBeenCalled()
  })
})

describe('the case dialog', () => {
  async function cancelCase(answer: unknown) {
    vi.mocked(api.patch).mockResolvedValue(answer as never)
    const onChanged = vi.fn()
    renderWithRouter(<LabCaseDetailDialog caseId="c-1" onClose={() => {}} onChanged={onChanged} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelled' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
  }

  it('a status button shows the warning of the save as a warning, beside the success', async () => {
    await cancelCase(saved(WARNING))

    expect(api.patch).toHaveBeenCalledWith('/api/labs/cases/c-1', { status: 'cancelled' })
    expect(toast.success).toHaveBeenCalledWith('Moved to Cancelled')
    expect(toast.warning).toHaveBeenCalledWith(WARNING)
  })

  it('a status button shows no warning when the server sent none', async () => {
    await cancelCase(saved())

    expect(toast.success).toHaveBeenCalledWith('Moved to Cancelled')
    expect(toast.warning).not.toHaveBeenCalled()
  })
})
