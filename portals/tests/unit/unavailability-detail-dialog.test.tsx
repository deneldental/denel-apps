/**
 * Pins the fix for finding H5 (bullet 2)
 * (project-docs/patient-records-and-scheduling-audit.md): "Remove Block" had
 * no permission check at all in the UI, while the backend requires
 * appointments:delete (`DELETE /api/doctors/unavailability/:id`) — an
 * always-403 trap for anyone lacking it. The button is now gated on
 * `useCan('appointments', 'delete')`.
 */
import { screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UnavailabilityDetailDialog } from '@/features/appointments/components/unavailability-detail-dialog'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/actions/doctor-availability', () => ({
  deleteUnavailability: vi.fn().mockResolvedValue({ success: true }),
}))
vi.mock('@/lib/permissions-context', () => ({ useCan: vi.fn() }))

import { useCan } from '@/lib/permissions-context'

const mockUseCan = vi.mocked(useCan)

const unavailability = {
  id: 'unavail-1',
  doctorId: 'doc-1',
  startTime: new Date('2027-01-15T09:00:00Z'),
  endTime: new Date('2027-01-15T10:00:00Z'),
  reason: 'Lunch',
  doctor: { user: { name: 'Dr. Mensah' } },
}

afterEach(() => vi.clearAllMocks())

describe('UnavailabilityDetailDialog — Remove Block permission gate [H5]', () => {
  it('hides "Remove Block" when the caller lacks appointments:delete', () => {
    mockUseCan.mockReturnValue(false)
    renderWithRouter(
      <UnavailabilityDetailDialog open onOpenChange={() => {}} unavailability={unavailability} />
    )
    expect(screen.queryByText('Remove Block')).not.toBeInTheDocument()
  })

  it('shows "Remove Block" when the caller has appointments:delete', () => {
    mockUseCan.mockReturnValue(true)
    renderWithRouter(
      <UnavailabilityDetailDialog open onOpenChange={() => {}} unavailability={unavailability} />
    )
    expect(screen.getByText('Remove Block')).toBeInTheDocument()
  })
})

// Task 8.20-C (P2-151): the dialog said "Doctor: Unknown Doctor" for a doctor made by Add specialist, whose
// block the server named from the doctor's own login only. It reads `doctor.user` (now built for every sort
// of doctor) through the same helper as the Blocked list and the calendar chip.
describe('UnavailabilityDetailDialog — the doctor is named (P2-151)', () => {
  const doctorLine = () => screen.getByText('Doctor').nextElementSibling

  it('a doctor made by Add specialist is "Dr. Mathias Elorm"', () => {
    mockUseCan.mockReturnValue(false)
    renderWithRouter(
      <UnavailabilityDetailDialog
        open
        onOpenChange={() => {}}
        unavailability={{
          ...unavailability,
          doctor: { user: { name: 'Dr. Mathias Elorm' } },
        }}
      />
    )

    expect(doctorLine()).toHaveTextContent('Dr. Mathias Elorm')
    expect(screen.queryByText('Unknown Doctor')).not.toBeInTheDocument()
  })

  it('the title goes on once and only once', () => {
    mockUseCan.mockReturnValue(false)
    renderWithRouter(
      <UnavailabilityDetailDialog
        open
        onOpenChange={() => {}}
        unavailability={{ ...unavailability, doctor: { user: { name: 'Kofi Mensah' } } }}
      />
    )
    expect(doctorLine()).toHaveTextContent(/^Dr\. Kofi Mensah$/)

    // The fixture's own "Dr. Mensah" is not titled a second time.
    renderWithRouter(
      <UnavailabilityDetailDialog open onOpenChange={() => {}} unavailability={unavailability} />
    )
    expect(screen.getAllByText('Dr. Mensah')).toHaveLength(1)
  })

  it('a block whose doctor is not named still says "Unknown Doctor"', () => {
    mockUseCan.mockReturnValue(false)
    const { doctor: _doctor, ...unnamed } = unavailability
    renderWithRouter(
      <UnavailabilityDetailDialog open onOpenChange={() => {}} unavailability={unnamed} />
    )

    expect(doctorLine()).toHaveTextContent('Unknown Doctor')
  })
})
