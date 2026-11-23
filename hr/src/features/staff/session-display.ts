/**
 * The words and decisions behind the staff page's Sessions tab ("Signed-in devices", P1-25).
 *
 * Pulled out of the component so they can be tested without a browser, and so that every control
 * the tab shows is decided here (hr/tests/unit/staff-sessions.test.ts). The server enforces every
 * rule independently (routes/staff-core.ts): who may sign whom out (`canManageSessionsOf`, owner's
 * answer OQ-5a), that signing out needs staff:update, and that nobody ends the session they are
 * using from here. These decide only what the tab offers and how it says it, so that what an HR
 * administrator is shown is what the server will do.
 *
 * What a row says (the app, the device, when it was last active) is shared with My profile's
 * "Where you're signed in" (Task 4.7), so it lives in `@denel/utils` and is re-exported here.
 */
import { type DeviceDescription, devicesEnded, type SessionApp } from '@denel/utils'
import type { StaffSession } from '@/lib/actions/staff'
import { canManageSessionsOf, LOGIN_ACTION_REFUSALS, ROLE_SCOPES } from '@/lib/modules'

// ── What a row says ─────────────────────────────────────────────────────────────

export {
  appLabel,
  type DeviceDescription,
  describeDevice,
  describeLastActive,
  describeSignedIn,
  deviceCount,
  LAST_ACTIVE_NOTE,
  listLimitNote,
  SESSION_LIST_LIMIT,
} from '@denel/utils'

/** The app inside a sentence ("signed out of the Team app"); null when it was not recorded. */
function appInSentence(app: SessionApp | null): string | null {
  switch (app) {
    case 'portal':
      return 'the portal'
    case 'hr':
      return 'the HR app'
    case 'pwa':
      return 'the Team app'
    case 'reports':
      return 'the reports app'
    case 'patient':
      return 'the patient app'
    default:
      return null
  }
}

/**
 * Every app a staff session can belong to, in a sentence (review M9 d: reports too), by the names
 * their badges show (`appLabel`).
 */
const EVERY_APP = 'the portal, HR app, Reports and Team app'
const EVERY_APP_OR = 'the portal, HR app, Reports or Team app'

/**
 * The line under the title. It is the person's sign-ins that are listed, in whichever of the four
 * apps (UX-20): "Where Jane is signed in: the portal, the HR app, …" read as a status, as if Jane
 * were signed in to all four.
 */
export function sessionsIntro(personName: string, viewingSelf: boolean): string {
  const whose = viewingSelf ? 'Your' : `${personName}'s`
  return `${whose} sign-ins on ${EVERY_APP}. Signing a device out makes the next thing done on it ask for a sign-in.`
}

