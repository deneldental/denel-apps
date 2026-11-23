/**
 * Task 8.16 (P2-18) — the Quantity box of the prescription form, and what a printed prescription reads.
 *
 * The box used to be DISABLED for a drug typed by hand, so every such drug carried the default 1 and a
 * pharmacy could not read how much to dispense. Now the box is enabled for every drug:
 *
 *   - an inventory-linked drug keeps its default 1 (and takes that much from stock when saved);
 *   - a free-text drug starts EMPTY: a pharmacy never reads a default "1" the doctor did not choose;
 *   - saving refuses a drug with no quantity of at least 1, naming the drug.
 *
 * Stock is still taken only for inventory-linked drugs. That rule lives on the server and is pinned in
 * backend/tests/routes/patient-cases-prescription-stock.test.ts; here the form is shown to send
 * `inventoryItemId: null` for a drug typed by hand, so there is nothing for the server to take.
 *
 * The sheet is real. The network is stubbed; `react-odontogram` is a stand-in.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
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
// The print and the branding are for the last describe: the sheet hands the print each drug.
vi.mock('@/shared/utils/prescription-print', () => ({ generatePrescriptionReceipt: vi.fn() }))
vi.mock('@/lib/branding-context', () => ({
  useBranding: () => ({ name: 'Denel Dental Clinic', phones: ['0302 000 000'], address: 'Accra' }),
}))
vi.mock('@/lib/actions/drug-frequencies', () => ({
  getDrugFrequencies: vi.fn(async () => ({ success: true, data: [] })),
}))

import { toast } from 'sonner'
import {
  ClinicalPrescriptionSheet,
  type PrescriptionStageRow,
} from '@/features/clinical/components/clinical-prescription-sheet'
import { AddStageSheet } from '@/features/patient-cases/components/add-stage-sheet'
import type { CaseStage } from '@/features/patient-cases/components/case-detail-sheet'
import { getItems } from '@/lib/actions/items'
import { api } from '@/lib/api-client'
import { generatePrescriptionReceipt } from '@/shared/utils/prescription-print'

const INVENTORY = [
  { id: 'item-1', name: 'Paracetamol 500mg', sku: 'PARA-500', stockQuantity: 50, unit: 'tab' },
]

beforeAll(installRadixPolyfills)
beforeEach(() => {
  vi.mocked(getItems).mockResolvedValue({ success: true, data: INVENTORY } as never)
  vi.mocked(api.get).mockImplementation((async (path: string) => ({
    success: true,
    data: path.startsWith('/api/lookups/') ? [] : null,
  })) as never)
  vi.mocked(api.post).mockImplementation((async (_path: string, body: Record<string, unknown>) => ({
    success: true,
    data: { id: 'stage-new', ...body },
  })) as never)
  vi.mocked(api.patch).mockImplementation((async (
    _path: string,
    body: Record<string, unknown>
  ) => ({
    success: true,
    data: { id: 'stage-1', ...body },
  })) as never)
})
afterEach(() => vi.resetAllMocks())

/** Open the add sheet on the Prescription form. */
async function openPrescriptionForm() {
  const onSuccess = vi.fn()
  renderWithRouter(
    <AddStageSheet
      caseId="case-1"
      patientId="pat-1"
      open
      onOpenChange={vi.fn()}
      isOrtho={false}
      onSuccess={onSuccess}
    />
  )
  fireEvent.click(
    await screen.findByRole('button', { name: /^Prescription Prescriptions dispensed/ })
  )
  await screen.findByPlaceholderText('Search Prescriptions or type a new drug name')
  return { onSuccess }
}

const drugBox = (n = 0) =>
  screen.getAllByPlaceholderText('Search Prescriptions or type a new drug name')[n]
const quantityBox = (n = 0) =>
  screen.getAllByLabelText('Quantity to dispense')[n] as HTMLInputElement
const typeDrug = (name: string, n = 0) => fireEvent.change(drugBox(n), { target: { value: name } })
const typeQuantity = (value: string, n = 0) =>
  fireEvent.change(quantityBox(n), { target: { value } })
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save stage' }))

