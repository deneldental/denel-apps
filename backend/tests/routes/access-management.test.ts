/**
 * HTTP-level tests for /api/access-management routes.
 *
 * Focused on auth enforcement: 401 for unauthenticated requests, 403 for
 * authenticated requests without the required permission. These tests do not
 * hit the database — getCurrentUser and checkPermission are mocked.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => ({})) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/patient-trusted-device', () => ({ revokeAllDevices: vi.fn() }))
vi.mock('../../src/lib/account-sessions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/account-sessions')>()),
  revokeAllSessionsForUser: vi.fn(async () => {}),
}))
vi.mock('../../src/rbac/engine/PermissionEngine', () => ({
  PermissionEngine: class {
    checkScope = vi.fn(async () => false)
    invalidateCache = vi.fn(async () => {})
  },
}))

// ── Imports ───────────────────────────────────────────────────────────────────

import { LOGIN_SUSPENSION_SENTENCES, ROLE_DELEGATION_REFUSAL } from '@denel/rbac'
import { getTableName, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { getDb } from '../../src/db'
import { createAuditLog } from '../../src/lib/audit'
import {
  OFFBOARDED_BAN_REASON,
  SPECIALIST_DEACTIVATED_BAN_REASON,
  STAFF_DEACTIVATED_BAN_REASON,
} from '../../src/lib/login-suspension'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { accessManagementApp } from '../../src/routes/access-management'
import {
  ACTIVE_PATIENT,
  NO_ARCHIVED_CONDITION,
  whereOf as recordedWhere,
  wheresOf as recordedWheres,
  fakeDb as recordingDb,
  resetSeen as resetRecording,
} from './_archived-recording-db'

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockCheckPermission = vi.mocked(checkPermission)

// ── Helpers ───────────────────────────────────────────────────────────────────

const CSRF_TOKEN = 'a'.repeat(64)

/** Build a minimal test app — no CSRF middleware so POST tests focus on auth. */
function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/access-management', accessManagementApp)
  return app
}

function csrfHeaders() {
  return {
    cookie: `csrf_token=${CSRF_TOKEN}`,
    'x-csrf-token': CSRF_TOKEN,
    'content-type': 'application/json',
  }
}

const fakeUser = {
  id: 'user-001',
  email: 'admin@framada.app',
  name: 'Test Admin',
  role: 'user',
  roleId: 'admin',
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('GET /api/access-management', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when the request is unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/access-management')
    expect(res.status).toBe(401)
    const body = (await res.json()) as any
    expect(body.error).toMatch(/not authenticated/i)
  })

  it('returns 403 when authenticated user lacks ACCESS_MANAGEMENT READ permission', async () => {
    mockGetCurrentUser.mockResolvedValue(fakeUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/access-management')
    expect(res.status).toBe(403)
    const body = (await res.json()) as any
    expect(body.error).toMatch(/unauthorized/i)
  })
})

describe('POST /api/access-management/staff/:id/scope', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/access-management/staff/user-abc/scope', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ scope: 'portal', enabled: true }),
    })
    expect(res.status).toBe(401)
  })

  it('returns 403 when authenticated but lacking UPDATE permission', async () => {
    mockGetCurrentUser.mockResolvedValue(fakeUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/access-management/staff/user-abc/scope', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ scope: 'portal', enabled: true }),
    })
    expect(res.status).toBe(403)
  })
})

