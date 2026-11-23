// @denel/rbac — single source of truth for module/action/role identifiers
// and the module hierarchy used by both the backend permission engine and the
// portal nav gating.
//
// Module string values must match exactly what's stored in the `permissions`
// table (seeded from backend/src/config/permissions.config.ts). Roles match
// `roles.id` rows seeded from backend/src/config/roles.config.ts.

export {
  builtInRoleWarning,
  describeActions,
  discardMatrixChanges,
  humaniseActionName,
  humaniseModuleName,
  joinAppNames,
  MATRIX_ROLE_CHANGED,
  type MatrixApp,
  type MatrixConfirmation,
  type MatrixDiscardConfirmation,
  type MatrixSaveFacts,
  matrixAppName,
  matrixSaveConfirmation,
  returnToBundlesConfirmation,
} from './matrix-copy'

export const MODULES = {
  ACCOUNTS: 'accounts',
  ANALYTICS: 'analytics',
  APPOINTMENTS: 'appointments',
  AUDIT_LOGS: 'audit_logs',
  ACCESS_MANAGEMENT: 'access_management',
  BILLS: 'bills',
  COMMISSIONS: 'commissions',
  COMPLIANCE: 'compliance',
  CREDIT_NOTES: 'credit_notes',
  DASHBOARD: 'dashboard',
  DATA_INJECT: 'data_inject',
  DATA_SYNC: 'sync',
  // Build, view and list estimates (draft one-time invoices) without any access to
  // payments. A child of `payments` and `financial_records` in the hierarchy below,
  // so every role that already holds payments access keeps estimates access.
  ESTIMATES: 'estimates',
  EXPENSES: 'expenses',
  FINANCIAL_RECORDS: 'financial_records',
  INSURANCE: 'insurance',
  INTEGRATIONS: 'integrations',
  INVENTORY: 'inventory',
  // Unified item catalog (admin-v1 §12.1). Grants are mirrored from inventory/
  // products by migration 0101 + bundles.config so existing roles keep access.
  ITEMS: 'items',
  JOURNAL_ENTRIES: 'journal_entries',
  LABS: 'labs',
  LEDGER_ADJUSTMENTS: 'ledger_adjustments',
  MEDICAL_RECORDS: 'medical_records',
  MESSAGING: 'messaging',
  // Team-app self-service tabs. They only decide which tabs a staff member sees
  // in the Team app; the data behind those tabs comes from /api/staff-portal,
  // which serves the caller's own records and checks no module permission. No
  // admin API accepts them — unlike the payroll / staff_* reads the Team bundle
  // used to carry, which also opened everyone's pay, reviews and requests.
  MY_PAYSLIPS: 'my_payslips',
  MY_REQUESTS: 'my_requests',
  MY_TRAINING: 'my_training',
  ORTHO_CONSENT: 'ortho_consent',
  PATIENTS: 'patients',
  PAYMENTS: 'payments',
  // PAYROLL is the HR back office: pay runs, every staff member's payslips,
  // loans and tax (/api/payroll). Staff see their own payslips through
  // MY_PAYSLIPS instead — never grant this for the Team app.
  PAYROLL: 'payroll',
  PERIODS: 'periods',
  PRODUCTS: 'products',
  RECARE: 'recare',
  REPORTS: 'reports',
  SERVICES: 'services',
  SETTINGS: 'settings',
  SMS: 'sms',
  SPECIALISTS: 'specialists',
  STAFF: 'staff',
  STAFF_PERFORMANCE: 'staff_performance',
  STAFF_REQUESTS: 'staff_requests',
  STAFF_TRAINING: 'staff_training',
  SUPPLIERS: 'suppliers',
  TAX_CALCULATIONS: 'tax_calculations',
  USERS: 'users',
  XRAYS: 'xrays',
} as const

export type Module = (typeof MODULES)[keyof typeof MODULES]

export const ACTIONS = {
  CREATE: 'create',
  READ: 'read',
  UPDATE: 'update',
  DELETE: 'delete',
} as const

export type Action = (typeof ACTIONS)[keyof typeof ACTIONS]

