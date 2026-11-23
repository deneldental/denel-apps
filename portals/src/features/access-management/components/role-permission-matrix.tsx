import {
  builtInRoleWarning,
  discardMatrixChanges,
  humaniseModuleName,
  joinAppNames,
  MATRIX_ROLE_CHANGED,
  MODULES,
  matrixAppName,
  matrixSaveConfirmation,
  returnToBundlesConfirmation,
  roleLabel,
} from '@denel/rbac'
import { Info, Loader2, RotateCcw, Save, ShieldCheck } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { ConfirmDiscardDialog } from '@/shared/components/confirm-discard-dialog'
import { Badge } from '@/shared/components/ui/badge'
import { Button } from '@/shared/components/ui/button'
import { Checkbox } from '@/shared/components/ui/checkbox'
import { Skeleton } from '@/shared/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/components/ui/tabs'
import { useConfirm } from '@/shared/hooks/use-confirm'

// Read/Write-per-module editor for a role's permission matrix in one app (portal, Team app or
// HR app). The same screen lives in the HR app's Access Management; every change is made in both,
// and tests/unit/matrix-screens-in-sync.test.ts fails when the two drift. Administrator is left
// out (it always has full access).
//
// A role follows its bundles in an app until it has matrix rows there; saving the matrix replaces
// the bundles for that app (asked first), and Return to bundles deletes the rows again. Ticks that are
// not saved are not thrown away by a click on another role's tab: it asks first, and the browser asks
// before the page is left (UX-11).

// ── Types ──────────────────────────────────────────────────────────────────────

type MatrixScope = 'portal' | 'pwa' | 'hr'

interface PermissionRow {
  id: string
  module: string
  action: string
  description: string | null
  granted: boolean
}

interface MatrixData {
  roleId: string
  scope: MatrixScope
  mode: 'matrix' | 'bundle'
  appAccess: boolean
  roleScopes: string[]
  bundleCount: number
  isSystem: boolean
  permissions: PermissionRow[]
}

/** The answer as it may arrive — including from a server or a page older than this screen. */
type RawMatrixData = Partial<Omit<MatrixData, 'mode'>> & { mode?: string }

interface RoleOption {
  id: string
  name: string
}

/**
 * Replace a role's matrix for an app. `permissions` are "module:action" strings. `expectedMode` is
 * the mode the page was loaded in: when the role has been moved on or off the matrix since, the
 * server saves nothing and answers 409 `ROLE_CHANGED`.
 */
function setRolePermissions(
  roleId: string,
  scope: MatrixScope,
  permissions: string[],
  expectedMode: 'matrix' | 'bundle'
) {
  return api.put(`/api/roles/${roleId}/permissions?scope=${scope}`, { permissions, expectedMode })
}

// ── Module grouping ────────────────────────────────────────────────────────────

const MODULE_GROUPS: { label: string; modules: string[] }[] = [
  {
    label: 'Clinical',
    modules: ['patients', 'medical_records', 'ortho_consent', 'insurance', 'xrays', 'labs'],
  },
  { label: 'Appointments', modules: ['appointments'] },
  {
    label: 'Finance',
    modules: [
      'payments',
      'estimates',
      'payment_plans',
      'expenses',
      'financial_records',
      'ledger_adjustments',
      'accounts',
      'journal_entries',
      'credit_notes',
      'bills',
      'suppliers',
      'specialists',
      'commissions',
      'tax_calculations',
    ],
  },
  {
    label: 'HR & Staff',
    modules: ['staff', 'staff_requests', 'staff_training', 'staff_performance', 'payroll'],
  },
  { label: 'Inventory', modules: ['inventory', 'products'] },
  { label: 'Communications', modules: ['messaging', 'sms'] },
  { label: 'Compliance & Reports', modules: ['compliance', 'reports', 'analytics'] },
  {
    label: 'System',
    modules: [
      'dashboard',
      'settings',
      'users',
      'audit_logs',
      'integrations',
      'sync',
      'data_inject',
    ],
  },
]

