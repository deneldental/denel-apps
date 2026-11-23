/**
 * Who may take over, lock out or reach someone's LOGIN — the owner's OQ-5a rule, as one copy for every
 * route that acts on a login through a staff record, a specialist record or a user row.
 *
 * `canManageLoginOf` (@denel/rbac) is the rule itself: an Administrator may act on anyone; anyone else
 * (an HR Administrator, or a role the clinic made that holds the HR permission) only on the people
 * whose role they may already manage — Staff, Receptionist, Lab Technician or no role. This file adds
 * the two things the routes need around it:
 *
 *   - the ROLE a login is judged by (`loginRoleOf`, `resolveLoginRoles`): its RBAC role, or `admin`
 *     when Better Auth's own `role` column says so (that column makes someone an administrator even
 *     when `roleId` was never set) — and, for a login with NO role that an Administrator has given
 *     access on purpose, `ELEVATED_NO_ROLE`, a role HR may not manage. "No role" is manageable by
 *     HR only because it means nobody in particular; a login holding a bundle of its own, or the
 *     clinic portal or the HR app as a one-off exception, can reach what those open (sec-10).
 *   - the REFUSAL (`refuseLoginAction`): your own account first (400 `OWN_ACCOUNT`, for the actions
 *     that would lock it), then whether the caller may manage that login (403 `ADMINISTRATOR_ONLY`).
 *     Each action speaks its own sentence (`LOGIN_ACTION_REFUSALS`), the same one the HR screens
 *     write beside a disabled control.
 *
 * The routes that use it: staff-core.ts (status, delete, reset password, phone / e-mail, sign-out,
 * linking an existing login), specialists.ts (status, delete, linking an existing login) and
 * users.ts. They all ask before they write.
 *
 * It takes `isAdminUser(authUser)` as a flag rather than reading the caller itself, so it depends on
 * nothing but the database and can be tested with a fake one.
 */

import { canManageLoginOf, ELEVATED_NO_ROLE, LOGIN_ACTION_REFUSALS } from '@denel/rbac'
import { eq, inArray } from 'drizzle-orm'
import { user, userBundles, userScopes } from '../db/schema'
import type { DbLike } from './account-sessions'
import { normalizeEmail } from './normalize-email'
import { formatPhoneNumber } from './utils/phone'

/** A login, as far as its role is concerned. */
export interface LoginFacts {
  id: string
  roleId: string | null
  role: string | null
}

/**
 * What HR's own onboarding writes for everyone it creates: the Team app, and (for staff the clinic
 * tags as staff) the standard bundle. Neither is an Administrator's decision about a person, so
 * neither lifts a login out of HR's reach. Anything else is: an unknown source or app counts, so a
 * kind added later fails closed.
 */
const CLINIC_TAG_BUNDLE_SOURCE = 'auto_position_tag'
const TEAM_APP_SCOPE = 'pwa'

/**
 * The role a login is judged by, from its own row: its RBAC role, or `admin` when Better Auth's
 * `role` column says so. Null for no role, and for no login at all.
 */
export function loginRoleOf(
  login: { roleId: string | null; role: string | null } | null | undefined
): string | null {
  if (!login) return null
  return login.role === 'admin' ? 'admin' : (login.roleId ?? null)
}

/**
 * Which of these logins hold access an Administrator gave on purpose: a bundle that is not the
 * clinic tag's own, or an app other than the Team app granted as an exception (a revoked one does
 * not count). Two look-ups, however many logins.
 */
async function holdersOfElevatedAccess(db: DbLike, userIds: string[]): Promise<Set<string>> {
  const bundles = await db
    .select({ userId: userBundles.userId, grantSource: userBundles.grantSource })
    .from(userBundles)
    .where(inArray(userBundles.userId, userIds))
  const scopes = await db
    .select({
      userId: userScopes.userId,
      interfaceScope: userScopes.interfaceScope,
      granted: userScopes.granted,
    })
    .from(userScopes)
    .where(inArray(userScopes.userId, userIds))

  const holders = new Set<string>()
  for (const bundle of bundles) {
    if (bundle.grantSource !== CLINIC_TAG_BUNDLE_SOURCE) holders.add(bundle.userId)
  }
  for (const scope of scopes) {
    if (scope.granted && scope.interfaceScope !== TEAM_APP_SCOPE) holders.add(scope.userId)
  }
  return holders
}

/**
 * The role each of these logins is judged by (`loginRoleOf`), where a login with no role that holds
 * access an Administrator gave on purpose is `ELEVATED_NO_ROLE`. The extras are looked up only for
 * the logins with no role, in two queries however many there are; nothing is asked when none lacks
 * a role.
 */
