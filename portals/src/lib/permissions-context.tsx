import { createContext, useContext } from 'react'

/** One entry of the menu the server builds for a role (`GET /api/auth/permissions`). Nothing reads it yet. */
export type DynamicMenuItem = {
  module: string
  label: string
  href: string
  iconName: string
  children?: DynamicMenuItem[]
}

export type PermissionsPayload = {
  roleId?: string | null
  /** The role's stored name — what a custom role is called (`roleLabel` in `@denel/rbac`). */
  roleName?: string | null
  isAdmin: boolean
  scopes: string[]
  accessibleModules: string[]
  /**
   * Resolved module → actions map from `/api/auth/permissions`, already expanded
   * with the module hierarchy by the backend (e.g. `patients:update` implies
   * `xrays:update`). Use `useCan()` rather than reading this directly.
   */
  permissions?: Record<string, string[]>
  /** The menu the server built for the role; the answer carries it, no screen reads it. */
  menuItems?: DynamicMenuItem[]
  /**
   * The signed-in person is the recovery administrator, the seeded account whose password is set
   * again at every update (audit 2, L2-13): My profile says so beside the password form.
   */
  recoveryAccount?: boolean
}

const PermissionsContext = createContext<PermissionsPayload | null>(null)

export const PermissionsProvider = PermissionsContext.Provider

export function usePermissions(): PermissionsPayload | null {
  return useContext(PermissionsContext)
}

// ── How old the permissions held are ─────────────────────────────────────────
// The signed-in layout reads the permissions once, before it lets anyone in, and every page that uses the
// fetching hook (`shared/hooks/use-permissions`) starts from that answer instead of reading it again. This
// clock says when the server last answered, so a page asks again (in the background) only when what is held
// has gone old. One clock for the tab: the layout and every read the hook makes note it.

let permissionsReadAt = 0

/** The server has just answered a read of the person's permissions (`at` is for a test). */
export function notePermissionsRead(at: number = Date.now()): void {
  permissionsReadAt = at
}

/**
 * Did the server answer a read of the permissions less than `maxAgeMs` ago? Never noted, and a reading from
 * the future (the system clock was put back), both say no: they are of an age nobody can vouch for.
 */
export function permissionsReadWithin(maxAgeMs: number, now: number = Date.now()): boolean {
  const age = now - permissionsReadAt
  return permissionsReadAt > 0 && age >= 0 && age < maxAgeMs
}

/**
 * Can the current user perform `action` on `module`?
 *
 * This mirrors the backend's `PermissionEngine.check()` decision, so UI gating
 * matches what the API will actually allow. Prefer this over role comparisons
 * (`roleId === 'doctor'`) — roles are configurable, permissions are the contract.
 *
 * Fails closed: while the payload is still loading, or if it failed to load,
 * this returns false.
 */
export function useCan(module: string, action: string): boolean {
  const payload = usePermissions()
  if (!payload) return false
  if (payload.isAdmin) return true
  return payload.permissions?.[module]?.includes(action) ?? false
}
