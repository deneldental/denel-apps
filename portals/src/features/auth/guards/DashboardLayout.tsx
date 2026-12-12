import markUrl from '@denel/assets/logo-icon.svg'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Loader2, ShieldX } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { getModuleForPath, isPortalPathAllowed, PORTAL_HOME } from '@/app/route-access'
import { clearAlertedAppointments } from '@/features/appointments/alerted-appointments'
import { AppointmentAlertMonitor } from '@/features/appointments/components/appointment-alert-monitor'
import { NO_PORTAL_ACCESS_MESSAGE } from '@/features/auth/portal-access'
import { forgetSignedIn } from '@/features/auth/signed-in-hint'
import { DashboardShell } from '@/features/dashboard/components/dashboard-shell'
import { clearTodaySalesCart, todaySalesCart } from '@/features/products/hooks/use-today-sales-cart'
import { authClient } from '@/lib/auth-client'
import { SignedInBrandingProvider } from '@/lib/branding-context'
import { useLoading } from '@/lib/loading-context'
import {
  notePermissionsRead,
  type PermissionsPayload,
  PermissionsProvider,
} from '@/lib/permissions-context'
import { SessionUserProvider } from '@/lib/session-user-context'
import { Button } from '@/shared/components/ui/button'
import { INSURANCE_MODULE_ID } from '@/shared/hooks/use-insurance-enabled'
import { useModuleVisibility } from '@/shared/hooks/use-module-visibility'

const API_URL = import.meta.env.VITE_API_URL

/**
 * - checking: session + permissions still loading — a neutral status screen, none of the dashboard
 * - ready: signed in with portal access — the shell renders
 * - no-portal-access: signed in, but the account has no portal scope
 * - load-failed: the permissions payload could not be loaded
 *
 * The last two used to render the full shell anyway: with no portal scope the
 * guard silently bounced every page to the dashboard, and with no payload it
 * let everything through. `checking` did too: it drew the sidebar and header while
 * the session was still unknown, so a first-time visitor saw the dashboard for as
 * long as the check took (about two seconds, as reported) and was then sent to
 * sign-in. Only `ready` draws the shell now.
 */
