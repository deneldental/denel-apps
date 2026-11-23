/**
 * The payment-plan editor's two places that give a line its doctor's commission rate (walk problem
 * P1-29). Picking an internal doctor on a line used to save 0%, while the service pick gave the same
 * doctor their rate; both now go through `commissionRateFor` and give any doctor the service's link
 * rate, else their default rate, and 0 only for "No commission". The editor is real; the network is
 * stubbed.
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/services', () => ({
  getServices: vi.fn(),
  getServiceDoctors: vi.fn(),
}))
vi.mock('@/lib/actions/specialists', () => ({ listSpecialistDirectory: vi.fn() }))

import {
  makeEmptyLine,
  type PlanLine,
  PlanLineItemsEditor,
} from '@/features/payment-plans/components/plan-line-items-editor'
import { getServiceDoctors, getServices, type ServiceDoctorLink } from '@/lib/actions/services'
import { listSpecialistDirectory, type SpecialistDirectoryEntry } from '@/lib/actions/specialists'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const MATHIAS: SpecialistDirectoryEntry = {
  id: 'sp-int',
  name: 'Mathias Elorm',
  specialty: null,
  profileImage: null,
  specialistType: 'internal',
  defaultCommissionRate: 40,
  isActive: true,
}

const SCALING = {
  id: 'svc-scale',
  category: 'clinic',
  name: 'Scaling',
  amount: 15000,
  treatmentTypeId: null,
  isActive: true,
  status: 'active',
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

beforeEach(() => {
  vi.mocked(getServices).mockResolvedValue({ success: true, data: [SCALING] })
  vi.mocked(listSpecialistDirectory).mockResolvedValue({
    success: true,
    data: [MATHIAS],
    error: undefined,
  })
  vi.mocked(getServiceDoctors).mockResolvedValue({ success: true, data: [] })
})
afterEach(() => vi.resetAllMocks())

function renderEditor(line: PlanLine) {
  const onChange = vi.fn()
  renderWithRouter(<PlanLineItemsEditor value={[line]} onChange={onChange} />)
  return onChange
}

/** The line the editor last handed back. */
const lastLine = (onChange: ReturnType<typeof vi.fn>): PlanLine => {
  const calls = onChange.mock.calls
  return (calls[calls.length - 1][0] as PlanLine[])[0]
}

async function pickDoctor(name: RegExp) {
  fireEvent.click(await screen.findByRole('combobox', { name: /^Doctor:/ }))
  const option = await screen.findByRole('option', { name })
  // The pick reads the service's links before it hands the line back: let that finish inside act.
  await act(async () => {
    fireEvent.click(option)
  })
}

describe('picking the doctor on a plan line', () => {
  it("gives an internal doctor their default rate when the line's service has no link for them", async () => {
    const onChange = renderEditor({ ...makeEmptyLine(), serviceId: SCALING.id })
    await pickDoctor(/Mathias Elorm/)

    await waitFor(() => expect(onChange).toHaveBeenCalled())
    expect(lastLine(onChange)).toMatchObject({ doctorId: MATHIAS.id, commissionRate: 40 })
  })

  it('gives an internal doctor their default rate on a line with no service yet', async () => {
    const onChange = renderEditor(makeEmptyLine())
    await pickDoctor(/Mathias Elorm/)

    await waitFor(() => expect(onChange).toHaveBeenCalled())
    expect(lastLine(onChange)).toMatchObject({ doctorId: MATHIAS.id, commissionRate: 40 })
  })

  it("uses the service's link rate for an internal doctor", async () => {
    vi.mocked(getServiceDoctors).mockResolvedValue({
      success: true,
      data: [linkOf({ commissionRate: 25 })],
    })
    const onChange = renderEditor({ ...makeEmptyLine(), serviceId: SCALING.id })
    await pickDoctor(/Mathias Elorm/)

    await waitFor(() => expect(onChange).toHaveBeenCalled())
    expect(lastLine(onChange)).toMatchObject({ doctorId: MATHIAS.id, commissionRate: 25 })
  })

  it('gives 0 when the link says No commission', async () => {
    vi.mocked(getServiceDoctors).mockResolvedValue({
      success: true,
      data: [linkOf({ commissionRate: 25, noCommission: true })],
    })
    const onChange = renderEditor({ ...makeEmptyLine(), serviceId: SCALING.id })
    await pickDoctor(/Mathias Elorm/)

    await waitFor(() => expect(onChange).toHaveBeenCalled())
    expect(lastLine(onChange)).toMatchObject({ doctorId: MATHIAS.id, commissionRate: 0 })
  })
})

describe('picking the service on a plan line', () => {
  it("gives the service's only doctor the same rate as the doctor pick would", async () => {
    vi.mocked(getServiceDoctors).mockResolvedValue({ success: true, data: [linkOf()] })
    const onChange = renderEditor(makeEmptyLine())

    fireEvent.click(await screen.findByRole('combobox', { name: /select a service/i }))
    fireEvent.click(await screen.findByRole('option', { name: /Scaling/ }))

    await waitFor(() => expect(onChange).toHaveBeenCalled())
    expect(lastLine(onChange)).toMatchObject({
      serviceId: SCALING.id,
      doctorId: MATHIAS.id,
      commissionRate: 40,
    })
  })

  it('gives 0 when that only link says No commission', async () => {
    vi.mocked(getServiceDoctors).mockResolvedValue({
      success: true,
      data: [linkOf({ commissionRate: 25, noCommission: true })],
    })
    const onChange = renderEditor(makeEmptyLine())

    fireEvent.click(await screen.findByRole('combobox', { name: /select a service/i }))
    fireEvent.click(await screen.findByRole('option', { name: /Scaling/ }))

    await waitFor(() => expect(onChange).toHaveBeenCalled())
    expect(lastLine(onChange)).toMatchObject({ doctorId: MATHIAS.id, commissionRate: 0 })
  })
})