describe('POST /api/access-management/staff/:userId/offboard', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/access-management/staff/user-abc/offboard', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ reason: 'resignation' }),
    })
    expect(res.status).toBe(401)
  })

  it('returns 403 when authenticated but lacking UPDATE permission', async () => {
    mockGetCurrentUser.mockResolvedValue(fakeUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/access-management/staff/user-abc/offboard', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ reason: 'resignation' }),
    })
    expect(res.status).toBe(403)
  })

  // Task 4.8 — deactivating a staff record or a specialist suspends the login too, and reactivating
  // lifts a suspension it recognises by its reason (lib/login-suspension.ts). An offboarding that
  // left an earlier deactivation's reason on the login would be undone by the next reactivation.
  it('suspends the login with its own reason, whatever reason it carried before', async () => {
    const sets: Array<{ table: string; values: Record<string, unknown> }> = []
    const chain = (table: string) => {
      const b = {
        from: () => b,
        where: () => b,
        values: () => b,
        onConflictDoUpdate: () => b,
        returning: () => b,
        set(values: Record<string, unknown>) {
          sets.push({ table, values })
          return b
        },
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
          return Promise.resolve([]).then(resolve, reject)
        },
      }
      return b
    }
    const tx = {
      update: (t: Parameters<typeof getTableName>[0]) => chain(getTableName(t)),
      insert: (t: Parameters<typeof getTableName>[0]) => chain(getTableName(t)),
    }
    vi.mocked(getDb).mockReturnValue({
      query: {
        // Suspended earlier by a staff record's deactivation.
        user: {
          findFirst: vi.fn(async () => ({
            id: 'user-abc',
            name: 'Ama Owusu',
            role: null,
            roleId: 'receptionist',
            banned: true,
          })),
        },
        staff: { findFirst: vi.fn(async () => null) },
      },
      select: () => chain('select'),
      transaction: async (work: (t: typeof tx) => Promise<unknown>) => work(tx),
    } as never)
    mockGetCurrentUser.mockResolvedValue(fakeUser)
    mockCheckPermission.mockResolvedValue(true)

    const res = await makeApp().request('/api/access-management/staff/user-abc/offboard', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ reason: 'Left the clinic' }),
    })

    expect(res.status).toBe(200)
    expect(sets.find((s) => s.table === 'user')?.values).toMatchObject({
      roleId: null,
      role: null,
      banned: true,
      banReason: OFFBOARDED_BAN_REASON,
      banExpires: null,
    })
    expect(OFFBOARDED_BAN_REASON).toBe('Offboarded')
  })

  // Audit 2, L2-6 — every writer of a login takes the login's row before the record's
  // (lib/login-suspension.ts, lockLoginThenRecord). Offboarding's UPDATE of the login is its first
  // write and so its first lock; the staff record and then the specialist records, written last, come
  // after it. If a record's UPDATE moved ahead of the login's, an administrator deactivating the same
  // person within a second would take the other half of a deadlock again (40P01 on one of them, a
  // rolled-back change). The specialists come after the staff record, the order the HR profile's
  // clinical-practitioner switch writes them in (routes/staff-core.ts).
  it('writes the login first, then the staff record, and the specialist records last', async () => {
    const writes: string[] = []
    const chain = (op: string, table: string) => {
      const b = {
        from: () => b,
        where: () => b,
        // An INSERT … ON CONFLICT DO UPDATE is recorded where its values are given.
        values: () => {
          writes.push(`${op} ${table}`)
          return b
        },
        onConflictDoUpdate: () => b,
        returning: () => b,
        // An UPDATE is recorded where its new values are given.
        set: () => {
          writes.push(`${op} ${table}`)
          return b
        },
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
          return Promise.resolve([]).then(resolve, reject)
        },
      }
      return b
    }
    const tx = {
      update: (t: Parameters<typeof getTableName>[0]) => chain('update', getTableName(t)),
      insert: (t: Parameters<typeof getTableName>[0]) => chain('insert', getTableName(t)),
    }
    vi.mocked(getDb).mockReturnValue({
      query: {
        user: {
          findFirst: vi.fn(async () => ({
            id: 'user-abc',
            name: 'Ama Owusu',
            role: null,
            roleId: 'receptionist',
            banned: false,
          })),
        },
        staff: {
          findFirst: vi.fn(async () => ({ id: 'staff-1', status: 'active', deletedAt: null })),
        },
      },
      select: () => chain('select', 'user_scopes'),
      transaction: async (work: (t: typeof tx) => Promise<unknown>) => work(tx),
    } as never)
    mockGetCurrentUser.mockResolvedValue(fakeUser)
    mockCheckPermission.mockResolvedValue(true)

    const res = await makeApp().request('/api/access-management/staff/user-abc/offboard', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ reason: 'Left the clinic' }),
    })

    expect(res.status).toBe(200)
    // (the sessions' revocation, mocked here, comes after all of these)
    expect(writes.filter((w) => !w.startsWith('select'))).toEqual([
      'update user',
      'insert user_scopes',
      'insert user_scopes',
      'update staff',
      'update specialists',
    ])
  })
})

