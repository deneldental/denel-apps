/**
 * Role & Bundle Management Routes — admin only
 *
 * All routes require: authenticated session + admin role.
 * The admin bypass in PermissionEngine means admin users pass all checks.
 */

import { MATRIX_ROLE_CHANGED, roleLabel } from '@denel/rbac'
import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { getDb } from '../db'
import {
  permissionBundles,
  permissions,
  roleBundles,
  rolePermissions,
  roleScopes,
  roles,
} from '../db/schema'
import { createAuditLog } from '../lib/audit'
import { getCurrentUser, isAdmin } from '../lib/rbac'
import { applicableBundleCount, buildRoleMatrixView } from '../lib/role-matrix-view'
import type { HonoEnv } from '../lib/types'
import { type AppScope, resolveRolePermissions } from '../rbac/engine/BundleResolver'
import { PermissionEngine } from '../rbac/engine/PermissionEngine'
import { BundleService } from '../services/BundleService'
import { RoleService } from '../services/RoleService'

const rolesApp = new Hono<HonoEnv>()

// ─── Admin gate ───────────────────────────────────────────────────────────────

/** A matrix save from a page loaded before the role was moved on or off the matrix (409). */
class RoleChangedError extends Error {}
/** The app was turned off for the role after the first look, before the role was locked (400). */
class RoleAppRemovedError extends Error {}

async function requireAdmin(c: any): Promise<string | null> {
  const authUser = await getCurrentUser(c)
  if (!authUser) return null
  const admin = await isAdmin(c, authUser.id)
  if (!admin) return null
  return authUser.id
}

// ─── Roles ────────────────────────────────────────────────────────────────────

