/**
 * Task 8.22-G (G-3a, P2-239) — Scheduling's right panel shows its title whole.
 *
 * Seen live at 1440 px: the panel's title read "Today's Appoi…". The header is one row (the title, then
 * the Walk-in and New buttons) and the title carried `truncate`, so it gave way to the buttons by being cut
 * off. It now wraps ("Today's" over "Appointments") instead: a flex item's smallest width is its longest
 * word, so it never gets narrower than "Appointments" and never runs under the buttons.
 *
 * jsdom has no layout, so the fix is pinned the way a class change is: the title carries nothing that cuts
 * or pins it to one line. The column is real; the sheets it opens are stubbed.
 */
import { screen } from '@testing-library/react'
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
vi.mock('@/lib/permissions-context', () => ({ useCan: vi.fn().mockReturnValue(true) }))

afterEach(() => vi.clearAllMocks())

const CUTTING_CLASSES = ['truncate', 'whitespace-nowrap', 'text-ellipsis', 'overflow-hidden']

describe('the panel title is not cut off', () => {
  it('reads "Today\'s Appointments" in full, as a heading', () => {
    renderWithRouter(<UpcomingAppointmentsColumn appointments={[]} unavailability={[]} />)

    expect(screen.getByRole('heading', { name: "Today's Appointments" })).toHaveTextContent(
      "Today's Appointments"
    )
  })

  it.each(CUTTING_CLASSES)('the title does not carry %s: it wraps where it is narrow', (cls) => {
    renderWithRouter(<UpcomingAppointmentsColumn appointments={[]} unavailability={[]} />)

    expect(screen.getByRole('heading', { name: "Today's Appointments" })).not.toHaveClass(cls)
  })

  it('a doctor’s panel (no buttons beside the title) says it the same way', () => {
    renderWithRouter(
      <UpcomingAppointmentsColumn appointments={[]} unavailability={[]} isClinicalUser />
    )

    const title = screen.getByRole('heading', { name: "Today's Appointments" })
    for (const cls of CUTTING_CLASSES) expect(title).not.toHaveClass(cls)
  })
})
