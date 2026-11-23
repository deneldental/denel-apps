import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@denel/ui'
import { deviceCount, formatDateTime } from '@denel/utils'
import { Loader2, LogOut, Monitor, RefreshCw, Smartphone } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  addressIsHidden,
  appLabel,
  describeAddress,
  describeDevice,
  describeLastActive,
  describeSignedIn,
  everywhereAction,
  LAST_ACTIVE_NOTE,
  listLimitNote,
  loadFailure,
  rowAction,
  sessionsIntro,
  signedOutEverywhereMessage,
  signedOutOneMessage,
  signOutEverywhereConfirmation,
  signOutOneConfirmation,
  signOutRules,
  usesTeamApp,
} from '@/features/staff/session-display'
import {
  getStaffSessions,
  revokeAllStaffSessions,
  revokeStaffSession,
  type StaffSession,
} from '@/lib/actions/staff'
import { useAuth } from '@/lib/auth'
import { ACTIONS, MODULES } from '@/lib/modules'
import { StatusBadge } from '@/shared/components/status-badge'
import { TagBadge } from '@/shared/components/tag-badge'
import { useConfirm } from '@/shared/hooks/use-confirm'
import { usePermissions } from '@/shared/hooks/use-permissions'

type LoadState = 'loading' | 'ready' | 'error'
type Announcement = { tone: 'ok' | 'error'; text: string }

/**
 * The staff page's Sessions tab (P1-25): every device the person is signed in on, in the portal,
 * the HR app, reports and the Team app, with Sign out per device and Sign out everywhere. Who may
 * sign whom out, and that nobody ends the session they are using from here, is decided by the
 * server; every control here comes from a decision in `session-display.ts`.
 */
