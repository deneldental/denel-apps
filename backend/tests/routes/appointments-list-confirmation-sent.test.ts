/**
 * Task 8.21-C (P2-174): the Activities card marks an unconfirmed visit "Sent 10:15" from the
 * `confirmationSentAt` the visit list carries, and asks before a second text goes out. Fix round 1: the same
 * reads must NOT carry `confirmationToken`, the bearer credential of the patient's confirm link.
 *
 * `GET /api/appointments` and `GET /api/appointments/:id` read a visit with Drizzle's `columns`. This pins the
 * two halves of what they may ask: the token is not among the columns read, and `confirmationSentAt` is (it is
 * read when `columns` is absent, names it `true`, or is an exclusion list that does not name it). The reads'
 * answers, on the real driver, are in `tests/integration/appointment-answers-omit-token.test.ts`; the mocked
 * `findMany` here ignores its arguments, so what is checked is what the route ASKS for.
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
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => ({})) }))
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
vi.mock('../../src/lib/pending-medical-record-service', () => ({
  ensurePendingMedicalRecord: vi.fn().mockResolvedValue({}),
}))

import { getDb } from '../../src/db'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { appointmentsApp } from '../../src/routes/appointments'

const SENT_AT = '2026-11-24T10:15:00.000Z'

const receptionist = {
  id: 'u-rec',
  email: 'rec@deneldental.com',
  name: 'Reception',
  role: 'user',
  roleId: 'receptionist',
}

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/appointments', appointmentsApp)
  return app
}

beforeEach(() => {
  vi.mocked(getCurrentUser).mockResolvedValue(receptionist)
  vi.mocked(checkPermission).mockResolvedValue(true)
})
afterEach(() => vi.clearAllMocks())

type Columns = Record<string, boolean> | undefined

/** True when a Drizzle `columns` option reads `column`: absent, `true`, or an exclusion list not naming it. */
function reads(columns: Columns, column: string): boolean {
  if (!columns) return true
  const values = Object.values(columns)
  const isExclusion = values.length > 0 && values.every((v) => v === false)
  return isExclusion ? columns[column] !== false : columns[column] === true
}

describe('the visit reads carry when the confirmation was sent, and never the link token (P2-174)', () => {
  const findMany = vi.fn()
  const findFirst = vi.fn()
  const row = (id: string, sentAt: Date | null) => ({
    id,
    status: 'scheduled',
    confirmationResponse: null,
    confirmationSentAt: sentAt,
    patient: { id: `pat-${id}`, name: 'Ama Mensah', phone: '0240000001' },
    doctor: null,
  })

  beforeEach(() => {
    findMany.mockReset()
    findFirst.mockReset()
    findMany.mockResolvedValue([row('appt-1', new Date(SENT_AT)), row('appt-2', null)])
    findFirst.mockResolvedValue(row('appt-1', new Date(SENT_AT)))
    vi.mocked(getDb).mockReturnValue({ query: { appointments: { findMany, findFirst } } } as never)
  })

  it('the list answers the sent time of a visit that was texted, and null for one that was not', async () => {
    const res = await makeApp().request('/api/appointments')

    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      data: Array<{ id: string; confirmationSentAt: string | null }>
    }
    expect(body.data.map((a) => [a.id, a.confirmationSentAt])).toEqual([
      ['appt-1', SENT_AT],
      ['appt-2', null],
    ])
  })

  it('the list reads the sent time and not the token', async () => {
    await makeApp().request('/api/appointments')

    expect(findMany).toHaveBeenCalledTimes(1)
    const { columns } = findMany.mock.calls[0][0] as { columns: Columns }
    expect(reads(columns, 'confirmationSentAt')).toBe(true)
    expect(reads(columns, 'confirmationToken')).toBe(false)
  })

  it('one visit reads the sent time and not the token', async () => {
    const res = await makeApp().request('/api/appointments/appt-1')

    expect(res.status).toBe(200)
    expect(findFirst).toHaveBeenCalledTimes(1)
    const { columns } = findFirst.mock.calls[0][0] as { columns: Columns }
    expect(reads(columns, 'confirmationSentAt')).toBe(true)
    expect(reads(columns, 'confirmationToken')).toBe(false)
  })

  it('what counts as reading a column: absent, true, or an exclusion list that does not name it', () => {
    expect(reads(undefined, 'confirmationToken')).toBe(true)
    expect(reads({ confirmationToken: false }, 'confirmationToken')).toBe(false)
    expect(reads({ confirmationToken: false }, 'confirmationSentAt')).toBe(true)
    expect(reads({ id: true }, 'confirmationSentAt')).toBe(false)
    expect(reads({ id: true, confirmationSentAt: true }, 'confirmationSentAt')).toBe(true)
  })
})
