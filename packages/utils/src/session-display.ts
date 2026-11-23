/**
 * Where a person is signed in, in words — one place for the staff page's Sessions tab (HR app,
 * P1-25, Task 4.5) and My profile's "Where you're signed in" (portal and HR app, Task 4.7), so both
 * show a device the same way.
 *
 * What a row says (the app, the device, when it was last active) and, for My profile, what "Sign out
 * my other devices" offers, asks first and says afterwards. The server decides and enforces
 * everything (backend routes/profile-sessions.ts: only the caller's own login, never the session in
 * use); these decide only what the screen offers and how it says it, so what a person is shown is
 * what the server will do. Tested in session-display.test.ts.
 */
import { formatDate, formatDateTime, zonedStartOfDay } from './date'

// ── What a row says ─────────────────────────────────────────────────────────────

/** The apps a session can belong to (backend lib/session-app.ts). `pwa` is the Team app. */
export type SessionApp = 'portal' | 'hr' | 'reports' | 'patient' | 'pwa'

/** Each app's name on a badge. Its keys ARE the apps: the one list a test holds the backend's `SESSION_APPS` to. */
export const APP_LABELS: Record<SessionApp, string> = {
  portal: 'Portal',
  hr: 'HR app',
  pwa: 'Team app',
  reports: 'Reports',
  patient: 'Patient app',
}

const SESSION_APPS: readonly string[] = Object.keys(APP_LABELS)

/** One of the apps, by name — never a name every object inherits ("constructor"). */
function isSessionApp(value: unknown): value is SessionApp {
  return typeof value === 'string' && SESSION_APPS.includes(value)
}

/** The app badge. A session made before apps were recorded says so. */
export function appLabel(app: SessionApp | null | undefined): string {
  return isSessionApp(app) ? APP_LABELS[app] : 'App not recorded'
}

function deviceKind(ua: string): string | null {
  // iPhone and iPad first: their agents also say "Mac OS X".
  if (/iPhone|iPod/i.test(ua)) return 'iPhone'
  if (/iPad/i.test(ua)) return 'iPad'
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? 'Android phone' : 'Android tablet'
  if (/Windows/i.test(ua)) return 'Windows'
  if (/CrOS/i.test(ua)) return 'Chromebook'
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac'
  if (/Linux/i.test(ua)) return 'Linux'
  return null
}

