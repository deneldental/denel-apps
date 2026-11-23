/**
 * Task 8.18, fix round 1 — the two appointment reads name the doctor columns they carry.
 *
 * `GET /api/appointments` and `GET /api/appointments/:id` loaded
 * `doctor: { with: { user: true, specialist: { with: { user: true } } } }`, so every `appointments:read`
 * holder was sent, for every specialist-made doctor, a whole `specialists` row (TIN, payout method and the
 * bank or mobile-money account details, commission and withholding rates, the calendar id, contact details)
 * and a whole `user` row for the doctor's login (e-mail, phone, role, ban state, username...). The Overview's
 * action items call the LIST for tomorrow's visits on every receptionist and administrator page load, so
 * every one of those browsers received them. They now ask for named columns only: the union of what the
 * screens read.
 *
 *   doctor.user                  id    the Team app matches its signed-in user (`doctor.user.id === user.id`)
 *                                name  every screen (the calendar, the lists, the detail and action dialogs,
 *                                      the Team app's pages, the reports app's table)
 *   doctor.specialist            name  the server builds `doctor.user` from it for a doctor made by Add
 *                                      specialist, who has no login of his own (no screen reads it as it is)
 *   doctor.specialist.user       id, name   the same, for a specialist who has a login
 *
 * Contact details are NOT among them: no screen reads `doctor.user.email` or `.phone`, so the synthetic `user`
 * the route builds for a specialist-made doctor is `{ id, name }` too. The `patient` rows and the `doctors`
 * row (specialty, licence number, bio, contact number: the detail dialog shows the specialty) are left as they
 * are. DB-free: `getDb` hands back a stand-in that records the options each read was given, so the test looks
 * at WHAT WAS ASKED, as the lab and patient-app tests do; `integration/appointments-reads-columns.test.ts`
 * runs both reads against the real database with a specialist whose every sensitive column is filled in.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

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
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn().mockResolvedValue({ success: true }) }))
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn().mockResolvedValue(null),
  syncAppointmentCreated: vi.fn().mockResolvedValue(null),
  syncAppointmentDeleted: vi.fn().mockResolvedValue(null),
  syncAppointmentUpdated: vi.fn().mockResolvedValue(null),
}))

import { getDb } from '../../src/db'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import {
  APPOINTMENT_DOCTOR_SPECIALIST_COLUMNS,
  APPOINTMENT_DOCTOR_USER_COLUMNS,
  appointmentsApp,
} from '../../src/routes/appointments'

// ── Fake DB ───────────────────────────────────────────────────────────────────

type ReadOptions = {
  with?: { patient?: unknown; doctor?: { columns?: unknown; with?: Record<string, unknown> } }
  [key: string]: unknown
}

/** The options every `appointments` relational read was given, in order. */
const asked: Array<{ read: 'findMany' | 'findFirst'; options: ReadOptions }> = []

/** The rows the stand-in answers with: what a driver hands back for the relations that were asked for. */
let rows: Array<Record<string, unknown>> = []

function fakeDb() {
  return {
    query: {
      appointments: {
        findMany: vi.fn(async (options: ReadOptions) => {
          asked.push({ read: 'findMany', options })
          return rows
        }),
        findFirst: vi.fn(async (options: ReadOptions) => {
          asked.push({ read: 'findFirst', options })
          return rows[0]
        }),
      },
    },
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/appointments', appointmentsApp)
  return app
}

beforeEach(() => {
  asked.length = 0
  rows = []
  vi.mocked(getDb).mockReturnValue(fakeDb() as never)
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'u-reception',
    email: 'reception@deneldental.com',
    name: 'Reception',
    role: 'user',
    roleId: 'receptionist',
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true as never)
})
afterEach(() => vi.clearAllMocks())

/** The doctor relation the single read of this request asked for. */
async function doctorAskedBy(path: string) {
  const res = await buildApp().request(`/api/appointments${path}`)
  expect(res.status, path).toBe(200)
  expect(asked, path).toHaveLength(1)
  return { asked: asked[0].options.with, answer: (await res.json()) as { data: unknown } }
}

const SECRET_NAMES = [
  'tin',
  'payoutMethod',
  'payoutAccountDetails',
  'gcalCalendarId',
  'defaultCommissionRate',
  'withholdingTaxRate',
  'contactEmail',
  'contactPhone',
  'registrationNumber',
  'specialistType',
  'email',
  'phone',
  'image',
  'role',
  'roleId',
  'banned',
  'username',
  'mustChangePassword',
]

