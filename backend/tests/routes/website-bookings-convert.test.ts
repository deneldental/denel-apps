/**
 * POST /api/website-bookings/:id/convert-to-appointment — the time of the booking (Task 8.8, P2-04).
 *
 * Converting a web booking is a booking like any other: it is always `scheduled`, so a time that has
 * already passed (more than five minutes back) is refused with the same sentence the New Appointment
 * form and `POST /api/appointments` use. Only the day was checked before.
 *
 * Database-free: the booking, the transaction and the writes are a small double. Only the clock is
 * faked, so the cases are exact.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  /** What the route inserted into `appointments`. */
  inserts: [] as Array<Record<string, unknown>>,
}))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn() }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn().mockResolvedValue(null),
  syncAppointmentCreated: vi.fn().mockResolvedValue(null),
}))
vi.mock('../../src/lib/doctor-availability', () => ({
  checkDoctorAvailable: vi.fn(async () => null),
}))

import { getDb } from '../../src/db'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { websiteBookingsApp } from '../../src/routes/website-bookings'

const app = new Hono<HonoEnv>()
app.route('/api/website-bookings', websiteBookingsApp)

const NOW = new Date('2026-11-12T12:00:00.000Z')
const minutesFromNow = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)

/** The route reads `date` and `time` in the server's own zone, so they are written the same way here. */
function localParts(d: Date) {
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  }
}

const BOOKING = {
  id: 'wb-1',
  name: 'Ama Mensah',
  phone: '0240000001',
  service: 'check_up',
  message: null,
  status: 'new',
  appointmentId: null,
  patientId: null,
  preferredDate: null,
  preferredTime: null,
}

function fakeDb() {
  const tx = {
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        state.inserts.push(values)
        return { returning: async () => [{ id: 'appt-new', ...values }] }
      },
    }),
    update: () => ({
      set: () => ({
        where: () => ({
          returning: async () => [{ ...BOOKING, status: 'booked', appointmentId: 'appt-new' }],
        }),
      }),
    }),
  }
  return {
    query: { websiteBookings: { findFirst: vi.fn(async () => BOOKING) } },
    transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
  } as unknown as ReturnType<typeof getDb>
}

function convert(at: Date) {
  return app.request('/api/website-bookings/wb-1/convert-to-appointment', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      patientId: '11111111-1111-4111-8111-111111111111',
      doctorId: '22222222-2222-4222-8222-222222222222',
      type: 'check_up',
      ...localParts(at),
    }),
  })
}

beforeEach(() => {
  state.inserts = []
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.mocked(getDb).mockReturnValue(fakeDb())
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'u-1',
    email: 'u@x.test',
    name: 'U',
    role: null,
    roleId: 'receptionist',
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('POST /api/website-bookings/:id/convert-to-appointment — the time (P2-04)', () => {
  it('a web booking for a past time is refused', async () => {
    const res = await convert(minutesFromNow(-120))

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({
      error: 'That time has already passed. Choose a time from now on.',
      code: 'APPOINTMENT_TIME_PAST',
    })
    // Nothing was made: no appointment, and the booking is not marked booked.
    expect(state.inserts).toHaveLength(0)
  })

  it('a future one converts', async () => {
    const res = await convert(minutesFromNow(180))

    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      success: boolean
      data: { appointment: { status: string }; booking: { status: string } }
    }
    expect(body.success).toBe(true)
    expect(body.data.booking.status).toBe('booked')
    expect(body.data.appointment.status).toBe('scheduled')
    expect(state.inserts).toHaveLength(1)
  })

  it('a time inside the five-minute grace converts, and one just outside it does not', async () => {
    expect((await convert(minutesFromNow(-3))).status).toBe(200)
    expect((await convert(minutesFromNow(-7))).status).toBe(400)
    expect(state.inserts).toHaveLength(1)
  })
})
