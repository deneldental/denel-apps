/**
 * Task 8.4 (P2-19) — a lab case starts at the clinic's price.
 *
 * The one place a lab price lives is the vendor offering's "Price to patient" (`clinicPrice`, per unit).
 * `GET /api/labs/service-catalog` used to leave it out, so the case form always started the patient's
 * charge at the lab's cost, and the form's own copy said so. The charge now starts at the clinic price
 * times the units (plus the express tier's extra cost per unit, so the margin does not shrink), else at
 * the lab cost; the person can still type any charge.
 *
 * A case that is already saved keeps its charge: opening it for edit never fills in a new one.
 *
 * The dialog is real; only the network is stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/features/clinical/use-clinical-preferences', () => ({
  useClinicalPreferences: () => ({ charting: { defaultLabTurnaroundDays: 7 } }),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { LabCaseFormDialog } from '@/features/labs/components/lab-case-form-dialog'
import type { LabCase } from '@/features/labs/types'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

/** Crown, billed per tooth: one vendor sets a price to the patient (and has an express tier), one does not. */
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
        expressOptions: [{ id: 'eo-1', label: 'Express 24h', cost: 55000, turnaroundDays: 2 }],
      },
      {
        serviceId: 'off-plain',
        vendorId: 'v-2',
        vendorName: 'Plain Lab',
        vendorType: 'internal',
        regularCost: 40000,
        clinicPrice: null,
        regularTurnaroundDays: 5,
        expressOptions: [],
      },
    ],
  },
]

beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path.startsWith('/api/labs/service-catalog')) return { success: true, data: CATALOG }
    if (path.startsWith('/api/doctors')) {
      return { success: true, data: [{ id: 'doc-1', user: { name: 'Dr. Mensah' } }] }
    }
    return { success: true, data: [] }
  }) as never)
})
afterEach(() => vi.resetAllMocks())

function mount(initialCase?: LabCase) {
  return renderWithRouter(
    <LabCaseFormDialog
      open
      onOpenChange={() => {}}
      vendors={[]}
      initialCase={initialCase}
      onSaved={() => {}}
    />
  )
}

/** The Patient charge box, in cedis as typed. */
const chargeBox = () =>
  screen.getByText('Patient charge (GHS)').parentElement?.querySelector('input') as HTMLInputElement

/** Pick the Crown service and then a vendor's offering of it. */
async function pickOffering(vendorName: RegExp) {
  fireEvent.click(await screen.findByText('Pick a service…'))
  fireEvent.click(await screen.findByRole('option', { name: 'Crown' }))
  fireEvent.click(await screen.findByRole('button', { name: vendorName }))
}

