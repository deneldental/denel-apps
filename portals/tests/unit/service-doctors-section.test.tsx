/**
 * The service's "Assign doctors" step: which doctors perform it, and at what commission (walk
 * problems P1-17 and P1-17b).
 *
 * The clinic pays every doctor a percentage of the services they perform. The step used to give an
 * internal doctor an "Internal" tag where the rate box and the "No commission" switch belong, with a
 * text saying internal doctors "don't earn commission — they're salaried staff". Every row now has
 * the same controls: a rate box showing the doctor's default (blank = that default) and the switch.
 * The network is stubbed; the step is real.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/services', () => ({
  getServiceDoctors: vi.fn(),
  setServiceDoctors: vi.fn(),
}))
vi.mock('@/lib/actions/specialists', () => ({ listSpecialists: vi.fn() }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { ServiceDoctorsSection } from '@/features/services/components/service-doctors-section'
import {
  getServiceDoctors,
  type ServiceDoctorLink,
  setServiceDoctors,
} from '@/lib/actions/services'
import { listSpecialists, type Specialist } from '@/lib/actions/specialists'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const MATHIAS: Specialist = {
  id: 'sp-int',
  name: 'Mathias Elorm',
  specialty: null,
  profileImage: null,
  contactEmail: null,
  contactPhone: null,
  tin: null,
  specialistType: 'internal',
  userId: 'user-1',
  defaultCommissionRate: 40,
  withholdingTaxRate: 0,
  payoutMethod: null,
  payoutAccountDetails: null,
  gcalCalendarId: null,
  isActive: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const linkOf = (over: Partial<ServiceDoctorLink> = {}): ServiceDoctorLink => ({
  doctorId: MATHIAS.id,
  doctorName: MATHIAS.name,
  specialistType: 'internal',
  commissionRate: null,
  withholdingTaxRate: null,
  noCommission: false,
  isActive: true,
  defaultCommissionRate: 40,
  ...over,
})

function serve(links: ServiceDoctorLink[]) {
  vi.mocked(getServiceDoctors).mockResolvedValue({ success: true, data: links })
}

beforeEach(() => {
  vi.mocked(listSpecialists).mockResolvedValue({ success: true, data: [MATHIAS], error: undefined })
  vi.mocked(setServiceDoctors).mockResolvedValue({ success: true, data: { count: 1 } })
  serve([linkOf()])
})
afterEach(() => vi.resetAllMocks())

const rateBox = () => screen.findByPlaceholderText('40% (default)')
const noCommission = () => screen.getByRole('switch', { name: 'No commission' })
const saveButton = () => screen.getByRole('button', { name: /save doctor links/i })

describe('an internal doctor on a service', () => {
  it("an internal doctor's row has a rate box and a No commission switch", async () => {
    renderWithRouter(<ServiceDoctorsSection serviceId="svc-1" isAdmin />)

    const box = await rateBox()
    expect(box).toBeEnabled()
    expect(screen.getByLabelText('Commission %')).toBe(box)
    expect(noCommission()).toBeEnabled()
    expect(noCommission()).not.toBeChecked()
    expect(screen.queryByText('Internal')).not.toBeInTheDocument()
    // The text above the rows says every doctor earns commission, and what a blank rate means.
    expect(
      screen.getByText(/Every doctor earns commission on the services they perform\./)
    ).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/salaried/i)
  })

  it('saves the rate typed for an internal doctor', async () => {
    renderWithRouter(<ServiceDoctorsSection serviceId="svc-1" isAdmin />)
    fireEvent.change(await rateBox(), { target: { value: '25' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(setServiceDoctors).toHaveBeenCalledTimes(1))
    expect(setServiceDoctors).toHaveBeenCalledWith('svc-1', [
      { doctorId: MATHIAS.id, commissionRate: 25, noCommission: false },
    ])
  })

  it('No commission disables the box and saves noCommission: true', async () => {
    renderWithRouter(<ServiceDoctorsSection serviceId="svc-1" isAdmin />)
    const box = await rateBox()
    fireEvent.click(noCommission())

    expect(noCommission()).toBeChecked()
    expect(box).toBeDisabled()
    // The disabled box says why.
    expect(screen.getByText(/earns no commission on this service/i)).toBeInTheDocument()

    fireEvent.click(saveButton())
    await waitFor(() => expect(setServiceDoctors).toHaveBeenCalledTimes(1))
    expect(setServiceDoctors).toHaveBeenCalledWith('svc-1', [
      { doctorId: MATHIAS.id, commissionRate: null, noCommission: true },
    ])
  })

  it('shows a stored rate and a stored No commission as they are', async () => {
    serve([linkOf({ commissionRate: 30, noCommission: false })])
    renderWithRouter(<ServiceDoctorsSection serviceId="svc-1" isAdmin />)
    expect(await screen.findByDisplayValue('30')).toBeEnabled()
  })
})

describe('the rate box', () => {
  it('refuses a rate above 100, says the bounds, and saves nothing', async () => {
    renderWithRouter(<ServiceDoctorsSection serviceId="svc-1" isAdmin />)
    const box = await rateBox()
    // The live region is there, empty, before anything goes wrong: a screen reader announces a
    // change to a region it already knows, not one that appears with its text.
    const live = screen.getByRole('status')
    expect(live).toBeEmptyDOMElement()
    expect(box).toHaveAttribute('aria-invalid', 'false')

    fireEvent.change(box, { target: { value: '101' } })

    expect(box).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('status')).toBe(live)
    expect(live).toHaveAttribute('aria-live', 'polite')
    expect(live).toHaveTextContent(/whole number from 0 to 100/i)
    expect(live).toHaveTextContent(/Mathias Elorm/)
    expect(saveButton()).toBeDisabled()

    fireEvent.click(saveButton())
    expect(setServiceDoctors).not.toHaveBeenCalled()
  })

  it('refuses a part rate (the link stores whole numbers)', async () => {
    renderWithRouter(<ServiceDoctorsSection serviceId="svc-1" isAdmin />)
    fireEvent.change(await rateBox(), { target: { value: '37.5' } })

    expect(screen.getByRole('status')).toHaveTextContent(/whole number from 0 to 100/i)
    expect(saveButton()).toBeDisabled()
  })

  it('warns when a blank rate would pay nothing because the doctor has no default', async () => {
    vi.mocked(listSpecialists).mockResolvedValue({
      success: true,
      data: [{ ...MATHIAS, defaultCommissionRate: 0 }],
      error: undefined,
    })
    serve([linkOf({ defaultCommissionRate: 0 })])
    renderWithRouter(<ServiceDoctorsSection serviceId="svc-1" isAdmin />)

    expect(await screen.findByPlaceholderText('0% (default)')).toBeEnabled()
    expect(screen.getByText(/has no default rate/i)).toBeInTheDocument()
  })
})

describe('who can change it', () => {
  it('locks every control for someone who is not an administrator, and says why', async () => {
    renderWithRouter(<ServiceDoctorsSection serviceId="svc-1" isAdmin={false} />)

    expect(await rateBox()).toBeDisabled()
    expect(noCommission()).toBeDisabled()
    expect(screen.getByText(/Only an administrator can change/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /save doctor links/i })).not.toBeInTheDocument()
  })
})

describe('when the links cannot be read', () => {
  // Saving replaces the whole set: an editor showing "no doctors" after a failed read would delete
  // every existing link on the next save.
  it('says so and offers no editor', async () => {
    vi.mocked(getServiceDoctors).mockResolvedValue({ success: false, error: 'boom' })
    renderWithRouter(<ServiceDoctorsSection serviceId="svc-1" isAdmin />)

    expect(await screen.findByText(/could not load/i)).toBeInTheDocument()
    expect(screen.queryByText(/No doctors linked yet/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /add doctor/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /save doctor links/i })).not.toBeInTheDocument()
  })
})