function browserName(ua: string): string | null {
  // The order matters: Edge, Opera and Samsung say "Chrome" too, and every one says "Safari".
  if (/Edg(e|A|iOS)?\//i.test(ua)) return 'Edge'
  if (/OPR\/|Opera/i.test(ua)) return 'Opera'
  if (/SamsungBrowser/i.test(ua)) return 'Samsung Internet'
  if (/CriOS\/|Chrome\//i.test(ua)) return 'Chrome'
  if (/FxiOS\/|Firefox\//i.test(ua)) return 'Firefox'
  if (/Safari\//i.test(ua)) return 'Safari'
  return null
}

export interface DeviceDescription {
  /** "Chrome on Windows", "Safari on iPhone", "Device not recorded", "Unknown device". */
  label: string
  mobile: boolean
  /** Whether the label names a real device; a sentence says "this device" when it does not. */
  known: boolean
}

/** "Chrome on Windows", "Safari on iPhone"; never the raw agent text. */
export function describeDevice(ua: string | null | undefined): DeviceDescription {
  const agent = ua?.trim()
  if (!agent) return { label: 'Device not recorded', mobile: false, known: false }
  const kind = deviceKind(agent)
  const browser = browserName(agent)
  const named = browser && kind ? `${browser} on ${kind}` : (kind ?? browser)
  return {
    label: named ?? 'Unknown device',
    mobile: /Mobile|Android|iPhone|iPad|iPod/i.test(agent),
    known: named !== null,
  }
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * "Last active today / yesterday / 3 days ago / on 12 Oct 2026", in clinic days. The server
 * refreshes a session's time when it is used, at most once a day, so a day is as exact as it gets.
 */
export function describeLastActive(
  when: string | Date | null | undefined,
  now: Date = new Date()
): string {
  const at = when ? new Date(when) : null
  if (!at || Number.isNaN(at.getTime())) return 'Last active: not recorded'
  const days = Math.round((zonedStartOfDay(now).getTime() - zonedStartOfDay(at).getTime()) / DAY_MS)
  if (days <= 0) return 'Last active today'
  if (days === 1) return 'Last active yesterday'
  if (days < 7) return `Last active ${days} days ago`
  return `Last active on ${formatDate(at)}`
}

/** The note under a list (review M9 b): the time is refreshed at most once a day. */
export const LAST_ACTIVE_NOTE = '“Last active” can be up to a day behind.'

/** "Signed in 29 Oct 2026, 08:00" in clinic time. */
export function describeSignedIn(when: string | Date | null | undefined): string {
  const text = formatDateTime(when ?? null)
  return text ? `Signed in ${text}` : 'Sign-in time not recorded'
}

/**
 * The most a list of sessions carries: the most recently active ones (review M12). The backend's
 * lists (lib/user-sessions.ts) read this same number. Counts stay small in practice, but a kiosk
 * unlock that is never locked again leaves a seven-day row each time.
 */
export const SESSION_LIST_LIMIT = 200

/**
 * Said under a list only when it is full (review M12). "Sign-ins": the rows of a list are sign-ins
 * (one computer with several kiosk unlocks has several), and a "device" is counted by `deviceCount`.
 */
export function listLimitNote(count: number): string | null {
  return count >= SESSION_LIST_LIMIT
    ? `Showing the ${SESSION_LIST_LIMIT} most recent sign-ins.`
    : null
}

// ── My profile: your own devices (Task 4.7) ─────────────────────────────────────

/** One of your own sessions, as My profile keeps it from GET /api/profile/sessions. */
export interface OwnSession {
  id: string
  app: SessionApp | null
  userAgent: string | null
  createdAt: string | null
  lastActiveAt: string | null
  /** The session the page asking is using. */
  isCurrent: boolean
}

/** What GET /api/profile/sessions answers, as My profile keeps it. */
export interface OwnSessionList {
  /** Live sessions only, the most recently active first, at most SESSION_LIST_LIMIT. */
  sessions: OwnSession[]
  /** False when the server could not tell which session the page is using. */
  currentKnown: boolean
}

/** An answer as the apps' API clients hand one back. */
export interface ApiAnswer {
  success?: boolean
  data?: unknown
  code?: unknown
  /** What the server or the browser said; never shown: a failure is said in a sentence of ours. */
  error?: unknown
}

const nonEmptyText = (value: unknown): string | null =>
  typeof value === 'string' && value ? value : null

const timeText = (value: unknown): string | null =>
  typeof value === 'string' ? value : value instanceof Date ? value.toISOString() : null

/**
 * GET /api/profile/sessions, read: the list, or null when it did not come (or not as a list). Each
 * row is built field by field, so nothing else the server sent (a network address, an expiry) is
 * kept or shown, and a row without an id is left out.
 */
export function readOwnSessions(res: ApiAnswer | null | undefined): OwnSessionList | null {
  const data = res?.success === true ? res.data : undefined
  if (!data || typeof data !== 'object') return null
  const { sessions, currentKnown } = data as { sessions?: unknown; currentKnown?: unknown }
  if (!Array.isArray(sessions)) return null
  return {
    sessions: sessions.flatMap((row): OwnSession[] => {
      if (!row || typeof row !== 'object') return []
      const s = row as Record<string, unknown>
      const id = nonEmptyText(s.id)
      if (!id) return []
      return [
        {
          id,
          app: isSessionApp(s.app) ? s.app : null,
          userAgent: nonEmptyText(s.userAgent),
          createdAt: timeText(s.createdAt),
          lastActiveAt: timeText(s.lastActiveAt),
          isCurrent: s.isCurrent === true,
        },
      ]
    }),
    currentKnown: currentKnown === true,
  }
}

/** Your sessions other than the one this page is using. */
export function otherSessions<T extends Pick<OwnSession, 'isCurrent'>>(
  sessions: readonly T[]
): T[] {
  return sessions.filter((s) => !s.isCurrent)
}

/** The rows as shown: this device first, then the rest as the server ordered them. */
export function ownSessionsForDisplay<T extends Pick<OwnSession, 'isCurrent'>>(
  sessions: readonly T[]
): T[] {
  return [...sessions.filter((s) => s.isCurrent), ...otherSessions(sessions)]
}

export interface SignOutOthersControl {
  /** The button cannot be pressed. */
  disabled: boolean
  /** Why not, in a sentence written beside the button; null when it can be (or is busy). */
  reason: string | null
}

/**
 * The "Sign out my other devices" button: pressable only when the list is loaded, this device is
 * known, and there is another device to sign out — what the server would do. While a sign-out is on
 * its way it waits, so a second press sends nothing.
 */
export function signOutOthersControl(f: {
  /** The list, or null while it loads (or after it failed). */
  list: OwnSessionList | null
  failed: boolean
  pending: boolean
}): SignOutOthersControl {
  if (f.pending) return { disabled: true, reason: null }
  if (f.failed) {
    return { disabled: true, reason: 'Nothing can be signed out until the list loads.' }
  }
  if (!f.list) return { disabled: true, reason: 'The list is still loading.' }
  if (!f.list.currentKnown) {
    return {
      disabled: true,
      reason:
        'We could not tell which one is this device, so nothing can be signed out. Reload the page.',
    }
  }
  if (otherSessions(f.list.sessions).length === 0) {
    return { disabled: true, reason: 'You are only signed in on this device.' }
  }
  return { disabled: false, reason: null }
}

export interface SignOutOthersConfirmation {
  title: string
  description: string
  confirmLabel: string
  tone: 'destructive'
}

/** How many kinds of device the confirmation names before it says "and N more". */
const NAMED_IN_CONFIRMATION = 4

/** "A", "A and B", "A, B and C". */
function inWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

type DeviceKey = Pick<OwnSession, 'app' | 'userAgent'>

/** The device and app a sign-in belongs to, as a row says it: "Edge on Windows", "HR app". */
function deviceParts(s: DeviceKey): { label: string; app: string } {
  return { label: describeDevice(s.userAgent).label, app: appLabel(s.app) }
}

/**
 * How many DEVICES a list of sign-ins comes from (UX-20): a device and an app count once, however
 * often it signed in. One computer with three kiosk unlocks is one device signed in three times, so
 * a sentence that says "devices" must not count rows. A device that was never recorded counts once.
 */
export function deviceCount(sessions: readonly DeviceKey[]): number {
  return new Set(
    sessions.map((s) => {
      const { label, app } = deviceParts(s)
      return `${label}|${app}`
    })
  ).size
}

/**
 * The devices in a sentence, by the words their rows show: "Edge on Windows (HR app)". The same
 * device and app more than once (kiosk unlocks pile up) is ONE device, named once, with how many
 * sign-ins it has: "Chrome on Windows (Portal, 3 sign-ins)".
 */
function devicesInSentence(sessions: readonly DeviceKey[]): string {
  const groups: Array<{ label: string; app: string; count: number }> = []
  for (const s of sessions) {
    const parts = deviceParts(s)
    const group = groups.find((g) => g.label === parts.label && g.app === parts.app)
    if (group) group.count++
    else groups.push({ ...parts, count: 1 })
  }
  const named = groups
    .slice(0, NAMED_IN_CONFIRMATION)
    .map((g) => `${g.label} (${g.app}${g.count > 1 ? `, ${g.count} sign-ins` : ''})`)
  const more = groups.length - NAMED_IN_CONFIRMATION
  if (more > 0) named.push(`${more} more`)
  return inWords(named)
}

const PHONES_SENTENCE =
  'A phone will ask for a new text code the next time it signs in. If a phone was lost, ask your administrator to block its SIM too, because it can still receive your text codes.'

/**
 * What "Sign out my other devices" asks first. Phones, text codes and SIMs are mentioned only when
 * a Team-app session is among the ones signed out or the person's role uses the Team app: no one
 * else has a phone that signs in with a text code. A full list (the server lists the most recent
 * SESSION_LIST_LIMIT) may not be all of them, so it says "at least".
 */
export function signOutOthersConfirmation(f: {
  sessions: readonly OwnSession[]
  usesTeamApp: boolean
}): SignOutOthersConfirmation {
  const others = otherSessions(f.sessions)
  // Devices, not rows: a computer that signed in three times is one device (UX-20).
  const count = deviceCount(others)
  const howMany = f.sessions.length >= SESSION_LIST_LIMIT ? `at least ${count}` : String(count)
  const which = count > 0 ? `: ${devicesInSentence(others)}` : ''
  const sentences = [
    `This signs you out on ${howMany} other ${count === 1 ? 'device' : 'devices'}${which}.`,
    'You stay signed in here.',
  ]
  if (f.usesTeamApp || others.some((s) => s.app === 'pwa')) sentences.push(PHONES_SENTENCE)
  return {
    title: 'Sign out your other devices?',
    description: sentences.join(' '),
    confirmLabel: 'Sign out other devices',
    tone: 'destructive',
  }
}

/** What DELETE /api/profile/sessions/others came to. */
export type SignOutOthersOutcome =
  | { ok: true; sessionsEnded: number | null }
  | { ok: false; code: string | null }

/**
 * DELETE /api/profile/sessions/others, read. A count that is not a whole number of sessions is not
 * invented (null); a failure keeps only its code — never the server's or the browser's words.
 */
export function readSignOutOthers(res: ApiAnswer | null | undefined): SignOutOthersOutcome {
  if (res?.success === true) {
    const ended = (res.data as { sessionsEnded?: unknown } | null | undefined)?.sessionsEnded
    return {
      ok: true,
      sessionsEnded:
        typeof ended === 'number' && Number.isInteger(ended) && ended >= 0 ? ended : null,
    }
  }
  return { ok: false, code: typeof res?.code === 'string' ? res.code : null }
}

export interface SignOutOthersMessage {
  tone: 'ok' | 'error'
  text: string
}

/**
 * How many devices a sign-out ended, in words: the devices the page listed (`deviceCount`), never
 * more than the sign-ins that really ended, and the sign-ins themselves when there was no list to
 * count from. The server only counts sign-ins; 199 kiosk unlocks of one computer are one device.
 */
export function devicesEnded(sessionsEnded: number, devices?: number | null): number {
  return devices && devices > 0 ? Math.min(devices, sessionsEnded) : sessionsEnded
}

/**
 * What the page says afterwards, in the polite line (the one announcement: UX-33 dropped the toast
 * that said it a second time). `devices` is how many devices the page had listed as the others
 * (`deviceCount`): the server counts sign-ins, and 199 kiosk unlocks of one computer are one device.
 * Never more than the sign-ins that really ended; without a list to count from, the sign-ins are told
 * as devices.
 */
export function signOutOthersMessage(
  outcome: SignOutOthersOutcome,
  devices?: number | null
): SignOutOthersMessage {
  if (outcome.ok) {
    const ended = outcome.sessionsEnded
    if (ended === null) return { tone: 'ok', text: 'Your other devices are signed out.' }
    if (ended === 0) return { tone: 'ok', text: 'You were not signed in on any other device.' }
    const n = devicesEnded(ended, devices)
    return { tone: 'ok', text: `Signed out of ${n} other ${n === 1 ? 'device' : 'devices'}.` }
  }
  if (outcome.code === 'CURRENT_SESSION_UNKNOWN') {
    return {
      tone: 'error',
      text: 'We could not tell which one is this device, so nothing was signed out. Reload the page and try again.',
    }
  }
  return {
    tone: 'error',
    text: 'Your other devices could not be signed out. Check your connection and try again.',
  }
}

/**
 * Does this person sign in to the Team app (`pwa`) — the one app that signs in with a text code,
 * on a phone that can be trusted? By where they may sign in: their scopes as /api/auth/permissions
 * gives them (role and per-person exceptions together).
 */
export function signsInToTeamApp(scopes: readonly string[] | null | undefined): boolean {
  return !!scopes && scopes.includes('pwa')
}
