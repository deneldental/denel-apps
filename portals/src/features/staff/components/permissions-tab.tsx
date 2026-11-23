import {
  ADMINISTRATOR_NOT_CHECKED,
  describeActions,
  humaniseModuleName,
  LOGIN_SUSPENSION_SENTENCES,
  offboardRule,
} from '@denel/rbac'
import { Loader2, ShieldAlert, ShieldOff, UserCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { getUserPermissions, offboardStaff } from '@/lib/actions/access-management'
import { authClient } from '@/lib/auth-client'
import { ACTIONS, MODULES } from '@/lib/modules'
import { useCan, usePermissions } from '@/lib/permissions-context'
import { useApiQuery } from '@/lib/query'
import { Badge } from '@/shared/components/ui/badge'
import { Button } from '@/shared/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/shared/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/components/ui/dialog'
import { Label } from '@/shared/components/ui/label'
import { Separator } from '@/shared/components/ui/separator'
import { Textarea } from '@/shared/components/ui/textarea'

/**
 * What a person can do, and Offboard, on the Access tab of a specialist's page.
 *
 * Read-only: the list is a snapshot of the effective permissions (their role's bundles plus any
 * extra bundles given to them), in the clinic's words — module names and "View · Add · Edit ·
 * Delete", never ids. Changing someone's role or bundles is not done here. The one action is
 * Offboard, for someone who has left, which follows the HR app's: it is offered only to an
 * Administrator and never on your own account (`offboardRule`, one decision in `@denel/rbac`), with
 * the reason written beside a disabled button, a dialog that says what will happen, and a failure
 * kept inside the dialog (UX-15).
 *
 * Words: a login that cannot sign in is "deactivated", and "offboarded" means the person has left
 * (UX-21). The sentences come from the server in `LOGIN_SUSPENSION_SENTENCES`.
 */
export function PermissionsTab({
  userId,
  staffName,
  onChanged,
}: {
  userId: string
  staffName: string
  onChanged?: () => void
}) {
  const [offboardOpen, setOffboardOpen] = useState(false)
  const [offboardReason, setOffboardReason] = useState('')
  const [offboardSubmitting, setOffboardSubmitting] = useState(false)
  const [offboardError, setOffboardError] = useState<string | null>(null)

  // The viewer: may they offboard, and is this their own account? The tab learns who is looking
  // from the session; if that cannot be read it stops waiting and the server decides (it refuses
  // your own account with the same sentence, which the dialog then shows).
  const canOffboard = useCan(MODULES.ACCESS_MANAGEMENT, ACTIONS.UPDATE)
  const viewerPermissions = usePermissions()
  const [viewerId, setViewerId] = useState<string | null>(null)
  const [sessionRead, setSessionRead] = useState(false)
  useEffect(() => {
    let cancelled = false
    authClient
      .getSession()
      .then(({ data }) => {
        if (!cancelled) setViewerId(data?.user?.id ?? null)
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setSessionRead(true)
      })
    return () => {
      cancelled = true
    }
  }, [])
  const viewerKnown = viewerPermissions !== null && sessionRead
  const refusal = viewerKnown
    ? offboardRule({ canOffboard, viewingSelf: viewerId !== null && viewerId === userId })
    : null

  const permissionsQuery = useApiQuery(['staff', userId, 'permissions'] as const, () =>
    getUserPermissions(userId)
  )
  const permissions = permissionsQuery.data ?? null
  const permissionsLoading = permissionsQuery.isLoading
  // Why the login cannot sign in, as the server says it (Task 4.8, fix round 1). A closed login
  // used to read as "Already offboarded" whatever closed it — but deactivating a staff record or
  // a specialist closes it too, and such a person may still be offboarded when they leave. Only an
  // offboarded login has nothing left to offboard.
  const suspension =
    permissions?.user.suspension ??
    (permissions?.user.banned ? LOGIN_SUSPENSION_SENTENCES.other : null)
  const offboarded = suspension === LOGIN_SUSPENSION_SENTENCES.offboarded

  function closeOffboard() {
    setOffboardOpen(false)
    setOffboardReason('')
    setOffboardError(null)
  }

  async function handleOffboard() {
    setOffboardSubmitting(true)
    setOffboardError(null)
    try {
      const res = await offboardStaff(userId, offboardReason.trim())
      if (!res.success) {
        // Said inside the dialog, which stays open.
        setOffboardError(res.error || 'Could not offboard this person. Try again.')
        return
      }
      toast.success(`${staffName} offboarded.`)
      closeOffboard()
      // Refresh the permission snapshot (what closed the login) so the Offboard button
      // turns into "Already offboarded" immediately, matching the pre-migration reload-on-change.
      await permissionsQuery.refetch()
      onChanged?.()
    } finally {
      setOffboardSubmitting(false)
    }
  }

  // Group permissions by module for the list, with the actions in a fixed order.
  const groupedPerms = (() => {
    if (!permissions) return [] as Array<{ module: string; label: string; actions: string[] }>
    const map = new Map<string, string[]>()
    for (const p of permissions.permissions) {
      const list = map.get(p.module) ?? []
      list.push(p.action)
      map.set(p.module, list)
    }
    return [...map.entries()]
      .map(([module, actions]) => ({
        module,
        label: humaniseModuleName(module),
        actions,
      }))
      .sort((a, b) => a.label.localeCompare(b.label))
  })()

  return (
    <div className="space-y-6">
      {/* What can this person do? */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <UserCircle className="h-4 w-4" />
            What this person can do
          </CardTitle>
          <CardDescription>
            Taken from their role's bundles and any extra bundles given to them. It updates when
            either changes.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {permissionsLoading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : !permissions ? (
            <p className="text-sm text-muted-foreground">Permissions unavailable.</p>
          ) : permissions.adminBypass ? (
            <div className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-50 p-3 text-sm dark:bg-amber-950/30">
              <ShieldAlert className="h-4 w-4 text-amber-600" />
              <span>{ADMINISTRATOR_NOT_CHECKED}</span>
            </div>
          ) : permissions.permissions.length === 0 ? (
            <p className="text-sm text-muted-foreground">No permissions assigned.</p>
          ) : (
            <div className="space-y-3">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground mb-1.5">
                  Bundles ({permissions.bundles.length})
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {permissions.bundles.map((b) => (
                    <Badge key={b.id} variant="secondary" className="text-xs">
                      {b.name}
                    </Badge>
                  ))}
                </div>
              </div>
              <Separator />
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground mb-1.5">
                  Permissions ({permissions.permissions.length})
                </p>
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {groupedPerms.map(({ module, label, actions }) => (
                    <div key={module} className="rounded-md border p-2">
                      <p className="text-xs font-medium">{label}</p>
                      <p className="text-xs text-muted-foreground">{describeActions(actions)}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Danger zone */}
      <Card className="border-destructive/30">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base text-destructive-text">
            <ShieldOff className="h-4 w-4" aria-hidden="true" />
            Offboard
          </CardTitle>
          <CardDescription>
            For someone who has left the clinic. Their role and app access are removed, they are
            signed out everywhere and cannot sign in again, and they are taken off the booking list.
            You will be asked why; the reason is kept in the audit log.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {suspension && !offboarded ? (
            <p className="text-sm text-muted-foreground">{suspension}</p>
          ) : null}
          <Button
            variant="destructive"
            onClick={() => {
              setOffboardError(null)
              setOffboardOpen(true)
            }}
            disabled={offboarded || !viewerKnown || refusal !== null}
          >
            <ShieldOff className="mr-2 h-4 w-4" aria-hidden="true" />
            {offboarded ? suspension : 'Offboard staff member'}
          </Button>
          {refusal ? <p className="text-xs font-medium text-muted-foreground">{refusal}</p> : null}
        </CardContent>
      </Card>

      <Dialog
        open={offboardOpen}
        onOpenChange={(open) => {
          if (offboardSubmitting) return
          if (open) setOffboardOpen(true)
          else closeOffboard()
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-start gap-2 break-words">
              <ShieldOff className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
              Offboard {staffName}?
            </DialogTitle>
            <DialogDescription>
              Their role and app access are removed, they are signed out everywhere and cannot sign
              in again, and they are taken off the booking list. This cannot be undone from the app.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="perm-offboard-reason">Reason</Label>
            <Textarea
              id="perm-offboard-reason"
              aria-describedby="perm-offboard-reason-hint"
              value={offboardReason}
              onChange={(e) => setOffboardReason(e.target.value)}
              placeholder="e.g. Resignation effective today; equipment returned."
              rows={3}
              disabled={offboardSubmitting}
            />
            <p id="perm-offboard-reason-hint" className="text-xs text-muted-foreground">
              Required, at least 3 characters. It is kept in the audit log.
            </p>
            {offboardError ? (
              <p role="alert" className="text-sm font-medium text-destructive-text">
                {offboardError}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeOffboard} disabled={offboardSubmitting}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleOffboard}
              disabled={offboardSubmitting || offboardReason.trim().length < 3}
            >
              {offboardSubmitting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Offboarding…
                </>
              ) : (
                <>
                  <ShieldOff className="mr-2 h-4 w-4" /> Offboard
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
