/**
 * HTTP-level tests for PUT /api/services/:id/doctors — which doctors perform a service, and at what
 * commission (walk problems P1-17 / P1-17b).
 *
 * The clinic pays every doctor a percentage of the services they perform, internal or external. The
 * portal's "Assign doctors" step now offers an internal doctor the same rate box and "No commission"
 * switch as anyone else; these pin that the route stores what it is sent for any doctor, and keeps
 * its 0–100 bound. No database: `getDb` hands back a stand-in whose transaction records what was
 * written.
 */
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Module mocks ──────────────────────────────────────────────────────────────

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'development',
  },
  validateBackendEnv: vi.fn(),
}))

vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

// ── Imports ───────────────────────────────────────────────────────────────────

import { getDb } from '../../src/db'
import { services } from '../../src/db/schema'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { servicesApp } from '../../src/routes/services'

const mockGetDb = vi.mocked(getDb)
const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockCheckPermission = vi.mocked(checkPermission)

// ── Helpers ───────────────────────────────────────────────────────────────────

/** The service being edited exists; the transaction records the rows it inserts. */
function makeDb() {
  const written: { deleted: boolean; rows: Array<Record<string, unknown>> | null } = {
    deleted: false,
    rows: null,
  }
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => Promise.resolve(table === services ? [{ id: 'svc-1', name: 'Filling' }] : []),
      }),
    }),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        delete: () => ({
          where: () => {
            written.deleted = true
            return Promise.resolve()
          },
        }),
        insert: () => ({
          values: (rows: Array<Record<string, unknown>>) => {
            written.rows = rows
            return Promise.resolve()
          },
        }),
      }),
  }
  return { db, written }
}

function buildApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/services', servicesApp)
  return app
}

function putDoctors(doctors: unknown[]) {
  return buildApp().request('/api/services/svc-1/doctors', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ doctors }),
  })
}

function allowAll() {
  mockGetCurrentUser.mockResolvedValue({ id: 'user-1' } as never)
  mockCheckPermission.mockResolvedValue(true)
}

afterEach(() => vi.clearAllMocks())

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('PUT /api/services/:id/doctors', () => {
  it("stores an internal doctor's rate and noCommission exactly as sent", async () => {
    allowAll()
    const { db, written } = makeDb()
    mockGetDb.mockReturnValue(db as never)

    // Mathias Elorm is an internal doctor; nothing about that changes what is stored.
    const res = await putDoctors([
      { doctorId: 'sp-internal', commissionRate: 25, noCommission: false },
      { doctorId: 'sp-internal-2', commissionRate: null, noCommission: true },
    ])

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, count: 2 })
    expect(written.deleted).toBe(true)
    expect(written.rows).toEqual([
      expect.objectContaining({
        serviceId: 'svc-1',
        doctorId: 'sp-internal',
        commissionRate: 25,
        noCommission: false,
        isActive: true,
      }),
      expect.objectContaining({
        serviceId: 'svc-1',
        doctorId: 'sp-internal-2',
        commissionRate: null,
        noCommission: true,
        isActive: true,
      }),
    ])
  })

  it('answers 400 for a rate of 101', async () => {
    allowAll()
    const { db, written } = makeDb()
    mockGetDb.mockReturnValue(db as never)

    const res = await putDoctors([{ doctorId: 'sp-internal', commissionRate: 101 }])

    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toMatch(/between 0 and 100/)
    expect(written.deleted).toBe(false)
    expect(written.rows).toBeNull()

    // The bound itself is allowed.
    const ok = await putDoctors([{ doctorId: 'sp-internal', commissionRate: 100 }])
    expect(ok.status).toBe(200)
    expect(written.rows).toEqual([expect.objectContaining({ commissionRate: 100 })])
  })

  it('needs the services update permission', async () => {
    mockGetCurrentUser.mockResolvedValue({ id: 'user-1' } as never)
    mockCheckPermission.mockResolvedValue(false)
    mockGetDb.mockReturnValue(makeDb().db as never)

    const res = await putDoctors([{ doctorId: 'sp-internal', commissionRate: 25 }])

    expect(res.status).toBe(403)
    expect(mockCheckPermission).toHaveBeenCalledWith(
      expect.anything(),
      'user-1',
      'services',
      'update'
    )
  })
})