describe('the doctor columns of the appointment reads', () => {
  it('the lists are exactly what the screens read, and no sensitive column is on them', () => {
    expect(APPOINTMENT_DOCTOR_USER_COLUMNS).toEqual({ id: true, name: true })
    expect(APPOINTMENT_DOCTOR_SPECIALIST_COLUMNS).toEqual({ name: true })
    for (const column of SECRET_NAMES) {
      expect(APPOINTMENT_DOCTOR_USER_COLUMNS, column).not.toHaveProperty(column)
      expect(APPOINTMENT_DOCTOR_SPECIALIST_COLUMNS, column).not.toHaveProperty(column)
    }
  })

  it.each([
    ['GET /api/appointments', ''],
    ['GET /api/appointments/:id', '/appt-1'],
  ])('%s asks for named columns of the login and of the specialist', async (_label, path) => {
    rows = [{ id: 'appt-1', doctor: null }]

    const { asked: relations } = await doctorAskedBy(path)

    // The doctor's login and the specialist, each by name; the specialist's own login likewise.
    expect(relations?.doctor?.with).toEqual({
      user: { columns: { id: true, name: true } },
      specialist: {
        columns: { name: true },
        with: { user: { columns: { id: true, name: true } } },
      },
    })
    // The `doctors` row and the `patient` rows are left as they are.
    expect(relations?.doctor?.columns).toBeUndefined()
    expect(relations?.patient).toBe(true)
    // Not one sensitive column name is anywhere in what was asked.
    const asking = JSON.stringify(relations?.doctor)
    for (const column of SECRET_NAMES) expect(asking, column).not.toContain(`"${column}"`)
  })
})

describe('the doctor the appointment reads answer', () => {
  /** Both reads answer a specialist-made doctor the same way: through the one list and the one single read. */
  async function doctorsAnswered(source: Array<Record<string, unknown>>) {
    rows = source
    const list = (await (await buildApp().request('/api/appointments')).json()) as {
      data: Array<{ doctor: Record<string, unknown> | null }>
    }
    asked.length = 0
    const single = (await (await buildApp().request('/api/appointments/appt-0')).json()) as {
      data: { doctor: Record<string, unknown> | null }
    }
    return { list: list.data.map((a) => a.doctor), single: single.data.doctor }
  }

  it('a doctor made by Add specialist is `{ id, name }` built from the specialist: no e-mail, no phone', async () => {
    const { list, single } = await doctorsAnswered([
      {
        id: 'appt-0',
        doctor: {
          id: 'd-1',
          specialty: 'Orthodontics',
          user: null,
          specialist: { name: 'Yaw Asare', user: null },
        },
      },
    ])

    for (const doctor of [list[0], single]) {
      expect(doctor?.user).toEqual({ id: null, name: 'Dr. Yaw Asare' })
      // The `doctors` row is whole, and the specialist is the narrowed one that was loaded.
      expect(doctor).toMatchObject({ id: 'd-1', specialty: 'Orthodontics' })
      expect(doctor?.specialist).toEqual({ name: 'Yaw Asare', user: null })
    }
  })

  it('the specialist’s login names him before the specialist row does, and gives its id', async () => {
    const { list, single } = await doctorsAnswered([
      {
        id: 'appt-0',
        doctor: {
          id: 'd-2',
          user: null,
          specialist: { name: 'Specialist Row', user: { id: 'u-akua', name: 'Akua Login' } },
        },
      },
    ])

    for (const doctor of [list[0], single]) {
      expect(doctor?.user).toEqual({ id: 'u-akua', name: 'Dr. Akua Login' })
    }
  })

  it('a doctor whose row points at a login keeps that login, titled once', async () => {
    const { list, single } = await doctorsAnswered([
      {
        id: 'appt-0',
        doctor: { id: 'd-3', user: { id: 'u-kofi', name: 'Dr. Kofi Mensah' }, specialist: null },
      },
    ])

    for (const doctor of [list[0], single]) {
      expect(doctor?.user).toEqual({ id: 'u-kofi', name: 'Dr. Kofi Mensah' })
    }
  })

  it('a visit with no doctor is answered as it is', async () => {
    const { list, single } = await doctorsAnswered([{ id: 'appt-0', doctor: null }])

    expect(list[0]).toBeNull()
    expect(single).toBeNull()
  })
})
