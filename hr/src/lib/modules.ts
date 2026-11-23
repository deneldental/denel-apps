/**
 * Re-exports RBAC constants/helpers from @denel/rbac so migrated portal
 * features that import from `@/lib/modules` keep working unchanged.
 */
export {
  ACTIONS,
  type Action,
  assignableRoleIds,
  can,
  canDelegateRoleChange,
  canManageLoginOf,
  canManageSessionsOf,
  getChildModules,
  getParentModule,
  HR_ASSIGNABLE_ROLES,
  type InterfaceScope,
  isChildModule,
  isParentModule,
  LOGIN_ACTION_REFUSALS,
  MODULE_HIERARCHY,
  MODULES,
  type Module,
  OWN_ACCOUNT_REFUSALS,
  type Permission,
  ROLE_NAMES,
  ROLE_SCOPES,
  ROLES,
  type Role,
  roleLabel,
  roleSignsInWithPassword,
  type UserWithRole,
} from '@denel/rbac'
