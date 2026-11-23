/**
 * HTTP-level tests for the role permission matrix: GET / PUT /api/roles/:id/permissions.
 *
 * P1-24: the GET used to fill the Team-app matrix from the PORTAL's grants when the role had no
 * Team-app rows (mode 'inherited'), and the HR-app matrix from the portal resolver. It now asks
 * `resolveRolePermissions` for the app requested, and only that app.
 * P1-26: the PUT deleted and re-inserted the rows in two statements, took any app name and any
 * role. It now checks the app, the role and that the role uses the app, and replaces the rows in
 * one transaction.
 *
 * getCurrentUser / isAdmin and the resolver are mocked; the database is a fake that answers each
 * table with fixed rows and records every write. Nothing touches a real database.
 */
import { getTableName } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Module mocks ──────────────────────────────────────────────────────────────

vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn() }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))
vi.mock('../../src/rbac/engine/PermissionEngine', () => ({
  PermissionEngine: class {
    invalidateCache = vi.fn()
    invalidateCacheForRole = vi.fn()
  },
}))
vi.mock('../../src/rbac/engine/BundleResolver', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/rbac/engine/BundleResolver')>()),
  resolveRolePermissions: vi.fn(),
}))

// ── Imports ───────────────────────────────────────────────────────────────────

import { SYSTEM_BUNDLES } from '../../src/config/bundles.config'
import { PERMISSION_DEFINITIONS } from '../../src/config/permissions.config'
import { SYSTEM_ROLES } from '../../src/config/roles.config'
import { getDb } from '../../src/db'
import * as schema from '../../src/db/schema'
import { createAuditLog } from '../../src/lib/audit'
import { getCurrentUser, isAdmin } from '../../src/lib/rbac'
import {
  type AppScope,
  applicableBundleScopes,
  resolveRolePermissions,
} from '../../src/rbac/engine/BundleResolver'
import { expandWithHierarchy } from '../../src/rbac/engine/HierarchyResolver'
import {
  deduplicatePermissions,
  expandPermissionString,
  type ResolvedPermission,
} from '../../src/rbac/utils/wildcardMatch'
import { rolesApp } from '../../src/routes/roles'

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockIsAdmin = vi.mocked(isAdmin)
const mockGetDb = vi.mocked(getDb)
const mockResolve = vi.mocked(resolveRolePermissions)
const mockAudit = vi.mocked(createAuditLog)

// ── What each built-in role really holds, straight from the config ─────────────
//
// The same chain the resolver walks in bundle mode (role → bundles that apply to the app →
// permissions → hierarchy), as in tests/unit/rbac-config.test.ts. The mocked resolver answers with
// it, so these tests check that the route shows exactly what the resolver says for the app asked.

const bundleById = new Map(SYSTEM_BUNDLES.map((b) => [b.id, b]))
const roleById = new Map(SYSTEM_ROLES.map((r) => [r.id, r]))

function resolveFromConfig(roleId: string, scope: AppScope): ResolvedPermission[] {
  const role = roleById.get(roleId)
  if (!role) return []
  const applies = applicableBundleScopes(scope)
  const flat = role.bundleIds
    .map((id) => bundleById.get(id))
    .filter((b): b is NonNullable<typeof b> => !!b && applies.includes(b.scope))
    .flatMap((b) => b.permissions)
    .flatMap(expandPermissionString)
  return expandWithHierarchy(deduplicatePermissions(flat))
}

const pairsOf = (perms: { module: string; action: string }[]) =>
  new Set(perms.map((p) => `${p.module}:${p.action}`))

const ALL_PERMISSIONS = PERMISSION_DEFINITIONS.map((d, i) => ({
  id: `perm-${i}`,
  module: d.module,
  action: d.action,
  description: null,
}))

// ── A fake database ───────────────────────────────────────────────────────────

interface FakeRows {
  role?: { id: string; name: string; isSystem: boolean } | null
  roleScopes?: string[]
  /** What the apps read INSIDE the transaction say, if the role changed since the first read. */
  roleScopesInTx?: string[]
  bundleScopes?: string[]
  matrixRows?: number
}

