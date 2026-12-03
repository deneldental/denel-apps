/**
 * Task 8.22-G (G-4, P2-240) — a day cell of the month calendar is named for what pressing it does.
 *
 * Every day of the month view is a button, and every one was named "Add appointment on Dec 3, 2026". For the
 * front desk that is true: pressing it opens the New Appointment sheet on that day. For a doctor, who cannot
 * book, pressing it only shows that day in the panel beside the calendar, so a screen reader announced an
 * action that never happens. The cell now reads "Show Dec 3, 2026" for a role that cannot book; the front
 * desk's name is unchanged.
 *
 * What decides is the booking permission, the one that decides the "New" button and whether a pressed day
 * opens the sheet: the page reads `appointments:create` (a clinical role that lacks it is `isClinicalUser`),
 * the shell hands the answer to the calendar as `canBook`, and the month view names its cells from it. The
 * first block goes through all of that (the page, the shell, the calendar and the month view are real; the
 * day panel, the two dialogs and the New Appointment sheet are stand-ins, the sheet's for "it opened" and the
 * panel's for "this is the day it shows"; the permissions and the two reads are stubbed). The second drives
 * the month view and the calendar directly.
 */
import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({
  granted: new Set<string>(),
  roleId: 'receptionist',
}))

vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({
    hasPermission: (module: string, action: string) => session.granted.has(`${module}:${action}`),
    isLoading: false,
    isAdmin: false,
    roleId: session.roleId,
    roleName: session.roleId,
  }),
}))
vi.mock('@/lib/actions/appointments', () => ({
  getAppointments: vi.fn().mockResolvedValue({ success: true, data: [] }),
}))
vi.mock('@/lib/actions/doctor-availability', () => ({
  getDoctorUnavailability: vi.fn().mockResolvedValue({ success: true, data: [] }),
}))
vi.mock('@/lib/api-client', () => ({
  api: {
    get: vi.fn().mockResolvedValue({ success: true, data: { id: 'doc-1', name: 'Dr. Owusu' } }),
  },
}))
vi.mock('@/lib/loading-context', () => ({ useLoading: () => ({ setIsLoading: () => {} }) }))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: [], isLoading: false, error: null }),
}))
vi.mock('@/features/appointments/components/add-appointment-sheet', () => ({
  AddAppointmentSheet: ({ open, defaultDate }: { open?: boolean; defaultDate?: Date }) =>
    open ? (
      <div role="dialog" aria-label="New Appointment">
        {`New appointment on ${defaultDate ? defaultDate.toDateString() : 'no day'}`}
      </div>
    ) : null,
}))
vi.mock('@/features/appointments/components/upcoming-appointments-column', () => ({
  UpcomingAppointmentsColumn: ({ selectedDate }: { selectedDate?: Date }) => (
    <div data-testid="day-panel">{selectedDate ? selectedDate.toDateString() : ''}</div>
  ),
}))
vi.mock('@/features/appointments/components/appointment-detail-dialog', () => ({
  AppointmentDetailDialog: () => null,
}))
vi.mock('@/features/appointments/components/unavailability-detail-dialog', () => ({
  UnavailabilityDetailDialog: () => null,
}))

import { AppointmentCalendar } from '@/features/appointments/components/appointment-calendar'
import { MonthView } from '@/features/appointments/components/calendar/month-view'
import AppointmentsPage from '@/features/appointments/pages'
import { renderWithRouter } from './_test-utils'

beforeEach(() => {
  session.granted.clear()
  session.roleId = 'receptionist'
})
afterEach(() => vi.clearAllMocks())

/** Thursday 3 December 2026 at noon, local time: the month view's grid then runs 30 Nov to 3 Jan. */
const DAY = new Date(2026, 11, 3, 12)
const ROUTE = '/?date=2026-12-03T12:00:00&view=month'
const EMPTY_LOOKUP = new Map<string, { colour?: string }>()

const addCell = () => screen.findByRole('button', { name: 'Add appointment on Dec 3, 2026' })
const showCell = () => screen.findByRole('button', { name: 'Show Dec 3, 2026' })
const anyAddCell = () => screen.queryAllByRole('button', { name: /^Add appointment on / })
const anyShowCell = () => screen.queryAllByRole('button', { name: /^Show / })

