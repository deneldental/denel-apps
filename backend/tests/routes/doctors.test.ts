/**
 * HTTP-level tests for /api/doctors routes.
 *
 * Pins the fix for finding H1
 * (project-docs/patient-records-and-scheduling-audit.md): `GET /` and
 * `GET /unavailability` had no permission check at all — only
 * `getCurrentUser`. Any authenticated user of any role could pull the full
 * doctor roster or every doctor's clinic-wide block-time. Both now gate on
 * `appointments:read`, matching the sibling POST/DELETE unavailability
 * routes' `appointments:create`/`:delete`.
 */
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { getDb } from '../../src/db'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { doctorsApp } from '../../src/routes/doctors'

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockCheckPermission = vi.mocked(checkPermission)

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/doctors', doctorsApp)
  return app
}

const staff = {
  id: 'u-1',
  email: 'staff@deneldental.com',
  name: 'Staff',
  role: 'user',
  roleId: 'staff',
}

afterEach(() => vi.clearAllMocks())

describe.each([
  ['GET', '/api/doctors'],
  ['GET', '/api/doctors/unavailability'],
])('%s %s — permission gate [H1]', (method, path) => {
  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request(path, { method })
    expect(res.status).toBe(401)
  })

  it('returns 403 when the caller lacks appointments:read', async () => {
    mockGetCurrentUser.mockResolvedValue(staff)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request(path, { method })
    expect(res.status).toBe(403)
  })

  it('does not short-circuit to 401/403 once checkPermission allows it', async () => {
    mockGetCurrentUser.mockResolvedValue(staff)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request(path, { method })
    expect(res.status).not.toBe(401)
    expect(res.status).not.toBe(403)
  })
})

// Task 8.9, fix round 1 (review Minor 4): the roster titled each specialist with its own case-sensitive
// `startsWith('Dr. ') || startsWith('Dr ')`, so "DR. mathias elorm" came back as "Dr. DR. mathias elorm"
// while the confirmation text said "DR. mathias elorm". It asks `withDoctorTitle` now, as the appointment
// lists do.
describe('GET /api/doctors — a specialist is listed with one "Dr."', () => {
  it('"DR. mathias elorm" is listed as "DR. mathias elorm", not "Dr. DR. mathias elorm"', async () => {
    mockGetCurrentUser.mockResolvedValue(staff)
    mockCheckPermission.mockResolvedValue(true)
    vi.mocked(getDb).mockReturnValue({
      query: {
        specialists: {
          findMany: vi.fn().mockResolvedValue([
            { id: 's1', name: 'DR. mathias elorm', user: null },
            { id: 's2', name: 'Kofi Boateng', user: null },
            { id: 's3', name: 'Drew Mensah', user: { id: 'u3', email: 'd@x.test' } },
            { id: 's4', name: 'Dr Ama Quaye', user: null },
            { id: 's5', name: '', user: null },
          ]),
        },
        // Every specialist already has a doctor row, so nothing is provisioned.
        doctors: {
          findMany: vi
            .fn()
            .mockResolvedValue(
              ['s1', 's2', 's3', 's4', 's5'].map((id) => ({ id: `d-${id}`, specialistId: id }))
            ),
        },
      },
    } as never)

    const res = await makeApp().request('/api/doctors')

    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Array<{ user: { name: string } }> }
    expect(body.data.map((row) => row.user.name)).toEqual([
      'DR. mathias elorm',
      'Dr. Kofi Boateng',
      'Dr. Drew Mensah',
      'Dr Ama Quaye',
      'Dr. Unknown Doctor',
    ])
  })
})

// Task 8.22-F (P2-235): the roster put "Dr." in front of a specialist whose name already starts with another
// honorific ("Mr Dan" was listed as "Dr. Mr Dan", and so was the Add X-ray sheet's "Taken by"). It asks the one
// rule, `withDoctorTitle`, which keeps an honorific as it was typed.
describe('GET /api/doctors — a specialist who already has an honorific keeps it', () => {
  it('"Mr Dan" and "Prof. Kofi" are listed as typed, and a plain name is titled', async () => {
    mockGetCurrentUser.mockResolvedValue(staff)
    mockCheckPermission.mockResolvedValue(true)
    vi.mocked(getDb).mockReturnValue({
      query: {
        specialists: {
          findMany: vi.fn().mockResolvedValue([
            { id: 's1', name: 'Mr Dan', user: null },
            { id: 's2', name: 'Prof. Kofi', user: null },
            { id: 's3', name: 'Mrs Ama', user: { id: 'u3', email: 'a@x.test' } },
            { id: 's4', name: 'Dan', user: null },
          ]),
        },
        doctors: {
          findMany: vi
            .fn()
            .mockResolvedValue(
              ['s1', 's2', 's3', 's4'].map((id) => ({ id: `d-${id}`, specialistId: id }))
            ),
        },
      },
    } as never)

    const res = await makeApp().request('/api/doctors')

    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Array<{ user: { name: string } }> }
    expect(body.data.map((row) => row.user.name)).toEqual([
      'Mr Dan',
      'Prof. Kofi',
      'Mrs Ama',
      'Dr. Dan',
    ])
  })
})

// `GET /api/doctors/me` kept a copy of the rule of its own (`!/^Dr\.? /.test(name)`): case-sensitive, so "DR. kofi"
// became "Dr. DR. kofi", and it knew no other honorific. It asks `withDoctorTitle` too.
describe('GET /api/doctors/me — the calling specialist’s name carries one title', () => {
  async function nameOf(specialistName: string | null) {
    mockGetCurrentUser.mockResolvedValue(staff)
    vi.mocked(getDb).mockReturnValue({
      query: {
        doctors: {
          // No doctors row of his own (userId), then the one a specialist is linked through.
          findFirst: vi
            .fn()
            .mockResolvedValueOnce(undefined)
            .mockResolvedValueOnce({ id: 'd-1', specialty: 'Dentist' }),
        },
        specialists: { findFirst: vi.fn().mockResolvedValue({ id: 's-1', name: specialistName }) },
      },
    } as never)
    const res = await makeApp().request('/api/doctors/me')
    expect(res.status).toBe(200)
    return ((await res.json()) as { data: { name: string | null } }).data.name
  }

  it('keeps an honorific as typed, and titles a plain name once', async () => {
    expect(await nameOf('Mr Dan')).toBe('Mr Dan')
    expect(await nameOf('Prof. Kofi')).toBe('Prof. Kofi')
    expect(await nameOf('DR. kofi')).toBe('DR. kofi')
    expect(await nameOf('Dr. Efua Mensah')).toBe('Dr. Efua Mensah')
    expect(await nameOf('Kofi Boateng')).toBe('Dr. Kofi Boateng')
    expect(await nameOf('Drew Mensah')).toBe('Dr. Drew Mensah')
  })

  it('a specialist with no name stays without one', async () => {
    expect(await nameOf(null)).toBeNull()
    expect(await nameOf('')).toBe('')
  })
})
