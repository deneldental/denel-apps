// @vitest-environment jsdom
/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * Final-fix V-14 (second final review R5, finding 2) — the patient app's Home card "Next appointment".
 *
 * Home picked the next appointment with `status === 'scheduled'`. The visit a patient has just confirmed on
 * the reminder link is `confirmed`, and a visit the clinic moved is `rescheduled`, so after a Yes the card
 * said "No upcoming appointments". It asks `lib/appointment-status.ts` now, the server's pre-arrival set.
 *
 * The page is real; the network and the signed-in patient are stubbed.
 */
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/api', () => ({ api }))
vi.mock('@/lib/patient-auth', () => ({
  usePatientAuth: () => ({ patient: { name: 'Ama Mensah', patientId: 'P-0001' } }),
}))

import PatientHomePage from '@/pages/patient/HomePage'

const DAY = 24 * 60 * 60 * 1000

function appointment(status: string, days: number, doctor = 'Dr. Owusu') {
  return {
    id: `${status}-${days}`,
    date: new Date(Date.now() + days * DAY).toISOString(),
    type: 'check_up',
    status,
    doctor: { user: { name: doctor } },
  }
}

/** Home as the patient opens it, with these visits on the server. */
function openHome(appointments: unknown[]) {
  api.get.mockImplementation(async (path: string) =>
    path === '/api/patient-portal/appointments'
      ? { success: true, data: appointments }
      : { success: true, data: { invoices: [], wallet: { creditBalance: 0 } } }
  )
  render(
    <MemoryRouter>
      <PatientHomePage />
    </MemoryRouter>
  )
}

beforeEach(() => api.get.mockReset())
afterEach(() => cleanup())

describe('the Next appointment card', () => {
  it.each([
    'scheduled',
    'confirmed',
    'rescheduled',
    'booked',
    'unconfirmed',
  ])('shows a %s visit still ahead', async (status) => {
    openHome([appointment(status, 2)])

    expect(await screen.findByText(/Dr\. Owusu/)).toBeTruthy()
    expect(screen.queryByText('No upcoming appointments')).toBeNull()
  })

  it('shows the soonest visit when several are upcoming, whatever their statuses', async () => {
    openHome([
      appointment('scheduled', 9, 'Dr. Later'),
      appointment('confirmed', 4, 'Dr. Confirmed'),
      appointment('rescheduled', 2, 'Dr. Moved'),
      appointment('completed', 1, 'Dr. Finished'),
    ])

    expect(await screen.findByText(/Dr\. Moved/)).toBeTruthy()
    expect(screen.queryByText(/Dr\. Finished/)).toBeNull()
    expect(screen.queryByText(/Dr\. Confirmed/)).toBeNull()
  })

  it.each([
    'completed',
    'cancelled',
    'no_show',
    'checked_in',
  ])('does not show a %s visit as the next appointment', async (status) => {
    openHome([appointment(status, 2)])

    expect(await screen.findByText('No upcoming appointments')).toBeTruthy()
  })

  it('does not show a confirmed visit that has already passed', async () => {
    openHome([appointment('confirmed', -2)])

    expect(await screen.findByText('No upcoming appointments')).toBeTruthy()
  })
})