describe('the Scheduling page names a day cell by the booking permission', () => {
  it('reception (appointments:create): "Add appointment on <date>", and pressing it opens the New Appointment sheet on that day', async () => {
    session.granted = new Set(['appointments:read', 'appointments:create', 'patients:read'])
    renderWithRouter(<AppointmentsPage />, { initialRoute: ROUTE })

    fireEvent.click(await addCell())

    expect(anyShowCell()).toHaveLength(0)
    expect(screen.getByRole('dialog', { name: 'New Appointment' })).toHaveTextContent(
      `New appointment on ${DAY.toDateString()}`
    )
    expect(screen.getByTestId('day-panel')).toHaveTextContent(DAY.toDateString())
  })

  it('a doctor (no appointments:create): "Show <date>", and pressing it shows the day in the panel and opens no sheet', async () => {
    session.granted = new Set(['appointments:read', 'medical_records:read'])
    session.roleId = 'doctor'
    renderWithRouter(<AppointmentsPage />, { initialRoute: ROUTE })

    fireEvent.click(await showCell())

    expect(anyAddCell()).toHaveLength(0)
    expect(screen.getByTestId('day-panel')).toHaveTextContent(DAY.toDateString())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('every day of the grid is named the same way: 35 days from 30 Nov to 3 Jan, none of them an "Add appointment"', async () => {
    session.granted = new Set(['appointments:read', 'medical_records:read'])
    session.roleId = 'doctor'
    renderWithRouter(<AppointmentsPage />, { initialRoute: ROUTE })

    await showCell()

    expect(anyShowCell()).toHaveLength(35)
    expect(screen.getByRole('button', { name: 'Show Nov 30, 2026' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show Jan 3, 2027' })).toBeInTheDocument()
    expect(anyAddCell()).toHaveLength(0)
  })

  it('the permission decides, not the role: a doctor who holds appointments:create can book, so the name stays', async () => {
    session.granted = new Set(['appointments:read', 'appointments:create', 'medical_records:read'])
    session.roleId = 'doctor'
    renderWithRouter(<AppointmentsPage />, { initialRoute: ROUTE })

    fireEvent.click(await addCell())

    expect(anyShowCell()).toHaveLength(0)
    expect(screen.getByRole('dialog', { name: 'New Appointment' })).toBeInTheDocument()
  })
})

describe('the month view and the calendar', () => {
  const press = vi.fn()

  it('names a cell "Add appointment on <date>" unless it is told the role cannot book (reception unchanged)', () => {
    renderWithRouter(
      <MonthView date={DAY} events={[]} onDateClick={press} appointmentTypesLookup={EMPTY_LOOKUP} />
    )

    expect(screen.getByRole('button', { name: 'Add appointment on Dec 3, 2026' })).toBeEnabled()
    expect(anyShowCell()).toHaveLength(0)
  })

  it('canBook true reads the same as no answer at all', () => {
    renderWithRouter(
      <MonthView
        date={DAY}
        events={[]}
        onDateClick={press}
        canBook
        appointmentTypesLookup={EMPTY_LOOKUP}
      />
    )

    expect(screen.getByRole('button', { name: 'Add appointment on Dec 3, 2026' })).toBeEnabled()
    expect(anyShowCell()).toHaveLength(0)
  })

  it('canBook false names every cell "Show <date>", and the cell still selects its day', () => {
    renderWithRouter(
      <MonthView
        date={DAY}
        events={[]}
        onDateClick={press}
        canBook={false}
        appointmentTypesLookup={EMPTY_LOOKUP}
      />
    )

    expect(anyAddCell()).toHaveLength(0)
    expect(anyShowCell()).toHaveLength(35)
    fireEvent.click(screen.getByRole('button', { name: 'Show Dec 3, 2026' }))
    expect(press).toHaveBeenCalledTimes(1)
    const day = press.mock.calls[0][0] as Date
    expect(day.getFullYear()).toBe(2026)
    expect(day.getMonth()).toBe(11)
    expect(day.getDate()).toBe(3)
  })

  it('a month view with no handler keeps its cells disabled, whatever it is called', () => {
    renderWithRouter(
      <MonthView date={DAY} events={[]} canBook={false} appointmentTypesLookup={EMPTY_LOOKUP} />
    )

    expect(screen.getByRole('button', { name: 'Show Dec 3, 2026' })).toBeDisabled()
  })

  it('the calendar hands canBook to its month view', () => {
    renderWithRouter(
      <AppointmentCalendar
        appointments={[]}
        unavailability={[]}
        onDateClick={press}
        canBook={false}
      />,
      { initialRoute: ROUTE }
    )

    expect(screen.getByRole('button', { name: 'Show Dec 3, 2026' })).toBeInTheDocument()
    expect(anyAddCell()).toHaveLength(0)
  })

  it('the calendar says "Add appointment on <date>" when it is not told', () => {
    renderWithRouter(
      <AppointmentCalendar appointments={[]} unavailability={[]} onDateClick={press} />,
      { initialRoute: ROUTE }
    )

    expect(
      screen.getByRole('button', { name: 'Add appointment on Dec 3, 2026' })
    ).toBeInTheDocument()
    expect(anyShowCell()).toHaveLength(0)
  })
})