export const ROLES = {
  ADMIN: 'admin',
  DOCTOR: 'doctor',
  RECEPTIONIST: 'receptionist',
  EXTERNAL_TRAINER: 'external_trainer',
  LAB_TECHNICIAN: 'lab_technician',
  STAFF: 'staff',
} as const

export type Role = (typeof ROLES)[keyof typeof ROLES]

/** The apps a person can sign in to: clinic portal, Team app (pwa), HR app. */
export type InterfaceScope = 'portal' | 'pwa' | 'hr'

/**
 * Where each built-in role can sign in. Mirrors the `scopes` in
 * backend/src/config/roles.config.ts — seed-rbac re-syncs role_scopes from that
 * file on every deploy, and backend/tests/unit/rbac-config.test.ts fails if the
 * two disagree. Per-person exceptions live in user_scopes (HR → Access → Edit
 * access), which override the role for that one person.
 */
export const ROLE_SCOPES: Readonly<Record<string, readonly InterfaceScope[]>> = {
  admin: ['portal', 'hr'],
  hr_admin: ['hr'],
  doctor: ['portal'],
  receptionist: ['portal', 'pwa'],
  external_trainer: ['hr'],
  lab_technician: ['pwa'],
  staff: ['pwa'],
}

/**
 * What every screen calls each app: the key the API uses, in the words a person reads. `all` is a
 * bundle's scope for every app at once. The Roles and Bundles screens of the portal and the HR app
 * all go through `appScopeLabel`, so none of them prints a key ("Pwa", "PWA", "hr").
 */
const APP_SCOPE_LABELS: Readonly<Record<string, string>> = {
  portal: 'Portal',
  pwa: 'Team app',
  hr: 'HR app',
  all: 'All apps',
}

/**
 * The name of an app (or of "all apps") for a badge, a check box or a select: `pwa` → "Team app".
 * A key nobody named reads as its words in Title Case, and nothing at all as "No app" — never an
 * empty badge or a raw key.
 */
