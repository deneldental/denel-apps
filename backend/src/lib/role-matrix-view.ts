/**
 * What the role permission matrix (Access Management → Portal Matrix / Team app Matrix) shows for
 * one role in one app. Pure: `routes/roles.ts` reads the rows and asks the resolver; this only
 * puts the answer together.
 *
 * The ticks are exactly the `effective` set the route passes in — what
 * `resolveRolePermissions(db, roleId, app)` returns for the app asked about. The Team app used to
 * be filled from the portal's grants when the role had no Team-app rows, which made a Doctor look
 * as if the Team app opened appointments, patients and X-rays (P1-24); it never inherits the
 * portal (`applicableBundleScopes`).
 *
 * `appAccess` says whether the role signs in to that app at all. A doctor's raw Team-app answer is
 * `dashboard:read` (the dashboard bundle is scoped `all`), yet the doctor cannot open the Team app,
 * so the screens key on the role's apps, never on an empty grant list.
 */
import { type AppScope, applicableBundleScopes } from '../rbac/engine/BundleResolver'

export interface MatrixPermissionRow {
  id: string
  module: string
  action: string
  description: string | null
}

export interface RoleMatrixViewInput {
  roleId: string
  scope: AppScope
  /** Every known permission, in the order the screen lists them. */
  allPermissions: readonly MatrixPermissionRow[]
  /** The role's `role_permissions` rows for this app; any row means it follows the matrix here. */
  matrixRowCount: number
  /** `module:action` pairs the app really grants the role. */
  effective: ReadonlySet<string>
  /** The apps the role signs in to (`role_scopes`). */
  roleScopes: readonly string[]
  /** The role's bundles that apply in this app (`applicableBundleCount`). */
  bundleCount: number
  isSystem: boolean
}

export interface RoleMatrixView {
  roleId: string
  scope: AppScope
  mode: 'matrix' | 'bundle'
  appAccess: boolean
  roleScopes: string[]
  bundleCount: number
  isSystem: boolean
  permissions: (MatrixPermissionRow & { granted: boolean })[]
}

/** How many of a role's bundles (given by their scopes) apply in an app. */
export function applicableBundleCount(bundleScopes: readonly string[], scope: AppScope): number {
  const applies = applicableBundleScopes(scope)
  return bundleScopes.filter((s) => applies.includes(s)).length
}

export function buildRoleMatrixView(input: RoleMatrixViewInput): RoleMatrixView {
  return {
    roleId: input.roleId,
    scope: input.scope,
    mode: input.matrixRowCount > 0 ? 'matrix' : 'bundle',
    appAccess: input.roleScopes.includes(input.scope),
    roleScopes: [...input.roleScopes],
    bundleCount: input.bundleCount,
    isSystem: input.isSystem,
    permissions: input.allPermissions.map((p) => ({
      id: p.id,
      module: p.module,
      action: p.action,
      description: p.description,
      granted: input.effective.has(`${p.module}:${p.action}`),
    })),
  }
}
