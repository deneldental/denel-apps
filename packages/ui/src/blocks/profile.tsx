import {
  appLabel,
  describeDevice,
  describeLastActive,
  describeSignedIn,
  deviceCount,
  LAST_ACTIVE_NOTE,
  listLimitNote,
  type OwnSession,
  type OwnSessionList,
  otherSessions,
  ownSessionsForDisplay,
  PASSWORD_RULE_HINT,
  RECOVERY_ACCOUNT_NOTE,
  type SignOutOthersConfirmation,
  type SignOutOthersMessage,
  type SignOutOthersOutcome,
  signOutOthersConfirmation,
  signOutOthersControl,
  signOutOthersMessage,
  validatePasswordChange,
} from '@denel/utils'
import { Info, Loader2, LogOut, Monitor, Smartphone } from 'lucide-react'
import { type ChangeEvent, type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Badge } from '../badge'
import { Button } from '../button'
import { Card, CardContent, CardDescription, CardHeader } from '../card'
import { Label } from '../label'
import { PasswordInput } from '../password-input'
import { Skeleton } from '../skeleton'

/**
 * My profile blocks (P1-04), shared by the portal and the HR app: who the signed-in person is,
 * the form that changes their own password, and where they are signed in (Task 4.7). Pure UI — the
 * page reads the session, sends the change and fetches the devices; the form checks the new
 * password with the one rule (`validatePasswordChange` in `@denel/utils`, P1-16) before anything is
 * sent, in words about the person's own password.
 */

// ── ProfileDetails ───────────────────────────────────────────────────────────

export interface ProfileDetailsProps {
  name: string
  email: string
  phone?: string | null
  /** The role as people read it — `roleLabel` from `@denel/rbac`. */
  roleName: string
}