// Batch B2, phase 2: offboarding a doctor. The login was banned and its role taken away, but the
// specialist record stayed active, so the doctor kept appearing in the appointment book (and on the
// kiosk) after they had left. A doctor made through Add specialist has no staff record, so the
// staff soft-delete never reached them either. The specialist records of the login are now
// deactivated in the same transaction, after the login's own UPDATE, and the count is reported.
describe('POST /api/access-management/staff/:userId/offboard — a login that is also a specialist', () => {
  afterEach(() => vi.clearAllMocks())

  type StaffRow = { id: string; status: string; deletedAt: Date | null } | null

  /** A fake database for the offboard route: what it writes, in order, and with which conditions. */
  function offboardDb(opts: { specialists: Array<{ id: string }>; staff: StaffRow }) {
    const writes: string[] = []
    const sets: Array<{ table: string; values: Record<string, unknown> }> = []
    const wheres: Array<{ table: string; sql: string; params: unknown[] }> = []
    const chain = (op: string, table: string) => {
      const b = {
        from: () => b,
        where(condition: SQL) {
          wheres.push({ table, ...new PgDialect().sqlToQuery(condition) })
          return b
        },
        values: () => {
          writes.push(`${op} ${table}`)
          return b
        },
        onConflictDoUpdate: () => b,
        returning: () => b,
        set(values: Record<string, unknown>) {
          writes.push(`${op} ${table}`)
          sets.push({ table, values })
          return b
        },
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
          const rows = op === 'update' && table === 'specialists' ? opts.specialists : []
          return Promise.resolve(rows).then(resolve, reject)
        },
      }
      return b
    }
    const tx = {
      update: (t: Parameters<typeof getTableName>[0]) => chain('update', getTableName(t)),
      insert: (t: Parameters<typeof getTableName>[0]) => chain('insert', getTableName(t)),
    }
    vi.mocked(getDb).mockReturnValue({
      query: {
        user: {
          findFirst: vi.fn(async () => ({
            id: 'user-abc',
            name: 'Dr Jemima Adabor',
            role: null,
            roleId: 'doctor',
            banned: false,
          })),
        },
        staff: { findFirst: vi.fn(async () => opts.staff) },
      },
      select: () => chain('select', 'user_scopes'),
      transaction: async (work: (t: typeof tx) => Promise<unknown>) => work(tx),
    } as never)
    mockGetCurrentUser.mockResolvedValue(fakeUser)
    mockCheckPermission.mockResolvedValue(true)
    return { writes, sets, wheres }
  }

  const offboard = () =>
    makeApp().request('/api/access-management/staff/user-abc/offboard', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ reason: 'Left the clinic' }),
    })

  // biome-ignore lint/suspicious/noExplicitAny: a test reads a JSON body of a shape it asserts as it goes
  const json = async (res: Response) => (await res.json()) as Record<string, any>

  it('deactivates a doctor who has no staff record, and says how many', async () => {
    const { writes, sets } = offboardDb({ specialists: [{ id: 'spec-1' }], staff: null })

    const res = await offboard()

    expect(res.status).toBe(200)
    expect(writes.filter((w) => !w.startsWith('select'))).toEqual([
      'update user',
      'insert user_scopes',
      'insert user_scopes',
      'update specialists',
    ])
    expect(sets.find((s) => s.table === 'specialists')?.values).toEqual({
      isActive: false,
      updatedAt: expect.any(Date),
    })
    const body = await json(res)
    expect(body.data).toEqual({
      userId: 'user-abc',
      offboarded: true,
      staffSoftDeleted: false,
      specialistsDeactivated: 1,
    })
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'staff_offboarded',
        afterJson: expect.objectContaining({ specialistsDeactivated: 1, staffDeleted: false }),
      })
    )
  })

  it('a login with no specialist record is unaffected: the count is 0 and the rest is as before', async () => {
    const { writes } = offboardDb({
      specialists: [],
      staff: { id: 'staff-1', status: 'active', deletedAt: null },
    })

    const res = await offboard()

    expect(res.status).toBe(200)
    expect(writes.filter((w) => !w.startsWith('select'))).toEqual([
      'update user',
      'insert user_scopes',
      'insert user_scopes',
      'update staff',
      'update specialists',
    ])
    expect((await json(res)).data).toEqual({
      userId: 'user-abc',
      offboarded: true,
      staffSoftDeleted: true,
      specialistsDeactivated: 0,
    })
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        afterJson: expect.objectContaining({ specialistsDeactivated: 0, staffDeleted: true }),
      })
    )
  })

  // (`specialists.userId` is unique, so in practice the count is 0 or 1; the route reports how many
  // rows its UPDATE returned, whatever that is.)
  it('the count is the number of records the update reached', async () => {
    offboardDb({ specialists: [{ id: 'spec-1' }, { id: 'spec-2' }], staff: null })

    const res = await offboard()

    expect((await json(res)).data.specialistsDeactivated).toBe(2)
  })

  it('touches only this login’s specialists that are still active', async () => {
    const { wheres } = offboardDb({ specialists: [{ id: 'spec-1' }], staff: null })

    await offboard()

    const condition = wheres.find((w) => w.table === 'specialists')
    expect(condition?.sql).toMatch(/"user_id" = \$1/)
    expect(condition?.sql).toMatch(/"is_active" = \$2/)
    expect(condition?.sql).not.toMatch(/"staff_id"/)
    expect(condition?.params).toEqual(['user-abc', true])
  })

  // Final review R1-6: an EXTERNAL clinical specialist made by staff-core has `userId: null` and
  // `staffId: <the staff record>`, so a lookup by login alone left them active and bookable after
  // their login was closed. The specialists of the person's staff record are reached too.
  it('also reaches a specialist linked only through the staff record, active ones only', async () => {
    const { wheres } = offboardDb({
      specialists: [{ id: 'spec-external' }],
      staff: { id: 'staff-1', status: 'active', deletedAt: null },
    })

    await offboard()

    const condition = wheres.find((w) => w.table === 'specialists')
    expect(condition?.sql).toMatch(/"user_id" = \$1/)
    expect(condition?.sql).toMatch(/"staff_id" = \$2/)
    expect(condition?.sql).toMatch(/"is_active" = \$3/)
    expect(condition?.sql).toMatch(/ or /i)
    expect(condition?.params).toEqual(['user-abc', 'staff-1', true])
  })

  it('reaches the staff record’s specialist even when that record was already deleted', async () => {
    const { wheres } = offboardDb({
      specialists: [{ id: 'spec-external' }],
      staff: { id: 'staff-1', status: 'inactive', deletedAt: new Date('2026-01-01') },
    })

    await offboard()

    const condition = wheres.find((w) => w.table === 'specialists')
    expect(condition?.params).toEqual(['user-abc', 'staff-1', true])
  })

  it('counts the specialists reached through either link, in the answer and the audit entry', async () => {
    offboardDb({
      specialists: [{ id: 'spec-by-login' }, { id: 'spec-by-staff' }],
      staff: { id: 'staff-1', status: 'active', deletedAt: null },
    })

    const res = await offboard()

    expect((await json(res)).data.specialistsDeactivated).toBe(2)
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        afterJson: expect.objectContaining({ specialistsDeactivated: 2 }),
      })
    )
  })

  it('reaches the specialist even when the staff record was already deleted', async () => {
    const { writes } = offboardDb({
      specialists: [{ id: 'spec-1' }],
      staff: { id: 'staff-1', status: 'inactive', deletedAt: new Date('2026-01-01') },
    })

    const res = await offboard()

    expect(res.status).toBe(200)
    // (no second staff UPDATE for a record that is already deleted, but the specialist is reached)
    expect(writes.filter((w) => !w.startsWith('select'))).toEqual([
      'update user',
      'insert user_scopes',
      'insert user_scopes',
      'update specialists',
    ])
  })

  it('offboarding yourself is still refused before anything is written', async () => {
    const { writes } = offboardDb({ specialists: [{ id: 'spec-1' }], staff: null })

    const res = await makeApp().request(`/api/access-management/staff/${fakeUser.id}/offboard`, {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ reason: 'Left the clinic' }),
    })

    expect(res.status).toBe(400)
    expect(writes).toEqual([])
  })
})

