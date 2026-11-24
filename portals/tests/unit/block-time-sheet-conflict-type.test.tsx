/**
 * Task 8.20-C (P2-153) — the "Block Doctor Time" sheet warns which visits the block would overlap, and it
 * wrote each visit's type as it is STORED: "3:30 PM – 4:00 PM · Daniel Afari · check_up". Every other screen
 * writes the type as the clinic wrote it ("Check-up", `useAppointmentTypeLabel`), and a type the clinic has
 * no display name for is made readable ("Root canal"), never the stored name.
 *
 * The sheet is real. The doctor's visits and the appointment types are stand-ins.
 */
import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/appointments', () => ({ getAppointments: vi.fn() }))
vi.mock('@/lib/actions/doctor-availability', () => ({ createUnavailability: vi.fn() }))
vi.mock('@/lib/actions/doctors', () => ({
  getDoctors: vi.fn().mockResolvedValue({ success: true, data: [] }),
}))
// The appointment types the clinic has set up; a test that wants the clinic's wording sets the rows.
const lookup = vi.hoisted(() => ({
  rows: [] as Array<{ id: string; name: string; displayName: string | null }>,
}))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: lookup.rows, isLoading: false, error: null }),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { BlockTimeSheet } from '@/features/appointments/components/block-time-sheet'
import { getAppointments } from '@/lib/actions/appointments'
import { localDateISO } from '@/shared/lib/dates'
import { renderWithRouter } from './_test-utils'

beforeAll(() => {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>
  proto.hasPointerCapture ??= () => false
  proto.setPointerCapture ??= () => {}
  proto.releasePointerCapture ??= () => {}
  proto.scrollIntoView ??= () => {}
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})
afterEach(() => {
  vi.clearAllMocks()
  lookup.rows = []
})

// Tomorrow: the sheet refuses a date in the past. The block runs 08:00 - 17:00 by default.
const TOMORROW = (() => {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  return d
})()
const at = (hour: number, minute: number) =>
  new Date(
    TOMORROW.getFullYear(),
    TOMORROW.getMonth(),
    TOMORROW.getDate(),
    hour,
    minute
  ).toISOString()

/** A visit of doctor-1 at 15:30 for 30 minutes, as `GET /api/appointments` returns it. */
const visit = (over: Record<string, unknown> = {}) => ({
  id: 'appt-1',
  doctorId: 'doc-1',
  status: 'scheduled',
  date: at(15, 30),
  durationMinutes: 30,
  type: 'check_up',
  patient: { name: 'Daniel Afari' },
  ...over,
})

/** Open the sheet as the doctor, pick tomorrow and wait for the overlap warning. */
async function openWithConflict(visits: Array<Record<string, unknown>>) {
  vi.mocked(getAppointments).mockResolvedValue({ success: true, data: visits } as never)
  renderWithRouter(
    <BlockTimeSheet isDoctor currentDoctorId="doc-1" currentDoctorName="Dr. Elorm" />
  )
  fireEvent.click(screen.getByRole('button', { name: /Block Time/ }))
  fireEvent.change(await screen.findByLabelText('Date'), {
    target: { value: localDateISO(TOMORROW) },
  })
  return await screen.findByRole('alert')
}

describe('the overlap warning names each visit’s type as the clinic wrote it (P2-153)', () => {
  it('a type with a display name reads that name, never the stored one', async () => {
    lookup.rows = [{ id: 't-1', name: 'check_up', displayName: 'Check-up' }]

    const warning = await openWithConflict([visit()])

    expect(warning).toHaveTextContent('3:30 PM – 4:00 PM · Daniel Afari · Check-up')
    expect(warning).not.toHaveTextContent('check_up')
  })

  it('a type the clinic has no display name for is made readable, never the stored name', async () => {
    const warning = await openWithConflict([visit({ type: 'root_canal' })])

    expect(warning).toHaveTextContent('Daniel Afari · Root canal')
    expect(warning).not.toHaveTextContent('root_canal')
  })

  it('each visit of the list is written the same way', async () => {
    lookup.rows = [{ id: 't-1', name: 'check_up', displayName: 'Check-up' }]

    const warning = await openWithConflict([
      visit(),
      visit({
        id: 'appt-2',
        date: at(9, 0),
        type: 'root_canal',
        patient: { name: 'Efua Boateng' },
      }),
    ])

    expect(warning).toHaveTextContent('This block time overlaps 2 appointments')
    expect(warning).toHaveTextContent('Daniel Afari · Check-up')
    expect(warning).toHaveTextContent('Efua Boateng · Root canal')
  })

  it('a visit with no type says nothing of one', async () => {
    const warning = await openWithConflict([visit({ type: null })])

    expect(warning).toHaveTextContent('3:30 PM – 4:00 PM · Daniel Afari')
    expect(warning).not.toHaveTextContent('Daniel Afari ·')
    expect(warning).not.toHaveTextContent(/null|Appointment$/)
  })
})
