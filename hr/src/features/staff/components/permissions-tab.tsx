import {
  ADMINISTRATOR_NOT_CHECKED,
  describeActions,
  humaniseModuleName,
  offboardRule,
} from '@denel/rbac'
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Label,
  Separator,
  Textarea,
} from '@denel/ui'
import { Loader2, ShieldAlert, ShieldOff, UserCircle } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  getUserPermissions,
  offboardStaff,
  type UserPermissions,
} from '@/lib/actions/access-management'
import { useAuth } from '@/lib/auth'
import { ACTIONS, MODULES } from '@/lib/modules'
import { TagBadge } from '@/shared/components/tag-badge'
import { usePermissions } from '@/shared/hooks/use-permissions'

/**
 * Read-only permission matrix + offboard danger zone for the staff detail
 * page's Access step.
 *
 * Editing (role, scope, bundles, clinic tag) lives in `EditAccessSheet` —
 * opened from the Edit button on the Access summary card. Everything in
 * this component is either a snapshot of the effective permission state or
 * the destructive offboard flow.
 *
 * PR-12 — dropped the inline role select + scope toggles that used to live
 * here. Both fields are sheet-only now to avoid two places mutating the
 * same state.
 *
 * Task 4.8 — a suspended login no longer means "already offboarded": deactivating a staff record
 * suspends it too, and offboarding someone who is deactivated stays possible. Offboard is offered
 * only to an Administrator, never on your own account, with the reason written beside it
 * (`offboardRule`, one decision in `@denel/rbac` that the portal's Access tab asks too).
 *
 * What a person can do is listed in the clinic's words — module names and "View · Add · Edit ·
 * Delete", never ids (UX-23) — and a login that cannot sign in is "deactivated" (UX-21).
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
  // The login cannot sign in (deactivated, or offboarded).
  const [loginClosed, setLoginClosed] = useState(false)
  const [permissions, setPermissions] = useState<UserPermissions | null>(null)
  const [permissionsLoading, setPermissionsLoading] = useState(true)

  const [offboardOpen, setOffboardOpen] = useState(false)
  const [offboardReason, setOffboardReason] = useState('')
  const [offboardSubmitting, setOffboardSubmitting] = useState(false)
  const [offboardError, setOffboardError] = useState<string | null>(null)

  // The viewer: may they offboard, and is this their own account?
  const { user } = useAuth()
  const { hasPermission, isLoading: viewerLoading } = usePermissions()
  const viewerKnown = !viewerLoading && !!user
  const refusal = viewerKnown
    ? offboardRule({
        canOffboard: hasPermission(MODULES.ACCESS_MANAGEMENT as string, ACTIONS.UPDATE as string),
        viewingSelf: user?.id === userId,
      })
    : null

  const loadPermissions = useCallback(async () => {
    setPermissionsLoading(true)
    try {
      const res = await getUserPermissions(userId)
      if (res.success && res.data) {
        setPermissions(res.data)
        setLoginClosed(res.data.user.banned)
      }
    } finally {
      setPermissionsLoading(false)
    }
  }, [userId])

  useEffect(() => {
    void loadPermissions()
  }, [loadPermissions])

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
      setOffboardOpen(false)
      setOffboardReason('')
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
                    <TagBadge key={b.id} label={b.name} className="text-xs">
                      {b.name}
                    </TagBadge>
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
            signed out everywhere and cannot sign in again, and their staff record is archived. You
            will be asked why; the reason is kept in the audit log.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {loginClosed ? (
            <p className="text-sm text-muted-foreground">
              Their login is deactivated, so they cannot sign in.
            </p>
          ) : null}
          <Button
            variant="destructive"
            onClick={() => {
              setOffboardError(null)
              setOffboardOpen(true)
            }}
            disabled={!viewerKnown || refusal !== null}
          >
            <ShieldOff className="mr-2 h-4 w-4" aria-hidden="true" />
            Offboard staff member
          </Button>
          {refusal ? <p className="text-xs font-medium text-muted-foreground">{refusal}</p> : null}
        </CardContent>
      </Card>

      <Dialog
        open={offboardOpen}
        onOpenChange={(open) => {
          if (offboardSubmitting) return
          setOffboardOpen(open)
          if (!open) {
            setOffboardReason('')
            setOffboardError(null)
          }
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
              in again, and their staff record is archived. This cannot be undone from the HR app.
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
            <Button
              variant="outline"
              onClick={() => {
                setOffboardOpen(false)
                setOffboardReason('')
                setOffboardError(null)
              }}
              disabled={offboardSubmitting}
            >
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