// A4-5 (batch B2, phase 2): "PWA" is what the code calls the patient app. The three sentences of the
// Access Management routes that reach a toast say "patient app".
describe('the patient app sentences an administrator reads (A4-5)', () => {
  afterEach(() => vi.clearAllMocks())

  function signedIn() {
    mockGetCurrentUser.mockResolvedValue(fakeUser)
    mockCheckPermission.mockResolvedValue(true)
  }

  it('the list, when it cannot be read, says "patient app access"', async () => {
    signedIn()
    // No query builder at all: the first read throws and the route answers from its catch.
    vi.mocked(getDb).mockReturnValue({} as never)

    const res = await makeApp().request('/api/access-management/patients')

    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Failed to list patient app access' })
  })

  it('revoking access that is already off says so', async () => {
    signedIn()
    const chain = {
      from: () => chain,
      where: () => chain,
      limit: () => chain,
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
        return Promise.resolve([{ id: 'p-1', name: 'Ama Owusu', enabled: false }]).then(
          resolve,
          reject
        )
      },
    }
    vi.mocked(getDb).mockReturnValue({ select: () => chain } as never)

    const res = await makeApp().request('/api/access-management/patients/p-1/revoke-pwa', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({}),
    })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Patient app access is already disabled' })
  })

  it('a revoke that fails says "patient app access"', async () => {
    signedIn()
    vi.mocked(getDb).mockReturnValue({} as never)

    const res = await makeApp().request('/api/access-management/patients/p-1/revoke-pwa', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({}),
    })

    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Failed to revoke patient app access' })
  })
})