// Team-app module catalog — derived from actual routes in team/src/pages/.
// Excludes Finance, Inventory, Compliance, System-admin surfaces that have no Team-app UI.
export const PWA_MODULE_GROUPS: { label: string; modules: string[] }[] = [
  {
    label: 'Staff Hub',
    // Self-service tab gates (MY_* in @denel/rbac). The admin payroll /
    // staff_* modules are deliberately absent: the Team app has no admin
    // surface, and the staff-administration APIs refuse Team-app sessions.
    modules: ['dashboard', 'my_requests', 'messaging', 'my_training', 'my_payslips'],
  },
  {
    label: 'Clinical',
    modules: ['appointments', 'patients', 'medical_records', 'xrays', 'labs'],
  },
]

export const PWA_MODULE_LABELS: Record<string, string> = {
  dashboard: 'Home / Dashboard',
  my_requests: 'Requests',
  messaging: 'Memos / Messaging',
  my_training: 'Training',
  my_payslips: 'Payslips',
  appointments: 'Appointments (Doctor)',
  patients: 'Patient Search (Doctor)',
  medical_records: 'Quick Notes (Doctor)',
  xrays: 'X-rays (Doctor)',
  labs: 'Lab Jobs',
}

const MODULE_LABELS: Record<string, string> = {
  patients: 'Patients',
  medical_records: 'Medical Records',
  ortho_consent: 'Ortho Consent',
  insurance: 'Insurance',
  xrays: 'X-rays',
  labs: 'Labs',
  appointments: 'Appointments',
  payments: 'Payments',
  estimates: 'Estimates',
  payment_plans: 'Payment Plans',
  expenses: 'Expenses',
  financial_records: 'Financial Records',
  ledger_adjustments: 'Ledger Adjustments',
  accounts: 'Accounts',
  journal_entries: 'Journal Entries',
  credit_notes: 'Credit Notes',
  bills: 'Bills',
  suppliers: 'Suppliers',
  specialists: 'Specialists',
  commissions: 'Commissions',
  tax_calculations: 'Tax Calculations',
  staff: 'Staff',
  staff_requests: 'Staff Requests',
  staff_training: 'Training',
  staff_performance: 'Performance',
  payroll: 'Payroll',
  inventory: 'Inventory',
  products: 'Products',
  messaging: 'Messaging',
  sms: 'SMS',
  compliance: 'Compliance',
  reports: 'Reports',
  analytics: 'Analytics',
  dashboard: 'Dashboard',
  settings: 'Settings',
  users: 'Users',
  audit_logs: 'Audit Logs',
  integrations: 'Integrations',
  sync: 'Data Sync',
  data_inject: 'Data Inject',
}

const MATRIX_TITLES: Record<MatrixScope, string> = {
  portal: 'Portal permission matrix',
  pwa: 'Team app permission matrix',
  hr: 'HR app permission matrix',
}

// The Team app's self-service modules: outside the Team app they are listed only when granted.
const TEAM_SELF_SERVICE_MODULES: readonly string[] = [
  MODULES.MY_REQUESTS,
  MODULES.MY_TRAINING,
  MODULES.MY_PAYSLIPS,
]

// Write actions — if any of these are granted, the write cell is checked.
const WRITE_ACTIONS = ['create', 'update', 'delete']

// Modules that only have read (no write concept).
const READ_ONLY_MODULES = new Set(['analytics', 'audit_logs', 'dashboard'])

// ── Helpers ────────────────────────────────────────────────────────────────────

