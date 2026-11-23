/**
 * Task 8.3 (P2-16, owner answer 4) — "Pays doctor commission" on the service form.
 *
 * A line for a service carries the visit's doctor; whether that doctor earns commission from it is the
 * service's own switch. It is on for a new clinic service; X-ray and lab services, and the Consultation,
 * earn nothing, so for X-ray and Lab the switch is off and cannot be turned on (the server holds the
 * same rule whatever the screen sends), and the saved service carries the value.
 *
 * Nothing tested the form before; it is real here and only the network is stubbed. The edit goes
 * through the same payload as the create, and a non-admin's edit is submitted for approval, so these
 * tests use the non-admin one-step form (an administrator's three-step wizard fetches the price matrix
 * and the doctor links on the next steps).
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/services', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/actions/services')>()),
  getApplicationScopes: vi.fn(),
  getSalesTaxes: vi.fn(),
  createService: vi.fn(),
  updateService: vi.fn(),
}))
vi.mock('@/lib/actions/lab-base-services', () => ({ getLabBaseServices: vi.fn() }))
// The X-ray category lists the X-ray types (Task 8.4); nothing here is about them, so no network.
vi.mock('@/lib/actions/xray-types', () => ({ getXrayTypes: vi.fn() }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { ServiceFormDialog } from '@/features/services/pages'
import { getLabBaseServices } from '@/lib/actions/lab-base-services'
import {
  createService,
  getApplicationScopes,
  getSalesTaxes,
  updateService,
} from '@/lib/actions/services'
import { getXrayTypes } from '@/lib/actions/xray-types'
import { Sheet } from '@/shared/components/ui/sheet'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

beforeEach(() => {
  vi.mocked(getApplicationScopes).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getSalesTaxes).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getLabBaseServices).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getXrayTypes).mockResolvedValue({ success: true, data: [] })
  vi.mocked(createService).mockResolvedValue({ success: true, data: { id: 'svc-new' } })
  vi.mocked(updateService).mockResolvedValue({ success: true, data: {} })
})
afterEach(() => vi.resetAllMocks())

type FormProps = Parameters<typeof ServiceFormDialog>[0]

function mount(over: Partial<FormProps> = {}) {
  return renderWithRouter(
    <Sheet open>
      <ServiceFormDialog
        category="clinic"
        isAdmin={false}
        onClose={() => {}}
        onSaved={() => {}}
        {...over}
      />
    </Sheet>
  )
}

const existing = (over: Record<string, unknown> = {}) =>
  ({
    id: 'svc-1',
    category: 'clinic',
    name: 'Scaling',
    serviceCode: 'SVC-000001',
    amount: 10000,
    currency: 'GHS',
    isActive: true,
    discountEligible: true,
    earnsCommission: true,
    taxStatus: 'exempt',
    icd10Code: null,
    status: 'active',
    treatmentTypeId: null,
    scopeId: null,
    taxIds: [],
    tags: [],
    priceRangeEnabled: false,
    variantsEnabled: false,
    priceMin: null,
    priceMax: null,
    xrayTypeId: null,
    labServiceId: null,
    labBaseServiceId: null,
    deletedAt: null,
    insuranceCompanyId: null,
    cdtCode: null,
    durationMinutes: null,
    effectiveFrom: null,
    costPrice: null,
    ...over,
  }) as FormProps['existing']

const paysCommission = () => screen.getByRole('switch', { name: 'Pays doctor commission' })

async function fillAndSave() {
  fireEvent.change(screen.getByPlaceholderText('Display name for this service'), {
    target: { value: 'IT Whitening' },
  })
  fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '120' } })
  fireEvent.click(screen.getByRole('button', { name: /submit for approval/i }))
  await waitFor(() => expect(createService).toHaveBeenCalledTimes(1))
  return vi.mocked(createService).mock.calls[0][0] as Record<string, unknown>
}

describe('the "Pays doctor commission" switch', () => {
  it('is on for a new clinic service, and the payload carries earnsCommission: true', async () => {
    mount()

    expect(paysCommission()).toBeChecked()
    expect(paysCommission()).toBeEnabled()
    expect((await fillAndSave()).earnsCommission).toBe(true)
  })

  it('turned off, the payload carries earnsCommission: false', async () => {
    mount()

    fireEvent.click(paysCommission())

    expect(paysCommission()).not.toBeChecked()
    expect((await fillAndSave()).earnsCommission).toBe(false)
  })

  it('the commission switch is off and disabled for X-ray and Lab; the payload carries earnsCommission', async () => {
    for (const [category, label] of [
      ['xray', 'X-ray'],
      ['lab', 'Lab'],
    ] as const) {
      vi.mocked(createService).mockClear()
      const view = mount({ category })

      expect(paysCommission(), category).not.toBeChecked()
      expect(paysCommission(), category).toBeDisabled()
      // The screen says why, in the clinic's words.
      expect(
        screen.getByText(new RegExp(`${label}.*earn nothing|earn nothing.*${label}`, 'i')),
        category
      ).toBeInTheDocument()
      expect((await fillAndSave()).earnsCommission, category).toBe(false)
      view.unmount()
    }
  })

  it('goes off and locked when the category is changed to X-ray, and back to what it was for Clinic', async () => {
    mount()
    expect(paysCommission()).toBeChecked()

    fireEvent.click(screen.getByLabelText('X-ray'))
    expect(paysCommission()).not.toBeChecked()
    expect(paysCommission()).toBeDisabled()

    fireEvent.click(screen.getByLabelText('Clinic'))
    expect(paysCommission()).toBeChecked()
    expect(paysCommission()).toBeEnabled()
  })

  it('shows what a saved service has, and saves it back', async () => {
    mount({ existing: existing({ earnsCommission: false }) })

    expect(paysCommission()).not.toBeChecked()
    expect(paysCommission()).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: /submit for approval/i }))

    await waitFor(() => expect(updateService).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateService).mock.calls[0][0]).toBe('svc-1')
    expect(vi.mocked(updateService).mock.calls[0][1]).toMatchObject({ earnsCommission: false })
  })
})

// Review of Task 8.3, Minor 1. A row that carries no `earnsCommission` was fetched from a backend that did
// not know the field yet (the new page meets the old backend for the minutes a deploy takes). It says
// nothing about whether the service pays, and the server does NOT default it to "pays" for a row it
// already holds: the Consultation was stored OFF by migration 0240. Showing the switch on is harmless;
// SAVING that on would turn the Consultation's commission back on, so the form sends nothing about the
// switch until the administrator has touched it (or the category is one that earns nothing).
describe('a service whose row does not say whether it pays commission', () => {
  const unknown = () => existing({ earnsCommission: undefined })
  const savePayload = async () => {
    fireEvent.click(screen.getByRole('button', { name: /submit for approval/i }))
    await waitFor(() => expect(updateService).toHaveBeenCalledTimes(1))
    return vi.mocked(updateService).mock.calls[0][1] as Record<string, unknown>
  }

  it('shows the switch on', async () => {
    mount({ existing: unknown() })

    expect(paysCommission()).toBeChecked()
    expect(paysCommission()).toBeEnabled()
  })

  it('leaves earnsCommission out of what a save sends, and sends the rest as it always did', async () => {
    mount({ existing: unknown() })

    const payload = await savePayload()

    expect(payload).not.toHaveProperty('earnsCommission')
    expect(payload).toMatchObject({ name: 'Scaling', discountEligible: true, isActive: true })
  })

  it('sends the switch once the administrator has touched it, whichever way it ends up', async () => {
    mount({ existing: unknown() })
    fireEvent.click(paysCommission())
    expect(paysCommission()).not.toBeChecked()

    expect((await savePayload()).earnsCommission).toBe(false)
  })

  it('sends it when the switch was turned off and on again: it was touched', async () => {
    mount({ existing: unknown() })
    fireEvent.click(paysCommission())
    fireEvent.click(paysCommission())
    expect(paysCommission()).toBeChecked()

    expect((await savePayload()).earnsCommission).toBe(true)
  })

  it('sends false for an X-ray or Lab category: those earn nothing whatever the row said', async () => {
    for (const category of ['xray', 'lab'] as const) {
      vi.mocked(updateService).mockClear()
      const view = mount({ existing: existing({ earnsCommission: undefined, category }) })

      expect(paysCommission(), category).toBeDisabled()
      expect((await savePayload()).earnsCommission, category).toBe(false)
      view.unmount()
    }
  })

  it('leaves it out again when the category goes to X-ray and back to Clinic without a touch', async () => {
    mount({ existing: unknown() })
    fireEvent.click(screen.getByLabelText('X-ray'))
    fireEvent.click(screen.getByLabelText('Clinic'))

    expect(await savePayload()).not.toHaveProperty('earnsCommission')
  })

  it('does not apply to a new service, which always sends the switch', async () => {
    mount()

    expect(await fillAndSave()).toHaveProperty('earnsCommission', true)
  })
})
