// What the role permission matrix (Access Management → Portal Matrix / Team app Matrix, in the
// portal and in the HR app) says before a change that moves a role off its bundles, or back.
// One copy for both screens, so they cannot word it differently; tested in
// backend/tests/unit/rbac-matrix-copy.test.ts (this package has no test runner of its own).
//
// What the words promise is what the code does: a role with matrix rows for an app follows those
// rows there and no longer its bundles (backend/src/rbac/engine/BundleResolver.ts); an empty Save
// deletes the rows, so the role follows its bundles again; and seed-rbac clears every built-in
// role's matrix on each run — every production deploy — so a built-in role's matrix does not last.

/** The apps a role can be given a matrix for: the clinic portal, the Team app (pwa), the HR app. */
export type MatrixApp = 'portal' | 'pwa' | 'hr'

const APP_ORDER: readonly MatrixApp[] = ['portal', 'pwa', 'hr']

const APP_NAMES: Readonly<Record<MatrixApp, string>> = {
  portal: 'the portal',
  pwa: 'the Team app',
  hr: 'the HR app',
}

function isMatrixApp(scope: string): scope is MatrixApp {
  return (APP_ORDER as readonly string[]).includes(scope)
}

/** What a person reads for an app — "the Team app", never its key. */
export function matrixAppName(scope: MatrixApp): string {
  return APP_NAMES[scope]
}