/** The `medications` list the form posted for the stage. */
function posted() {
  const [path, body] = vi.mocked(api.post).mock.calls[0] as [
    string,
    { data: Record<string, unknown> },
  ]
  expect(path).toBe('/api/patient-cases/case-1/stages')
  return body.data.medications as Array<Record<string, unknown>>
}

describe('the Quantity box', () => {
  it('the Quantity box is enabled for a drug not linked to inventory and saves its value', async () => {
    await openPrescriptionForm()

    typeDrug('Amoxicillin 500mg')

    // Enabled for a drug typed by hand, and EMPTY: nothing is chosen for the doctor.
    expect(quantityBox()).toBeEnabled()
    expect(quantityBox().value).toBe('')

    typeQuantity('21')
    save()

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(posted()[0]).toMatchObject({
      medication: 'Amoxicillin 500mg',
      // Typed by hand: no inventory item, so the server takes no stock for it.
      inventoryItemId: null,
      quantity: 21,
    })
  })

  it('saving is refused while a free-text drug has no quantity', async () => {
    await openPrescriptionForm()
    typeDrug('Amoxicillin 500mg')

    save()

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Enter the quantity to dispense for Amoxicillin 500mg'
      )
    )
    expect(api.post).not.toHaveBeenCalled()

    // Once it is given, the same save goes through.
    typeQuantity('21')
    save()
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(posted()[0].quantity).toBe(21)
  })

  it('refuses a quantity of 0 or less, as it refuses none', async () => {
    await openPrescriptionForm()
    typeDrug('Amoxicillin 500mg')

    for (const bad of ['0', '-3']) {
      typeQuantity(bad)
      save()
      await waitFor(() =>
        expect(toast.error).toHaveBeenLastCalledWith(
          'Enter the quantity to dispense for Amoxicillin 500mg'
        )
      )
    }
    expect(api.post).not.toHaveBeenCalled()
  })

  // Fix round 1 (review M7): a quantity is a count of things to hand over. 2.5 printed "Quantity: 2.5" and,
  // for a drug from the inventory, took 2.5 from stock (the server subtracts the number it is given).
  it('refuses a quantity that is not a whole number, with the same sentence, and takes a whole one', async () => {
    await openPrescriptionForm()
    typeDrug('Amoxicillin 500mg')

    for (const bad of ['2.5', '0.5', '1.2']) {
      typeQuantity(bad)
      save()
      await waitFor(() =>
        expect(toast.error).toHaveBeenLastCalledWith(
          'Enter the quantity to dispense for Amoxicillin 500mg'
        )
      )
    }
    expect(api.post).not.toHaveBeenCalled()

    typeQuantity('3')
    save()
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(posted()[0].quantity).toBe(3)
  })

  it('the box counts in whole units (step 1), so the browser’s own arrows keep it whole', async () => {
    await openPrescriptionForm()

    expect(quantityBox()).toHaveAttribute('step', '1')
    expect(quantityBox()).toHaveAttribute('min', '1')
  })

  it('checks every drug and names the one with no quantity', async () => {
    await openPrescriptionForm()
    typeDrug('Amoxicillin 500mg')
    typeQuantity('21')
    fireEvent.click(screen.getByRole('button', { name: '+ Add Prescription' }))
    await waitFor(() => expect(screen.getAllByLabelText('Quantity to dispense')).toHaveLength(2))
    typeDrug('Ibuprofen 400mg', 1)

    // The new row starts empty too.
    expect(quantityBox(1).value).toBe('')
    save()

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Enter the quantity to dispense for Ibuprofen 400mg')
    )
    expect(api.post).not.toHaveBeenCalled()

    typeQuantity('10', 1)
    save()
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(posted().map((d) => d.quantity)).toEqual([21, 10])
  })

  it('does not ask a row with no drug name for a quantity: it is not a drug', async () => {
    await openPrescriptionForm()
    typeDrug('Amoxicillin 500mg')
    typeQuantity('21')
    fireEvent.click(screen.getByRole('button', { name: '+ Add Prescription' }))
    await waitFor(() => expect(screen.getAllByLabelText('Quantity to dispense')).toHaveLength(2))

    save()

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('does not refuse a prescription nobody has put a drug on: that was never a quantity problem', async () => {
    await openPrescriptionForm()

    save()

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('a drug from the inventory', () => {
  async function pickParacetamol() {
    fireEvent.focus(drugBox())
    fireEvent.click(await screen.findByRole('button', { name: /Paracetamol 500mg/ }))
  }

  it('keeps its default of 1, and is saved with its inventory item', async () => {
    await openPrescriptionForm()

    await pickParacetamol()

    expect(quantityBox()).toBeEnabled()
    expect(quantityBox().value).toBe('1')
    save()
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(posted()[0]).toMatchObject({
      medication: 'Paracetamol 500mg',
      inventoryItemId: 'item-1',
      quantity: 1,
    })
  })

  it('takes the quantity the doctor sets, not only 1', async () => {
    await openPrescriptionForm()
    await pickParacetamol()

    typeQuantity('12')
    save()

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(posted()[0]).toMatchObject({ inventoryItemId: 'item-1', quantity: 12 })
  })

  it('keeps a quantity already typed when the item is picked afterwards', async () => {
    await openPrescriptionForm()
    typeDrug('Para')
    typeQuantity('12')

    await pickParacetamol()

    expect(quantityBox().value).toBe('12')
  })

  it('becomes a free-text drug again when its name is typed over, and its quantity is the doctor’s to give again', async () => {
    await openPrescriptionForm()
    await pickParacetamol()
    expect(quantityBox().value).toBe('1')

    typeDrug('Paracetamol 500mg caps')

    // No longer linked, so no stock is taken for it, and the 1 that picking set is not left behind.
    expect(quantityBox().value).toBe('')
    save()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Enter the quantity to dispense for Paracetamol 500mg caps'
      )
    )
    expect(api.post).not.toHaveBeenCalled()
  })
})

describe('editing a prescription saved before', () => {
  const OLD: CaseStage = {
    id: 'stage-1',
    caseId: 'case-1',
    stageType: 'prescription',
    visitDate: '2026-11-10',
    planItemId: null,
    createdAt: '2026-11-10T09:05:00.000Z',
    createdBy: { id: 'u-1', name: 'Dr Mensah' },
    // A drug typed by hand, saved when the box was disabled: it carries the default 1.
    data: {
      medications: [
        {
          medication: 'Amoxicillin 500mg',
          inventoryItemId: null,
          dosage: '500mg',
          frequency: 'TDS',
          duration: '5',
          quantity: 1,
        },
      ],
    },
  }

  it('can be saved again: the 1 it carries is a quantity, and the Edit sheet shows it', async () => {
    renderWithRouter(
      <AddStageSheet
        caseId="case-1"
        patientId="pat-1"
        open
        onOpenChange={vi.fn()}
        isOrtho={false}
        editStage={OLD}
        onSuccess={vi.fn()}
      />
    )
    await screen.findByText('Edit stage')
    expect(quantityBox().value).toBe('1')
    fireEvent.change(screen.getByPlaceholderText('Additional instructions…'), {
      target: { value: 'After food' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Update stage' }))

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('what the print is handed', () => {
  const stage = (medications: unknown[]): PrescriptionStageRow => ({
    id: 'stage-1',
    // The shape the form above saves.
    data: { medications } as never,
    createdAt: '2026-11-10T09:05:33.000Z',
    caseId: 'case-1',
    caseNumber: 'CASE-00001',
    patient: { id: 'pat-1', name: 'Ama Mensah', patientId: 'DD-0001' },
    createdByName: 'Efua M.',
  })

  it('getDrugs carries each quantity into the print', () => {
    renderWithRouter(
      <ClinicalPrescriptionSheet
        stage={stage([
          { medication: 'Amoxicillin 500mg', inventoryItemId: null, quantity: 21 },
          { medication: 'Paracetamol 500mg', inventoryItemId: 'item-1', quantity: 12 },
        ])}
        open
        onOpenChange={() => {}}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: /print/i }))

    const { drugs } = vi.mocked(generatePrescriptionReceipt).mock.calls[0][0]
    expect(drugs.map((d) => [d.medication, d.quantity])).toEqual([
      ['Amoxicillin 500mg', 21],
      ['Paracetamol 500mg', 12],
    ])
  })
})