describe('the patient charge a new case starts at', () => {
  it('an offering with clinicPrice 90000 and cost 40000 fills Patient charge 900.00; with none it fills the cost', async () => {
    mount()

    await pickOffering(/Priced Lab/)
    await waitFor(() => expect(chargeBox().value).toBe('900.00'))

    // The other vendor sets no price to the patient: the charge starts at what the lab charges.
    fireEvent.click(screen.getByRole('button', { name: /Plain Lab/ }))
    await waitFor(() => expect(chargeBox().value).toBe('400.00'))
  })

  it('counts every unit: two teeth are two clinic prices', async () => {
    mount()
    await pickOffering(/Priced Lab/)
    await waitFor(() => expect(chargeBox().value).toBe('900.00'))

    fireEvent.click(screen.getByRole('button', { name: /add unit/i }))

    await waitFor(() => expect(chargeBox().value).toBe('1800.00'))
  })

  it('express tier adds the extra cost', async () => {
    mount()
    await pickOffering(/Priced Lab/)
    fireEvent.click(screen.getByRole('button', { name: /add unit/i }))
    await waitFor(() => expect(chargeBox().value).toBe('1800.00'))

    // The tier costs the clinic GH₵550.00 a unit against GH₵400.00: GH₵150.00 more on each of the 2 units.
    fireEvent.click(screen.getByText(/^Regular ·/))
    fireEvent.click(await screen.findByRole('option', { name: /Express 24h/ }))

    await waitFor(() => expect(chargeBox().value).toBe('2100.00'))

    // And back to regular: the extra goes with the tier.
    fireEvent.click(screen.getByText(/^Express 24h ·/))
    fireEvent.click(await screen.findByRole('option', { name: /^Regular/ }))
    await waitFor(() => expect(chargeBox().value).toBe('1800.00'))
  })

  it('the hint is true with an express tier too: the box starts at the clinic price PLUS the tier’s extra', async () => {
    mount()
    await pickOffering(/Priced Lab/)
    await waitFor(() => expect(chargeBox().value).toBe('900.00'))

    fireEvent.click(screen.getByText(/^Regular ·/))
    fireEvent.click(await screen.findByRole('option', { name: /Express 24h/ }))

    // One unit: GH₵900.00 + the tier's GH₵150.00 extra = 1050.00, and the hint says where each part comes from.
    await waitFor(() => expect(chargeBox().value).toBe('1050.00'))
    const hint = chargeBox().parentElement?.querySelector('p') as HTMLElement
    expect(hint).toHaveTextContent('GH₵900.00 a unit')
    expect(hint).toHaveTextContent('plus the express tier’s extra cost (GH₵150.00 a unit)')
  })

  it('keeps a charge the person typed, whatever is picked afterwards', async () => {
    const user = userEvent.setup()
    mount()
    await pickOffering(/Priced Lab/)
    await waitFor(() => expect(chargeBox().value).toBe('900.00'))

    await user.clear(chargeBox())
    await user.type(chargeBox(), '750')
    fireEvent.click(screen.getByText(/^Regular ·/))
    fireEvent.click(await screen.findByRole('option', { name: /Express 24h/ }))

    await waitFor(() => expect(screen.getByText(/^Express 24h ·/)).toBeInTheDocument())
    expect(chargeBox().value).toBe('750')
  })

  it('clicking Internal again leaves the default alone (it used to put the cost in pesewas in the box)', async () => {
    mount()
    await pickOffering(/Priced Lab/)
    await waitFor(() => expect(chargeBox().value).toBe('900.00'))

    fireEvent.click(screen.getByRole('button', { name: /^Internal/ }))

    expect(chargeBox().value).toBe('900.00')
  })

  it('says where the starting charge comes from, in the clinic’s words', async () => {
    mount()
    await pickOffering(/Priced Lab/)
    await waitFor(() => expect(chargeBox().value).toBe('900.00'))
    const hint = chargeBox().parentElement?.querySelector('p') as HTMLElement
    expect(hint).toHaveTextContent(/price to patient/i)
    expect(hint).toHaveTextContent('GH₵900.00 a unit')
    expect(hint).not.toHaveTextContent(/defaults to lab cost/i)
    // The regular tier adds nothing, so the hint says nothing about an express tier.
    expect(hint).not.toHaveTextContent(/express/i)

    fireEvent.click(screen.getByRole('button', { name: /Plain Lab/ }))
    await waitFor(() => expect(chargeBox().value).toBe('400.00'))
    const hintWithoutPrice = chargeBox().parentElement?.querySelector('p') as HTMLElement
    expect(hintWithoutPrice).toHaveTextContent(/no price to patient/i)
    expect(hintWithoutPrice).toHaveTextContent(/lab cost/i)
  })
})

describe('a case that is already saved', () => {
  const saved = (over: Partial<LabCase> = {}) =>
    ({
      id: 'case-1',
      caseNumber: 'LC-000001',
      domain: 'internal',
      patientId: 'pat-1',
      patient: { id: 'pat-1', name: 'Ama Boateng' },
      vendorId: 'v-1',
      serviceId: 'off-priced',
      serviceName: 'Crown',
      status: 'draft',
      expressOptionId: null,
      units: [{ label: 'Tooth 1', cost: 40000 }],
      labCost: 40000,
      // The old default: the charge equal to the lab cost, from before the clinic price reached the form.
      patientCharge: 40000,
      assignedDoctorId: 'doc-1',
      expectedReturn: '2026-12-01T00:00:00.000Z',
      notes: null,
      ...over,
    }) as unknown as LabCase

  it('an old lab case keeps its charge: opened for edit, the box shows what was saved', async () => {
    mount(saved())

    // The catalogue and the case's offering have loaded once the unit rows are drawn.
    await screen.findByText('Lab cost (what we owe)')
    await waitFor(() => expect(screen.getByDisplayValue('Tooth 1')).toBeInTheDocument())
    await waitFor(() => expect(chargeBox().value).toBe('400.00'))

    // Not GH₵900.00: the clinic price now on the vendor's page is for NEW cases.
    await new Promise((r) => setTimeout(r, 50))
    expect(chargeBox().value).toBe('400.00')
  })

  it('does not move the saved charge when the lab cost is edited', async () => {
    mount(saved())
    await waitFor(() => expect(chargeBox().value).toBe('400.00'))

    const cost = await screen.findByPlaceholderText('Cost')
    expect(cost).toHaveValue(400)
    fireEvent.change(cost, { target: { value: '450' } })

    await waitFor(() => expect(screen.getByText('Lab cost (what we owe)')).toBeInTheDocument())
    await new Promise((r) => setTimeout(r, 50))
    expect(chargeBox().value).toBe('400.00')
  })

  it('sends the saved charge back on save, not a new default', async () => {
    vi.mocked(api.patch).mockResolvedValue({ success: true, data: {} } as never)
    mount(saved())
    await waitFor(() => expect(chargeBox().value).toBe('400.00'))

    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.patch).mock.calls[0][0]).toBe('/api/labs/cases/case-1')
    expect(vi.mocked(api.patch).mock.calls[0][1]).toMatchObject({ patientCharge: 40000 })
  })
})