/** A role's apps in a sentence, in a fixed order: "the portal and the Team app". */
export function joinAppNames(scopes: readonly string[]): string {
  const names = APP_ORDER.filter((app) => scopes.includes(app)).map((app) => APP_NAMES[app])
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/**
 * Modules whose id is an abbreviation or reads better another way, written as the matrix writes
 * them. Everything else is its id in Title Case (below).
 */
const MODULE_NAMES: Readonly<Record<string, string>> = {
  sms: 'SMS',
  xrays: 'X-rays',
  sync: 'Data Sync',
}

/**
 * A module's name in plain words, in Title Case like the matrix's own labels: `access_management`
 * → "Access Management". The matrix lists the modules it has no label for under "Other" so nothing
 * a Save sends is off screen, and the Access tabs name what a person can do with it.
 */
export function humaniseModuleName(module: string): string {
  // A string only for a module with its own name: what an id such as "constructor" finds is inherited.
  const known = MODULE_NAMES[module]
  if (typeof known === 'string') return known
  return titleCase(module)
}

const ACTION_NAMES: Readonly<Record<string, string>> = {
  read: 'View',
  create: 'Add',
  update: 'Edit',
  delete: 'Delete',
}

/**
 * What a permission's action is called on the Access tabs: `read` → "View", `create` → "Add",
 * `update` → "Edit", `delete` → "Delete". An action nobody named reads as its id in Title Case.
 */
export function humaniseActionName(action: string): string {
  const known = ACTION_NAMES[action]
  if (typeof known === 'string') return known
  return titleCase(action)
}

/** The order actions are listed in, whatever order they arrived in. Anything else follows, A to Z. */
const ACTION_ORDER: readonly string[] = ['read', 'create', 'update', 'delete']

/**
 * A module's actions as one line on the Access tabs: `['update', 'read']` → "View · Edit". Each
 * action once, in the same order every time (view, add, edit, delete, then anything else).
 */
export function describeActions(actions: readonly string[]): string {
  const rank = (action: string) => {
    const at = ACTION_ORDER.indexOf(action)
    return at === -1 ? ACTION_ORDER.length : at
  }
  return [...new Set(actions)]
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .map(humaniseActionName)
    .join(' · ')
}

function titleCase(id: string): string {
  return id
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/**
 * The one sentence about a built-in role's matrix. `seed-rbac` clears every built-in role's matrix
 * on each run — every production deploy — so a matrix saved on one does not last, while a custom
 * role keeps its own. The Save question ends with it and the matrix page says it under the badges,
 * so "Follows this matrix" never reads as permanent.
 */
export function builtInRoleWarning(roleName: string): string {
  return `${roleName} is a built-in role: the next system update puts it back on its bundles and discards this matrix.`
}

export interface MatrixDiscardConfirmation {
  title: string
  description: string
  confirmLabel: string
  cancelLabel: string
}

/**
 * The question asked when someone clicks another role's tab while ticks on this one are not saved
 * (the tab used to drop them without a word). It is the discard dialog's usual choice: leave and
 * lose the changes, or keep editing.
 */
export function discardMatrixChanges(roleName: string): MatrixDiscardConfirmation {
  return {
    title: `Discard unsaved changes to ${roleName}?`,
    description: `You changed some ticks for ${roleName} and have not saved them. If you switch to another role now, those changes are lost.`,
    confirmLabel: 'Discard changes',
    cancelLabel: 'Keep editing',
  }
}

export interface MatrixConfirmation {
  title: string
  description: string
  confirmLabel: string
  tone: 'default'
  itemName: string
}

export interface MatrixSaveFacts {
  /** The role's name as the screens show it (`roleLabel`). */
  roleName: string
  /** 'bundle' while the role follows its bundles in this app, 'matrix' once it has rows here. */
  mode: 'matrix' | 'bundle'
  scope: MatrixApp
  /** The role's bundles that apply in this app. */
  bundleCount: number
  /** Permissions the Save sends. */
  ticked: number
  /** Ticked now but not before. */
  added: number
  /** Ticked before but not now. */
  removed: number
  isSystem: boolean
  /** Whether the role signs in to this app at all. */
  appAccess: boolean
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * The question a Save asks before it moves a role from its bundles to the matrix. `null` when the
 * role is already in matrix mode: nothing is being replaced, the Save just changes the rows.
 */
export function matrixSaveConfirmation(f: MatrixSaveFacts): MatrixConfirmation | null {
  if (f.mode === 'matrix') return null
  const role = f.roleName
  const app = isMatrixApp(f.scope) ? APP_NAMES[f.scope] : 'that app'
  const inApp = `in ${app}`
  const permissions = count(f.ticked, 'permission', 'permissions')

  const sentences: string[] = []
  if (f.bundleCount > 0) {
    sentences.push(
      `Today ${role} gets its access ${inApp} from ${count(f.bundleCount, 'permission bundle', 'permission bundles')}.`,
      `Saving replaces that with exactly the ${permissions} ticked here (${f.added} added, ${f.removed} removed).`,
      `The bundles stay attached but stop applying to ${role} ${inApp}, so later changes to them will not reach ${role}.`
    )
  } else {
    // Per app, as Return to bundles says it: the role can have bundles that apply elsewhere.
    sentences.push(
      `${role} has no permission bundles that apply ${inApp}, so saving gives it its first access there.`,
      `It gets exactly the ${permissions} ticked here.`
    )
  }
  sentences.push(
    f.appAccess
      ? 'It takes effect straight away for everyone with this role.'
      : `${role} does not use ${app}, so this would not change what it can do.`,
    'You can undo it with Return to bundles.'
  )
  if (f.isSystem) sentences.push(builtInRoleWarning(role))

  return {
    title: `Switch ${role} from bundles to the matrix?`,
    description: sentences.join(' '),
    // The bundles stay attached (the first sentences say so), so the button does not call it a
    // replacement.
    confirmLabel: 'Use the matrix',
    tone: 'default',
    itemName: `${role} ${inApp}`,
  }
}

/**
 * What the matrix PUT answers (409 `ROLE_CHANGED`), and the screens show, when the role was moved on
 * or off the matrix after the page was loaded: the page's question was decided from a mode that is
 * no longer true, so nothing is saved and the page reloads the role (review M7).
 */
export const MATRIX_ROLE_CHANGED =
  'This role was changed since the page was loaded. Reload the page and try again.'

/** The question Return to bundles asks: the matrix rows are deleted and the bundles apply again. */
export function returnToBundlesConfirmation(f: {
  roleName: string
  scope: MatrixApp
  bundleCount: number
}): MatrixConfirmation {
  const role = f.roleName
  const inApp = `in ${isMatrixApp(f.scope) ? APP_NAMES[f.scope] : 'that app'}`
  const after =
    f.bundleCount > 0
      ? `${role} gets its access ${inApp} from its ${count(f.bundleCount, 'permission bundle', 'permission bundles')} again, straight away for everyone with this role.`
      : `${role} has no permission bundles that apply ${inApp}, so it will have no access there.`
  return {
    title: `Return ${role} to its bundles?`,
    description: `The permissions ticked here are discarded. ${after}`,
    confirmLabel: 'Return to bundles',
    tone: 'default',
    itemName: `${role} ${inApp}`,
  }
}