function makeFakeDb(rows: FakeRows) {
  const writes: string[] = []
  const inserted: Record<string, unknown>[] = []
  const tableRows = new Map<unknown, unknown[]>([
    [schema.roles, rows.role ? [rows.role] : []],
    [schema.roleScopes, (rows.roleScopes ?? []).map((scope) => ({ scope }))],
    [schema.roleBundles, (rows.bundleScopes ?? []).map((scope) => ({ scope }))],
    [schema.permissions, ALL_PERMISSIONS],
    [
      schema.rolePermissions,
      Array.from({ length: rows.matrixRows ?? 0 }, (_, i) => ({ permissionId: `perm-${i}` })),
    ],
    [schema.user, [{ id: 'user-1' }]],
  ])

  function select(_projection?: unknown, tag: 'db' | 'tx' = 'db') {
    let table: unknown
    const builder = {
      from(t: unknown) {
        table = t
        return builder
      },
      innerJoin: () => builder,
      where: () => builder,
      orderBy: () => builder,
      limit: () => builder,
      // `SELECT ... FOR UPDATE`: the lock is recorded where it is taken.
      for(mode: string) {
        writes.push(
          `${tag}:lock:${getTableName(table as Parameters<typeof getTableName>[0])}:${mode}`
        )
        return builder
      },
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
        if (table === schema.roleScopes && tag === 'tx' && rows.roleScopesInTx) {
          return Promise.resolve(rows.roleScopesInTx.map((scope) => ({ scope }))).then(
            resolve,
            reject
          )
        }
        return Promise.resolve(tableRows.get(table) ?? []).then(resolve, reject)
      },
    }
    return builder
  }

  function writer(tag: 'db' | 'tx') {
    return {
      select: (projection?: unknown) => select(projection, tag),
      delete: (t: Parameters<typeof getTableName>[0]) => ({
        where: async () => {
          writes.push(`${tag}:delete:${getTableName(t)}`)
        },
      }),
      insert: (t: Parameters<typeof getTableName>[0]) => ({
        values: async (values: Record<string, unknown>[]) => {
          writes.push(`${tag}:insert:${getTableName(t)}:${values.length}`)
          inserted.push(...values)
        },
      }),
    }
  }

  const db = {
    ...writer('db'),
    async transaction<T>(fn: (tx: ReturnType<typeof writer>) => Promise<T>): Promise<T> {
      writes.push('transaction:begin')
      const result = await fn(writer('tx'))
      writes.push('transaction:commit')
      return result
    },
  }
  return { db, writes, inserted }
}

/** Give the route a fake database holding one role, as the config defines it. */
function withRole(roleId: string, extra: Partial<FakeRows> = {}) {
  const role = roleById.get(roleId)
  if (!role) throw new Error(`unknown role ${roleId}`)
  const fake = makeFakeDb({
    role: { id: role.id, name: role.name, isSystem: true },
    roleScopes: [...role.scopes],
    bundleScopes: role.bundleIds.map((id) => bundleById.get(id)?.scope ?? 'portal'),
    ...extra,
  })
  mockGetDb.mockReturnValue(fake.db as never)
  return fake
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/roles', rolesApp)
  return app
}

const adminUser = {
  id: 'user-admin-001',
  email: 'admin@deneldental.com',
  name: 'Admin',
  role: 'user',
  roleId: 'admin',
}

/** The answer of either route, as these tests read it. */
interface MatrixAnswer {
  error?: string
  data: Record<string, unknown> & {
    permissions: { module: string; action: string; granted: boolean }[]
    appAccess: boolean
    bundleCount: number
    mode: string
  }
}

async function getMatrix(roleId: string, scope: string) {
  const res = await makeApp().request(`/api/roles/${roleId}/permissions?scope=${scope}`)
  const body = (await res.json()) as MatrixAnswer
  return { res, body }
}