// Task 4.8, fix round 1 — the Access tabs said "Already offboarded" for ANY suspended login, while a
// staff record's or a specialist's deactivation suspends one too. The endpoint they read says why,
// in one of four sentences — never the stored reason itself, which can be an administrator's own
// words.
describe('GET /api/access-management/users/:userId/permissions — why a login is suspended', () => {
  afterEach(() => vi.clearAllMocks())

  function withLogin(login: {
    banned: boolean
    banReason: string | null
    banExpires?: Date | null
  }) {
    vi.mocked(getDb).mockReturnValue({
      query: {
        user: {
          findFirst: vi.fn(async () => ({
            id: 'user-abc',
            name: 'Dr Ama Owusu',
            email: 'ama@clinic.test',
            roleId: null,
            role: null,
            banExpires: null,
            ...login,
          })),
        },
      },
    } as never)
    mockGetCurrentUser.mockResolvedValue(fakeUser)
    mockCheckPermission.mockResolvedValue(true)
  }

  const read = async () => {
    const res = await makeApp().request('/api/access-management/users/user-abc/permissions')
    const text = await res.clone().text()
    const json = (await res.json()) as { data: { user: Record<string, unknown> } }
    return { status: res.status, text, json }
  }

  it.each([
    [OFFBOARDED_BAN_REASON, LOGIN_SUSPENSION_SENTENCES.offboarded],
    [STAFF_DEACTIVATED_BAN_REASON, LOGIN_SUSPENSION_SENTENCES.staffRecord],
    [SPECIALIST_DEACTIVATED_BAN_REASON, LOGIN_SUSPENSION_SENTENCES.specialist],
    ['Access suspended pending investigation', LOGIN_SUSPENSION_SENTENCES.other],
    [null, LOGIN_SUSPENSION_SENTENCES.other],
  ])('suspended with the reason %s: says "%s"', async (banReason, sentence) => {
    withLogin({ banned: true, banReason })
    const { status, json } = await read()
    expect(status).toBe(200)
    expect(json.data.user.suspension).toBe(sentence)
  })

  it('sends the sentence only, never the stored reason', async () => {
    withLogin({ banned: true, banReason: 'Access suspended pending investigation' })
    const { text, json } = await read()
    expect(text).not.toContain('pending investigation')
    expect(Object.keys(json.data.user).sort()).toEqual(
      ['banned', 'email', 'id', 'name', 'role', 'roleId', 'suspension'].sort()
    )
  })

  it('a login that is not suspended — or whose suspension has lapsed — has none', async () => {
    withLogin({ banned: false, banReason: null })
    expect((await read()).json.data.user.suspension).toBeNull()

    withLogin({ banned: true, banReason: 'Two days', banExpires: new Date(Date.now() - 1000) })
    expect((await read()).json.data.user.suspension).toBeNull()
  })

  it('the four sentences, in the words the screens show', () => {
    expect(LOGIN_SUSPENSION_SENTENCES).toEqual({
      offboarded: 'Already offboarded',
      staffRecord: 'Cannot sign in: the staff record is deactivated',
      specialist: 'Cannot sign in: this specialist is deactivated',
      other: 'Cannot sign in: the login is deactivated',
    })
  })
})

describe('PATCH /api/access-management/staff/:userId/role', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/access-management/staff/user-abc/role', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ role: 'doctor' }),
    })
    expect(res.status).toBe(401)
  })

  it('returns 403 when authenticated but lacking UPDATE permission', async () => {
    mockGetCurrentUser.mockResolvedValue(fakeUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/access-management/staff/user-abc/role', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ role: 'doctor' }),
    })
    expect(res.status).toBe(403)
  })

  // 'doctor' needs a linked `specialists` record that this endpoint never
  // creates — assigning it here previously produced an account with full clinical
  // permissions invisible to the appointment-booking system (GET /api/doctors reads
  // `specialists`, never `user.roleId`). Rejected before the (mocked, empty) DB is
  // ever touched. (`external_trainer` used to be refused too; it is assignable by
  // administrators since D15 — see tests/integration/role-assignment-authority.test.ts.)
  it.each([
    'doctor',
  ] as const)('rejects role=%s with a message pointing at Portal → Specialists', async (role) => {
    mockGetCurrentUser.mockResolvedValue(fakeUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/access-management/staff/user-abc/role', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ role }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string }
    expect(body.error).toMatch(/doctor.*Add specialist/is)
  })
})

describe('POST /api/access-management/staff/bulk-role', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/access-management/staff/bulk-role', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ userIds: ['user-abc'], role: 'staff' }),
    })
    expect(res.status).toBe(401)
  })

  it('returns 403 when authenticated but lacking UPDATE permission', async () => {
    mockGetCurrentUser.mockResolvedValue(fakeUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/access-management/staff/bulk-role', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ userIds: ['user-abc'], role: 'staff' }),
    })
    expect(res.status).toBe(403)
  })

  it.each([
    'doctor',
  ] as const)('rejects role=%s with a message pointing at Portal → Specialists', async (role) => {
    mockGetCurrentUser.mockResolvedValue(fakeUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/access-management/staff/bulk-role', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ userIds: ['user-abc'], role }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string }
    expect(body.error).toMatch(/doctor.*Add specialist/is)
  })
})

