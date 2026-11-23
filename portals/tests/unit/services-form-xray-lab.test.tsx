/**
 * Task 8.4 (P2-13, P2-19) — the service form for X-ray and Lab services.
 *
 * - An X-ray is charged from the active X-ray service linked to its X-ray type, but the form could not set
 *   the link (the backend has always accepted `xrayTypeId`), so no X-ray was ever priced. For category
 *   X-ray the form now has an "X-ray type" select, and the payload carries `xrayTypeId`.
 * - A lab case is priced from the vendor's page ("Price to patient"), never from a Services lab entry. The
 *   Lab form's amount keeps pricing the service where it is added to an estimate or a payment, and says
 *   what it is for.
 *
 * The form is real; only the network is stubbed (see `services-form-commission.test.tsx`, whose approach
 * this follows: a non-admin's one-step form, since an administrator's wizard fetches the price matrix).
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
vi.mock('@/lib/actions/xray-types', () => ({ getXrayTypes: vi.fn() }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { toast } from 'sonner'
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

const TYPES = [
  { id: 'type-1', name: 'periapical', displayName: 'Periapical', active: true },
  { id: 'type-2', name: 'panoramic', displayName: 'Panoramic', active: true },
  { id: 'type-old', name: 'bitewing_old', displayName: 'Old bitewing', active: false },
]

beforeEach(() => {
  vi.mocked(getApplicationScopes).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getSalesTaxes).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getLabBaseServices).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getXrayTypes).mockResolvedValue({ success: true, data: TYPES })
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
    category: 'xray',
    name: 'Periapical X-ray',
    serviceCode: 'SVC-000001',
    amount: 4000,
    currency: 'GHS',
    isActive: true,
    discountEligible: true,
    earnsCommission: false,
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

const typeSelect = () => screen.getByRole('combobox', { name: 'X-ray type' })

async function chooseType(name: string) {
  fireEvent.click(typeSelect())
  fireEvent.click(await screen.findByRole('option', { name }))
}

async function createAndSubmit() {
  fireEvent.change(screen.getByPlaceholderText('Display name for this service'), {
    target: { value: 'IT Periapical' },
  })
  fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '40' } })
  fireEvent.click(screen.getByRole('button', { name: /submit for approval/i }))
  await waitFor(() => expect(createService).toHaveBeenCalledTimes(1))
  return vi.mocked(createService).mock.calls[0][0] as Record<string, unknown>
}

async function saveEdit() {
  fireEvent.click(screen.getByRole('button', { name: /submit for approval/i }))
  await waitFor(() => expect(updateService).toHaveBeenCalledTimes(1))
  return vi.mocked(updateService).mock.calls[0][1] as Record<string, unknown>
}

describe('the "X-ray type" select', () => {
  it('the X-ray type select appears only for category X-ray and the payload carries xrayTypeId', async () => {
    mount()

    // Clinic: no select, nothing asked of the server, and the payload says there is no type.
    expect(screen.queryByText('X-ray type')).toBeNull()
    expect(getXrayTypes).not.toHaveBeenCalled()

    fireEvent.click(screen.getByLabelText('X-ray'))
    expect(typeSelect()).toBeInTheDocument()
    await chooseType('Periapical')
    expect(typeSelect()).toHaveTextContent('Periapical')

    const payload = await createAndSubmit()
    expect(payload.category).toBe('xray')
    expect(payload.xrayTypeId).toBe('type-1')
  })

  it('is not shown for Lab, and a clinic service is saved with no X-ray type', async () => {
    mount({ category: 'lab' })
    expect(screen.queryByText('X-ray type')).toBeNull()
    expect(getXrayTypes).not.toHaveBeenCalled()

    fireEvent.click(screen.getByLabelText('Clinic'))
    const payload = await createAndSubmit()

    expect(payload.xrayTypeId).toBeNull()
  })

  it('drops the type when the category is changed away from X-ray', async () => {
    mount({ category: 'xray' })
    await chooseType('Panoramic')
    expect(typeSelect()).toHaveTextContent('Panoramic')

    fireEvent.click(screen.getByLabelText('Clinic'))
    expect(screen.queryByText('X-ray type')).toBeNull()

    expect((await createAndSubmit()).xrayTypeId).toBeNull()
  })

  it('offers only the types in use, and says what the link is for', async () => {
    mount({ category: 'xray' })

    fireEvent.click(typeSelect())

    expect(await screen.findByRole('option', { name: 'Periapical' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Panoramic' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Old bitewing/ })).toBeNull()
    // "Not linked" is a choice too, and the hint says what a link does.
    expect(screen.getByRole('option', { name: 'Not linked' })).toBeInTheDocument()
    expect(
      screen.getByText(/charged this price when it is saved for a patient/i)
    ).toBeInTheDocument()
  })

  it('shows the type a saved X-ray service has, and saves it back', async () => {
    mount({ existing: existing({ xrayTypeId: 'type-1' }) })

    await waitFor(() => expect(typeSelect()).toHaveTextContent('Periapical'))

    expect((await saveEdit()).xrayTypeId).toBe('type-1')
  })

  it('still lists a type that was switched off when it is the one the service has', async () => {
    mount({ existing: existing({ xrayTypeId: 'type-old' }) })

    await waitFor(() => expect(typeSelect()).toHaveTextContent('Old bitewing'))
  })

  it('keeps the saved type in the payload while the types cannot be read', async () => {
    vi.mocked(getXrayTypes).mockResolvedValue({ success: false, error: 'Unauthorized' })
    mount({ existing: existing({ xrayTypeId: 'type-1' }) })

    // The select cannot name it, but saving must not unlink the service.
    expect((await saveEdit()).xrayTypeId).toBe('type-1')
  })

  it('can unlink a saved service: choosing "Not linked" saves a null type', async () => {
    mount({ existing: existing({ xrayTypeId: 'type-1' }) })
    await waitFor(() => expect(typeSelect()).toHaveTextContent('Periapical'))

    await chooseType('Not linked')

    expect((await saveEdit()).xrayTypeId).toBeNull()
  })

  it('shows the server’s sentence when the type already has a price', async () => {
    const sentence =
      'The X-ray type "Periapical" is already priced by the service "Periapical X-ray". An X-ray type has one price: switch that service off first, or choose another type.'
    vi.mocked(createService).mockResolvedValue({ success: false, error: sentence })
    mount({ category: 'xray' })
    await chooseType('Periapical')

    await createAndSubmit()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence))
  })
})

describe('the Lab form’s price hint', () => {
  const HINT = /a lab case uses the price set on the vendor.s page/i

  it('the Services form shows the lab-price hint for category Lab only', async () => {
    mount({ category: 'lab' })
    expect(screen.getByText(HINT)).toBeInTheDocument()
    expect(
      screen.getByText(/used when this service is added to an estimate or a payment/i)
    ).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Clinic'))
    expect(screen.queryByText(HINT)).toBeNull()

    fireEvent.click(screen.getByLabelText('X-ray'))
    expect(screen.queryByText(HINT)).toBeNull()
  })

  it('keeps the Lab amount: it still prices the service in an estimate or a payment', async () => {
    mount({ category: 'lab' })

    const payload = await createAndSubmit()

    expect(payload.category).toBe('lab')
    expect(payload.amount).toBe(4000)
  })
})