async function putMatrix(
  roleId: string,
  scope: string,
  permissions: unknown,
  expectedMode?: string
) {
  const res = await makeApp().request(`/api/roles/${roleId}/permissions?scope=${scope}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(
      expectedMode === undefined ? { permissions } : { permissions, expectedMode }
    ),
  })
  const body = (await res.json()) as MatrixAnswer
  return { res, body }
}

function grantedPairs(body: MatrixAnswer): Set<string> {
  return new Set(
    body.data.permissions.filter((p) => p.granted).map((p) => `${p.module}:${p.action}`)
  )
}

beforeEach(() => {
  mockGetCurrentUser.mockResolvedValue(adminUser as never)
  mockIsAdmin.mockResolvedValue(true)
  mockResolve.mockImplementation(async (_db, roleId, scope) =>
    resolveFromConfig(roleId, scope ?? 'portal')
  )
})

afterEach(() => vi.clearAllMocks())

// ── GET ───────────────────────────────────────────────────────────────────────

describe('GET /api/roles/:id/permissions', () => {
  it('a non-administrator gets 403', async () => {
    mockIsAdmin.mockResolvedValue(false)
    withRole('doctor')
    const { res } = await getMatrix('doctor', 'pwa')
    expect(res.status).toBe(403)
    expect(mockResolve).not.toHaveBeenCalled()
  })

  it('GET doctor / pwa never asks the portal resolver and grants no appointments, patients or x-rays', async () => {
    const { db } = withRole('doctor')
    const { res, body } = await getMatrix('doctor', 'pwa')
    expect(res.status).toBe(200)
    expect(mockResolve.mock.calls.map((call) => call[2])).toEqual(['pwa'])
    expect(mockResolve).toHaveBeenCalledWith(db, 'doctor', 'pwa')
    const granted = grantedPairs(body)
    for (const module of ['appointments', 'patients', 'xrays', 'medical_records']) {
      expect(
        [...granted].filter((p) => p.startsWith(`${module}:`)),
        module
      ).toEqual([])
    }
    expect([...granted]).toEqual(['dashboard:read'])
    expect(body.data).toMatchObject({
      roleId: 'doctor',
      scope: 'pwa',
      mode: 'bundle',
      appAccess: false,
      roleScopes: ['portal'],
      isSystem: true,
      bundleCount: 1,
    })
    expect(JSON.stringify(body)).not.toMatch(/inherited/i)
  })

  it('GET for the HR app asks the HR resolver, never the portal one', async () => {
    withRole('hr_admin')
    const { res, body } = await getMatrix('hr_admin', 'hr')
    expect(res.status).toBe(200)
    expect(mockResolve.mock.calls.map((call) => call[2])).toEqual(['hr'])
    expect(body.data).toMatchObject({ mode: 'bundle', appAccess: true, scope: 'hr' })
  })

  it('for every built-in role and app, the ticks are exactly what the resolver gives for that app', async () => {
    const known = new Set(ALL_PERMISSIONS.map((p) => `${p.module}:${p.action}`))
    const unlisted: Record<string, string[]> = {}
    for (const role of SYSTEM_ROLES) {
      for (const scope of ['portal', 'pwa', 'hr'] as const) {
        mockResolve.mockClear()
        const { db } = withRole(role.id)
        const { res, body } = await getMatrix(role.id, scope)
        const label = `${role.id} / ${scope}`
        expect(res.status, label).toBe(200)
        expect(mockResolve.mock.calls, label).toEqual([[db, role.id, scope]])

        const effective = pairsOf(resolveFromConfig(role.id, scope))
        const missing = [...effective].filter((p) => !known.has(p))
        if (missing.length > 0) unlisted[label] = missing
        expect(grantedPairs(body), label).toEqual(
          new Set([...effective].filter((p) => known.has(p)))
        )

        const applies = applicableBundleScopes(scope)
        expect(body.data.appAccess, label).toBe(role.scopes.includes(scope))
        expect(body.data.bundleCount, label).toBe(
          role.bundleIds.filter((id) => applies.includes(bundleById.get(id)?.scope ?? '')).length
        )
        expect(body.data.mode, label).toBe('bundle')
      }
    }
    // The one grant no screen row can show: messaging:update / delete imply sms:update / delete
    // through the module hierarchy, and the permissions table has no such rows. Nothing else —
    // and nothing at all on the Team app — is missing from the screen.
    expect(unlisted).toEqual({
      'receptionist / portal': ['sms:update', 'sms:delete'],
      'receptionist / hr': ['sms:update', 'sms:delete'],
    })
  })

  it('a role with rows for the app is in matrix mode', async () => {
    withRole('receptionist', { matrixRows: 3 })
    const { body } = await getMatrix('receptionist', 'pwa')
    expect(body.data.mode).toBe('matrix')
    expect(mockResolve.mock.calls.map((call) => call[2])).toEqual(['pwa'])
  })

  it('an unknown role answers 404', async () => {
    mockGetDb.mockReturnValue(makeFakeDb({ role: null }).db as never)
    const { res } = await getMatrix('no-such-role', 'portal')
    expect(res.status).toBe(404)
  })

  it('an unknown app answers 400', async () => {
    withRole('doctor')
    const { res } = await getMatrix('doctor', 'kiosk')
    expect(res.status).toBe(400)
    expect(mockResolve).not.toHaveBeenCalled()
  })
})

// ── PUT ───────────────────────────────────────────────────────────────────────

describe('PUT /api/roles/:id/permissions', () => {
  it('a non-administrator gets 403', async () => {
    mockIsAdmin.mockResolvedValue(false)
    const { writes } = withRole('receptionist')
    const { res } = await putMatrix('receptionist', 'pwa', ['dashboard:read'])
    expect(res.status).toBe(403)
    expect(writes).toEqual([])
  })

  it('PUT with an unknown app answers 400', async () => {
    const { writes } = withRole('receptionist')
    const { res, body } = await putMatrix('receptionist', 'kiosk', ['dashboard:read'])
    expect(res.status).toBe(400)
    expect(body.error).toBe('Invalid scope. Use: portal | pwa | hr')
    // Refused before the database is read at all.
    expect(mockGetDb).not.toHaveBeenCalled()
    expect(writes).toEqual([])
  })

  it('PUT for an unknown role answers 404', async () => {
    const fake = makeFakeDb({ role: null })
    mockGetDb.mockReturnValue(fake.db as never)
    const { res } = await putMatrix('no-such-role', 'portal', ['dashboard:read'])
    expect(res.status).toBe(404)
    expect(fake.writes).toEqual([])
  })

  it('PUT for an app the role does not use answers 400', async () => {
    const { writes } = withRole('doctor')
    const { res, body } = await putMatrix('doctor', 'pwa', ['dashboard:read', 'patients:read'])
    expect(res.status).toBe(400)
    expect(body.error).toBe('Doctor does not use that app.')
    expect(writes).toEqual([])

    // The same for an empty list: a role cannot be given — or keep — a matrix for an app it
    // does not use through this route.
    const empty = await putMatrix('doctor', 'pwa', [])
    expect(empty.res.status).toBe(400)
    expect(writes).toEqual([])
  })

  it('PUT replaces the rows in one transaction', async () => {
    const { writes, inserted } = withRole('receptionist')
    const { res, body } = await putMatrix('receptionist', 'pwa', [
      'dashboard:read',
      'my_payslips:read',
      'not_a_module:read',
    ])
    expect(res.status).toBe(200)
    expect(body.data).toEqual({ permissionCount: 2, scope: 'pwa' })
    expect(writes).toEqual([
      'transaction:begin',
      // Two saves of the same role (two administrators, a double click) wait for each other here
      // instead of both deleting and then colliding on the insert.
      'tx:lock:roles:update',
      'tx:delete:role_permissions',
      'tx:insert:role_permissions:2',
      'transaction:commit',
    ])
    expect(inserted).toHaveLength(2)
    for (const row of inserted) expect(row).toMatchObject({ roleId: 'receptionist', scope: 'pwa' })
  })

  // Audit 2, L2-12(a): the check that the role uses the app was made before the transaction, so an
  // administrator turning the app off in between (RoleService.setRoleScopes, which now takes the
  // same role lock) left matrix rows for an app the role no longer uses. It is made again once the
  // role is locked.
  describe('the role still uses the app once the role is locked', () => {
    it('checks the apps inside the transaction, after the lock and before any write', async () => {
      const { writes } = withRole('receptionist')
      const { res } = await putMatrix('receptionist', 'pwa', ['dashboard:read'])
      expect(res.status).toBe(200)
      const lock = writes.indexOf('tx:lock:roles:update')
      expect(lock).toBeGreaterThan(-1)
      expect(writes.indexOf('tx:delete:role_permissions')).toBeGreaterThan(lock)
    })

    it('an app turned off after the first look: 400, nothing deleted or inserted, nothing committed', async () => {
      // The early look says the role uses the Team app; by the time the role is locked it does not.
      const { writes } = withRole('receptionist', { roleScopesInTx: ['portal'] })
      const { res, body } = await putMatrix('receptionist', 'pwa', ['dashboard:read'], 'bundle')
      expect(res.status).toBe(400)
      expect(body.error).toBe('Receptionist does not use that app.')
      expect(writes.filter((w) => /delete|insert/.test(w))).toEqual([])
      expect(writes).not.toContain('transaction:commit')
      expect(mockAudit).not.toHaveBeenCalled()
    })

    it('the same for Return to bundles (an empty list)', async () => {
      const { writes } = withRole('receptionist', { matrixRows: 2, roleScopesInTx: ['portal'] })
      const { res } = await putMatrix('receptionist', 'pwa', [])
      expect(res.status).toBe(400)
      expect(writes.filter((w) => /delete|insert/.test(w))).toEqual([])
    })

    it('an app the role still uses is saved as before', async () => {
      const { writes } = withRole('receptionist', { roleScopesInTx: ['portal', 'pwa'] })
      const { res } = await putMatrix('receptionist', 'pwa', ['dashboard:read'])
      expect(res.status).toBe(200)
      expect(writes).toContain('transaction:commit')
    })
  })

  it('an empty list puts the role back on its bundles, in one transaction', async () => {
    const { writes } = withRole('receptionist', { matrixRows: 4 })
    const { res } = await putMatrix('receptionist', 'portal', [])
    expect(res.status).toBe(200)
    expect(writes).toEqual([
      'transaction:begin',
      'tx:lock:roles:update',
      'tx:delete:role_permissions',
      'transaction:commit',
    ])
  })

  it('the audit keeps the pairs that were saved and their count, never what the client sent', async () => {
    withRole('receptionist')
    const sent = ['dashboard:read', 'my_payslips:read', 'not_a_module:read', 'x'.repeat(300)]
    const { res } = await putMatrix('receptionist', 'pwa', sent)
    expect(res.status).toBe(200)
    expect(mockAudit).toHaveBeenCalledTimes(1)
    const changes = mockAudit.mock.calls[0][1].changes as Record<string, unknown>
    expect(changes).toEqual({
      scope: 'pwa',
      permissionCount: 2,
      permissions: ['dashboard:read', 'my_payslips:read'],
    })
    expect(JSON.stringify(changes)).not.toContain('not_a_module')
    expect(JSON.stringify(changes)).not.toContain('xxxx')
  })

  it('entries that are not text are left out: [123, null, "patients:read"] saves only the one pair', async () => {
    const { writes, inserted } = withRole('receptionist')
    const { res, body } = await putMatrix('receptionist', 'portal', [123, null, 'patients:read'])
    expect(res.status).toBe(200)
    expect(body.data).toEqual({ permissionCount: 1, scope: 'portal' })
    expect(writes).toContain('tx:insert:role_permissions:1')
    expect(inserted).toHaveLength(1)
    const changes = mockAudit.mock.calls[0][1].changes as Record<string, unknown>
    expect(changes.permissions).toEqual(['patients:read'])
  })

  describe('a page loaded before someone else changed the role (expectedMode)', () => {
    const CHANGED = {
      code: 'ROLE_CHANGED',
      error: 'This role was changed since the page was loaded. Reload the page and try again.',
    }

    it('a Save from a page that thought the role followed its bundles, when it now has a matrix, answers 409 and writes nothing', async () => {
      const { writes } = withRole('receptionist', { matrixRows: 3 })
      const { res, body } = await putMatrix('receptionist', 'pwa', ['dashboard:read'], 'bundle')
      expect(res.status).toBe(409)
      expect(body).toEqual(CHANGED)
      expect(writes.filter((w) => /delete|insert/.test(w))).toEqual([])
      expect(writes).not.toContain('transaction:commit')
      expect(mockAudit).not.toHaveBeenCalled()
    })

    it('Return to bundles from a page that thought the role had a matrix, when it no longer has one, answers 409', async () => {
      const { writes } = withRole('receptionist', { matrixRows: 0 })
      const { res, body } = await putMatrix('receptionist', 'pwa', [], 'matrix')
      expect(res.status).toBe(409)
      expect(body).toEqual(CHANGED)
      expect(writes.filter((w) => /delete|insert/.test(w))).toEqual([])
    })

    it('the mode is read after the lock, inside the transaction', async () => {
      const { writes } = withRole('receptionist', { matrixRows: 3 })
      await putMatrix('receptionist', 'pwa', ['dashboard:read'], 'bundle')
      expect(writes.slice(0, 2)).toEqual(['transaction:begin', 'tx:lock:roles:update'])
    })

    it('a matching mode saves', async () => {
      withRole('receptionist', { matrixRows: 3 })
      expect(
        (await putMatrix('receptionist', 'pwa', ['dashboard:read'], 'matrix')).res.status
      ).toBe(200)
      withRole('receptionist', { matrixRows: 0 })
      expect(
        (await putMatrix('receptionist', 'pwa', ['dashboard:read'], 'bundle')).res.status
      ).toBe(200)
    })

    it('without expectedMode the PUT works as before (an older page)', async () => {
      withRole('receptionist', { matrixRows: 3 })
      expect((await putMatrix('receptionist', 'pwa', ['dashboard:read'])).res.status).toBe(200)
    })

    it('an expectedMode that is neither matrix nor bundle answers 400', async () => {
      const { writes } = withRole('receptionist')
      const { res } = await putMatrix('receptionist', 'pwa', ['dashboard:read'], 'inherited')
      expect(res.status).toBe(400)
      expect(writes).toEqual([])
    })
  })

  it('a body without a permissions list answers 400', async () => {
    const { writes } = withRole('receptionist')
    const { res } = await putMatrix('receptionist', 'pwa', 'dashboard:read')
    expect(res.status).toBe(400)
    expect(writes).toEqual([])
  })
})
