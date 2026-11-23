/**
 * What the permission-matrix screens show for one role in one app (P1-24).
 *
 * The Team-app matrix used to fill its ticks from the PORTAL's grants when the role had no
 * Team-app rows ("inherited"), so a Doctor looked as if the Team app gave appointments, patients
 * and X-rays. The view now only reports what it is given: the effective set the route resolved for
 * the app asked about, the role's apps and the bundles that apply there. Pure; no database.
 */
import { describe, expect, it } from 'vitest'
import { applicableBundleCount, buildRoleMatrixView } from '../../src/lib/role-matrix-view'

const ALL = [
  { id: 'p1', module: 'dashboard', action: 'read', description: null },
  { id: 'p2', module: 'appointments', action: 'read', description: 'View appointments' },
  { id: 'p3', module: 'patients', action: 'read', description: null },
  { id: 'p4', module: 'xrays', action: 'read', description: null },
  { id: 'p5', module: 'my_payslips', action: 'read', description: null },
  { id: 'p6', module: 'labs', action: 'update', description: null },
]

function view(overrides: Partial<Parameters<typeof buildRoleMatrixView>[0]> = {}) {
  return buildRoleMatrixView({
    roleId: 'doctor',
    scope: 'pwa',
    allPermissions: ALL,
    matrixRowCount: 0,
    effective: new Set(['dashboard:read']),
    roleScopes: ['portal'],
    bundleCount: 1,
    isSystem: true,
    ...overrides,
  })
}

describe('buildRoleMatrixView', () => {
  it('a Team-app view with no rows is `bundle`, never `inherited`', () => {
    const v = view({ matrixRowCount: 0 })
    expect(v.mode).toBe('bundle')
    expect(JSON.stringify(v)).not.toMatch(/inherited/i)
  })

  it('a role with rows for that app is in matrix mode', () => {
    expect(view({ matrixRowCount: 3 }).mode).toBe('matrix')
  })

  it('the granted set is exactly the effective set passed in', () => {
    const effective = new Set(['dashboard:read', 'my_payslips:read', 'labs:update'])
    const v = view({ effective })
    const granted = v.permissions.filter((p) => p.granted).map((p) => `${p.module}:${p.action}`)
    expect(new Set(granted)).toEqual(effective)
    // Every known permission is listed once, with its id and description, granted or not.
    expect(v.permissions.map((p) => p.id)).toEqual(ALL.map((p) => p.id))
    expect(v.permissions[1]).toEqual({
      id: 'p2',
      module: 'appointments',
      action: 'read',
      description: 'View appointments',
      granted: false,
    })
  })

  it('an empty effective set grants nothing', () => {
    expect(view({ effective: new Set() }).permissions.some((p) => p.granted)).toBe(false)
  })

  it("a doctor's Team-app view has appAccess false", () => {
    const v = view({ roleScopes: ['portal'], scope: 'pwa' })
    expect(v.appAccess).toBe(false)
    expect(v.roleScopes).toEqual(['portal'])
  })

  it('a role that holds the app has appAccess true', () => {
    expect(view({ roleId: 'receptionist', roleScopes: ['portal', 'pwa'] }).appAccess).toBe(true)
    expect(view({ roleId: 'hr_admin', roleScopes: ['hr'], scope: 'hr' }).appAccess).toBe(true)
  })

  it('reports the role, the app, the bundle count and whether the role is built in', () => {
    const v = view({ roleId: 'cleaner', scope: 'portal', bundleCount: 4, isSystem: false })
    expect(v).toMatchObject({ roleId: 'cleaner', scope: 'portal', bundleCount: 4, isSystem: false })
  })
})

describe('applicableBundleCount', () => {
  it('bundleCount counts only the bundles that apply to that app', () => {
    const scopes = ['portal', 'portal', 'all', 'pwa', 'hr']
    // Team app: its own bundles and the 'all' ones — never the portal's.
    expect(applicableBundleCount(scopes, 'pwa')).toBe(2)
    // Portal: the portal's and the 'all' ones.
    expect(applicableBundleCount(scopes, 'portal')).toBe(3)
    // HR app: its own, the portal's (it still inherits them) and the 'all' ones.
    expect(applicableBundleCount(scopes, 'hr')).toBe(4)
    expect(applicableBundleCount([], 'pwa')).toBe(0)
  })
})
