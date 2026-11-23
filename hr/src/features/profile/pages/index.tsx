import { Card, CardContent, CardDescription, CardHeader } from '@denel/ui'
import {
  ChangeOwnPasswordForm,
  ProfileDetails,
  RecoveryAccountNote,
  SignedInDevices,
} from '@denel/ui/blocks'
import { signsInToTeamApp } from '@denel/utils'
import { changeOwnPassword } from '@/features/profile/change-own-password'
import { useOwnSessions } from '@/features/profile/use-own-sessions'
import { useAuth } from '@/lib/auth'
import { roleLabel } from '@/lib/modules'
import { useAuthPermissions } from '@/shared/hooks/use-auth-permissions'
import { useConfirm } from '@/shared/hooks/use-confirm'

/**
 * My profile (P1-04) — every HR-app role's own page (inside the HR layout, so an HR
 * administrator, an administrator and an external trainer all reach it): who the app thinks
 * you are, your own password, and where you are signed in, with "Sign out my other devices"
 * (Task 4.7). A person whose password an administrator set never gets here first: `RequireAuth`
 * sends them to the change-password page before the layout.
 *
 * The change and what it answers are `changeOwnPassword` (tested in Node); the devices are the
 * shared `SignedInDevices` block, fetched and wired with the same code as the portal's page
 * (`useOwnSessions`, kept identical by portals/tests/unit/profile-signed-in-devices-source.test.ts,
 * and tested in the browser there). This page wires them.
 */
export default function ProfilePage() {
  const { user, changePassword } = useAuth()
  const { data: permissions } = useAuthPermissions()
  const { confirm, confirmDialog } = useConfirm()
  const ownSessions = useOwnSessions()

  if (!user) return null

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 p-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">My profile</h1>
        <p className="mt-1 text-muted-foreground">
          Your details, the password you sign in with, and where you are signed in.
        </p>
      </div>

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
            onSubmit={(current, next) => changeOwnPassword(changePassword, current, next)}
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
      {confirmDialog}
    </div>
  )
}
