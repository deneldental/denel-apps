/**
 * Task 8.20-C (P2-151) — a blocked time on the calendar names its doctor.
 *
 * The chip read "10:00 Doctor Block…" for every block, whoever was blocked: the calendar gave each block
 * the title "Doctor Blocked" and every view drew the colour overlay's own label over it. A clinic with two
 * doctors could not tell them apart. The chip now reads "10:00 Dr. Mathias Elorm · Blocked" in the month,
 * week and day views and in the day's "more" sheet, and the plain "Doctor Blocked" when the doctor is not
 * named.
 *
 * The calendar is real (its views are selected by `?view=`, as the page does); only the appointment-type
 * lookup is stubbed.
 */
import { screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: [], isLoading: false, error: null }),
}))

import { AppointmentCalendar } from '@/features/appointments/components/appointment-calendar'
import { DayAppointmentsSheet } from '@/features/appointments/components/calendar/day-appointments-sheet'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.clearAllMocks())

/** Today at 10:00 for two hours: inside the week view's 8-20 and the day view's 6-22. */
const at = (hour: number) => {
  const d = new Date()
  d.setHours(hour, 0, 0, 0)
  return d.toISOString()
}

/** A block as `GET /api/doctors/unavailability` answers it. */
type Block = {
  id: string
  doctorId: string
  startTime: string
  endTime: string
  reason: string
  doctor: { id: string; user: { id: string | null; name: string } } | null
}

const block = (over: Partial<Block> = {}): Block => ({
  id: 'b-1',
  doctorId: 'd-1',
  startTime: at(10),
  endTime: at(12),
  reason: 'Training',
  doctor: { id: 'd-1', user: { id: null, name: 'Dr. Mathias Elorm' } },
  ...over,
})

function calendar(view: 'month' | 'week' | 'day', blocks: Block[]) {
  return renderWithRouter(<AppointmentCalendar appointments={[]} unavailability={blocks} />, {
    initialRoute: `/?view=${view}`,
  })
}

describe('a block on the calendar names the doctor (P2-151)', () => {
  it('month view: "10:00 Dr. Mathias Elorm · Blocked"', () => {
    calendar('month', [block()])

    expect(screen.getByText('10:00 Dr. Mathias Elorm · Blocked')).toBeInTheDocument()
    expect(screen.queryByText(/Doctor Blocked/)).not.toBeInTheDocument()
  })

  it('week view: the time and the doctor', () => {
    calendar('week', [block()])

    expect(screen.getByText('Dr. Mathias Elorm · Blocked')).toBeInTheDocument()
    expect(screen.queryByText('Doctor Blocked')).not.toBeInTheDocument()
  })

  it('day view: the time and the doctor, and "Blocked" is said once', () => {
    calendar('day', [block()])

    expect(screen.getByText('10:00 AM - Dr. Mathias Elorm · Blocked')).toBeInTheDocument()
    // The chip already says it: the card has no second "Blocked" line under it (review m3).
    expect(screen.queryByText('Blocked')).not.toBeInTheDocument()
    expect(screen.getAllByText(/Blocked/)).toHaveLength(1)
  })

  it('two doctors’ blocks are told apart', () => {
    calendar('week', [
      block(),
      block({
        id: 'b-2',
        startTime: at(14),
        endTime: at(15),
        doctor: { id: 'd-2', user: { id: null, name: 'Dr. Akua Boateng' } },
      }),
    ])

    expect(screen.getByText('Dr. Mathias Elorm · Blocked')).toBeInTheDocument()
    expect(screen.getByText('Dr. Akua Boateng · Blocked')).toBeInTheDocument()
  })

  it.each([
    ['month', '10:00 Doctor Blocked'],
    ['week', 'Doctor Blocked'],
    ['day', '10:00 AM - Doctor Blocked'],
  ] as const)('%s view: a block whose doctor is not named still reads "Doctor Blocked"', (view, text) => {
    calendar(view, [block({ doctor: null })])

    expect(screen.getByText(text)).toBeInTheDocument()
  })

  it('a name without the title gets one', () => {
    calendar('week', [block({ doctor: { id: 'd-1', user: { id: 'u-1', name: 'Kofi Mensah' } } })])

    expect(screen.getByText('Dr. Kofi Mensah · Blocked')).toBeInTheDocument()
  })

  // Review m3: the day view drew "Blocked" a second time on a line of its own under a title that now ends
  // in it. Every view says it once per block, whether the doctor is named or not.
  it.each([
    'month',
    'week',
    'day',
  ] as const)('%s view: a named block reads "Blocked" once', (view) => {
    calendar(view, [block()])

    expect(screen.getAllByText(/Blocked/)).toHaveLength(1)
  })

  it.each([
    'month',
    'week',
    'day',
  ] as const)('%s view: so does one whose doctor is not named', (view) => {
    calendar(view, [block({ doctor: null })])

    expect(screen.getAllByText(/Blocked/)).toHaveLength(1)
  })
})

describe('the day’s "more" sheet names the doctor too', () => {
  it('a block row reads the doctor, not "Doctor Blocked"', () => {
    renderWithRouter(
      <DayAppointmentsSheet
        open
        onOpenChange={() => {}}
        date={new Date()}
        events={[
          {
            id: 'b-1',
            title: 'Dr. Mathias Elorm · Blocked',
            date: new Date(at(10)),
            type: 'unavailability',
          },
        ]}
      />
    )

    expect(screen.getByText('Dr. Mathias Elorm · Blocked')).toBeInTheDocument()
    expect(screen.queryByText('Doctor Blocked')).not.toBeInTheDocument()
  })
})
