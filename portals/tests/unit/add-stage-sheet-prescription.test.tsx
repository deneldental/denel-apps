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
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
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
// The print and the branding are for the last describe: the sheet hands the print each drug. Only the print is a
// spy: the drug card reads the paper's own `durationText` from the same module.
vi.mock('@/shared/utils/prescription-print', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/utils/prescription-print')>()),
  generatePrescriptionReceipt: vi.fn(),
}))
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

// The Settings lookup the Frequency box offers, in the order the owner's clinic saw it ("Twice daily"
// first: the form used to SHOW the first choice as if it had been picked).
const FREQUENCIES = [
  { id: 'f-bd', name: 'BD', displayName: 'Twice daily' },
  { id: 'f-od', name: 'OD', displayName: 'Once daily' },
  { id: 'f-prn', name: 'PRN', displayName: 'As needed' },
]

beforeAll(installRadixPolyfills)
beforeEach(() => {
  vi.mocked(getItems).mockResolvedValue({ success: true, data: INVENTORY } as never)
  vi.mocked(api.get).mockImplementation((async (path: string) => ({
    success: true,
    data:
      path === '/api/lookups/drug-frequencies'
        ? FREQUENCIES
        : path.startsWith('/api/lookups/')
          ? []
          : null,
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
/** The Frequency box of drug `n`: a select, named by its label. */
const frequencyBox = (n = 0) => screen.getAllByLabelText('Frequency')[n]
/** Open the Frequency box of drug `n` and choose one of the lookup's choices. */
async function chooseFrequency(option = 'Twice daily', n = 0) {
  fireEvent.click(frequencyBox(n))
  fireEvent.click(await screen.findByRole('option', { name: option }))
}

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
    await chooseFrequency()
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
    await chooseFrequency()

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
    await chooseFrequency()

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
    await chooseFrequency()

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
    await chooseFrequency()
    fireEvent.click(screen.getByRole('button', { name: '+ Add Prescription' }))
    await waitFor(() => expect(screen.getAllByLabelText('Quantity to dispense')).toHaveLength(2))
    typeDrug('Ibuprofen 400mg', 1)
    await chooseFrequency('Once daily', 1)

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
    await chooseFrequency()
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
    await chooseFrequency()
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
    await chooseFrequency()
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
    await chooseFrequency()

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

// Task 8.21-C (P2-168) — the form warned only when an item's stock was zero or less. A quantity above the
// stock (Amoxicillin has 15, the doctor types 100) was saved without a word and stock went to -85: the
// server never refuses ("out-of-stock is a clinical decision flagged in the UI, not blocked server-side",
// patient-cases-prescription-stock.test.ts). The form now says, as soon as the quantity is above the stock,
// what saving does. Saving stays allowed.
describe('a quantity above the stock', () => {
  const AMOX = {
    id: 'item-2',
    name: 'Amoxicillin 500mg',
    sku: 'AMOX-500',
    stockQuantity: 15,
    unit: 'cap',
  }
  const EMPTY = {
    id: 'item-3',
    name: 'Chlorhexidine 0.2%',
    sku: 'CHX-02',
    stockQuantity: 0,
    unit: 'ml',
  }
  // Stock that has already gone below zero (a shortfall the server let through earlier).
  const OWED = { id: 'item-4', name: 'Gauze rolls', sku: 'GZ-1', stockQuantity: -5, unit: 'roll' }

  beforeEach(() => {
    vi.mocked(getItems).mockResolvedValue({
      success: true,
      data: [...INVENTORY, AMOX, EMPTY, OWED],
    } as never)
  })

  async function pick(name: RegExp) {
    fireEvent.focus(drugBox())
    fireEvent.click(await screen.findByRole('button', { name }))
  }
  const warning = () => screen.queryByText(/saving takes it to/i)

  it('says "Only 15 in stock — saving takes it to −85." for a quantity of 100 against a stock of 15', async () => {
    await openPrescriptionForm()
    await pick(/Amoxicillin 500mg/)

    typeQuantity('100')

    expect(screen.getByText('Only 15 in stock — saving takes it to −85.')).toBeInTheDocument()
    // The out-of-stock line is for an item with no stock, and this one has some.
    expect(screen.queryByText('This item is currently out of stock.')).not.toBeInTheDocument()
  })

  it('follows the quantity: a quantity of 16 takes it to −1, and one of 15 or less says nothing', async () => {
    await openPrescriptionForm()
    await pick(/Amoxicillin 500mg/)

    typeQuantity('16')
    expect(screen.getByText('Only 15 in stock — saving takes it to −1.')).toBeInTheDocument()

    typeQuantity('15')
    expect(warning()).not.toBeInTheDocument()

    typeQuantity('10')
    expect(warning()).not.toBeInTheDocument()
  })

  it('says nothing for the quantity a pick starts at, or before a quantity is typed', async () => {
    await openPrescriptionForm()
    await pick(/Amoxicillin 500mg/)
    // A pick sets 1: inside the stock of 15.
    expect(quantityBox().value).toBe('1')
    expect(warning()).not.toBeInTheDocument()

    typeQuantity('')
    expect(warning()).not.toBeInTheDocument()
  })

  it('says nothing for a free-text drug: no stock is taken for it', async () => {
    await openPrescriptionForm()
    typeDrug('Amoxicillin 500mg')

    typeQuantity('100')

    expect(warning()).not.toBeInTheDocument()
    expect(screen.queryByText(/^Only \d+ in stock/)).not.toBeInTheDocument()
  })

  it('does not take the stock of another drug on the same prescription', async () => {
    await openPrescriptionForm()
    await pick(/Paracetamol 500mg/)
    fireEvent.click(screen.getByRole('button', { name: '+ Add Prescription' }))
    await waitFor(() => expect(screen.getAllByLabelText('Quantity to dispense')).toHaveLength(2))

    // Paracetamol has 50: 100 of it is over, 100 of the free-text drug beside it is not.
    typeQuantity('100', 0)
    typeDrug('Ibuprofen 400mg', 1)
    typeQuantity('100', 1)

    expect(screen.getAllByText(/saving takes it to/i)).toHaveLength(1)
    expect(screen.getByText('Only 50 in stock — saving takes it to −50.')).toBeInTheDocument()
  })

  it('at zero stock the out-of-stock line stays, and the quantity says what saving does', async () => {
    await openPrescriptionForm()
    await pick(/Chlorhexidine 0\.2%/)

    expect(screen.getByText('This item is currently out of stock.')).toBeInTheDocument()
    typeQuantity('3')

    expect(screen.getByText('This item is currently out of stock.')).toBeInTheDocument()
    expect(screen.getByText('Saving takes it to −3.')).toBeInTheDocument()
  })

  it('stock that is already below zero is told as it is, and a quantity that is no quantity says nothing', async () => {
    await openPrescriptionForm()
    await pick(/Gauze rolls/)

    typeQuantity('3')
    expect(screen.getByText('Saving takes it to −8.')).toBeInTheDocument()

    // 0 and a negative number are not a quantity to dispense: the form's own save check names them.
    typeQuantity('0')
    expect(warning()).not.toBeInTheDocument()
    typeQuantity('-2')
    expect(warning()).not.toBeInTheDocument()
  })

  it('does not stop the save: the prescription is saved with its quantity of 100', async () => {
    await openPrescriptionForm()
    await pick(/Amoxicillin 500mg/)
    typeQuantity('100')
    await chooseFrequency()
    expect(warning()).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save stage' })).toBeEnabled()

    save()

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(toast.error).not.toHaveBeenCalled()
    expect(posted()[0]).toMatchObject({ inventoryItemId: 'item-2', quantity: 100 })
  })

  // Fix round 1 (review I-1): only a NEW prescription takes stock (`POST /:id/stages`); saving an edit
  // (`PATCH /:id/stages/:stageId`) changes none, and the stock shown is already after the original
  // deduction. "Saving takes it to −85" would be false there, and so would the box's own tooltip.
  describe('in the Edit sheet (saving an edit takes no stock)', () => {
    const SAVED: CaseStage = {
      id: 'stage-1',
      caseId: 'case-1',
      stageType: 'prescription',
      visitDate: '2026-11-10',
      planItemId: null,
      createdAt: '2026-11-10T09:05:00.000Z',
      createdBy: { id: 'u-1', name: 'Dr Mensah' },
      // 100 Amoxicillin saved when there was enough; the stock has since fallen to 15.
      data: {
        medications: [
          {
            medication: 'Amoxicillin 500mg',
            inventoryItemId: 'item-2',
            dosage: '500mg',
            frequency: 'Twice daily',
            duration: '5',
            quantity: 100,
          },
        ],
      },
    }

    async function openEdit(stage: CaseStage = SAVED) {
      renderWithRouter(
        <AddStageSheet
          caseId="case-1"
          patientId="pat-1"
          open
          onOpenChange={vi.fn()}
          isOrtho={false}
          editStage={stage}
          onSuccess={vi.fn()}
        />
      )
      await screen.findByText('Edit stage')
      // The inventory has loaded when the drug's quantity box is there with the stored value.
      await waitFor(() => expect(quantityBox().value).toBe('100'))
    }

    it('an inventory-linked drug with a quantity above the stock shows no warning', async () => {
      await openEdit()
      // Give the inventory read time to land, then look: nothing may say what saving does to the stock.
      await screen.findByDisplayValue('Amoxicillin 500mg')
      await waitFor(() => expect(getItems).toHaveBeenCalled())

      expect(warning()).not.toBeInTheDocument()
      expect(screen.queryByText(/^Only \d+ in stock/)).not.toBeInTheDocument()
    })

    it('typing a bigger quantity in the Edit sheet still shows none', async () => {
      await openEdit()

      typeQuantity('500')

      expect(warning()).not.toBeInTheDocument()
    })

    it('the quantity box does not say it is taken from inventory when saved', async () => {
      await openEdit()

      expect(quantityBox().title).not.toMatch(
        /taken from inventory when this prescription is saved/i
      )
      expect(quantityBox().title).toMatch(/does not change inventory/i)
    })

    it('saving the edit is still allowed', async () => {
      await openEdit()

      fireEvent.click(screen.getByRole('button', { name: 'Update stage' }))

      await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
      expect(toast.error).not.toHaveBeenCalled()
    })

    it('the New sheet still warns for the same drug and quantity, and its box says it takes stock', async () => {
      await openPrescriptionForm()
      await pick(/Amoxicillin 500mg/)

      typeQuantity('100')

      expect(screen.getByText('Only 15 in stock — saving takes it to −85.')).toBeInTheDocument()
      expect(quantityBox().title).toMatch(
        /also taken from inventory when this prescription is saved/i
      )
    })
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

// Task 8.20-C (P2-156) — the Frequency box read "Twice daily" from the start (the first choice of the
// lookup, drawn as if it were picked), but the drug was saved with `frequency: ""` unless the doctor opened
// the box and chose: the card and the printed paper then carried no Frequency line. The form must not
// show a choice it does not hold. The box starts EMPTY ("Select how often") and, like the Quantity beside
// it, a save with none is refused by drug name. "As needed" is a choice like any other.
describe('the Frequency box', () => {
  const PLACEHOLDER = 'Select how often'

  it('starts empty: it says so and shows no choice as if it had been picked', async () => {
    await openPrescriptionForm()
    typeDrug('Amoxicillin 500mg')

    expect(frequencyBox()).toHaveTextContent(PLACEHOLDER)
    for (const choice of ['Twice daily', 'Once daily', 'As needed']) {
      expect(frequencyBox()).not.toHaveTextContent(choice)
    }
  })

  it('refuses a save with no frequency by drug name, then saves what was chosen', async () => {
    await openPrescriptionForm()
    typeDrug('Amoxicillin 500mg')
    typeQuantity('21')

    save()

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Choose how often to take Amoxicillin 500mg')
    )
    expect(api.post).not.toHaveBeenCalled()

    // Once it is chosen, the same save goes through, and the stage holds exactly what the box shows.
    await chooseFrequency('Twice daily')
    expect(frequencyBox()).toHaveTextContent('Twice daily')
    save()
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(posted()[0]).toMatchObject({
      medication: 'Amoxicillin 500mg',
      frequency: 'Twice daily',
      quantity: 21,
    })
  })

  it('"As needed" is a choice like any other: shown, and saved as chosen', async () => {
    await openPrescriptionForm()
    typeDrug('Chlorhexidine rinse')
    typeQuantity('1')

    await chooseFrequency('As needed')

    expect(frequencyBox()).toHaveTextContent('As needed')
    save()
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(posted()[0].frequency).toBe('As needed')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('asks drug by drug and names the one with no frequency', async () => {
    await openPrescriptionForm()
    typeDrug('Amoxicillin 500mg')
    typeQuantity('21')
    await chooseFrequency('Twice daily')
    fireEvent.click(screen.getByRole('button', { name: '+ Add Prescription' }))
    await waitFor(() => expect(screen.getAllByLabelText('Frequency')).toHaveLength(2))
    typeDrug('Ibuprofen 400mg', 1)
    typeQuantity('10', 1)

    // The new row starts empty too, and the first row keeps its own choice.
    expect(frequencyBox(1)).toHaveTextContent(PLACEHOLDER)
    expect(frequencyBox(0)).toHaveTextContent('Twice daily')
    save()

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Choose how often to take Ibuprofen 400mg')
    )
    expect(api.post).not.toHaveBeenCalled()

    await chooseFrequency('Once daily', 1)
    save()
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(posted().map((d) => d.frequency)).toEqual(['Twice daily', 'Once daily'])
  })

  it('asks first about the box that comes first in the form, the frequency, when both are missing', async () => {
    await openPrescriptionForm()
    typeDrug('Amoxicillin 500mg')

    save()

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Choose how often to take Amoxicillin 500mg')
    )
    expect(toast.error).not.toHaveBeenCalledWith(
      'Enter the quantity to dispense for Amoxicillin 500mg'
    )
  })

  it('a drug picked from the inventory starts with no frequency too: nothing in the item supplies one', async () => {
    await openPrescriptionForm()
    fireEvent.focus(drugBox())
    fireEvent.click(await screen.findByRole('button', { name: /Paracetamol 500mg/ }))

    expect(frequencyBox()).toHaveTextContent(PLACEHOLDER)
    save()

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Choose how often to take Paracetamol 500mg')
    )
    expect(api.post).not.toHaveBeenCalled()
  })

  it('does not ask a row with no drug name for a frequency: it is not a drug', async () => {
    await openPrescriptionForm()
    typeDrug('Amoxicillin 500mg')
    typeQuantity('21')
    await chooseFrequency('Twice daily')
    fireEvent.click(screen.getByRole('button', { name: '+ Add Prescription' }))
    await waitFor(() => expect(screen.getAllByLabelText('Frequency')).toHaveLength(2))

    save()

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(toast.error).not.toHaveBeenCalled()
  })

  describe('on the Edit sheet', () => {
    // `null` is what data written elsewhere (an import, an API client) can hold: the form itself writes text.
    const stored = (frequency: string | null): CaseStage => ({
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
            medication: 'Walk test syrup',
            inventoryItemId: null,
            dosage: '10mg',
            frequency,
            duration: '5',
            quantity: 7,
          },
        ],
      },
    })
    const openEdit = async (frequency: string | null) => {
      renderWithRouter(
        <AddStageSheet
          caseId="case-1"
          patientId="pat-1"
          open
          onOpenChange={vi.fn()}
          isOrtho={false}
          editStage={stored(frequency)}
          onSuccess={vi.fn()}
        />
      )
      await screen.findByText('Edit stage')
    }
    const update = () => fireEvent.click(screen.getByRole('button', { name: 'Update stage' }))
    const patched = () => {
      const [path, body] = vi.mocked(api.patch).mock.calls[0] as [
        string,
        { data: Record<string, unknown> },
      ]
      expect(path).toBe('/api/patient-cases/case-1/stages/stage-1')
      return body.data.medications as Array<Record<string, unknown>>
    }

    // The walk's stage was saved with `frequency: ""` while its form read "Twice daily".
    it('a stage saved with no frequency opens with the empty box, and saves once one is chosen', async () => {
      await openEdit('')
      expect(frequencyBox()).toHaveTextContent(PLACEHOLDER)

      update()

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('Choose how often to take Walk test syrup')
      )
      expect(api.patch).not.toHaveBeenCalled()

      await chooseFrequency('Once daily')
      update()
      await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
      expect(patched()[0]).toMatchObject({ medication: 'Walk test syrup', frequency: 'Once daily' })
    })

    // Review m4: Radix draws its placeholder only for "" or undefined, so a stored `null` left the box blank.
    it('a stored frequency of null opens with the empty box too, is refused by name, and saves once one is chosen', async () => {
      await openEdit(null)
      expect(frequencyBox()).toHaveTextContent(PLACEHOLDER)

      update()

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('Choose how often to take Walk test syrup')
      )
      expect(api.patch).not.toHaveBeenCalled()

      await chooseFrequency('Once daily')
      expect(frequencyBox()).toHaveTextContent('Once daily')
      update()
      await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
      expect(patched()[0]).toMatchObject({ medication: 'Walk test syrup', frequency: 'Once daily' })
    })

    // A stage written when the box held the abbreviations (the card still reads them) keeps what it holds.
    it('a stored frequency the list does not offer is still shown, and kept as it is', async () => {
      await openEdit('TDS')
      expect(frequencyBox()).toHaveTextContent('TDS')

      update()

      await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
      expect(patched()[0].frequency).toBe('TDS')
      expect(toast.error).not.toHaveBeenCalled()
    })
  })

  // The card and the paper read the saved drug: what the form saved must reach both.
  it('a frequency chosen on the form is on the prescription card and on the printed paper', async () => {
    await openPrescriptionForm()
    typeDrug('Amoxicillin 500mg')
    typeQuantity('21')
    await chooseFrequency('Twice daily')
    save()
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    const saved = posted()
    cleanup()

    renderWithRouter(
      <ClinicalPrescriptionSheet
        stage={{
          id: 'stage-new',
          data: { medications: saved } as never,
          createdAt: '2026-11-10T09:05:33.000Z',
          caseId: 'case-1',
          caseNumber: 'CASE-00001',
          patient: { id: 'pat-1', name: 'Ama Mensah', patientId: 'DD-0001' },
          createdByName: 'Efua M.',
        }}
        open
        onOpenChange={() => {}}
      />
    )
    expect(screen.getByText('Frequency')).toBeInTheDocument()
    expect(screen.getByText('Twice daily')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /print/i }))
    const handed = vi.mocked(generatePrescriptionReceipt).mock.calls[0][0]
    const { generatePrescriptionReceipt: realPrint } = await vi.importActual<
      typeof import('@/shared/utils/prescription-print')
    >('@/shared/utils/prescription-print')
    let html = ''
    realPrint(handed, false, {
      document: { open: vi.fn(), write: (s: string) => (html += s), close: vi.fn() },
    } as unknown as Window)
    const paper = html
      .replace(/<style[\s\S]*?<\/style>/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
    expect(paper).toContain('Frequency: Twice daily')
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