function buildGrantMap(perms: PermissionRow[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>()
  for (const p of perms) {
    if (!map.has(p.module)) map.set(p.module, new Set())
    if (p.granted) map.get(p.module)?.add(p.action)
  }
  return map
}

function collectGrantedPairs(
  grantMap: Map<string, Set<string>>,
  allPerms: PermissionRow[]
): string[] {
  const result: string[] = []
  for (const p of allPerms) {
    const actions = grantMap.get(p.module)
    if (actions?.has(p.action)) result.push(`${p.module}:${p.action}`)
  }
  return result
}

/**
 * The named groups, then "Other": the modules the answer lists that no group names. Save sends
 * every ticked pair, so a granted module off screen would be saved — and counted in the
 * confirmation — without the administrator seeing it or being able to untick it.
 *
 * The Team app has no screen for the modules outside its groups, so there one is listed only while
 * it holds a grant (shown so it can be removed). In the portal and the HR app every ungrouped
 * module is listed, except the Team app's self-service modules, which also appear only when
 * granted. A grant is read from the answer as loaded, so a row does not vanish when unticked.
 */
function withOtherGroup(
  groups: { label: string; modules: string[] }[],
  permissions: PermissionRow[],
  scope: MatrixScope
): { label: string; modules: string[] }[] {
  const named = new Set(groups.flatMap((g) => g.modules))
  const granted = new Set(permissions.filter((p) => p.granted).map((p) => p.module))
  const onlyWhenGranted = (m: string) => scope === 'pwa' || TEAM_SELF_SERVICE_MODULES.includes(m)
  const other = [...new Set(permissions.map((p) => p.module))]
    .filter((m) => !named.has(m) && (!onlyWhenGranted(m) || granted.has(m)))
    .sort()
  return other.length > 0 ? [...groups, { label: 'Other', modules: other }] : groups
}

function normaliseMatrixData(raw: RawMatrixData, roleId: string, scope: MatrixScope): MatrixData {
  return {
    roleId,
    scope,
    // Only 'matrix' means the role follows a matrix here. Any other answer — a mode this
    // screen does not know, from an older server or a page left open across an update — is
    // read as bundles.
    mode: raw.mode === 'matrix' ? 'matrix' : 'bundle',
    appAccess: raw.appAccess !== false,
    roleScopes: Array.isArray(raw.roleScopes) ? raw.roleScopes : [],
    bundleCount: typeof raw.bundleCount === 'number' ? raw.bundleCount : 0,
    isSystem: raw.isSystem === true,
    permissions: Array.isArray(raw.permissions) ? raw.permissions : [],
  }
}

/** What the screen says instead of a grid when the role does not sign in to this app. */
function noAppExplanation(roleName: string, data: MatrixData): string {
  const apps = joinAppNames(data.roleScopes)
  return [
    `${roleName} does not use ${matrixAppName(data.scope)}.`,
    apps ? `It signs in to ${apps}.` : 'It does not sign in to any app.',
    'Nothing is granted there.',
    data.isSystem ? 'Its apps are fixed.' : 'Turn the app on under Roles to give it access.',
  ].join(' ')
}

/** One line under the badges: where the ticks come from, and what Save would do. */
function modeHint(roleName: string, data: MatrixData): string {
  const inApp = `in ${matrixAppName(data.scope)}`
  // A matrix saved on a built-in role does not last (seed-rbac clears it on every deploy): said here,
  // so "Follows this matrix" never reads as permanent. A role the clinic made keeps its matrix.
  const warning = data.isSystem ? ` ${builtInRoleWarning(roleName)}` : ''
  if (data.mode === 'matrix') {
    return `${roleName} follows this matrix ${inApp}; its permission bundles do not apply here. Change a tick and press Save changes, or use Return to bundles.${warning}`
  }
  if (data.bundleCount === 0) {
    return `${roleName} has no permission bundles that apply ${inApp}, so nothing is ticked. Tick what it needs and press Save changes.${warning}`
  }
  const bundles =
    data.bundleCount === 1
      ? '1 permission bundle gives'
      : `${data.bundleCount} permission bundles give`
  return `The ticks show what ${roleName}'s ${bundles} ${inApp}. Change a tick and press Save changes to use this matrix instead.${warning}`
}

// ── MatrixEditor ───────────────────────────────────────────────────────────────

function MatrixEditor({
  roleId,
  roleName,
  data,
  onSaved,
  onDirtyChange,
}: {
  roleId: string
  roleName: string
  data: MatrixData
  onSaved: () => void
  /** Told whenever the ticks differ from what was saved, so the screen can ask before they are lost. */
  onDirtyChange: (dirty: boolean) => void
}) {
  const { confirm, confirmDialog } = useConfirm()
  const [grantMap, setGrantMap] = useState<Map<string, Set<string>>>(() =>
    buildGrantMap(data.permissions)
  )
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  // Unsaved means the ticks differ from what was loaded: a tick put back is no change.
  const dirty = useMemo(() => {
    const now = collectGrantedPairs(grantMap, data.permissions)
    const loaded = new Set(collectGrantedPairs(buildGrantMap(data.permissions), data.permissions))
    return now.length !== loaded.size || now.some((p) => !loaded.has(p))
  }, [grantMap, data.permissions])

  // Start again from the server's answer whenever it is (re)loaded.
  useEffect(() => {
    setGrantMap(buildGrantMap(data.permissions))
    setNotice(null)
  }, [data])

  // The screen above asks before this editor goes away with ticks that were not saved.
  useEffect(() => {
    onDirtyChange(dirty)
    return () => onDirtyChange(false)
  }, [dirty, onDirtyChange])

  function isReadGranted(module: string) {
    return grantMap.get(module)?.has('read') ?? false
  }
  function isWriteGranted(module: string) {
    const actions = grantMap.get(module)
    return WRITE_ACTIONS.some((a) => actions?.has(a))
  }

  function toggle(module: string, type: 'read' | 'write') {
    setNotice(null)
    setGrantMap((prev) => {
      const next = new Map(prev)
      const cur = new Set(next.get(module) ?? [])

      if (type === 'read') {
        if (cur.has('read')) {
          // Turning read off: also clear all write actions
          cur.delete('read')
          for (const a of WRITE_ACTIONS) cur.delete(a)
        } else {
          cur.add('read')
        }
      } else {
        // Toggle write = toggle all write actions together
        const anyWrite = WRITE_ACTIONS.some((a) => cur.has(a))
        if (anyWrite) {
          for (const a of WRITE_ACTIONS) cur.delete(a)
        } else {
          // Only add write actions that actually exist as permissions
          const available = data.permissions.filter(
            (p) => p.module === module && WRITE_ACTIONS.includes(p.action)
          )
          for (const p of available) cur.add(p.action)
        }
      }

      next.set(module, cur)
      return next
    })
  }

  async function handleSave() {
    const granted = collectGrantedPairs(grantMap, data.permissions)
    // Saving nothing would quietly put the role back on its bundles (owner, OQ-5b): refused.
    if (granted.length === 0) {
      setNotice(
        data.mode === 'matrix'
          ? 'Tick at least one permission, or use Return to bundles.'
          : 'Tick at least one permission. With nothing ticked, it keeps following its bundles.'
      )
      return
    }
    const before = new Set(collectGrantedPairs(buildGrantMap(data.permissions), data.permissions))
    const c = matrixSaveConfirmation({
      roleName,
      mode: data.mode,
      scope: data.scope,
      bundleCount: data.bundleCount,
      ticked: granted.length,
      added: granted.filter((p) => !before.has(p)).length,
      removed: [...before].filter((p) => !granted.includes(p)).length,
      isSystem: data.isSystem,
      appAccess: data.appAccess,
    })
    if (c && !(await confirm(c))) return
    setNotice(null)
    setSaving(true)
    // The mode this page loaded: if the role was moved on or off the matrix since, the server saves
    // nothing (409 ROLE_CHANGED) and the role is reloaded, so the question can be asked again.
    const res = await setRolePermissions(roleId, data.scope, granted, data.mode)
    setSaving(false)
    if (res.success) {
      toast.success(`${roleName}'s permissions are saved.`)
      onSaved()
    } else if (res.code === 'ROLE_CHANGED') {
      toast.error(res.error ?? MATRIX_ROLE_CHANGED)
      onSaved()
    } else {
      toast.error(res.error ?? 'Could not save the permissions. Try again.')
    }
  }

  async function handleReturnToBundles() {
    const c = returnToBundlesConfirmation({
      roleName,
      scope: data.scope,
      bundleCount: data.bundleCount,
    })
    if (!(await confirm(c))) return
    setNotice(null)
    setSaving(true)
    const res = await setRolePermissions(roleId, data.scope, [], 'matrix')
    setSaving(false)
    if (res.success) {
      toast.success(`${roleName} follows its bundles again.`)
      onSaved()
    } else if (res.code === 'ROLE_CHANGED') {
      toast.error(res.error ?? MATRIX_ROLE_CHANGED)
      onSaved()
    } else {
      toast.error(res.error ?? 'Could not return to the bundles. Try again.')
    }
  }

  if (!data.appAccess) {
    return (
      <div className="flex items-start gap-2.5 rounded-md border bg-muted/30 px-4 py-3 text-sm">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <p>{noAppExplanation(roleName, data)}</p>
      </div>
    )
  }

  // Determine which modules appear in the data
  const availableModules = new Set(data.permissions.map((p) => p.module))
  const groups = withOtherGroup(
    data.scope === 'pwa' ? PWA_MODULE_GROUPS : MODULE_GROUPS,
    data.permissions,
    data.scope
  )
  const labelMap = data.scope === 'pwa' ? PWA_MODULE_LABELS : MODULE_LABELS

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {data.mode === 'matrix' ? (
            <Badge variant="default" className="bg-emerald-700 hover:bg-emerald-700 text-xs">
              Follows this matrix
            </Badge>
          ) : (
            <Badge variant="secondary" className="text-xs">
              Follows its bundles
            </Badge>
          )}
          {dirty && (
            <Badge
              variant="outline"
              className="text-xs text-amber-700 dark:text-amber-400 border-amber-300"
            >
              Unsaved changes
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data.mode === 'matrix' && (
            <Button size="sm" variant="outline" onClick={handleReturnToBundles} disabled={saving}>
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              Return to bundles
            </Button>
          )}
          <Button size="sm" onClick={handleSave} disabled={saving || !dirty}>
            {saving ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Save className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            )}
            Save changes
          </Button>
        </div>
      </div>

      <div className="space-y-1">
        <p className="text-xs text-muted-foreground">{modeHint(roleName, data)}</p>
        <p role="status" aria-live="polite" className="text-sm font-medium text-destructive-text">
          {notice}
        </p>
      </div>

      <div className="rounded-lg border overflow-hidden">
        {/* Header row */}
        <div className="grid grid-cols-[1fr_72px_72px] bg-muted/50 border-b px-4 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <span>Module</span>
          <span className="text-center">Read</span>
          <span className="text-center">Write</span>
        </div>

        {groups.map((group) => {
          const groupModules = group.modules.filter((m) => availableModules.has(m))
          if (groupModules.length === 0) return null
          return (
            <div key={group.label}>
              {/* Group header */}
              <div className="bg-muted/20 border-b border-t px-4 py-1.5">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                  {group.label}
                </span>
              </div>
              {groupModules.map((mod) => {
                const label = labelMap[mod] ?? humaniseModuleName(mod)
                const readOn = isReadGranted(mod)
                const writeOn = isWriteGranted(mod)
                const readOnly = READ_ONLY_MODULES.has(mod)
                const hasWritePerms = data.permissions.some(
                  (p) => p.module === mod && WRITE_ACTIONS.includes(p.action)
                )
                const writeWhy = !readOn ? 'tick Read first' : ''
                return (
                  <div
                    key={mod}
                    data-matrix-row={mod}
                    className="grid grid-cols-[1fr_72px_72px] items-center px-4 py-2.5 border-b last:border-b-0 hover:bg-muted/10 transition-colors"
                  >
                    <span className="text-sm font-medium pl-2 break-words">{label}</span>
                    <div className="flex justify-center">
                      <Checkbox
                        checked={readOn}
                        disabled={saving}
                        onCheckedChange={() => toggle(mod, 'read')}
                        aria-label={`${label}: Read`}
                      />
                    </div>
                    <div className="flex flex-col items-center gap-0.5">
                      {readOnly || !hasWritePerms ? (
                        <>
                          <Checkbox
                            checked={false}
                            disabled
                            aria-label={`${label}: Write (this module can only be read)`}
                          />
                          {/* A disabled box shows no tooltip: the reason is written under it. */}
                          <span
                            aria-hidden="true"
                            className="text-[10px] leading-tight text-muted-foreground"
                          >
                            Read only
                          </span>
                        </>
                      ) : (
                        <>
                          <Checkbox
                            checked={writeOn}
                            disabled={saving || !readOn}
                            onCheckedChange={() => toggle(mod, 'write')}
                            aria-label={
                              writeWhy ? `${label}: Write (${writeWhy})` : `${label}: Write`
                            }
                            className={!readOn ? 'opacity-30' : ''}
                          />
                          {!readOn ? (
                            <span
                              aria-hidden="true"
                              className="text-[10px] leading-tight text-muted-foreground"
                            >
                              Needs Read
                            </span>
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>
      {confirmDialog}
    </div>
  )
}

// ── RolePermissionMatrix ───────────────────────────────────────────────────────

export function RolePermissionMatrix({
  roles,
  scope = 'portal',
}: {
  roles: RoleOption[]
  scope?: MatrixScope
}) {
  const editableRoles = roles.filter((r) => r.id !== 'admin')
  const [activeRole, setActiveRole] = useState<string>(editableRoles[0]?.id ?? '')
  const [matrixData, setMatrixData] = useState<Record<string, MatrixData>>({})
  const [failed, setFailed] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(false)
  // Ticks on the open role that are not saved, and the tab the person clicked while they were.
  const [editorDirty, setEditorDirty] = useState(false)
  const [askedRole, setAskedRole] = useState<string | null>(null)

  const fetchRole = useCallback(
    async (roleId: string) => {
      setLoading(true)
      const res = await api.get<RawMatrixData>(`/api/roles/${roleId}/permissions?scope=${scope}`)
      if (res.success && res.data) {
        const data = normaliseMatrixData(res.data, roleId, scope)
        setMatrixData((prev) => ({ ...prev, [roleId]: data }))
        setFailed((prev) => ({ ...prev, [roleId]: false }))
      } else {
        setFailed((prev) => ({ ...prev, [roleId]: true }))
      }
      setLoading(false)
    },
    [scope]
  )

  const loadRole = useCallback(
    (roleId: string) => {
      if (matrixData[roleId]) return
      void fetchRole(roleId)
    },
    [matrixData, fetchRole]
  )

  useEffect(() => {
    if (activeRole) loadRole(activeRole)
  }, [activeRole, loadRole])

  // Leaving the page with ticks that are not saved: the browser asks.
  useEffect(() => {
    if (!editorDirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [editorDirty])

  function handleTabChange(next: string) {
    if (next === activeRole) return
    if (editorDirty) {
      setAskedRole(next)
      return
    }
    setActiveRole(next)
  }

  function keepEditing() {
    setAskedRole(null)
  }

  function discardAndSwitch() {
    if (askedRole) {
      setEditorDirty(false)
      setActiveRole(askedRole)
    }
    setAskedRole(null)
  }

  function handleSaved() {
    // Go straight to fetchRole (bypassing loadRole's cache guard) — loadRole
    // closes over the pre-update `matrixData`, so calling it right after
    // scheduling the cache-delete below would still see the stale, un-deleted
    // entry and skip the refetch.
    setMatrixData((prev) => {
      const next = { ...prev }
      delete next[activeRole]
      return next
    })
    void fetchRole(activeRole)
  }

  if (editableRoles.length === 0) return null

  const leaving = editableRoles.find((r) => r.id === activeRole)
  const discardQuestion = discardMatrixChanges(
    leaving ? roleLabel(leaving.id, leaving.name) : 'this role'
  )

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2">
        <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div>
          <h2 className="text-base font-semibold">{MATRIX_TITLES[scope]}</h2>
          <p className="text-xs text-muted-foreground">
            What each role can do in {matrixAppName(scope)}. The Administrator always has full
            access.
          </p>
        </div>
      </div>

      <Tabs value={activeRole} onValueChange={handleTabChange}>
        <TabsList className="h-auto flex-wrap justify-start">
          {editableRoles.map((r) => (
            <TabsTrigger key={r.id} value={r.id}>
              {roleLabel(r.id, r.name)}
            </TabsTrigger>
          ))}
        </TabsList>

        {editableRoles.map((r) => (
          <TabsContent key={r.id} value={r.id} className="mt-4">
            {loading && !matrixData[r.id] ? (
              <div className="space-y-2">
                {Array.from({ length: 8 }).map((_, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length (8) decorative skeleton, never reordered
                  <Skeleton key={`sk-${r.id}-${i}`} className="h-10 w-full rounded" />
                ))}
              </div>
            ) : matrixData[r.id] ? (
              <MatrixEditor
                roleId={r.id}
                roleName={roleLabel(r.id, r.name)}
                data={matrixData[r.id]}
                onSaved={handleSaved}
                onDirtyChange={setEditorDirty}
              />
            ) : failed[r.id] ? (
              <div className="flex flex-wrap items-center gap-3 rounded-md border px-4 py-3 text-sm">
                <span>Could not load {roleLabel(r.id, r.name)}'s permissions.</span>
                <Button size="sm" variant="outline" onClick={() => void fetchRole(r.id)}>
                  Try again
                </Button>
              </div>
            ) : null}
          </TabsContent>
        ))}
      </Tabs>

      <ConfirmDiscardDialog
        open={askedRole !== null}
        title={discardQuestion.title}
        description={discardQuestion.description}
        confirmLabel={discardQuestion.confirmLabel}
        cancelLabel={discardQuestion.cancelLabel}
        onConfirm={discardAndSwitch}
        onCancel={keepEditing}
      />
    </div>
  )
}