// A login with NO role is manageable by an HR Administrator only because "no role" means nobody in
// particular. One that holds a bundle of its own, or the clinic portal or the HR app as a one-off
// exception, can reach what those open (sec-10): batch S1 reports such a login as
// ELEVATED_NO_ROLE (lib/login-guard.ts, resolveLoginRoles) and keeps HR from resetting its password
// or changing its phone. The role routes were the way round it: HR could give that login the role
// Staff (PATCH /staff/:userId/role, the Edit access sheet; POST /staff/bulk-role), after which HR
// MAY take it over. They now judge the target the same way (this change closes the server half; the
// HR sheet's own disabled control is another batch's).
describe('role assignment — a login with no role but access of its own', () => {
  afterEach(() => vi.clearAllMocks())

  interface Target {
    id: string
    name: string
    role: string | null
    roleId: string | null
  }
  interface World {
    targets: Target[]
    bundles?: Array<{ userId: string; grantSource: string }>
    scopes?: Array<{ userId: string; interfaceScope: string; granted: boolean }>
  }

  const hrUser = {
    id: 'user-hr',
    email: 'hr@clinic.test',
    name: 'HR Admin',
    role: 'user',
    roleId: 'hr_admin',
  }
  const bare = (id: string, over: Partial<Target> = {}): Target => ({
    id,
    name: `Person ${id}`,
    role: null,
    roleId: null,
    ...over,
  })

  const seen = { writes: [] as string[], extrasQueries: 0 }

  /** The database for one request, and who is asking: an Administrator, or an HR Administrator. */
  function ask(world: World, caller: 'admin' | 'hr') {
    seen.writes = []
    seen.extrasQueries = 0
    const select = () => {
      let table = ''
      const b = {
        from(t: Parameters<typeof getTableName>[0]) {
          table = getTableName(t)
          return b
        },
        where: () => b,
        limit: () => b,
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
          if (table === 'user_bundles' || table === 'user_scopes') seen.extrasQueries += 1
          const rows =
            table === 'user'
              ? world.targets
              : table === 'user_bundles'
                ? (world.bundles ?? [])
                : table === 'user_scopes'
                  ? (world.scopes ?? [])
                  : []
          return Promise.resolve(rows).then(resolve, reject)
        },
      }
      return b
    }
    const update = (t: Parameters<typeof getTableName>[0]) => {
      const name = getTableName(t)
      const b = {
        set: () => b,
        where: () => {
          seen.writes.push(`update ${name}`)
          return Promise.resolve([])
        },
      }
      return b
    }
    vi.mocked(getDb).mockReturnValue({
      query: { user: { findFirst: vi.fn(async () => world.targets[0] ?? null) } },
      select,
      update,
      transaction: async (work: (tx: { update: typeof update }) => Promise<unknown>) =>
        work({ update }),
    } as never)
    mockGetCurrentUser.mockResolvedValue(caller === 'admin' ? fakeUser : hrUser)
    // HR holds staff:update, not access_management:update; an Administrator holds both.
    mockCheckPermission.mockImplementation(
      async (_c, _id, module) => caller === 'admin' || module === 'staff'
    )
  }

  const patchRole = (userId: string, role: string | null) =>
    makeApp().request(`/api/access-management/staff/${userId}/role`, {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ role }),
    })
  const bulkRole = (userIds: string[], role: string | null) =>
    makeApp().request('/api/access-management/staff/bulk-role', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ userIds, role }),
    })

  const REFUSED = { error: ROLE_DELEGATION_REFUSAL, code: 'ROLE_REQUIRES_ADMINISTRATOR' }

  // What an Administrator gave on purpose: any bundle but the clinic tag's own, and any app but the
  // Team app, granted (S1: holdersOfElevatedAccess).
  const ELEVATED: Array<[string, Partial<World>]> = [
    ['a manual bundle', { bundles: [{ userId: 'u-1', grantSource: 'manual' }] }],
    ['a bundle from an unknown source', { bundles: [{ userId: 'u-1', grantSource: 'import' }] }],
    [
      'the clinic portal as an exception',
      { scopes: [{ userId: 'u-1', interfaceScope: 'portal', granted: true }] },
    ],
    [
      'the HR app as an exception',
      { scopes: [{ userId: 'u-1', interfaceScope: 'hr', granted: true }] },
    ],
  ]
  // What HR's own onboarding gives everyone, and an exception that was taken away: not elevated.
  const ORDINARY: Array<[string, Partial<World>]> = [
    ['nothing of its own', {}],
    [
      'only the standard bundle the clinic tag grants',
      { bundles: [{ userId: 'u-1', grantSource: 'auto_position_tag' }] },
    ],
    [
      'only the Team app as an exception',
      { scopes: [{ userId: 'u-1', interfaceScope: 'pwa', granted: true }] },
    ],
    [
      'a portal exception that was revoked',
      { scopes: [{ userId: 'u-1', interfaceScope: 'portal', granted: false }] },
    ],
  ]

  describe('PATCH /staff/:userId/role', () => {
    it.each(
      ELEVATED
    )('HR giving Staff to a login with no role holding %s: 403, the administrators-only sentence, nothing written', async (_what, extras) => {
      ask({ targets: [bare('u-1')], ...extras }, 'hr')

      const res = await patchRole('u-1', 'staff')

      expect(res.status).toBe(403)
      expect(await res.json()).toEqual(REFUSED)
      expect(seen.writes).toEqual([])
      expect(createAuditLog).not.toHaveBeenCalled()
    })

    it('HR taking the role away from such a login is refused too: any change to it is an Administrator’s', async () => {
      ask({ targets: [bare('u-1')], bundles: [{ userId: 'u-1', grantSource: 'manual' }] }, 'hr')
      const res = await patchRole('u-1', null)
      expect(res.status).toBe(403)
      expect(seen.writes).toEqual([])
    })

    it.each(
      ORDINARY
    )('a login with no role holding %s is still assignable by HR', async (_what, extras) => {
      ask({ targets: [bare('u-1')], ...extras }, 'hr')

      const res = await patchRole('u-1', 'staff')

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({
        success: true,
        data: { userId: 'u-1', role: 'staff' },
      })
      expect(seen.writes).toEqual(['update user'])
    })

    it.each(
      ELEVATED
    )('an Administrator may still give Staff to a login holding %s', async (_what, extras) => {
      ask({ targets: [bare('u-1')], ...extras }, 'admin')
      const res = await patchRole('u-1', 'staff')
      expect(res.status).toBe(200)
      expect(seen.writes).toEqual(['update user'])
      // An Administrator is never made to wait for the look-up.
      expect(seen.extrasQueries).toBe(0)
    })

    it('what HR could and could not do before is unchanged: a Receptionist to Staff yes, an Administrator no', async () => {
      ask({ targets: [bare('u-1', { roleId: 'receptionist', role: 'receptionist' })] }, 'hr')
      expect((await patchRole('u-1', 'staff')).status).toBe(200)

      ask({ targets: [bare('u-1', { roleId: 'admin', role: 'admin' })] }, 'hr')
      const refused = await patchRole('u-1', 'staff')
      expect(refused.status).toBe(403)
      expect(await refused.json()).toEqual(REFUSED)
      expect(seen.writes).toEqual([])

      // …and a login that holds a role is not looked up for extras: it has one.
      expect(seen.extrasQueries).toBe(0)
    })

    it('says it in the sentence @denel/rbac owns, the one the HR screens show', () => {
      expect(ROLE_DELEGATION_REFUSAL).toBe(
        'Only an administrator can do that. HR administrators can assign Staff, Receptionist and Lab Technician, and only to people who hold one of those roles or none.'
      )
    })
  })

  describe('POST /staff/bulk-role', () => {
    it('one elevated login among the targets refuses the WHOLE request: 403, nothing written, nothing audited', async () => {
      ask(
        {
          targets: [bare('u-1'), bare('u-2'), bare('u-3')],
          bundles: [{ userId: 'u-2', grantSource: 'manual' }],
        },
        'hr'
      )

      const res = await bulkRole(['u-1', 'u-2', 'u-3'], 'staff')

      expect(res.status).toBe(403)
      expect(await res.json()).toEqual(REFUSED)
      expect(seen.writes).toEqual([])
      expect(createAuditLog).not.toHaveBeenCalled()
    })

    it('the extras of every target are looked up together: one query for bundles, one for apps', async () => {
      ask({ targets: [bare('u-1'), bare('u-2'), bare('u-3')] }, 'hr')
      const res = await bulkRole(['u-1', 'u-2', 'u-3'], 'staff')
      expect(res.status).toBe(200)
      expect(seen.extrasQueries).toBe(2)
    })

    it('a bulk of ordinary logins with no role is applied to all of them, one audit row each', async () => {
      ask(
        {
          targets: [bare('u-1'), bare('u-2')],
          bundles: [{ userId: 'u-1', grantSource: 'auto_position_tag' }],
          scopes: [{ userId: 'u-2', interfaceScope: 'pwa', granted: true }],
        },
        'hr'
      )

      const res = await bulkRole(['u-1', 'u-2'], 'staff')

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ success: true, data: { updated: 2, role: 'staff' } })
      expect(seen.writes).toEqual(['update user'])
      expect(createAuditLog).toHaveBeenCalledTimes(2)
    })

    it('an Administrator may still bulk-assign, an elevated login among them', async () => {
      ask(
        {
          targets: [bare('u-1'), bare('u-2')],
          scopes: [{ userId: 'u-2', interfaceScope: 'hr', granted: true }],
        },
        'admin'
      )
      const res = await bulkRole(['u-1', 'u-2'], 'staff')
      expect(res.status).toBe(200)
      expect(seen.writes).toEqual(['update user'])
      expect(seen.extrasQueries).toBe(0)
    })

    it('a person with a role HR may not touch still refuses the whole request, as before', async () => {
      ask({ targets: [bare('u-1'), bare('u-2', { roleId: 'admin', role: 'admin' })] }, 'hr')
      const res = await bulkRole(['u-1', 'u-2'], 'staff')
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual(REFUSED)
      expect(seen.writes).toEqual([])
    })
  })
})

