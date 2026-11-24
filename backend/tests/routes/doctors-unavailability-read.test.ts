/**
 * Task 8.20-C (P2-151) — `GET /api/doctors/unavailability` names the doctor of each blocked time, the way the
 * appointment reads name a visit's doctor, and sends no more of him than his name and the id of his login.
 *
 * The list loaded `doctor: { with: { user: true } }`: only the doctor's OWN login. A doctor made by Add specialist
 * (both of the clinic's doctors) has no login of his own (`doctors.userId` is null; his name is on the
 * specialist), so every block of his came back with `doctor.user` null and the screens wrote "Doctor" (the
 * Blocked list), "Doctor Blocked" (the calendar chip) and "Unknown Doctor" (the detail dialog). The read also
 * sent the WHOLE login row (e-mail, phone, role, ban state, ...) of the doctors that do have one.
 *
 * It now asks for named columns (`id`, `name`) of the login and of the specialist, and answers `doctor.user`
 * built by `doctorForAnswer`, the one function the appointment reads use: the login's own `{ id, name }`, else
 * the specialist's login's, else the specialist's own name (`id: null`: no login), titled once.
 *
 * DB-free: `getDb` hands back a stand-in that records the options the read was given, so the test looks at WHAT
 * WAS ASKED, as `appointments-reads-named-columns.test.ts` does; `integration/doctor-unavailability-read-columns.test.ts`
 * runs the read against the real database with a specialist whose every sensitive column is filled in.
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
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { getDb } from '../../src/db'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { doctorsApp } from '../../src/routes/doctors'

// ── Fake DB ───────────────────────────────────────────────────────────────────

type ReadOptions = {
  where?: unknown
  with?: { doctor?: { columns?: unknown; with?: Record<string, unknown> } }
  [key: string]: unknown
}

/** The options every `doctorUnavailability` relational read was given, in order. */
const asked: ReadOptions[] = []

/** The rows the stand-in answers with: what a driver hands back for the relations that were asked for. */
let rows: Array<Record<string, unknown>> = []

function fakeDb() {
  return {
    query: {
      doctorUnavailability: {
        findMany: vi.fn(async (options: ReadOptions) => {
          asked.push(options)
          return rows
        }),
      },
    },
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/doctors', doctorsApp)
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

type Block = {
  id: string
  doctorId: string
  startTime: string
  endTime: string
  reason: string | null
  doctor: Record<string, unknown> | null
}

async function list(query = '') {
  const res = await buildApp().request(`/api/doctors/unavailability${query}`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { success: boolean; data: Block[] }).data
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

/** A block as the driver returns it for the relations that were asked for. */
const block = (id: string, doctor: Record<string, unknown> | null): Record<string, unknown> => ({
  id,
  doctorId: 'd-1',
  startTime: '2026-12-01T10:00:00.000Z',
  endTime: '2026-12-01T12:00:00.000Z',
  reason: 'Training',
  createdAt: '2026-11-20T08:00:00.000Z',
  doctor,
})

describe('what the blocked-time list asks for', () => {
  it('asks for the doctor’s id and named columns of his login and of his specialist, and nothing else', async () => {
    rows = [block('b-1', null)]

    await list()

    expect(asked).toHaveLength(1)
    expect(asked[0].with?.doctor).toEqual({
      // Not the whole `doctors` row: no screen reads its specialty, licence number, bio or contact number here.
      columns: { id: true },
      with: {
        user: { columns: { id: true, name: true } },
        specialist: {
          columns: { name: true },
          with: { user: { columns: { id: true, name: true } } },
        },
      },
    })
    // Not one sensitive column name is anywhere in what was asked.
    const asking = JSON.stringify(asked[0].with)
    for (const column of SECRET_NAMES) expect(asking, column).not.toContain(`"${column}"`)
  })

  it('reads every block, or only one doctor’s when ?doctorId= is given', async () => {
    await list()
    expect(asked[0].where).toBeUndefined()

    await list('?doctorId=11111111-1111-4111-8111-111111111111')
    expect(asked[1].where).toBeDefined()
  })
})

describe('the doctor each block is answered with', () => {
  it('a doctor made by Add specialist is `{ id: null, name }` built from the specialist, titled once', async () => {
    rows = [
      block('b-1', {
        id: 'd-1',
        user: null,
        specialist: { name: 'Mathias Elorm', user: null },
      }),
    ]

    const [first] = await list()

    expect(first.doctor?.user).toEqual({ id: null, name: 'Dr. Mathias Elorm' })
  })

  it('the specialist’s login names him before the specialist row does, and gives its id', async () => {
    rows = [
      block('b-1', {
        id: 'd-2',
        user: null,
        specialist: { name: 'Specialist Row', user: { id: 'u-akua', name: 'Akua Login' } },
      }),
    ]

    const [first] = await list()

    expect(first.doctor?.user).toEqual({ id: 'u-akua', name: 'Dr. Akua Login' })
  })

  it('a doctor whose row points at a login keeps that login, titled once', async () => {
    rows = [
      block('b-1', {
        id: 'd-3',
        user: { id: 'u-kofi', name: 'Dr. Kofi Mensah' },
        specialist: null,
      }),
      block('b-2', { id: 'd-4', user: { id: 'u-efua', name: 'Efua Boateng' }, specialist: null }),
      // The title is a word: "Drew" is a name and gets one.
      block('b-3', { id: 'd-5', user: { id: 'u-drew', name: 'Drew Mensah' }, specialist: null }),
    ]

    const data = await list()

    expect(data.map((b) => b.doctor?.user)).toEqual([
      { id: 'u-kofi', name: 'Dr. Kofi Mensah' },
      { id: 'u-efua', name: 'Dr. Efua Boateng' },
      { id: 'u-drew', name: 'Dr. Drew Mensah' },
    ])
  })

  it('the block’s own fields are answered as they are', async () => {
    rows = [
      block('b-1', { id: 'd-1', user: { id: 'u-kofi', name: 'Kofi Mensah' }, specialist: null }),
    ]

    const [first] = await list()

    expect(first).toMatchObject({
      id: 'b-1',
      doctorId: 'd-1',
      startTime: '2026-12-01T10:00:00.000Z',
      endTime: '2026-12-01T12:00:00.000Z',
      reason: 'Training',
    })
    expect(first.doctor?.id).toBe('d-1')
  })

  it('a block with no doctor row is answered as it is', async () => {
    rows = [block('b-1', null)]

    const [first] = await list()

    expect(first.doctor).toBeNull()
  })
})
