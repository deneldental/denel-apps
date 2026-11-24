/**
 * Task 8.20-C (P2-151) — the Blocked list names the doctor of each blocked time.
 *
 * Every row read "Doctor" (`u.doctor?.user?.name ?? 'Doctor'`) because the server named a block's doctor from
 * the doctor's own login only, and both of the clinic's doctors (made by Add specialist) have none. The server
 * now answers `doctor.user`; the row reads it through the same helper as the calendar chip and the details
 * dialog ("Dr. Mathias Elorm"), and says "Doctor" only when nobody is named.
 *
 * The column is real, with the stand-ins of the other column tests.
 */
import { fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UpcomingAppointmentsColumn } from '@/features/appointments/components/upcoming-appointments-column'
import { renderWithRouter } from './_test-utils'

vi.mock('@/features/appointments/components/add-appointment-sheet', () => ({
  AddAppointmentSheet: () => null,
}))
vi.mock('@/features/appointments/components/add-walk-in-sheet', () => ({
  AddWalkInSheet: () => null,
}))
vi.mock('@/features/appointments/components/appointment-action-dialogs', () => ({
  NoPaymentCheckInDialog: () => null,
  RescheduleAppointmentDialog: () => null,
  SendReminderDialog: () => null,
}))
vi.mock('@/features/appointments/components/block-time-sheet', () => ({
  BlockTimeSheet: () => null,
}))
vi.mock('@/features/appointments/components/website-bookings-panel', () => ({
  WebsiteBookingsPanel: () => null,
}))
vi.mock('@/features/payments/components/accept-payment-sheet', () => ({
  AcceptPaymentSheet: () => null,
}))
vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn().mockResolvedValue({ success: true, data: [] }) },
}))
vi.mock('@/lib/permissions-context', () => ({ useCan: vi.fn(() => true) }))

afterEach(() => vi.clearAllMocks())

const DAY = 24 * 60 * 60 * 1000

/** A block as `GET /api/doctors/unavailability` answers it: the doctor's `user` is built for every sort of doctor. */
type Block = {
  id: string
  doctorId: string
  startTime: string
  endTime: string
  reason: string
  doctor: { id: string; user: { id: string | null; name?: string } | null } | null
}

/** A block tomorrow, so the list (which shows only what is still to come) holds it. */
const block = (id: string, doctor: Block['doctor'], hours = 10): Block => {
  const start = new Date(Date.now() + DAY)
  start.setHours(hours, 0, 0, 0)
  return {
    id,
    doctorId: `d-${id}`,
    startTime: start.toISOString(),
    endTime: new Date(start.getTime() + 2 * 60 * 60 * 1000).toISOString(),
    reason: `Reason ${id}`,
    doctor,
  }
}

async function openBlockedTab(unavailability: Block[]) {
  const view = renderWithRouter(
    <UpcomingAppointmentsColumn appointments={[]} unavailability={unavailability} />
  )
  fireEvent.click(await view.findByText(/Blocked|Unavailable/))
}

describe('the Blocked list names each block’s doctor (P2-151)', () => {
  it('a doctor made by Add specialist is named, not "Doctor"', async () => {
    await openBlockedTab([
      block('b1', { id: 'd-1', user: { id: null, name: 'Dr. Mathias Elorm' } }),
    ])

    expect(await screen.findByText('Dr. Mathias Elorm')).toBeInTheDocument()
    expect(screen.queryByText('Doctor')).not.toBeInTheDocument()
    // The rest of the row is as it was.
    expect(screen.getByText('Reason b1')).toBeInTheDocument()
  })

  it('two doctors’ blocks are told apart', async () => {
    await openBlockedTab([
      block('b1', { id: 'd-1', user: { id: null, name: 'Dr. Mathias Elorm' } }, 9),
      block('b2', { id: 'd-2', user: { id: 'u-2', name: 'Akua Boateng' } }, 14),
    ])

    expect(await screen.findByText('Dr. Mathias Elorm')).toBeInTheDocument()
    expect(screen.getByText('Dr. Akua Boateng')).toBeInTheDocument()
  })

  it('a block whose doctor is not named still reads "Doctor"', async () => {
    await openBlockedTab([block('b1', null), block('b2', { id: 'd-2', user: null }, 14)])

    expect(await screen.findAllByText('Doctor')).toHaveLength(2)
  })
})
