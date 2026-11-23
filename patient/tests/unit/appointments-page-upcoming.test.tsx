// @vitest-environment jsdom
/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * Final-fix V-14 (second final review R5, finding 2) — which visits the Appointments page lets a patient
 * ask to reschedule or cancel.
 *
 * The page offered Reschedule and Cancel for `scheduled` and `confirmed` visits only (`isUpcomingActive`),
 * so a visit the clinic had moved (`rescheduled`) could not be changed from the app. It asks
 * `lib/appointment-status.ts` now, the server's pre-arrival set: a visit the patient has not arrived for
 * and whose start has not passed. (Both buttons only send a REQUEST to the clinic; the server accepts one
 * for any visit.)
 *
 * The page is real; the network is stubbed.
 */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/api', () => ({ api }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import PatientAppointmentsPage from '@/pages/patient/AppointmentsPage'

const DAY = 24 * 60 * 60 * 1000

function appointment(status: string, days: number, doctor = 'Owusu') {
  return {
    id: `${status}-${days}`,
    date: new Date(Date.now() + days * DAY).toISOString(),
    type: 'check_up',
    status,
    durationMinutes: 30,
    notes: null,
    doctor: { user: { name: doctor } },
  }
}

/** The page as the patient opens it, with these visits on the server (and no booking requests). */
async function openAppointments(appointments: unknown[]) {
  api.get.mockImplementation(async (path: string) =>
    path === '/api/patient-portal/appointments'
      ? { success: true, data: appointments }
      : { success: true, data: [] }
  )
  render(<PatientAppointmentsPage />)
  // The visits are listed once they are read.
  await screen.findAllByText(/Dr\. /)
}

const buttons = (name: string) => screen.queryAllByRole('button', { name })

beforeEach(() => api.get.mockReset())
afterEach(() => cleanup())

describe('Reschedule and Cancel on an upcoming visit', () => {
  it.each([
    'scheduled',
    'confirmed',
    'rescheduled',
    'booked',
    'unconfirmed',
  ])('a %s visit still ahead offers both', async (status) => {
    await openAppointments([appointment(status, 2)])

    expect(buttons('Reschedule')).toHaveLength(1)
    expect(buttons('Cancel')).toHaveLength(1)
  })

  it('a patient who answered Yes and a visit the clinic moved each get their own buttons', async () => {
    await openAppointments([
      appointment('confirmed', 2, 'Confirmed'),
      appointment('rescheduled', 4, 'Moved'),
    ])

    expect(buttons('Reschedule')).toHaveLength(2)
    expect(buttons('Cancel')).toHaveLength(2)
  })

  it.each([
    'checked_in',
    'in_chair',
    'completed',
  ])('a %s visit offers neither: the patient has arrived or it is over', async (status) => {
    await openAppointments([appointment(status, 2)])

    expect(buttons('Reschedule')).toHaveLength(0)
    expect(buttons('Cancel')).toHaveLength(0)
  })

  it('a confirmed visit whose start has passed offers neither', async () => {
    await openAppointments([appointment('confirmed', -2)])

    expect(buttons('Reschedule')).toHaveLength(0)
    expect(buttons('Cancel')).toHaveLength(0)
  })
})
