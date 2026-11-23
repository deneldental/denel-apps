import {
  ChangeOwnPasswordForm,
  type ChangeOwnPasswordResult,
  ProfileDetails,
  RecoveryAccountNote,
  SignedInDevices,
} from '@denel/ui/blocks'
import { signsInToTeamApp } from '@denel/utils'
import { Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useOwnSessions } from '@/features/profile/use-own-sessions'
import { authClient } from '@/lib/auth-client'
import { roleLabel } from '@/lib/modules'
import { usePermissions } from '@/lib/permissions-context'
import { Card, CardContent, CardDescription, CardHeader } from '@/shared/components/ui/card'
import { useConfirm } from '@/shared/hooks/use-confirm'

type SessionUser = {
  name: string
  email: string
  phone?: string | null
  roleId?: string | null
}

/**
 * Changes the signed-in person's own password. `revokeOtherSessions`: a password that is being
 * replaced may be known to someone else, so every other session ends with it (Better Auth ends
 * them all and gives this browser a fresh one, so the portal stays signed in).
 */
async function changeOwnPassword(current: string, next: string): Promise<ChangeOwnPasswordResult> {
  try {
    const { error } = await authClient.changePassword({
      currentPassword: current,
      newPassword: next,
      revokeOtherSessions: true,
    })
    if (!error) return { ok: true }
    if (error.status === 429) {
      return { ok: false, error: 'Too many attempts — please wait before trying again.' }
    }
    if (error.status === 0) {
      return { ok: false, error: 'Network error — please check your connection.' }
    }
    if (error.code === 'INVALID_PASSWORD') {
      return { ok: false, error: 'Your current password is not correct.' }
    }
    return {
      ok: false,
      error: error.message || 'We could not change your password. Please try again.',
    }
  } catch {
    return {
      ok: false,
      error: 'We could not change your password — check your connection and try again.',
    }
  }
}

/**
 * My profile (P1-04) — open to every signed-in role (`SELF_SERVICE_PREFIXES` in
 * app/route-access.ts): who the portal thinks you are, your own password, and where you are signed
 * in, with "Sign out my other devices" (Task 4.7: the shared `SignedInDevices` block, wired the same
 * way as the HR app's page).
 */
export default function ProfilePage() {
  const permissions = usePermissions()
  const { confirm, confirmDialog } = useConfirm()
  const ownSessions = useOwnSessions()
  const [user, setUser] = useState<SessionUser | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')

  useEffect(() => {
    let cancelled = false
    authClient
      .getSession()
      .then(({ data }) => {
        if (cancelled) return
        if (data?.user) {
          setUser(data.user as SessionUser)
          setState('ready')
        } else {
          setState('failed')
        }
      })
      .catch(() => {
        if (!cancelled) setState('failed')
      })
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">My profile</h1>
        <p className="text-sm text-muted-foreground">
          Your details, the password you sign in with, and where you are signed in.
        </p>
      </div>

      {state === 'loading' && (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      )}

      {state === 'failed' && (
        <p role="alert" className="text-sm text-destructive-text">
          We could not load your details. Reload the page to try again.
        </p>
      )}

      {state === 'ready' && user && (
        <>
          <Card>
            <CardHeader>
              <h2 className="text-base font-semibold leading-none tracking-tight">Your details</h2>
            </CardHeader>
            <CardContent>
              <ProfileDetails
                name={user.name}
                email={user.email}
                phone={user.phone}
                roleName={roleLabel(user.roleId, permissions?.roleName)}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <h2 className="text-base font-semibold leading-none tracking-tight">
                Change your password
              </h2>
              <CardDescription>
                Changing it signs you out on every other device and app.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* The seeded administrator's password is set again at every update (L2-13). */}
              {permissions?.recoveryAccount ? <RecoveryAccountNote /> : null}
              {/* A password change ends every other session and replaces this one, so the list of
                  devices below is read again (UX-14). */}
              <ChangeOwnPasswordForm
                identifier={user.email}
                onSubmit={changeOwnPassword}
                onChanged={ownSessions.retry}
              />
            </CardContent>
          </Card>

          <SignedInDevices
            devices={ownSessions.devices}
            error={ownSessions.failed}
            onRetry={ownSessions.retry}
            onSignOutOthers={ownSessions.signOutOthers}
            confirm={confirm}
            usesTeamApp={signsInToTeamApp(permissions?.scopes)}
          />
        </>
      )}
      {confirmDialog}
    </div>
  )
}
