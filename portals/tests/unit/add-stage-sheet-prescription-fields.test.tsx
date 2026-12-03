/**
 * Task 8.22-F-4 and F-5(a) (P2-230, P2-231) — two small things on the prescription form.
 *
 *  - Editing a saved prescription changes the paper, not the stock: stock is taken only when a prescription is first
 *    saved (`POST /:id/stages`; the `PATCH` changes none). The Edit sheet showed Quantity to dispense, editable,
 *    and said nothing, so a doctor who corrected a wrong quantity believed the Catalog followed. Under the box of
 *    an inventory-linked drug the Edit sheet now says "Changing the quantity here does not change the stock."
 *  - The number box of Dosage was too narrow for a three-digit dose: "500" read "50C" under the browser's own
 *    spin arrows. It is wide enough for four digits.
 *
 * The sheet is real. The network is stubbed; `react-odontogram` is a stand-in.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

vi.mock('react-odontogram', () => ({ Odontogram: () => null }))
vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('@/lib/actions/items', () => ({ getItems: vi.fn() }))
vi.mock('@/lib/actions/services', () => ({
  getServices: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({ isAdmin: true, isLoading: false }),
}))

import { AddStageSheet } from '@/features/patient-cases/components/add-stage-sheet'
import type { CaseStage } from '@/features/patient-cases/components/case-detail-sheet'
import { getItems } from '@/lib/actions/items'
import { api } from '@/lib/api-client'

const HINT = 'Changing the quantity here does not change the stock.'

const INVENTORY = [
  { id: 'item-2', name: 'Amoxicillin 500mg', sku: 'AMOX-500', stockQuantity: 15, unit: 'cap' },
]

beforeAll(installRadixPolyfills)
beforeEach(() => {
  vi.mocked(getItems).mockResolvedValue({ success: true, data: INVENTORY } as never)
  vi.mocked(api.get).mockImplementation((async (path: string) => ({
    success: true,
    data: path.startsWith('/api/lookups/') ? [] : null,
  })) as never)
})
afterEach(() => vi.resetAllMocks())

const quantityBox = () => screen.getByLabelText('Quantity to dispense') as HTMLInputElement
/** What sits under the Quantity box: its own wrapper, where its warnings and hints are drawn. */
const underQuantity = () => quantityBox().parentElement as HTMLElement

/** A saved prescription with one drug, linked to an inventory item or typed by hand. */
function saved(inventoryItemId: string | null): CaseStage {
  return {
    id: 'stage-1',
    caseId: 'case-1',
    stageType: 'prescription',
    visitDate: '2026-11-10',
    planItemId: null,
    createdAt: '2026-11-10T09:05:00.000Z',
    createdBy: { id: 'u-1', name: 'Dr Mensah' },
    data: {
      medications: [
        {
          medication: 'Amoxicillin 500mg',
          inventoryItemId,
          dosage: '500mg',
          frequency: 'Twice daily',
          duration: '5',
          quantity: 10,
        },
      ],
    },
  }
}

async function openEdit(inventoryItemId: string | null) {
  renderWithRouter(
    <AddStageSheet
      caseId="case-1"
      patientId="pat-1"
      open
      onOpenChange={vi.fn()}
      isOrtho={false}
      editStage={saved(inventoryItemId)}
      onSuccess={vi.fn()}
    />
  )
  await screen.findByText('Edit stage')
  await waitFor(() => expect(quantityBox().value).toBe('10'))
  // Give the inventory read time to land: the hint must not depend on it.
  await waitFor(() => expect(getItems).toHaveBeenCalled())
}

async function openNewPrescriptionForm() {
  renderWithRouter(
    <AddStageSheet
      caseId="case-1"
      patientId="pat-1"
      open
      onOpenChange={vi.fn()}
      isOrtho={false}
      onSuccess={vi.fn()}
    />
  )
  fireEvent.click(
    await screen.findByRole('button', { name: /^Prescription Prescriptions dispensed/ })
  )
  await screen.findByPlaceholderText('Search Prescriptions or type a new drug name')
}

describe('Editing a saved prescription says it does not change the stock (P2-230)', () => {
  it('an inventory-linked drug: the line is under the Quantity box', async () => {
    await openEdit('item-2')

    expect(within(underQuantity()).getByText(HINT)).toBeInTheDocument()
    // One line, and only that one.
    expect(screen.getAllByText(HINT)).toHaveLength(1)
  })

  it('a drug typed by hand takes no stock, so the Edit sheet says nothing about it', async () => {
    await openEdit(null)

    expect(screen.queryByText(HINT)).not.toBeInTheDocument()
    expect(screen.queryByText(/does not change the stock/i)).not.toBeInTheDocument()
  })

  it('the New sheet takes stock when it saves, so it never says this, linked drug or not', async () => {
    await openNewPrescriptionForm()
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()

    // Pick the inventory drug: its box says saving takes stock, and the line is still absent.
    const drugBox = screen.getByPlaceholderText('Search Prescriptions or type a new drug name')
    fireEvent.focus(drugBox)
    fireEvent.click(await screen.findByRole('button', { name: /Amoxicillin 500mg/ }))
    await waitFor(() => expect(quantityBox().value).toBe('1'))

    expect(screen.queryByText(HINT)).not.toBeInTheDocument()
    expect(quantityBox().title).toMatch(
      /also taken from inventory when this prescription is saved/i
    )
  })

  it('saving the edit is still allowed, and the line does not stand in its way', async () => {
    vi.mocked(api.patch).mockResolvedValue({ success: true, data: { id: 'stage-1' } } as never)
    await openEdit('item-2')

    fireEvent.click(screen.getByRole('button', { name: 'Update stage' }))

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
  })
})

describe('the Dosage box holds a dose of four digits (P2-231)', () => {
  /** The number box beside the unit select, found from the "Dosage" label. */
  const doseBox = () =>
    (screen.getByText('Dosage').parentElement as HTMLElement).querySelector(
      'input[type="number"]'
    ) as HTMLInputElement

  /** Tailwind's `w-N` is N quarter-rems: 4px each at the default size. */
  const widthPx = (input: HTMLElement) => {
    const width = /(?:^|\s)w-(\d+)(?:\s|$)/.exec(input.className)
    return width ? Number(width[1]) * 4 : null
  }

  it('is at least 80px wide: four digits, the spin arrows and the padding all fit', async () => {
    await openNewPrescriptionForm()

    const px = widthPx(doseBox())
    expect(px, `the number box's classes: ${doseBox().className}`).not.toBeNull()
    expect(px as number).toBeGreaterThanOrEqual(80)
    // It was 64px (`w-16`), which cut "500" to "50C".
    expect(doseBox().className).not.toMatch(/(?:^|\s)w-16(?:\s|$)/)
  })

  it('keeps its width on the Edit sheet too (one component draws both)', async () => {
    await openEdit('item-2')

    expect(widthPx(doseBox()) as number).toBeGreaterThanOrEqual(80)
  })

  it('takes and keeps a three-digit and a four-digit dose whole', async () => {
    await openNewPrescriptionForm()

    fireEvent.change(doseBox(), { target: { value: '500' } })
    expect(doseBox().value).toBe('500')
    fireEvent.change(doseBox(), { target: { value: '1000' } })
    expect(doseBox().value).toBe('1000')
  })
})