// Task 8.20-B2b (review M-3a of B1) — the patient app's access list names patients (name, phone, e-mail), and
// an archived patient is the Administrator's, here as in every list of patients.
describe('GET /api/access-management/patients — an archived patient is the Administrator’s', () => {
  beforeEach(() => resetRecording())
  afterEach(() => vi.clearAllMocks())

  function signedInAs(roleId: string) {
    mockGetCurrentUser.mockResolvedValue({ ...fakeUser, id: `user-${roleId}`, roleId })
    mockCheckPermission.mockResolvedValue(true)
    vi.mocked(getDb).mockReturnValue(recordingDb())
  }

  it.each([
    'hr_admin',
    'receptionist',
    'practice_manager',
  ])('leaves archived patients out of the list and of its total for %s (a role that holds access_management:read)', async (roleId) => {
    signedInAs(roleId)

    const res = await makeApp().request('/api/access-management/patients?search=ama')

    expect(res.status).toBe(200)
    // The list and its total are two reads of `patients`; each asks for active patients, beside the search.
    const reads = recordedWheres('select:patients')
    expect(reads).toHaveLength(2)
    for (const where of reads) {
      expect(where).toMatch(ACTIVE_PATIENT)
      expect(where).toContain('"patients"."pwaAccessEnabled" = $')
      expect(where).toContain('"patients"."name" like $')
    }
  })

  it('without a search the condition is still there', async () => {
    signedInAs('hr_admin')

    await makeApp().request('/api/access-management/patients')

    for (const where of recordedWheres('select:patients')) expect(where).toMatch(ACTIVE_PATIENT)
  })

  it('keeps every patient with app access for the Administrator, and its total', async () => {
    signedInAs('admin')

    const res = await makeApp().request('/api/access-management/patients')

    expect(res.status).toBe(200)
    expect(recordedWheres('select:patients')).toHaveLength(2)
    expect(recordedWhere('select:patients')).toContain('"patients"."pwaAccessEnabled" = $')
    expect(recordedWhere('select:patients')).not.toMatch(NO_ARCHIVED_CONDITION)
  })
})