export function StaffSessionsTab({
  staffId,
  staffName,
  targetRole,
  targetUserId,
}: {
  staffId: string
  staffName: string
  /** The role the person's login is judged by (the record's `loginRole`); null = none. */
  targetRole: string | null
  /** The person's login; null when they have none. */
  targetUserId: string | null
}) {
  const { user } = useAuth()
  const { isAdmin, hasPermission, isLoading: permissionsLoading } = usePermissions()
  const { confirm, confirmDialog } = useConfirm()

  const [state, setState] = useState<LoadState>('loading')
  const [failure, setFailure] = useState<{ message: string; canRetry: boolean } | null>(null)
  const [sessions, setSessions] = useState<StaffSession[]>([])
  /** The session being signed out, or 'everywhere'. Every sign-out control waits while set. */
  const [pending, setPending] = useState<string | null>(null)
  const busy = useRef(false)
  const [announcement, setAnnouncement] = useState<Announcement | null>(null)
  const headingRef = useRef<HTMLDivElement>(null)

  // A row that was signed out is gone, and the sign-out buttons are disabled while one works, so the
  // browser drops focus to the top of the page (UX-33). When the outcome is in, focus goes to the
  // list's heading: the person is where the list and its announcement are.
  useEffect(() => {
    if (!announcement) return
    headingRef.current?.focus()
  }, [announcement])

  const viewingSelf = !!user?.id && user.id === targetUserId
  const rules = signOutRules(
    {
      isAdministrator: isAdmin,
      canUpdateStaff: hasPermission(MODULES.STAFF as string, ACTIONS.UPDATE as string),
    },
    targetRole,
    viewingSelf
  )
  const everywhere = everywhereAction(rules, viewingSelf)
  const teamApp = usesTeamApp(targetRole, sessions)
  // The server sends no address for someone the viewer may not sign out (review M3) — except on
  // their own record, where they see their own (Task 4.8).
  const addressHidden = addressIsHidden(isAdmin, targetRole, viewingSelf)

  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setState('loading')
      const res = await getStaffSessions(staffId)
      if (res.success) {
        setSessions(res.data)
        setFailure(null)
        setState('ready')
      } else if (!quiet) {
        setFailure(loadFailure(res))
        setState('error')
      }
    },
    [staffId]
  )

  useEffect(() => {
    void load()
  }, [load])

  async function handleSignOut(session: StaffSession) {
    if (busy.current) return
    const device = describeDevice(session.userAgent)
    const confirmed = await confirm(
      signOutOneConfirmation({
        personName: staffName,
        device,
        app: session.app,
        viewingSelf,
        usesTeamApp: teamApp,
      })
    )
    if (!confirmed || busy.current) return
    busy.current = true
    setPending(session.id)
    setAnnouncement(null)
    try {
      const res = await revokeStaffSession(staffId, session.id)
      if (res.success) {
        setSessions((prev) => prev.filter((s) => s.id !== session.id))
        setAnnouncement({
          tone: 'ok',
          text: signedOutOneMessage({
            personName: staffName,
            device,
            viewingSelf,
            trustedDevicesCleared: (res.data?.trustedDevicesCleared ?? false) && teamApp,
          }),
        })
      } else {
        setAnnouncement({
          tone: 'error',
          text: res.error ?? 'Could not sign that device out. Try again.',
        })
        // The list may be out of date (the session ended by itself, say): show what is there now.
        await load(true)
      }
    } finally {
      busy.current = false
      setPending(null)
    }
  }

  async function handleSignOutEverywhere() {
    if (busy.current) return
    const confirmed = await confirm(
      signOutEverywhereConfirmation({ personName: staffName, viewingSelf, usesTeamApp: teamApp })
    )
    if (!confirmed || busy.current) return
    busy.current = true
    setPending('everywhere')
    setAnnouncement(null)
    // The devices this is about, counted from the list on screen: on your own record the one in use
    // stays signed in. (The server counts sign-ins; a computer that signed in three times is one.)
    const devices = deviceCount(viewingSelf ? sessions.filter((s) => !s.isCurrent) : sessions)
    try {
      const res = await revokeAllStaffSessions(staffId)
      if (res.success) {
        setAnnouncement({
          tone: 'ok',
          text: signedOutEverywhereMessage({
            personName: staffName,
            sessionsEnded: res.data?.sessionsEnded ?? 0,
            devices,
            viewingSelf,
            usesTeamApp: teamApp,
          }),
        })
      } else {
        setAnnouncement({
          tone: 'error',
          text: res.error ?? 'Could not sign this person out everywhere. Try again.',
        })
      }
      await load(true)
    } finally {
      busy.current = false
      setPending(null)
    }
  }

  const controlsDecided = !permissionsLoading
  const limitNote = listLimitNote(sessions.length)

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            {/* A real heading that can take focus, so it is where focus goes after a sign-out. */}
            <CardTitle
              ref={headingRef}
              tabIndex={-1}
              role="heading"
              aria-level={2}
              className="rounded-sm text-base focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
            >
              Signed-in devices
            </CardTitle>
            <CardDescription>{sessionsIntro(staffName, viewingSelf)}</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => void load()}
              disabled={state === 'loading' || pending !== null}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh list
            </Button>
            {controlsDecided && targetUserId && everywhere.kind === 'available' ? (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 text-destructive-text"
                onClick={() => void handleSignOutEverywhere()}
                disabled={pending !== null || state === 'loading'}
              >
                {pending === 'everywhere' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {pending === 'everywhere' ? 'Signing out…' : everywhere.label}
              </Button>
            ) : null}
          </div>
        </div>
        {controlsDecided && targetUserId && everywhere.kind === 'not-allowed' ? (
          <p className="text-sm text-muted-foreground">{everywhere.note}</p>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-3">
        <p
          role="status"
          aria-live="polite"
          className={
            announcement?.tone === 'error'
              ? 'text-sm font-medium text-destructive-text'
              : 'text-sm text-foreground'
          }
        >
          {announcement?.text ?? ''}
        </p>

        {state === 'loading' ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Loading signed-in devices…
          </div>
        ) : state === 'error' ? (
          <div className="flex flex-wrap items-center gap-3 rounded-md border px-4 py-3 text-sm">
            <span>{failure?.message ?? 'Could not load the signed-in devices.'}</span>
            {failure?.canRetry !== false ? (
              <Button size="sm" variant="outline" onClick={() => void load()}>
                Try again
              </Button>
            ) : null}
          </div>
        ) : !targetUserId ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {staffName} has no login yet, so there is nowhere to be signed in.
          </p>
        ) : sessions.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            Not signed in anywhere right now.
          </p>
        ) : (
          <ul className="divide-y rounded-md border">
            {sessions.map((s) => {
              const device = describeDevice(s.userAgent)
              const Icon = device.mobile ? Smartphone : Monitor
              const action = rowAction(s, rules)
              const lastActiveExact = formatDateTime(s.lastActiveAt)
              return (
                <li key={s.id} className="flex flex-wrap items-start gap-3 p-4 sm:flex-nowrap">
                  <Icon
                    className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-medium break-words">{device.label}</p>
                      {s.app ? (
                        <TagBadge className="h-5 px-1.5 text-[11px]">{appLabel(s.app)}</TagBadge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground"
                        >
                          {appLabel(s.app)}
                        </Badge>
                      )}
                      {s.isCurrent ? (
                        <StatusBadge tone="success" className="h-5 px-1.5 text-[11px] normal-case">
                          This device
                        </StatusBadge>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      <span
                        title={
                          lastActiveExact ? `Recorded ${lastActiveExact} (clinic time)` : undefined
                        }
                      >
                        {describeLastActive(s.lastActiveAt)}
                      </span>
                      {' · '}
                      {describeSignedIn(s.createdAt)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {describeAddress(s.ipAddress, { hidden: addressHidden })}
                    </p>
                    {action.kind === 'current' ? (
                      <p className="text-xs text-muted-foreground">{action.note}</p>
                    ) : null}
                  </div>
                  {controlsDecided && action.kind === 'sign-out' ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="shrink-0 gap-1.5 text-destructive-text"
                      disabled={pending !== null}
                      aria-label={
                        pending === s.id
                          ? undefined
                          : `Sign out ${device.label} (${appLabel(s.app)})`
                      }
                      onClick={() => void handleSignOut(s)}
                    >
                      {pending === s.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {pending === s.id ? 'Signing out…' : 'Sign out'}
                    </Button>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}

        {state === 'ready' && sessions.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            {limitNote ? `${limitNote} ` : ''}
            {LAST_ACTIVE_NOTE}
          </p>
        ) : null}
      </CardContent>
      {confirmDialog}
    </Card>
  )
}