export function ProfileDetails({ name, email, phone, roleName }: ProfileDetailsProps) {
  const rows: Array<[label: string, value: string]> = [
    ['Name', name],
    ['Email', email],
    ['Phone', phone?.trim() || 'Not on file'],
    ['Role', roleName],
  ]
  return (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[max-content_1fr]">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="break-words font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

// ── RecoveryAccountNote ──────────────────────────────────────────────────────

/**
 * What the recovery administrator is told above the password form (audit 2, L2-13). The seeded
 * administrator's password is set again from the stored value every time the system is updated, so
 * one changed here does not last; the note says so, and what to do instead. A page shows it when the
 * permissions payload says `recoveryAccount` (the backend decides which account that is, and never
 * sends the address). A note, not an alert: it is always there for that account, not a failure.
 */
export function RecoveryAccountNote() {
  return (
    <div
      role="note"
      className="flex gap-3 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-100"
    >
      <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p className="min-w-0">{RECOVERY_ACCOUNT_NOTE}</p>
    </div>
  )
}

// ── ChangeOwnPasswordForm ────────────────────────────────────────────────────

export type ChangeOwnPasswordResult = { ok: true } | { ok: false; error: string }

export interface ChangeOwnPasswordFormProps {
  /** The account's email address: the new password may not contain it. */
  identifier?: string | null
  /** Sends the change. Resolves with the outcome, a refusal in words for the person. */
  onSubmit: (current: string, next: string) => Promise<ChangeOwnPasswordResult>
  /**
   * Called once the change went through. A password change ends every other session and gives this
   * browser a new one, so the page reads "where you're signed in" again (UX-14): without it the list
   * keeps the other devices and a "This device" row for a session that no longer exists.
   */
  onChanged?: () => void
}

const CHANGED = 'Password changed. You were signed out of your other devices.'

export function ChangeOwnPasswordForm({
  identifier,
  onSubmit,
  onChanged,
}: ChangeOwnPasswordFormProps) {
  const id = useId()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [changed, setChanged] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  // A second press while the first is on its way must not send the change twice.
  const sending = useRef(false)

  const edit = (setter: (value: string) => void) => (e: ChangeEvent<HTMLInputElement>) => {
    setter(e.target.value)
    setChanged(false)
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (sending.current) return
    setError(null)
    setChanged(false)
    const check = validatePasswordChange({ current, next, confirm, identifier, mode: 'own' })
    if (!check.ok) {
      setError(check.error)
      return
    }
    sending.current = true
    setSubmitting(true)
    try {
      const result = await onSubmit(current, next)
      if (result.ok) {
        setCurrent('')
        setNext('')
        setConfirm('')
        setChanged(true)
        try {
          onChanged?.()
        } catch {
          // The password HAS changed: a page that failed to refresh its list must not say otherwise.
        }
      } else {
        setError(result.error)
      }
    } catch {
      setError('We could not change your password. Please try again.')
    } finally {
      sending.current = false
      setSubmitting(false)
    }
  }

  // noValidate: the checks are the one rule's, so every refusal reads the same way.
  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-4">
      {/* Lets a password manager file the new password under the right account. */}
      {identifier && (
        <input
          type="text"
          name="username"
          autoComplete="username"
          value={identifier}
          readOnly
          hidden
        />
      )}
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-current`}>Current password</Label>
        <PasswordInput
          id={`${id}-current`}
          autoComplete="current-password"
          value={current}
          onChange={edit(setCurrent)}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-new`}>New password</Label>
        <PasswordInput
          id={`${id}-new`}
          autoComplete="new-password"
          aria-describedby={`${id}-rule`}
          value={next}
          onChange={edit(setNext)}
        />
        <p id={`${id}-rule`} className="text-xs text-muted-foreground">
          {PASSWORD_RULE_HINT}
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-confirm`}>Confirm new password</Label>
        <PasswordInput
          id={`${id}-confirm`}
          autoComplete="new-password"
          value={confirm}
          onChange={edit(setConfirm)}
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive-text">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button type="submit" disabled={submitting}>
          {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {submitting ? 'Changing password…' : 'Change password'}
        </Button>
        {/* In the page from the start and filled afterwards (UX-33): a live region that appears
            together with its text is often not announced. Beside the button, so while it is empty
            it adds no space to the form. */}
        <p role="status" className="min-w-0 flex-1 text-sm text-emerald-700 dark:text-emerald-400">
          {changed ? CHANGED : ''}
        </p>
      </div>
    </form>
  )
}

// ── SignedInDevices ──────────────────────────────────────────────────────────

export interface SignedInDevicesProps {
  /** GET /api/profile/sessions, read (`readOwnSessions`); null while it loads, or after it failed. */
  devices: OwnSessionList | null
  /** The list could not be loaded: the section says so and offers Try again. */
  error: boolean
  onRetry: () => void
  /** Ends every other session of the person; resolves with what happened, never rejects. */
  onSignOutOthers: () => Promise<SignOutOthersOutcome>
  /** The page's own confirmation (`useConfirm().confirm`); true when the person agrees. */
  confirm: (options: SignOutOthersConfirmation) => Promise<boolean>
  /** The person's role signs in to the Team app (`signsInToTeamApp`), so phones are worth a word. */
  usesTeamApp: boolean
}

/** Rows shown until "Show all": a long list is mostly old kiosk unlocks of one computer. */
const FIRST_ROWS = 5

/**
 * "Where you're signed in" and "Sign out my other devices" (Task 4.7). Every decision — when the
 * button can be pressed and why not, what it asks first, what it says afterwards — is a function of
 * `@denel/utils` (session-display.ts); this only shows them. The server signs out only the
 * person's own sessions and never the one in use, whatever a page sends.
 */
export function SignedInDevices({
  devices,
  error,
  onRetry,
  onSignOutOthers,
  confirm,
  usesTeamApp,
}: SignedInDevicesProps) {
  const id = useId()
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState<SignOutOthersMessage | null>(null)
  const [showAll, setShowAll] = useState(false)
  // A second press while the first is asking, or on its way, must not ask or send again.
  const busy = useRef(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  const control = signOutOthersControl({ list: devices, failed: error, pending })
  const rows = devices ? ownSessionsForDisplay(devices.sessions) : []
  const collapsible = rows.length > FIRST_ROWS + 1
  const shown = collapsible && !showAll ? rows.slice(0, FIRST_ROWS) : rows
  const limitNote = listLimitNote(rows.length)

  const titleId = `${id}-title`
  const listId = `${id}-list`
  const reasonId = `${id}-reason`

  // The button the person just pressed is disabled while it works, so the browser drops focus to the
  // top of the page (UX-33). Once the outcome is in, focus goes back to the button when it can be
  // pressed again (the sign-out failed), and to this section's heading when it is spent (only this
  // device is left), never nowhere.
  useEffect(() => {
    if (!message) return
    const button = buttonRef.current
    const target = button && !button.disabled ? button : headingRef.current
    target?.focus()
  }, [message])

  async function handleSignOutOthers() {
    if (busy.current || control.disabled || !devices) return
    busy.current = true
    try {
      const agreed = await confirm(
        signOutOthersConfirmation({ sessions: devices.sessions, usesTeamApp })
      )
      if (!agreed) return
      // Emptied first, so the same sentence twice is still announced.
      setMessage(null)
      setPending(true)
      let outcome: SignOutOthersOutcome
      try {
        outcome = await onSignOutOthers()
      } catch {
        outcome = { ok: false, code: null }
      }
      // Devices, not sign-ins: the page listed what is signed out, the server only counts rows.
      setMessage(signOutOthersMessage(outcome, deviceCount(otherSessions(devices.sessions))))
    } finally {
      busy.current = false
      setPending(false)
    }
  }

  return (
    <section aria-labelledby={titleId}>
      <Card>
        <CardHeader>
          <h2
            id={titleId}
            ref={headingRef}
            tabIndex={-1}
            className="rounded-sm text-base font-semibold leading-none tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
          >
            {"Where you're signed in"}
          </h2>
          <CardDescription>
            These are the devices and apps signed in as you. Changing your password also signs you
            out on your other devices.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {error ? (
            <div className="flex flex-wrap items-center gap-3 rounded-md border px-4 py-3 text-sm">
              <span>We could not load the list of your devices.</span>
              <Button type="button" size="sm" variant="outline" onClick={onRetry}>
                Try again
              </Button>
            </div>
          ) : !devices ? (
            <div className="space-y-2">
              {/* The grey bars say nothing to a screen reader: this does (UX-33). */}
              <p className="sr-only">Loading your devices</p>
              <div aria-hidden="true" className="space-y-2">
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </div>
            </div>
          ) : rows.length > 0 ? (
            <div className="space-y-2">
              <ul id={listId} className="divide-y rounded-md border">
                {shown.map((session) => (
                  <DeviceRow key={session.id} session={session} />
                ))}
              </ul>
              {collapsible ? (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto px-0"
                  aria-expanded={showAll}
                  aria-controls={listId}
                  onClick={() => setShowAll((all) => !all)}
                >
                  {showAll ? 'Show fewer' : `Show all ${rows.length} sign-ins`}
                </Button>
              ) : null}
              <p className="text-xs text-muted-foreground">
                {limitNote ? `${limitNote} ` : ''}
                {LAST_ACTIVE_NOTE}
              </p>
            </div>
          ) : null}

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Button
                ref={buttonRef}
                type="button"
                variant="outline"
                className="h-auto min-h-10 whitespace-normal text-destructive-text hover:text-destructive-text"
                disabled={control.disabled}
                aria-describedby={control.reason ? reasonId : undefined}
                onClick={() => void handleSignOutOthers()}
              >
                {pending ? (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                ) : (
                  <LogOut aria-hidden="true" />
                )}
                {pending ? 'Signing out…' : 'Sign out my other devices'}
              </Button>
              {control.reason ? (
                <p id={reasonId} className="min-w-0 flex-1 basis-56 text-sm text-muted-foreground">
                  {control.reason}
                </p>
              ) : null}
            </div>
            <p
              aria-live="polite"
              aria-atomic="true"
              className={
                message?.tone === 'error'
                  ? 'text-sm font-medium text-destructive-text'
                  : 'text-sm text-emerald-700 dark:text-emerald-400'
              }
            >
              {message?.text ?? ''}
            </p>
          </div>
        </CardContent>
      </Card>
    </section>
  )
}

/** One device: what it is, which app, when it was last active, and whether it is this one. */
function DeviceRow({ session }: { session: OwnSession }) {
  const device = describeDevice(session.userAgent)
  const Icon = device.mobile ? Smartphone : Monitor
  return (
    <li className="flex items-start gap-3 p-3">
      <Icon className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="break-words text-sm font-medium">{device.label}</p>
          <Badge variant="outline" className="font-normal">
            {appLabel(session.app)}
          </Badge>
          {session.isCurrent ? <Badge variant="success">This device</Badge> : null}
        </div>
        <p className="text-xs text-muted-foreground">
          {describeLastActive(session.lastActiveAt)} · {describeSignedIn(session.createdAt)}
        </p>
      </div>
    </li>
  )
}
