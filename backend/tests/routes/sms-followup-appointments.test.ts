/**
 * GET /api/sms/followup-appointments (batch B2, 3-7).
 *
 * The list feeds the Follow-up SMS tab, whose text says "your recent {{type}} appointment". It sent
 * the stored type as it is — the lowercase slug, `check_up`, which the new-system seed makes the
 * normal case. The answer now carries `typeLabel`: the type's display name, or the slug made
 * readable, never the slug. `appointmentType` keeps the stored value for any other reader.
 */

import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  completed: [] as Array<Record<string, unknown>>,
  /** appointment_types rows: name → display name. */
  types: [] as Array<{ name: string; displayName: string | null }>,
  typeReads: 0,
}))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
  },
  validateBackendEnv: vi.fn(),
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => ({
    query: { appointments: { findMany: vi.fn(async () => state.completed) } },
    // The one read of appointment_types.
    select: () => ({
      from: () => ({
        where: async () => {
          state.typeReads++
          return state.types
        },
      }),
    }),
  })),
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(),
  getHubtelCredentials: vi.fn(),
}))

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { smsApp } from '../../src/routes/sms'

const app = new Hono<HonoEnv>()
app.route('/api/sms', smsApp)

const USER = { id: 'u-1', email: 'u@x.test', name: 'U', role: null, roleId: 'receptionist' }
const PATIENT = {
  name: 'Ama Mensah',
  phone: '0240000001',
  isChild: false,
  guardianPhone: null,
  doNotContact: false,
}

function visit(id: string, type: string | null) {
  return {
    id,
    patientId: `p-${id}`,
    patient: PATIENT,
    date: new Date('2026-10-27T09:00:00Z'),
    type,
  }
}

async function list() {
  const res = await app.request('/api/sms/followup-appointments')
  return {
    status: res.status,
    body: (await res.json()) as { data: Array<Record<string, unknown>> },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  state.completed = []
  state.types = []
  state.typeReads = 0
  vi.mocked(getCurrentUser).mockResolvedValue(USER as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})

describe('GET /api/sms/followup-appointments — the type is named, not slugged (3-7)', () => {
  it("returns the appointment type's display name as typeLabel, and keeps the stored value", async () => {
    state.completed = [visit('a1', 'check_up')]
    state.types = [{ name: 'check_up', displayName: 'Check-up' }]

    const { status, body } = await list()

    expect(status).toBe(200)
    expect(body.data).toEqual([
      expect.objectContaining({
        appointmentId: 'a1',
        appointmentType: 'check_up',
        typeLabel: 'Check-up',
      }),
    ])
  })

  it('a type with no display name, or no row at all, is the slug made readable — never the slug', async () => {
    state.completed = [visit('a1', 'check_up'), visit('a2', 'teeth_whitening')]
    state.types = [{ name: 'check_up', displayName: null }]

    const { body } = await list()

    expect(body.data.map((r) => r.typeLabel)).toEqual(['Check up', 'Teeth whitening'])
    expect(JSON.stringify(body.data.map((r) => r.typeLabel))).not.toContain('_')
  })

  it('an appointment with no type is a consultation, as it has always been', async () => {
    state.completed = [visit('a1', null)]

    const { body } = await list()

    expect(body.data[0]).toMatchObject({
      appointmentType: 'consultation',
      typeLabel: 'Consultation',
    })
  })

  it('reads the types once for the whole list, and not at all for an empty one', async () => {
    state.completed = [visit('a1', 'check_up'), visit('a2', 'check_up'), visit('a3', 'scaling')]
    state.types = [{ name: 'check_up', displayName: 'Check-up' }]

    await list()
    expect(state.typeReads).toBe(1)

    state.typeReads = 0
    state.completed = []
    const { body } = await list()
    expect(body.data).toEqual([])
    expect(state.typeReads).toBe(0)
  })

  it('still leaves out a patient who opted out, and keeps the guardian number for a child', async () => {
    state.completed = [
      { ...visit('a1', 'check_up'), patient: { ...PATIENT, doNotContact: true } },
      {
        ...visit('a2', 'check_up'),
        patient: { ...PATIENT, phone: null, isChild: true, guardianPhone: '0200000002' },
      },
    ]

    const { body } = await list()

    expect(body.data).toHaveLength(1)
    expect(body.data[0]).toMatchObject({ appointmentId: 'a2', phone: '0200000002' })
  })
})
