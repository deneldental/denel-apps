/**
 * Task 8.3 (P2-16, owner answer 4) — the doctor of a service line, in the shared service-line editor.
 *
 * The SERVER decides the doctor of every line it prices: the visit's doctor, with the rate the
 * doctor↔service link gives or the doctor's own default. The editor only lets reception override it, and
 * only where a screen asks for that (`doctors` is opt-in: the doctor's own estimate sheet passes
 * nothing). A line sends `specialistId` only when it was changed — leave it out and the server uses the
 * visit's doctor; `null` is "no doctor" — and never sends a rate or a commission: the server decides it.
 *
 * The editor is real. Only the network is stubbed.
 */
import { fireEvent, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/services', () => ({ getServices: vi.fn(), getServiceMatrix: vi.fn() }))

import { getServiceMatrix } from '@/lib/actions/services'
import {
  type ServiceLine,
  ServiceLinesEditor,
  toEstimateLineInput,
} from '@/shared/components/service-lines-editor'
import { addService, CATALOGUE, installRadixPolyfills, matrixFor } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

beforeEach(() => {
  vi.mocked(getServiceMatrix).mockImplementation(async (id: string) => ({
    success: true,
    data: matrixFor(id),
  }))
})
afterEach(() => vi.resetAllMocks())

const DOCTORS = [
  { specialistId: 'sp-mensah', name: 'Dr. Mensah' },
  { specialistId: 'sp-boateng', name: 'Dr. Boateng' },
]

/** The editor with the state a parent sheet holds for it, and the lines it would send. */
function Harness({ doctors }: { doctors?: { specialistId: string; name: string }[] }) {
  const [lines, setLines] = useState<ServiceLine[]>([])
  return (
    <>
      <ServiceLinesEditor
        services={CATALOGUE}
        lines={lines}
        setLines={setLines}
        doctors={doctors}
      />
      <output data-testid="sent">{JSON.stringify(lines.map(toEstimateLineInput))}</output>
    </>
  )
}

const sent = () =>
  JSON.parse(screen.getByTestId('sent').textContent ?? '[]') as Array<Record<string, unknown>>
const doctorSelect = (service: string) =>
  screen.getByRole('combobox', { name: `Doctor for ${service}` })

async function choose(trigger: HTMLElement, option: string | RegExp) {
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole('option', { name: option }))
}

describe('the doctor select of a line', () => {
  it('is not there unless the screen asks for it', async () => {
    renderWithRouter(<Harness />)
    await addService(/^Scaling/)

    expect(screen.queryByRole('combobox', { name: /doctor for/i })).not.toBeInTheDocument()
    // Nothing about a doctor is sent either: the server puts the visit's doctor on the line.
    expect(sent()[0]).not.toHaveProperty('specialistId')
  })

  it('starts on the visit’s doctor, and sends nothing about a doctor until it is changed', async () => {
    renderWithRouter(<Harness doctors={DOCTORS} />)
    await addService(/^Scaling/)

    expect(within(doctorSelect('Scaling')).getByText(/visit’s doctor/i)).toBeInTheDocument()
    expect(sent()[0]).not.toHaveProperty('specialistId')
  })

  it('sends the doctor chosen for the line, by specialist id, and no rate', async () => {
    renderWithRouter(<Harness doctors={DOCTORS} />)
    await addService(/^Scaling/)

    await choose(doctorSelect('Scaling'), 'Dr. Boateng')

    expect(sent()[0]).toMatchObject({ serviceId: 'svc-scale', specialistId: 'sp-boateng' })
    // The server decides the rate (the doctor↔service link, else the doctor's default): the screen
    // sends none.
    expect(Object.keys(sent()[0]).filter((key) => /commission|rate/i.test(key))).toEqual([])
  })

  it('sends null for "No doctor", and nothing again once it is back on the visit’s doctor', async () => {
    renderWithRouter(<Harness doctors={DOCTORS} />)
    await addService(/^Scaling/)

    await choose(doctorSelect('Scaling'), /no doctor/i)
    expect(sent()[0]).toHaveProperty('specialistId', null)

    await choose(doctorSelect('Scaling'), /visit’s doctor/i)
    expect(sent()[0]).not.toHaveProperty('specialistId')
  })

  it('belongs to its own line: changing one line leaves the others on the visit’s doctor', async () => {
    renderWithRouter(<Harness doctors={DOCTORS} />)
    await addService(/^Scaling/)
    await addService(/^Crown/)

    await choose(doctorSelect('Crown'), 'Dr. Mensah')

    const [scaling, crown] = sent()
    expect(scaling).not.toHaveProperty('specialistId')
    expect(crown).toMatchObject({ serviceId: 'svc-crown', specialistId: 'sp-mensah' })
  })
})