/** The device inside a sentence: its name, or "this device" (review M9 c). */
function deviceInSentence(device: DeviceDescription): string {
  return device.known ? device.label : 'this device'
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/**
 * Whether the server leaves the addresses out (review M3): for someone the viewer may not sign out
 * under the OQ-5a rule, whatever the viewer's own permissions — but never on the viewer's own
 * record: a person always sees their own (Task 4.8; an HR Administrator may not sign themself out
 * from here, yet the addresses are theirs).
 */
export function addressIsHidden(
  viewerIsAdministrator: boolean,
  targetRole: string | null | undefined,
  viewingSelf = false
): boolean {
  return !viewingSelf && !canManageSessionsOf(viewerIsAdministrator, targetRole)
}

/**
 * Where it signed in from, as far as the server could tell. For someone the viewer may not sign
 * out, the server sends no address (review M3) and the row says it is hidden.
 */
export function describeAddress(
  ip: string | null | undefined,
  options: { hidden?: boolean } = {}
): string {
  if (options.hidden) return 'Network address: Hidden'
  return ip ? `Network address: ${ip}` : 'Network address: Not recorded'
}

/** What the tab says when the list could not be loaded, and whether Try again can help. */
export function loadFailure(res: { code?: string; error?: string }): {
  message: string
  canRetry: boolean
} {
  if (res.code === 'NOT_ALLOWED') {
    return { message: "You are not allowed to see this person's devices.", canRetry: false }
  }
  return { message: 'Could not load the signed-in devices.', canRetry: true }
}

// ── What the viewer may do ──────────────────────────────────────────────────────

export interface Viewer {
  /** An Administrator (`isAdmin` from /api/auth/permissions, the server's `isAdminUser`). */
  isAdministrator: boolean
  /** Holds staff:update, which both sign-out routes require. */
  canUpdateStaff: boolean
}

export interface SignOutRules {
  allowed: boolean
  /** Why the sign-out controls are not offered, in a sentence; null when they are. */
  reason: string | null
}

/**
 * Said on the viewer's OWN record wherever this tab may not sign them out (Task 4.7): anyone can
 * sign their own other devices out from My profile ("Sign out my other devices").
 */
const USE_MY_PROFILE = 'To sign out your own other devices, use My profile.'

/**
 * May this viewer sign this person out? What the server requires: staff:update (review M4), and
 * the OQ-5a rule (`canManageSessionsOf`): an Administrator anyone, an HR Administrator only Staff,
 * Receptionist, Lab Technician or no role. On their own record the refusal says where they can.
 */
export function signOutRules(
  viewer: Viewer,
  targetRole: string | null | undefined,
  viewingSelf: boolean
): SignOutRules {
  if (!viewer.isAdministrator && !viewer.canUpdateStaff) {
    const reason = 'You can look, but not sign people out.'
    return { allowed: false, reason: viewingSelf ? `${reason} ${USE_MY_PROFILE}` : reason }
  }
  if (canManageSessionsOf(viewer.isAdministrator, targetRole)) {
    return { allowed: true, reason: null }
  }
  return {
    allowed: false,
    reason: viewingSelf
      ? `Only an Administrator can sign you out of your other devices from here. ${USE_MY_PROFILE}`
      : LOGIN_ACTION_REFUSALS.signOut,
  }
}

export type RowAction =
  | { kind: 'sign-out' }
  /** The session the viewer is using: never ended from here. */
  | { kind: 'current'; note: string }
  | { kind: 'not-allowed'; note: string }

/** What one row offers. */
export function rowAction(
  session: Pick<StaffSession, 'isCurrent'>,
  rules: SignOutRules
): RowAction {
  if (session.isCurrent) {
    return {
      kind: 'current',
      // "device", as My profile says it; the menu item it points to is "Sign out" (UX-20).
      note: 'You are using this device now. To end it, sign out from your menu.',
    }
  }
  if (!rules.allowed) return { kind: 'not-allowed', note: rules.reason ?? '' }
  return { kind: 'sign-out' }
}

export type EverywhereAction =
  | { kind: 'available'; label: string }
  | { kind: 'not-allowed'; note: string }

/** The "sign out everywhere" button. On your own record it keeps the session you are using. */
export function everywhereAction(rules: SignOutRules, viewingSelf: boolean): EverywhereAction {
  if (!rules.allowed) return { kind: 'not-allowed', note: rules.reason ?? '' }
  return {
    kind: 'available',
    label: viewingSelf ? 'Sign out my other devices' : 'Sign out everywhere',
  }
}

/**
 * Does this person use the Team app — the one app that signs in with a text code, on a phone that
 * can be trusted? By their role (ROLE_SCOPES), or by a Team-app session in their list. Only for them
 * do the sentences about phones, text codes and SIMs mean anything (review M9 e).
 */
export function usesTeamApp(
  targetRole: string | null | undefined,
  sessions: ReadonlyArray<Pick<StaffSession, 'app'>>
): boolean {
  const scopes = (targetRole && ROLE_SCOPES[targetRole]) || []
  return scopes.includes('pwa') || sessions.some((s) => s.app === 'pwa')
}

// ── The confirmations (through useConfirm) ──────────────────────────────────────

export interface SessionConfirmation {
  title: string
  description: string
  confirmLabel: string
  tone: 'destructive'
}

const NEXT_SIGN_IN = 'the next time each one has to sign in'

const SIM_WARNING_OTHER = (name: string) =>
  `A lost or stolen phone still receives ${name}'s text codes, so ask the mobile network to block the SIM as well.`
const SIM_WARNING_SELF =
  'A lost or stolen phone still receives your text codes, so ask the mobile network to block the SIM as well.'

/**
 * Signing one device out. A Team-app (or unrecorded) session also ends the trust of the phones —
 * said only to someone who uses the Team app.
 */
export function signOutOneConfirmation(f: {
  personName: string
  device: DeviceDescription
  app: SessionApp | null
  viewingSelf: boolean
  usesTeamApp: boolean
}): SessionConfirmation {
  const device = deviceInSentence(f.device)
  const where = appInSentence(f.app)
  const sentences = [
    where
      ? `${capitalise(device)} is signed out of ${where} straight away.`
      : `${capitalise(device)} is signed out straight away.`,
    'Whoever is using it there must sign in again.',
  ]
  if ((f.app === 'pwa' || f.app === null) && f.usesTeamApp) {
    sentences.push(
      f.viewingSelf
        ? `Your phones also stop being trusted, so the Team app asks for a new text code ${NEXT_SIGN_IN}.`
        : `${f.personName}'s phones also stop being trusted, so the Team app asks for a new text code ${NEXT_SIGN_IN}.`,
      f.viewingSelf ? SIM_WARNING_SELF : SIM_WARNING_OTHER(f.personName)
    )
  }
  return {
    title: f.viewingSelf ? `Sign out of ${device}?` : `Sign ${f.personName} out of ${device}?`,
    description: sentences.join(' '),
    confirmLabel: 'Sign out',
    tone: 'destructive',
  }
}

/**
 * Signing out everywhere: every app, and every phone's trust. On your own record, not this
 * session. Phones and SIMs are mentioned only to someone who uses the Team app.
 */
export function signOutEverywhereConfirmation(f: {
  personName: string
  viewingSelf: boolean
  usesTeamApp: boolean
}): SessionConfirmation {
  const phones = f.usesTeamApp
    ? [
        `No phone stays trusted: the Team app asks for a new text code ${NEXT_SIGN_IN}.`,
        f.viewingSelf ? SIM_WARNING_SELF : SIM_WARNING_OTHER(f.personName),
      ]
    : []
  if (f.viewingSelf) {
    return {
      title: 'Sign out your other devices?',
      description: [
        `Every other device where you are signed in, in ${EVERY_APP_OR}, is signed out straight away.`,
        'This device stays signed in.',
        ...phones,
      ].join(' '),
      confirmLabel: 'Sign out other devices',
      tone: 'destructive',
    }
  }
  return {
    title: `Sign ${f.personName} out everywhere?`,
    description: [
      `Every device where ${f.personName} is signed in, in ${EVERY_APP_OR}, is signed out straight away.`,
      ...phones,
    ].join(' '),
    confirmLabel: 'Sign out everywhere',
    tone: 'destructive',
  }
}

// ── What the tab announces afterwards ───────────────────────────────────────────

/** The polite announcement after one device was signed out. */
export function signedOutOneMessage(f: {
  personName: string
  device: DeviceDescription
  viewingSelf: boolean
  trustedDevicesCleared: boolean
}): string {
  const who = f.viewingSelf ? 'You were' : `${f.personName} was`
  const whose = f.viewingSelf ? 'Your' : `${f.personName}'s`
  const phones = f.trustedDevicesCleared
    ? ` ${whose} phones need a new text code ${NEXT_SIGN_IN} to the Team app.`
    : ''
  return `${who} signed out of ${deviceInSentence(f.device)}.${phones}`
}

/**
 * The polite announcement after "sign out everywhere", in the words My profile uses (UX-20): devices,
 * not sessions. `devices` is how many devices the tab had listed (`deviceCount`); the server counts
 * sign-ins (`sessionsEnded`), and a computer that signed in three times is one device.
 */
export function signedOutEverywhereMessage(f: {
  personName: string
  sessionsEnded: number
  devices?: number | null
  viewingSelf: boolean
  usesTeamApp: boolean
}): string {
  const phones = f.usesTeamApp
    ? ' Every phone needs a new text code the next time it has to sign in.'
    : ''
  const n = devicesEnded(f.sessionsEnded, f.devices)
  if (f.viewingSelf) {
    const done =
      f.sessionsEnded === 0
        ? 'You were not signed in on any other device.'
        : `Signed out of ${n} other ${n === 1 ? 'device' : 'devices'}.`
    return `${done} This device stays signed in.${phones}`
  }
  if (f.sessionsEnded === 0) return `${f.personName} was not signed in anywhere.`
  return `${f.personName} is signed out everywhere: ${n} ${n === 1 ? 'device' : 'devices'} signed out.${phones}`
}