export function appScopeLabel(scope: string | null | undefined): string {
  const key = scope?.trim()
  if (!key) return 'No app'
  // A string only for an app with its own name: what a key such as "constructor" finds is inherited.
  const known = APP_SCOPE_LABELS[key.toLowerCase()]
  if (typeof known === 'string') return known
  return key
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/**
 * Said beside the app check boxes of a built-in role. The server will not change them
 * (`PUT /api/roles/:id/scopes` answers "System role scopes cannot be modified") and seed-rbac sets
 * them again on every deploy, so the boxes are shown switched off with this beside them.
 */
export const BUILT_IN_ROLE_APPS_NOTE = 'Built-in roles keep the apps they come with.'

/** The apps a role can be given, one check box each — the same three on every screen. */
export const APP_SCOPE_OPTIONS: ReadonlyArray<{ value: InterfaceScope; label: string }> = [
  { value: 'portal', label: appScopeLabel('portal') },
  { value: 'pwa', label: appScopeLabel('pwa') },
  { value: 'hr', label: appScopeLabel('hr') },
]

/** What a bundle can be scoped to: one app, or all of them (the server accepts these three). */
export const BUNDLE_SCOPE_OPTIONS: ReadonlyArray<{
  value: 'portal' | 'pwa' | 'all'
  label: string
}> = [
  { value: 'portal', label: appScopeLabel('portal') },
  { value: 'pwa', label: appScopeLabel('pwa') },
  { value: 'all', label: appScopeLabel('all') },
]

/**
 * What every screen calls each built-in role. Mirrors the `name` of each role in
 * backend/src/config/roles.config.ts, and backend/tests/unit/rbac-config.test.ts fails if the
 * two disagree. Screens ask `roleLabel` rather than reading this directly: it also covers a role
 * the clinic made itself, and no role at all.
 */
export const ROLE_NAMES: Readonly<Record<string, string>> = {
  admin: 'Administrator',
  hr_admin: 'HR Administrator',
  doctor: 'Doctor',
  receptionist: 'Receptionist',
  external_trainer: 'External Trainer',
  lab_technician: 'Lab Technician',
  staff: 'Staff',
}

/**
 * The name to show for a role, the same on every screen. A built-in role has its one name from
 * `ROLE_NAMES`. A custom role (made in the HR app) shows the name stored with it when the caller
 * has that, otherwise its id in Title Case. No role reads "No role".
 */
export function roleLabel(roleId: string | null | undefined, storedName?: string | null): string {
  const id = roleId?.trim()
  if (!id) return 'No role'
  // A string only for a built-in role: what an id such as "constructor" finds is inherited, not a name.
  const builtIn = ROLE_NAMES[id]
  if (typeof builtIn === 'string') return builtIn
  const stored = storedName?.trim()
  if (stored) return stored
  return id
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ')
}

// ─── Who may give which role, and who signs in with a password ──────────────────
//
// One definition for the backend (which enforces it) and the HR screens (which use it to
// decide what to offer), so the two cannot drift apart.

/**
 * The roles an HR Administrator may assign — and the only roles whose current holders they
 * may re-assign (decision D15). Everything else needs an administrator: `admin` and
 * `hr_admin` because they are the privileged roles, `doctor` because it needs a specialist
 * record, `external_trainer` because it opens the HR app.
 *
 * Without the second half, "set this person to Receptionist" would demote an administrator.
 */
export const HR_ASSIGNABLE_ROLES: readonly string[] = ['staff', 'receptionist', 'lab_technician']

/**
 * May a caller who is NOT a full administrator move someone from `targetCurrentRole` to
 * `nextRole`? `null`/`undefined` mean "no role". Administrators are not asked: they may
 * assign any assignable role (the backend still refuses roles no screen may assign).
 */
export function canDelegateRoleChange(
  targetCurrentRole: string | null | undefined,
  nextRole: string | null | undefined
): boolean {
  const ok = (r: string | null | undefined) => r == null || HR_ASSIGNABLE_ROLES.includes(r)
  return ok(targetCurrentRole) && ok(nextRole)
}

/**
 * May this caller take over or cut off someone's LOGIN — reset its password, deactivate or
 * reactivate the person, delete their staff record, sign them out? `targetRole` is the role the login
 * is judged by (the RBAC role, or `admin` when Better Auth's own role column says so); `null` /
 * `undefined` mean "no role". An Administrator may act on anyone. Anyone else (an HR Administrator)
 * only on the people whose role they may already manage: Staff, Receptionist, Lab Technician or no
 * role — so a Doctor, another HR Administrator, an External Trainer or an Administrator is handled
 * only by an Administrator (owner, OQ-5a). The backend enforces it (routes/staff-core.ts); the HR
 * screens use it to decide what to offer.
 */
export function canManageLoginOf(
  callerIsFullAdministrator: boolean,
  targetRole: string | null | undefined
): boolean {
  if (callerIsFullAdministrator) return true
  return targetRole == null || HR_ASSIGNABLE_ROLES.includes(targetRole)
}

/** The same rule as `canManageLoginOf`, by the name the Sessions tab and its routes use. */
export function canManageSessionsOf(
  callerIsFullAdministrator: boolean,
  targetRole: string | null | undefined
): boolean {
  return canManageLoginOf(callerIsFullAdministrator, targetRole)
}

/**
 * What the server answers, and the HR screens show beside a disabled button, when the caller may
 * not act on someone's login (`canManageLoginOf` is false). One sentence per action, one copy.
 *
 * `changeContact`: the phone number and e-mail on a staff record with a login are how that person
 * signs in and recovers their password ("Forgot password?" texts a code to the number), so changing
 * them is taking the login over. `linkLogin`: linking a staff or specialist record to an EXISTING
 * login. `editLogin`: any other edit of someone's login row (`/api/users`).
 */
export const LOGIN_ACTION_REFUSALS = {
  resetPassword: "Only an Administrator can reset this person's password.",
  changeStatus: 'Only an Administrator can deactivate or reactivate this person.',
  changeContact:
    "Only an Administrator can change this person's phone number or email, because it is how they sign in and recover their password.",
  delete: "Only an Administrator can delete this person's staff record.",
  signOut: 'Only an Administrator can sign this person out.',
  linkLogin: "Only an Administrator can link a record to this person's existing login.",
  editLogin: "Only an Administrator can edit this person's login.",
} as const

/**
 * What the server answers (`400 OWN_ACCOUNT`), and the HR screens show beside a disabled control,
 * when someone tries to deactivate, suspend or delete their OWN staff or specialist record — or any
 * record whose login is theirs. Deactivating suspends the login, so without this the only
 * Administrator could lock themself out with nobody left to undo it. `changeRole` and
 * `changeAccess` are the same rule for `/api/users`: nobody gives themself a role or edits their
 * own app-access exceptions there.
 */
export const OWN_ACCOUNT_REFUSALS = {
  changeStatus: 'You cannot deactivate your own account.',
  delete: 'You cannot delete your own account.',
  changeRole: 'You cannot change your own role.',
  changeAccess: 'You cannot change your own app access.',
} as const

/**
 * Why the Access tab's Offboard is not offered, or null: never on your own account (the server
 * refuses it with this sentence), and only by an Administrator (it needs access_management:update).
 * One decision for the HR app's tab and the portal's (a doctor's Access tab), so the two cannot
 * disagree about who may offboard whom.
 */
export function offboardRule(f: { canOffboard: boolean; viewingSelf: boolean }): string | null {
  if (f.viewingSelf) return 'You cannot offboard yourself.'
  if (!f.canOffboard) return 'Only an Administrator can offboard someone.'
  return null
}

/**
 * What a login with NO role is reported as (the staff routes' `loginRole`, which the HR screens
 * disable their buttons from) when an Administrator has given it access on purpose: a bundle of its
 * own, or the clinic portal or the HR app as a one-off exception. "No role" counts as a login an HR
 * Administrator may manage (`canManageLoginOf`), but a login that can reach what a bundle or an app
 * opens is not nobody in particular. This is no role anyone holds and is not in
 * `HR_ASSIGNABLE_ROLES`, so only an Administrator may act on such a login, like a Doctor's.
 * The Team app (`pwa`) and the standard bundle the clinic tag grants are what HR's own onboarding
 * gives everyone, and do not count (backend lib/login-guard.ts).
 */
export const ELEVATED_NO_ROLE = 'elevated_no_role'

/**
 * What the server answers (`403 ROLE_REQUIRES_ADMINISTRATOR`) when a caller who is not an
 * Administrator tries to give a role they may not (see `canDelegateRoleChange`).
 */
export const ROLE_DELEGATION_REFUSAL =
  'Only an administrator can do that. HR administrators can assign Staff, Receptionist and Lab Technician, and only to people who hold one of those roles or none.'

/**
 * What a person whose login is suspended (a deactivated or deleted staff record, a deactivated
 * specialist, offboarding) is told when they sign in. Better Auth sends it (`bannedUserMessage`)
 * only after the password was checked — it refuses the account when it creates the session — so it
 * tells nothing to someone guessing passwords. The portal shows this copy for that one refusal.
 */
export const SUSPENDED_SIGN_IN_MESSAGE =
  'Your account has been deactivated. Please contact your administrator.'

/**
 * What the Access screens say about a login that cannot sign in, by what closed it. The server
 * maps the stored reason to one of these (backend lib/login-suspension.ts) and sends only the
 * sentence, never the reason itself, which can be an administrator's own words.
 *
 * The screens use two words: "deactivated" is a person who cannot sign in until they are
 * reactivated, and "offboarded" is a person who has left. ("Suspended" and "banned" are how the code
 * stores it, not what anyone reads.)
 */
export const LOGIN_SUSPENSION_SENTENCES = {
  offboarded: 'Already offboarded',
  staffRecord: 'Cannot sign in: the staff record is deactivated',
  specialist: 'Cannot sign in: this specialist is deactivated',
  other: 'Cannot sign in: the login is deactivated',
} as const

/**
 * What the Access screens say instead of listing what an Administrator can do: nothing limits them
 * and nothing checks them, so there is no list to show.
 */
export const ADMINISTRATOR_NOT_CHECKED = 'Administrators are not checked: they can do everything.'

/** Whose record keeps a login closed: another staff record, a specialist record, or something else. */
export type LoginHolder = 'staff-record' | 'specialist' | 'other'

/**
 * What the staff list and the specialist page say after reactivating someone whose login STAYS
 * closed, and why, in words the person reading can act on. `reactivating` is the record that was
 * just reactivated; `heldBy` is whose the closing is (the server's `login.heldBy`). One copy for
 * the HR app and the portal.
 */
export function stillCannotSignIn(f: {
  name: string
  reactivating: 'staff-record' | 'specialist'
  heldBy: LoginHolder | null
}): string {
  const still = `${f.name} is active again, but still cannot sign in:`
  if (f.heldBy === 'specialist') {
    return `${still} their specialist record is inactive. An Administrator can reactivate it in the portal, under Specialists.`
  }
  if (f.heldBy === 'staff-record') {
    return f.reactivating === 'specialist'
      ? `${still} their staff record is inactive or deleted. Ask HR to look at it in the HR app.`
      : `${still} another staff record with the same login is inactive or deleted.`
  }
  return `${still} their login was deactivated separately, for example when they were offboarded.`
}

/**
 * The roles a generic role picker offers. `doctor` is never among them: it needs a specialist
 * record, so it is made only by Add specialist.
 */
export function assignableRoleIds(callerIsFullAdministrator: boolean): readonly string[] {
  return callerIsFullAdministrator
    ? ['admin', 'hr_admin', 'external_trainer', 'lab_technician', 'receptionist', 'staff']
    : HR_ASSIGNABLE_ROLES
}

/**
 * Does this role (plus any one-off scope grants) sign in to the clinic portal or the HR app?
 * Those sign in with an e-mail and a password. The Team app does not: it is phone number plus
 * an SMS code, so a Team-only person never types a password.
 */
export function roleSignsInWithPassword(
  roleId: string | null | undefined,
  extraScopes: readonly string[] = []
): boolean {
  const scopes: readonly string[] = [...((roleId && ROLE_SCOPES[roleId]) || []), ...extraScopes]
  return scopes.some((scope) => scope === 'portal' || scope === 'hr')
}

// Module hierarchy — granting access to a parent implies the listed children.
// Mirrored by backend/src/rbac/engine/HierarchyResolver.ts.
export const MODULE_HIERARCHY: Record<string, { children: string[] }> = {
  [MODULES.PATIENTS]: {
    children: [MODULES.MEDICAL_RECORDS, MODULES.ORTHO_CONSENT, MODULES.INSURANCE, MODULES.XRAYS],
  },
  [MODULES.INVENTORY]: { children: [MODULES.PRODUCTS] },
  [MODULES.STAFF]: {
    children: [MODULES.STAFF_REQUESTS, MODULES.STAFF_TRAINING, MODULES.STAFF_PERFORMANCE],
  },
  [MODULES.SETTINGS]: {
    children: [
      MODULES.USERS,
      MODULES.AUDIT_LOGS,
      MODULES.DATA_SYNC,
      MODULES.INTEGRATIONS,
      MODULES.DATA_INJECT,
    ],
  },
  [MODULES.MESSAGING]: { children: [MODULES.SMS] },
  [MODULES.FINANCIAL_RECORDS]: {
    children: [
      MODULES.LEDGER_ADJUSTMENTS,
      MODULES.ACCOUNTS,
      MODULES.JOURNAL_ENTRIES,
      MODULES.PERIODS,
      MODULES.SPECIALISTS,
      MODULES.CREDIT_NOTES,
      MODULES.BILLS,
      MODULES.SUPPLIERS,
      MODULES.COMMISSIONS,
      // L12: payments / expenses / tax_calculations are finance sub-modules too —
      // without these, a user granted `financial_records` could not reach them.
      MODULES.PAYMENTS,
      MODULES.EXPENSES,
      MODULES.TAX_CALCULATIONS,
      // Expansion is one level deep (a child of a child is not implied), so
      // estimates is listed here as well as under `payments`.
      MODULES.ESTIMATES,
    ],
  },
  [MODULES.PAYMENTS]: { children: [MODULES.ESTIMATES] },
}

export function isParentModule(module: string): boolean {
  return module in MODULE_HIERARCHY
}

export function getChildModules(module: string): string[] {
  return MODULE_HIERARCHY[module]?.children ?? []
}

export function isChildModule(module: string): boolean {
  for (const cfg of Object.values(MODULE_HIERARCHY)) {
    if (cfg.children.includes(module)) return true
  }
  return false
}

export function getParentModule(module: string): string | null {
  return getParentModules(module)[0] ?? null
}

/** Every module whose grant implies this one. A module can have more than one parent. */
export function getParentModules(module: string): string[] {
  const parents: string[] = []
  for (const [parent, cfg] of Object.entries(MODULE_HIERARCHY)) {
    if (cfg.children.includes(module)) parents.push(parent)
  }
  return parents
}

// Permission shape persisted in the DB.
export type Permission = {
  module: string
  action: string
}

// Minimal user shape used by `can()` for UI gating. Backends pre-resolve a
// user's permissions (including hierarchy expansion) and ship the flat list
// to the frontend; the frontend then calls `can()` per render.
export type UserWithRole = {
  id: string
  role: Role | string
  permissions?: Permission[]
}

/**
 * Pure UI helper — returns true if the user can perform `action` on `module`.
 * Honors the module hierarchy: a permission on a parent grants the same action
 * on every child module.
 *
 * Admins always pass. Anonymous (`null`/`undefined`) users always fail.
 */
export function can(
  user: UserWithRole | null | undefined,
  module: string,
  action: string
): boolean {
  if (!user) return false
  if (user.role === ROLES.ADMIN) return true
  const perms = user.permissions ?? []
  if (perms.some((p) => p.module === module && p.action === action)) return true
  // Any parent's grant of the same action implies it (a module can have several).
  for (const parent of getParentModules(module)) {
    if (perms.some((p) => p.module === parent && p.action === action)) return true
  }
  return false
}

// ─── What the Doctor role gets in the clinic portal ──────────────────────────────
//
// The Add specialist form tells an administrator what a doctor's portal login allows. It used to
// promise "payments and consents" and full access to labs, none of which the Doctor role holds.
// Each line here names the modules and the actions the role really holds on them (the role and
// bundles in backend/src/config/roles.config.ts and bundles.config.ts, hierarchy applied), and
// backend/tests/unit/rbac-config.test.ts reads the role's resolved permissions to fail when a
// line is wrong or a module is missing from the list.

export const DOCTOR_PORTAL_ACCESS: ReadonlyArray<{
  text: string
  modules: readonly string[]
  actions: readonly string[]
}> = [
  {
    text: 'patients and appointments (view and update)',
    modules: [MODULES.PATIENTS, MODULES.APPOINTMENTS],
    actions: [ACTIONS.READ, ACTIONS.UPDATE],
  },
  {
    text: 'medical records, X-rays and estimates (view, add and update)',
    modules: [MODULES.MEDICAL_RECORDS, MODULES.XRAYS, MODULES.ESTIMATES],
    actions: [ACTIONS.READ, ACTIONS.CREATE, ACTIONS.UPDATE],
  },
  {
    text: 'orthodontic consent and insurance (view and update)',
    modules: [MODULES.ORTHO_CONSENT, MODULES.INSURANCE],
    actions: [ACTIONS.READ, ACTIONS.UPDATE],
  },
  {
    text: 'services (view, and propose changes for an administrator to approve)',
    modules: [MODULES.SERVICES],
    actions: [ACTIONS.READ, ACTIONS.UPDATE],
  },
  {
    text: 'the dashboard, labs, items, reports and analytics (view only)',
    modules: [MODULES.DASHBOARD, MODULES.LABS, MODULES.ITEMS, MODULES.REPORTS, MODULES.ANALYTICS],
    actions: [ACTIONS.READ],
  },
]

/** The sentence the Add specialist form shows, built from the lines above. */
export function describeDoctorPortalAccess(): string {
  const gives = DOCTOR_PORTAL_ACCESS.map((line) => line.text).join('; ')
  return `Gives them the Doctor role in the clinic portal: ${gives}. No payments, no staff or payroll access, and no Team app.`
}
