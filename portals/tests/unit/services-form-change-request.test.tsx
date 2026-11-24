/**
 * Task 8.20-C (P2-150) — a receptionist's "Request change" on a service. The sheet was titled "Edit Service
 * — Clinic" and, once "Submit for approval" was answered 202 (queued for an administrator: nothing has
 * changed), the toast said `Service "Filling" saved.` An administrator's own edit answers 200 and does save.
 *
 * The sheet says what it is: "Request a change — <service>", and the toast says the change was SENT.
 * The decision is made on the answer (`pendingReview`, the 202) and on who is asking, never on the words
 * of a message.
 *
 * The form is real; only the network is stubbed (the approach of services-form-commission.test.tsx).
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
// An administrator's wizard goes on to the price matrix and the doctor links: nothing here is about them.
vi.mock('@/features/services/components/service-pricing-matrix', () => ({
  ServicePricingMatrix: () => null,
}))
vi.mock('@/features/services/components/service-doctors-section', () => ({
  ServiceDoctorsSection: () => null,
}))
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

beforeEach(() => {
  vi.mocked(getApplicationScopes).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getSalesTaxes).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getLabBaseServices).mockResolvedValue({ success: true, data: [] } as never)
  vi.mocked(getXrayTypes).mockResolvedValue({ success: true, data: [] })
  vi.mocked(createService).mockResolvedValue({ success: true, data: { id: 'svc-new' } })
})
afterEach(() => vi.resetAllMocks())

type FormProps = Parameters<typeof ServiceFormDialog>[0]

function mount(over: Partial<FormProps> = {}) {
  const onSaved = vi.fn()
  const onClose = vi.fn()
  renderWithRouter(
    <Sheet open>
      <ServiceFormDialog
        category="clinic"
        isAdmin={false}
        onClose={onClose}
        onSaved={onSaved}
        {...over}
      />
    </Sheet>
  )
  return { onSaved, onClose }
}

const filling = () =>
  ({
    id: 'svc-1',
    category: 'clinic',
    name: 'Filling',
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
  }) as FormProps['existing']

const title = (name: string) => screen.getByRole('heading', { name })

describe('a non-administrator’s change to a service is a REQUEST', () => {
  it('the sheet is titled as a request, with the service’s name', () => {
    mount({ existing: filling() })

    expect(title('Request a change — Filling')).toBeInTheDocument()
    expect(screen.queryByText(/Edit Service/)).not.toBeInTheDocument()
    // The button already said what it does.
    expect(screen.getByRole('button', { name: 'Submit for approval' })).toBeInTheDocument()
  })

  it('the title keeps the service’s own name while the name box is being edited', () => {
    mount({ existing: filling() })

    fireEvent.change(screen.getByPlaceholderText('Display name for this service'), {
      target: { value: 'Filling (composite)' },
    })

    expect(title('Request a change — Filling')).toBeInTheDocument()
  })

  it('a 202 (queued) says the change was SENT to an administrator, not that the service was saved', async () => {
    // What `PATCH /api/services/:id` answers a non-administrator: 202, the request row, pendingReview.
    vi.mocked(updateService).mockResolvedValue({
      success: true,
      data: { id: 'req-1' },
      pendingReview: true,
    })
    const { onSaved, onClose } = mount({ existing: filling() })

    fireEvent.click(screen.getByRole('button', { name: 'Submit for approval' }))

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Change sent to an administrator for approval.')
    )
    expect(toast.success).toHaveBeenCalledTimes(1)
    expect(toast.success).not.toHaveBeenCalledWith(expect.stringContaining('saved'))
    // The list is refreshed and the sheet closes, as before.
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a non-administrator is never told "saved", whatever the answer: nothing changes until it is approved', async () => {
    // An answer that carries no `pendingReview` (an older server): who is asking decides.
    vi.mocked(updateService).mockResolvedValue({ success: true, data: {} })
    mount({ existing: filling() })

    fireEvent.click(screen.getByRole('button', { name: 'Submit for approval' }))

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Change sent to an administrator for approval.')
    )
    expect(toast.success).not.toHaveBeenCalledWith(expect.stringContaining('saved'))
  })

  it('a refusal says the server’s sentence, and neither "saved" nor "sent"', async () => {
    vi.mocked(updateService).mockResolvedValue({
      success: false,
      error: 'Supply at least one field an admin can review',
    })
    const { onSaved, onClose } = mount({ existing: filling() })

    fireEvent.click(screen.getByRole('button', { name: 'Submit for approval' }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Supply at least one field an admin can review')
    )
    expect(toast.success).not.toHaveBeenCalled()
    expect(onSaved).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a NEW service from a non-administrator keeps its own title and sentence', async () => {
    mount()
    expect(title('Create Service — Clinic')).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('Display name for this service'), {
      target: { value: 'Whitening' },
    })
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '120' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit for approval' }))

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Service "Whitening" submitted for approval.')
    )
  })
})

describe('an administrator’s edit is saved', () => {
  it('keeps its title and says the service was saved', async () => {
    // An administrator's PATCH answers 200 and writes.
    vi.mocked(updateService).mockResolvedValue({ success: true, data: { id: 'svc-1' } })
    const { onSaved } = mount({ existing: filling(), isAdmin: true })
    expect(title('Edit Service — Clinic')).toBeInTheDocument()
    expect(screen.queryByText(/Request a change/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Save & next' }))

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Service "Filling" saved.'))
    expect(toast.success).not.toHaveBeenCalledWith(expect.stringContaining('approval'))
    expect(onSaved).toHaveBeenCalledTimes(1)
  })
})