type AccessState = 'checking' | 'ready' | 'no-portal-access' | 'load-failed'

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const location = useLocation()
  const { isLoading, startLoading, stopLoading } = useLoading()
  const [userWithRole, setUserWithRole] = useState<any>(null)
  const [permissions, setPermissions] = useState<PermissionsPayload | null>(null)
  const [access, setAccess] = useState<AccessState>('checking')
  // Module Visibility: asked as soon as the session is known (the sidebar shares the one request).
  const {
    hiddenIds,
    isLoading: visibilityLoading,
    loaded: visibilityLoaded,
  } = useModuleVisibility(userWithRole !== null)

  // ── Load session + permissions ─────────────────────────────────────────────
  const loadSession = useCallback(async () => {
    try {
      startLoading()
      const { data: sessionData, error } = await authClient.getSession()

      if (error || !sessionData) {
        // Where the server says plainly that nobody is signed in (an empty answer, or a 401), forget that anyone
        // signed in here, so the next visit goes straight to sign-in. An error answer that says nothing about who
        // is signed in (a 5xx, a 429) keeps the hint: the session may well be fine, and the visitor is sent to
        // sign-in as they always were. Replaced, not pushed: Back must not return to a page that only sends the
        // visitor round again.
        if (!error || error.status === 401) forgetSignedIn()
        navigate('/auth/login', { replace: true })
        return
      }

      // An administrator set this password: the person chooses their own before the
      // shell loads (F20 / D8). The backend already refuses every other call, so this
      // is the way forward as much as the guard.
      if (sessionData.user.mustChangePassword) {
        navigate('/auth/change-password', { replace: true })
        return
      }

      setUserWithRole(sessionData.user)
      // Today's sales draft belongs to the person the session names: one left by someone else is ignored.
      todaySalesCart.setOwner(sessionData.user.id)

      // Fetch full permission payload — must include X-App-Id so the backend
      // reads the portal session cookie (portal.session_token) instead of the
      // staff-pwa cookie, which could belong to a different user/role.
      const res = await fetch(`${API_URL}/api/auth/permissions`, {
        credentials: 'include',
        headers: { 'X-App-Id': 'portal' },
      })
      if (res.status === 401) {
        forgetSignedIn()
        navigate('/auth/login', { replace: true })
        return
      }
      const json = res.ok ? await res.json().catch(() => null) : null
      if (!json?.success || !json.data) {
        setAccess('load-failed')
        return
      }

      const payload = json.data as PermissionsPayload
      setPermissions(payload)
      // The pages under this layout start from this answer (`usePermissions`) and ask the server again only
      // when it has gone old: this is the moment it was read.
      notePermissionsRead()
      setAccess(payload.isAdmin || payload.scopes.includes('portal') ? 'ready' : 'no-portal-access')
    } catch {
      setAccess('load-failed')
    } finally {
      stopLoading()
    }
  }, [navigate, startLoading, stopLoading])

  useEffect(() => {
    void loadSession()
  }, [loadSession])

  const retry = () => {
    setAccess('checking')
    void loadSession()
  }

  const signOut = async () => {
    await authClient.signOut().catch(() => {})
    // Nobody is signed in here now: the next visit goes straight to sign-in.
    forgetSignedIn()
    // This navigates instead of reloading, so today's sales draft would be the next person's too.
    clearTodaySalesCart()
    // So would the bell alerts that rang in this tab: the next person hears the visits inside their window.
    clearAlertedAppointments()
    // The cache would carry what this person read (an archived record an administrator had open) to
    // whoever signs in on the tab next.
    queryClient.clear()
    navigate('/auth/login', { replace: true })
  }

  // ── May the user stay on this page? ────────────────────────────────────────
  // Same rule the sidebar uses to decide which links to offer (route-access).
  //
  // Insurance can be switched off at the clinic (Settings → Module Visibility; it is off until the
  // clinic uses it). Then its page is closed to everyone but an administrator, who keeps every claim
  // and can switch it back on. The module's permission is not touched: this only removes the claim
  // while the switch says off. It refuses only once the setting has LOADED: it is a second request,
  // and read as "off" while it is still on its way it would bounce a receptionist who reloads on
  // /insurance after the clinic switched Insurance on. A setting that cannot be read refuses nobody
  // (a failed request is not a lockout; the card and the payment method, which only ever fail closed,
  // stay off).
  const insuranceSwitchedOff = visibilityLoaded && hiddenIds.has(INSURANCE_MODULE_ID)
  const modulesForRoute =
    permissions === null || permissions.isAdmin
      ? null
      : insuranceSwitchedOff
        ? permissions.accessibleModules.filter((module) => module !== INSURANCE_MODULE_ID)
        : permissions.accessibleModules
  const allowedHere =
    access === 'ready' && permissions !== null
      ? isPortalPathAllowed(location.pathname, modulesForRoute)
      : true
  // Nothing is decided about the Insurance page while the setting loads: it is not drawn yet, so it
  // is neither shown and taken away nor refused and then allowed. Every other page is unaffected.
  const waitingForInsuranceSwitch =
    access === 'ready' &&
    permissions !== null &&
    !permissions.isAdmin &&
    visibilityLoading &&
    getModuleForPath(location.pathname) === INSURANCE_MODULE_ID

  useEffect(() => {
    if (access !== 'ready' || allowedHere) return
    // A typed or bookmarked URL for a page this role can't open. Say so rather
    // than bouncing silently. The id keeps a double effect run to one toast.
    toast.error("You don't have access to that page.", { id: 'portal-route-denied' })
    navigate(PORTAL_HOME, { replace: true })
  }, [access, allowedHere, navigate])

  if (access === 'no-portal-access') {
    return (
      <AccessProblem
        icon={<ShieldX className="h-6 w-6" />}
        title="No portal access"
        message={NO_PORTAL_ACCESS_MESSAGE}
        onSignOut={signOut}
      />
    )
  }

  if (access === 'load-failed') {
    return (
      <AccessProblem
        icon={<AlertTriangle className="h-6 w-6" />}
        title="Couldn't load your access"
        message="The portal couldn't confirm what this account can open. Check your connection and try again."
        onRetry={retry}
        onSignOut={signOut}
      />
    )
  }

  // Nobody is known yet, so nothing of the signed-in app is drawn: no sidebar, no header, no search.
  if (access === 'checking') return <CheckingSession />

  return (
    <PermissionsProvider value={permissions}>
      {/* Who is signed in, for the screens that only show a name: they do not read the session again. */}
      <SessionUserProvider value={userWithRole}>
        {/* The full branding config is session-guarded: only a signed-in shell asks for it
            (the root provider holds the public subset a signed-out page may read). */}
        <SignedInBrandingProvider>
          <DashboardShell user={userWithRole} isLoading={isLoading} permissions={permissions}>
            <AppointmentAlertMonitor />
            {/* Never mount a page the user can't open — not even for the moment
                before the redirect above runs (its data calls would all 403). */}
            {allowedHere && !waitingForInsuranceSwitch ? children : null}
          </DashboardShell>
        </SignedInBrandingProvider>
      </SessionUserProvider>
    </PermissionsProvider>
  )
}

/**
 * What the guard shows while it finds out who is there: the clinic's mark and a line saying so, and
 * nothing else. A visitor with no session is sent to sign-in the moment the check answers, so anything
 * of the signed-in app drawn here would be shown to someone who is then taken out of it.
 */
function CheckingSession() {
  return (
    <div
      role="status"
      className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background p-6 text-center"
    >
      <img src={markUrl} alt="" aria-hidden="true" className="h-10 w-10" />
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        Checking your session…
      </p>
    </div>
  )
}

function AccessProblem({
  icon,
  title,
  message,
  onRetry,
  onSignOut,
}: {
  icon: ReactNode
  title: string
  message: string
  onRetry?: () => void
  onSignOut: () => void
}) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background p-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
        {icon}
      </div>
      <h1 className="text-lg font-semibold text-foreground">{title}</h1>
      <p className="max-w-sm text-sm text-muted-foreground">{message}</p>
      <div className="mt-2 flex gap-2">
        {onRetry && <Button onClick={onRetry}>Try again</Button>}
        <Button variant={onRetry ? 'outline' : 'default'} onClick={onSignOut}>
          Sign out
        </Button>
      </div>
    </div>
  )
}