rolesApp.get('/', async (c) => {
  const adminId = await requireAdmin(c)
  if (!adminId) return c.json({ error: 'Admin access required' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const service = new RoleService(db)
  const roles = await service.listRoles()
  return c.json({ success: true, data: roles })
})

rolesApp.get('/:id', async (c) => {
  const adminId = await requireAdmin(c)
  if (!adminId) return c.json({ error: 'Admin access required' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const service = new RoleService(db)
  const role = await service.getRoleWithDetails(c.req.param('id'))
  if (!role) return c.json({ error: 'Role not found' }, 404)
  return c.json({ success: true, data: role })
})

rolesApp.post('/', async (c) => {
  const adminId = await requireAdmin(c)
  if (!adminId) return c.json({ error: 'Admin access required' }, 403)

  const body = await c.req.json()
  const { name, description, scopes, bundleIds } = body

  if (!name || typeof name !== 'string') {
    return c.json({ error: 'name is required' }, 400)
  }

  const db = getDb(process.env.DATABASE_URL!)
  const service = new RoleService(db)

  try {
    const role = await service.createRole({
      name,
      description,
      scopes: scopes ?? [],
      bundleIds: bundleIds ?? [],
    })

    c.set('skipAudit', true)
    await createAuditLog(db, {
      userId: adminId,
      action: 'role_created',
      module: 'access_management',
      entityId: role.id,
      entityName: role.name,
      afterJson: role,
    })

    return c.json({ success: true, data: { id: role.id, name: role.name } }, 201)
  } catch (err: unknown) {
    return c.json({ error: err instanceof Error ? err.message : 'Bad request' }, 400)
  }
})

rolesApp.patch('/:id', async (c) => {
  const adminId = await requireAdmin(c)
  if (!adminId) return c.json({ error: 'Admin access required' }, 403)

  const body = await c.req.json()
  const db = getDb(process.env.DATABASE_URL!)
  const service = new RoleService(db)

  try {
    const result = await service.updateRole(c.req.param('id'), body)

    c.set('skipAudit', true)
    await createAuditLog(db, {
      userId: adminId,
      action: 'role_updated',
      module: 'access_management',
      entityId: c.req.param('id'),
      entityName: result.after.name ?? result.before.name ?? null,
      beforeJson: result.before,
      afterJson: result.after,
    })

    return c.json({ success: true })
  } catch (err: unknown) {
    return c.json({ error: err instanceof Error ? err.message : 'Bad request' }, 400)
  }
})

rolesApp.delete('/:id', async (c) => {
  const adminId = await requireAdmin(c)
  if (!adminId) return c.json({ error: 'Admin access required' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const service = new RoleService(db)

  try {
    const result = await service.deleteRole(c.req.param('id'))

    c.set('skipAudit', true)
    await createAuditLog(db, {
      userId: adminId,
      action: 'role_deleted',
      module: 'access_management',
      entityId: result.id,
      entityName: result.name,
    })

    return c.json({ success: true })
  } catch (err: unknown) {
    return c.json({ error: err instanceof Error ? err.message : 'Bad request' }, 400)
  }
})

// ─── Role bundles ─────────────────────────────────────────────────────────────

rolesApp.put('/:id/bundles', async (c) => {
  const adminId = await requireAdmin(c)
  if (!adminId) return c.json({ error: 'Admin access required' }, 403)

  const body = await c.req.json()
  const { bundleIds } = body

  if (!Array.isArray(bundleIds)) {
    return c.json({ error: 'bundleIds must be an array' }, 400)
  }

  const db = getDb(process.env.DATABASE_URL!)
  const service = new RoleService(db)

  try {
    const result = await service.setRoleBundles(c.req.param('id'), bundleIds)

    c.set('skipAudit', true)
    await createAuditLog(db, {
      userId: adminId,
      action: 'role_bundles_updated',
      module: 'access_management',
      entityId: c.req.param('id'),
      beforeJson: { bundleIds: result.before },
      afterJson: { bundleIds: result.after },
      changes: {
        added: result.diff.added,
        removed: result.diff.removed,
      },
    })

    return c.json({ success: true, data: { diff: result.diff } })
  } catch (err: unknown) {
    return c.json({ error: err instanceof Error ? err.message : 'Bad request' }, 400)
  }
})

// ─── Role scopes ──────────────────────────────────────────────────────────────

rolesApp.put('/:id/scopes', async (c) => {
  const adminId = await requireAdmin(c)
  if (!adminId) return c.json({ error: 'Admin access required' }, 403)

  const body = await c.req.json()
  const { scopes } = body

  if (!Array.isArray(scopes)) {
    return c.json({ error: 'scopes must be an array' }, 400)
  }

  const validScopes = ['portal', 'pwa', 'hr']
  if (scopes.some((s) => !validScopes.includes(s))) {
    return c.json({ error: 'Invalid scope. Use: portal | pwa | hr' }, 400)
  }

  const db = getDb(process.env.DATABASE_URL!)
  const service = new RoleService(db)

  try {
    const result = await service.setRoleScopes(c.req.param('id'), scopes)

    c.set('skipAudit', true)
    await createAuditLog(db, {
      userId: adminId,
      action: 'role_scopes_updated',
      module: 'access_management',
      entityId: c.req.param('id'),
      beforeJson: { scopes: result.before },
      afterJson: { scopes: result.after },
    })

    return c.json({ success: true })
  } catch (err: unknown) {
    return c.json({ error: err instanceof Error ? err.message : 'Bad request' }, 400)
  }
})

// ─── Bundles ──────────────────────────────────────────────────────────────────

rolesApp.get('/bundles/all', async (c) => {
  const adminId = await requireAdmin(c)
  if (!adminId) return c.json({ error: 'Admin access required' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const service = new BundleService(db)
  const bundles = await service.listBundles()
  return c.json({ success: true, data: bundles })
})

rolesApp.get('/bundles/:id', async (c) => {
  const adminId = await requireAdmin(c)
  if (!adminId) return c.json({ error: 'Admin access required' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const service = new BundleService(db)
  const bundle = await service.getBundleWithPermissions(c.req.param('id'))
  if (!bundle) return c.json({ error: 'Bundle not found' }, 404)
  return c.json({ success: true, data: bundle })
})

rolesApp.post('/bundles', async (c) => {
  const adminId = await requireAdmin(c)
  if (!adminId) return c.json({ error: 'Admin access required' }, 403)

  const body = await c.req.json()
  const { name, description, scope, permissionIds } = body

  if (!name || !scope) {
    return c.json({ error: 'name and scope are required' }, 400)
  }

  const db = getDb(process.env.DATABASE_URL!)
  const service = new BundleService(db)

  try {
    const bundle = await service.createBundle(
      { name, description, scope, permissionIds: permissionIds ?? [] },
      adminId
    )

    c.set('skipAudit', true)
    await createAuditLog(db, {
      userId: adminId,
      action: 'bundle_created',
      module: 'access_management',
      entityId: bundle.id,
      entityName: bundle.name,
      afterJson: bundle,
    })

    return c.json({ success: true, data: { id: bundle.id, name: bundle.name } }, 201)
  } catch (err: unknown) {
    return c.json({ error: err instanceof Error ? err.message : 'Bad request' }, 400)
  }
})

rolesApp.patch('/bundles/:id', async (c) => {
  const adminId = await requireAdmin(c)
  if (!adminId) return c.json({ error: 'Admin access required' }, 403)

  const body = await c.req.json()
  const db = getDb(process.env.DATABASE_URL!)
  const service = new BundleService(db)

  try {
    const result = await service.updateBundle(c.req.param('id'), body)

    c.set('skipAudit', true)
    await createAuditLog(db, {
      userId: adminId,
      action: 'bundle_updated',
      module: 'access_management',
      entityId: result.id,
      entityName: result.after.name,
      beforeJson: result.before,
      afterJson: result.after,
    })

    return c.json({ success: true })
  } catch (err: unknown) {
    return c.json({ error: err instanceof Error ? err.message : 'Bad request' }, 400)
  }
})

rolesApp.delete('/bundles/:id', async (c) => {
  const adminId = await requireAdmin(c)
  if (!adminId) return c.json({ error: 'Admin access required' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const service = new BundleService(db)

  try {
    const result = await service.deleteBundle(c.req.param('id'))

    c.set('skipAudit', true)
    await createAuditLog(db, {
      userId: adminId,
      action: 'bundle_deleted',
      module: 'access_management',
      entityId: result.id,
      entityName: result.name,
    })

    return c.json({ success: true })
  } catch (err: unknown) {
    return c.json({ error: err instanceof Error ? err.message : 'Bad request' }, 400)
  }
})

// ─── All available permissions (for bundle builder UI) ────────────────────────

rolesApp.get('/permissions/all', async (c) => {
  const adminId = await requireAdmin(c)
  if (!adminId) return c.json({ error: 'Admin access required' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const allPermissions = await db
    .select({
      id: permissions.id,
      module: permissions.module,
      action: permissions.action,
      description: permissions.description,
    })
    .from(permissions)
    .orderBy(permissions.module, permissions.action)

  return c.json({ success: true, data: allPermissions })
})

// ─── Role permission matrix ───────────────────────────────────────────────────

const MATRIX_APPS: readonly AppScope[] = ['portal', 'pwa', 'hr']

/** The app a matrix request is about (`?scope=`, the portal when absent), or null when unknown. */
function matrixApp(raw: string | undefined): AppScope | null {
  const scope = raw ?? 'portal'
  return (MATRIX_APPS as readonly string[]).includes(scope) ? (scope as AppScope) : null
}

/** A role's name, built-in flag, apps and the scopes of its bundles; null for an unknown role. */
async function loadRoleAccess(db: ReturnType<typeof getDb>, roleId: string) {
  const [role] = await db
    .select({ id: roles.id, name: roles.name, isSystem: roles.isSystem })
    .from(roles)
    .where(eq(roles.id, roleId))
  if (!role) return null
  const [scopeRows, bundleRows] = await Promise.all([
    db
      .select({ scope: roleScopes.interfaceScope })
      .from(roleScopes)
      .where(eq(roleScopes.roleId, roleId)),
    db
      .select({ scope: permissionBundles.scope })
      .from(roleBundles)
      .innerJoin(permissionBundles, eq(roleBundles.bundleId, permissionBundles.id))
      .where(eq(roleBundles.roleId, roleId)),
  ])
  return {
    ...role,
    scopes: scopeRows.map((r) => r.scope),
    bundleScopes: bundleRows.map((r) => r.scope),
  }
}

// GET /api/roles/:id/permissions?scope=portal|pwa|hr
// Every known permission with `granted` = what that app really grants the role:
// resolveRolePermissions for the app asked about, never another app's grants (P1-24 — the Team
// app used to be filled from the portal's, as mode 'inherited'). See lib/role-matrix-view.ts.
// mode: 'matrix' — the role has rows for this app and follows them there
//       'bundle' — no rows; the role follows its bundles that apply to this app
rolesApp.get('/:id/permissions', async (c) => {
  const adminId = await requireAdmin(c)
  if (!adminId) return c.json({ error: 'Admin access required' }, 403)

  const roleId = c.req.param('id')
  const scope = matrixApp(c.req.query('scope'))
  if (!scope) return c.json({ error: 'Invalid scope. Use: portal | pwa | hr' }, 400)
  const db = getDb(process.env.DATABASE_URL!)

  const role = await loadRoleAccess(db, roleId)
  if (!role) return c.json({ error: 'Role not found' }, 404)

  const [allPermissions, matrixRows, effective] = await Promise.all([
    db
      .select({
        id: permissions.id,
        module: permissions.module,
        action: permissions.action,
        description: permissions.description,
      })
      .from(permissions)
      .orderBy(permissions.module, permissions.action),
    db
      .select({ permissionId: rolePermissions.permissionId })
      .from(rolePermissions)
      .where(and(eq(rolePermissions.roleId, roleId), eq(rolePermissions.scope, scope))),
    resolveRolePermissions(db, roleId, scope),
  ])

  const view = buildRoleMatrixView({
    roleId,
    scope,
    allPermissions,
    matrixRowCount: matrixRows.length,
    effective: new Set(effective.map((p) => `${p.module}:${p.action}`)),
    roleScopes: role.scopes,
    bundleCount: applicableBundleCount(role.bundleScopes, scope),
    isSystem: role.isSystem,
  })
  return c.json({ success: true, data: view })
})

// PUT /api/roles/:id/permissions?scope=portal|pwa|hr
// Body: { permissions: string[] }  where each entry is "module:action"
// Replaces the role's rows for that app in one transaction. Any row puts the role on the matrix
// there (its bundles stop applying in that app); an empty list deletes the rows, so the role
// follows its bundles again ("Return to bundles"). Refused for an app the role does not use.
rolesApp.put('/:id/permissions', async (c) => {
  const adminId = await requireAdmin(c)
  if (!adminId) return c.json({ error: 'Admin access required' }, 403)

  const roleId = c.req.param('id')
  const scope = matrixApp(c.req.query('scope'))
  if (!scope) return c.json({ error: 'Invalid scope. Use: portal | pwa | hr' }, 400)

  const body = await c.req.json().catch(() => null)
  if (!body || !Array.isArray(body.permissions)) {
    return c.json({ error: 'permissions must be an array of "module:action" strings' }, 400)
  }
  // The mode the page was loaded in (review M7). Optional, so an older page still saves.
  const expectedMode: unknown = body.expectedMode
  if (expectedMode !== undefined && expectedMode !== 'matrix' && expectedMode !== 'bundle') {
    return c.json({ error: 'expectedMode must be "matrix" or "bundle"' }, 400)
  }

  const db = getDb(process.env.DATABASE_URL!)

  const role = await loadRoleAccess(db, roleId)
  if (!role) return c.json({ error: 'Role not found' }, 404)
  // Refused for any list, the empty one (Return to bundles) included. Accepted consequence (Task
  // 4.5a review): rows left on a custom role whose app was later turned off stay until the app is
  // turned back on — harmless meanwhile, since the role cannot sign in there.
  if (!role.scopes.includes(scope)) {
    return c.json({ error: `${roleLabel(role.id, role.name)} does not use that app.` }, 400)
  }

  // Resolve permission IDs for the given module:action pairs
  const pairs = (body.permissions as unknown[])
    .filter((s): s is string => typeof s === 'string')
    .map((s) => {
      const [module, action] = s.split(':')
      return { module, action }
    })
    .filter((p) => p.module && p.action)

  const permRows =
    pairs.length > 0
      ? await db
          .select({ id: permissions.id, module: permissions.module, action: permissions.action })
          .from(permissions)
      : []

  const pairSet = new Set(pairs.map((p) => `${p.module}:${p.action}`))
  const matched = permRows.filter((r) => pairSet.has(`${r.module}:${r.action}`))
  const matchedIds = matched.map((r) => r.id)

  // One transaction: a failed insert must not leave the role with its rows deleted.
  try {
    await db.transaction(async (tx) => {
      // Review M5: the role's row is locked first, so two saves of the same role (two
      // administrators, a double click) take turns instead of both deleting what they can see and
      // then colliding on the insert.
      await tx.select({ id: roles.id }).from(roles).where(eq(roles.id, roleId)).for('update')
      // Audit 2, L2-12(a): the check above, that the role uses this app, was made before the role
      // was locked. RoleService.setRoleScopes takes the same lock to turn an app off (and delete
      // that app's rows), so asking again now, under the lock, is what keeps rows from being
      // written for an app the role no longer uses: the two take turns, and the second sees the first.
      const apps = await tx
        .select({ scope: roleScopes.interfaceScope })
        .from(roleScopes)
        .where(eq(roleScopes.roleId, roleId))
      if (!apps.some((a) => a.scope === scope)) throw new RoleAppRemovedError()
      // Review M7: the page decided whether to ask first from the mode it loaded. If the role has
      // been moved on or off the matrix since, nothing is written and the page reloads.
      if (expectedMode !== undefined) {
        const [row] = await tx
          .select({ permissionId: rolePermissions.permissionId })
          .from(rolePermissions)
          .where(and(eq(rolePermissions.roleId, roleId), eq(rolePermissions.scope, scope)))
          .limit(1)
        if ((row ? 'matrix' : 'bundle') !== expectedMode) throw new RoleChangedError()
      }
      await tx
        .delete(rolePermissions)
        .where(and(eq(rolePermissions.roleId, roleId), eq(rolePermissions.scope, scope)))
      if (matchedIds.length > 0) {
        await tx
          .insert(rolePermissions)
          .values(matchedIds.map((permissionId) => ({ roleId, permissionId, scope })))
      }
    })
  } catch (err) {
    if (err instanceof RoleChangedError) {
      return c.json({ code: 'ROLE_CHANGED', error: MATRIX_ROLE_CHANGED }, 409)
    }
    if (err instanceof RoleAppRemovedError) {
      return c.json({ error: `${roleLabel(role.id, role.name)} does not use that app.` }, 400)
    }
    throw err
  }

  // Invalidate cache for all users holding this role
  await new PermissionEngine(db).invalidateCacheForRole(roleId)

  c.set('skipAudit', true)
  await createAuditLog(db, {
    userId: adminId,
    action: 'role_permissions_updated',
    module: 'access_management',
    entityId: roleId,
    entityName: `Role: ${role.name}`,
    // Review M6: the pairs that were saved, never the array the client sent.
    changes: {
      scope,
      permissionCount: matchedIds.length,
      permissions: matched.map((r) => `${r.module}:${r.action}`),
    },
  })

  return c.json({ success: true, data: { permissionCount: matchedIds.length, scope } })
})

export { rolesApp }