export async function resolveLoginRoles(
  db: DbLike,
  logins: readonly LoginFacts[]
): Promise<Map<string, string | null>> {
  const roles = new Map<string, string | null>()
  const withoutRole: string[] = []
  for (const login of logins) {
    const role = loginRoleOf(login)
    roles.set(login.id, role)
    if (role === null) withoutRole.push(login.id)
  }
  if (withoutRole.length === 0) return roles

  const elevated = await holdersOfElevatedAccess(db, withoutRole)
  for (const id of withoutRole) {
    if (elevated.has(id)) roles.set(id, ELEVATED_NO_ROLE)
  }
  return roles
}

/** `resolveLoginRoles` for one login; null when there is none. */
export async function resolveLoginRole(
  db: DbLike,
  login: LoginFacts | null | undefined
): Promise<string | null> {
  if (!login) return null
  return (await resolveLoginRoles(db, [login])).get(login.id) ?? null
}

/** The role of the login with this id (`resolveLoginRole`); null when there is no such login. */
export async function loginRoleById(db: DbLike, userId: string): Promise<string | null> {
  const [login] = await db
    .select({ roleId: user.roleId, role: user.role })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1)
  return resolveLoginRole(db, login ? { id: userId, roleId: login.roleId, role: login.role } : null)
}

/** What a route answers when it refuses: the status and the JSON body. */
export interface LoginRefusal {
  status: 400 | 403
  body: { error: string; code: 'OWN_ACCOUNT' | 'ADMINISTRATOR_ONLY' }
}

export interface LoginActionRequest {
  /** The person asking. */
  callerId: string
  /** `isAdminUser(authUser)`: an Administrator may act on anyone. */
  callerIsAdministrator: boolean
  /** The login being acted on. */
  targetUserId: string
  /** Which sentence a refusal speaks (`LOGIN_ACTION_REFUSALS`). */
  action: keyof typeof LOGIN_ACTION_REFUSALS
  /**
   * Set for an action that would lock the caller's own account (deactivating, suspending, deleting):
   * acting on your own login is then refused 400 `OWN_ACCOUNT` with this sentence, before the role
   * is even read. Left out for one that does not (reactivating your own record is not refused).
   */
  ownAccount?: string
}

/**
 * Null when the caller may do this to that login; otherwise the refusal to send, before anything is
 * written. Your own account first, then `canManageLoginOf`. An Administrator is never made to wait
 * for a role look-up, and a login that cannot be found counts as one with no role (the route
 * answers its own 404).
 */
export async function refuseLoginAction(
  db: DbLike,
  request: LoginActionRequest
): Promise<LoginRefusal | null> {
  if (request.ownAccount && request.targetUserId === request.callerId) {
    return { status: 400, body: { error: request.ownAccount, code: 'OWN_ACCOUNT' } }
  }
  if (request.callerIsAdministrator) return null

  const role = await loginRoleById(db, request.targetUserId)
  if (canManageLoginOf(false, role)) return null
  return {
    status: 403,
    body: { error: LOGIN_ACTION_REFUSALS[request.action], code: 'ADMINISTRATOR_ONLY' },
  }
}

/** The phone number as it is looked up: its digits with the country code; nothing for a blank one. */
const phoneForm = (text: string) => (text.trim() ? formatPhoneNumber(text) : '')

/** Is `sent` (nothing, null, or text) a different value from `stored`, once both are in `form`? */
function differs(
  sent: unknown,
  stored: string | null | undefined,
  form: (text: string) => string
): boolean {
  if (sent === undefined) return false
  // Not text, so not a spelling of anything stored.
  if (sent !== null && typeof sent !== 'string') return true
  return form(sent ?? '') !== form(stored ?? '')
}

/**
 * Does this update change the phone number or the e-mail address the person signs in and recovers
 * with? Compared the way they are looked up — a phone as its digits with the country code, an e-mail
 * trimmed and lower-cased — so a form that sends the stored value back in another spelling is not
 * changing it, and clearing what was never set is not either. A value that is not text is always a
 * change. Only the keys that are present count.
 */
export function changesContact(
  patch: { phone?: unknown; email?: unknown },
  current: { phone: string | null | undefined; email: string | null | undefined }
): boolean {
  return (
    ('phone' in patch && differs(patch.phone, current.phone, phoneForm)) ||
    ('email' in patch && differs(patch.email, current.email, normalizeEmail))
  )
}