// Task 8.20-B2b, Fix round 1 (I-3) — the combined table (`GET /api/access-management`) is the sibling of
// `/patients`: same file, same `access_management:read`, and it listed EVERY patient with name, phone, e-mail and
// code (`data.patients`) because the one filtered list was the other route.
describe('GET /api/access-management — the combined table lists no archived patient to a non-administrator', () => {
  beforeEach(() => resetRecording())
  afterEach(() => vi.clearAllMocks())

  function signedInAs(roleId: string) {
    mockGetCurrentUser.mockResolvedValue({ ...fakeUser, id: `user-${roleId}`, roleId })
    mockCheckPermission.mockResolvedValue(true)
    vi.mocked(getDb).mockReturnValue(recordingDb())
  }

  it.each([
    'hr_admin',
    'receptionist',
    'practice_manager',
  ])('leaves archived patients out of the patient rows for %s (a role that holds access_management:read)', async (roleId) => {
    signedInAs(roleId)

    const res = await makeApp().request('/api/access-management')

    expect(res.status).toBe(200)
    expect(recordedWheres('select:patients')).toHaveLength(1)
    expect(recordedWhere('select:patients')).toMatch(ACTIVE_PATIENT)
    // The staff read is made beside it and is not a patient read.
    expect(recordedWheres('select:user')).toHaveLength(1)
  })

  it('keeps every patient for the Administrator, whose read is made', async () => {
    signedInAs('admin')

    const res = await makeApp().request('/api/access-management')

    expect(res.status).toBe(200)
    expect(recordedWheres('select:patients')).toHaveLength(1)
    expect(recordedWhere('select:patients')).not.toMatch(NO_ARCHIVED_CONDITION)
    expect(recordedWheres('select:user')).toHaveLength(1)
  })

  it('keeps the answer’s shape: staff and patients', async () => {
    signedInAs('hr_admin')

    const res = await makeApp().request('/api/access-management')

    expect(((await res.json()) as { data: object }).data).toEqual({ staff: [], patients: [] })
  })
})
