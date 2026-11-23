/**
 * The words the permission-matrix screens (HR app and portal) show before a Save (P1-26).
 *
 * A Save on the matrix used to be one click: it silently moved the role off its bundles for that
 * app. `matrixSaveConfirmation` (in @denel/rbac, read by both screens) now says what it replaces
 * and asks first; `returnToBundlesConfirmation` asks before the way back. `packages/rbac` has no
 * test runner of its own, so its copy is tested here, like the rest of the package.
 */
import {
  builtInRoleWarning,
  discardMatrixChanges,
  humaniseModuleName,
  joinAppNames,
  matrixAppName,
  matrixSaveConfirmation,
  returnToBundlesConfirmation,
} from '@denel/rbac'
import { describe, expect, it } from 'vitest'

type Facts = Parameters<typeof matrixSaveConfirmation>[0]

function facts(overrides: Partial<Facts> = {}): Facts {
  return {
    roleName: 'Receptionist',
    mode: 'bundle',
    scope: 'pwa',
    bundleCount: 2,
    ticked: 5,
    added: 1,
    removed: 2,
    isSystem: false,
    appAccess: true,
    ...overrides,
  }
}

function confirmation(overrides: Partial<Facts> = {}) {
  const c = matrixSaveConfirmation(facts(overrides))
  if (!c) throw new Error('expected a confirmation')
  return c
}

describe('matrixSaveConfirmation', () => {
  it('null when the role is already in matrix mode', () => {
    expect(matrixSaveConfirmation(facts({ mode: 'matrix' }))).toBeNull()
    expect(matrixSaveConfirmation(facts({ mode: 'matrix', isSystem: true }))).toBeNull()
  })

  it('the whole text of a typical save, word for word', () => {
    expect(confirmation()).toEqual({
      title: 'Switch Receptionist from bundles to the matrix?',
      description:
        'Today Receptionist gets its access in the Team app from 2 permission bundles. ' +
        'Saving replaces that with exactly the 5 permissions ticked here (1 added, 2 removed). ' +
        'The bundles stay attached but stop applying to Receptionist in the Team app, so later ' +
        'changes to them will not reach Receptionist. It takes effect straight away for everyone ' +
        'with this role. You can undo it with Return to bundles.',
      // The bundles stay attached, so the button does not say they are replaced (UX-32).
      confirmLabel: 'Use the matrix',
      tone: 'default',
      itemName: 'Receptionist in the Team app',
    })
    expect(confirmation().confirmLabel).not.toMatch(/replace/i)
  })

  it('bundle count is singular and plural, and the zero-bundle branch', () => {
    expect(confirmation({ bundleCount: 1 }).description).toContain('from 1 permission bundle.')
    expect(confirmation({ bundleCount: 3 }).description).toContain('from 3 permission bundles.')
    expect(confirmation({ ticked: 1 }).description).toContain('exactly the 1 permission ticked')

    const none = confirmation({ roleName: 'Cleaner', scope: 'portal', bundleCount: 0, ticked: 3 })
    // Per app, in the words Return to bundles uses: a role can have bundles elsewhere.
    expect(none.description).toBe(
      'Cleaner has no permission bundles that apply in the portal, so saving gives it its first ' +
        'access there. It gets exactly the 3 permissions ticked here. It takes effect straight ' +
        'away for everyone with this role. You can undo it with Return to bundles.'
    )
    expect(none.description).not.toContain('has no bundles,')
    expect(none.description).not.toContain('Today')
    expect(none.description).not.toContain('stay attached')
  })

  it('says the role, the app and the K / A / R figures', () => {
    const c = confirmation({
      roleName: 'Lab Technician',
      scope: 'hr',
      ticked: 12,
      added: 4,
      removed: 7,
    })
    expect(c.title).toBe('Switch Lab Technician from bundles to the matrix?')
    expect(c.description).toContain('Today Lab Technician gets its access in the HR app')
    expect(c.description).toContain('exactly the 12 permissions ticked here (4 added, 7 removed)')
    expect(c.description).toContain('stop applying to Lab Technician in the HR app')
    expect(c.itemName).toBe('Lab Technician in the HR app')
    expect(confirmation({ scope: 'portal' }).description).toContain('access in the portal from')
  })

  it('the built-in warning appears only for a built-in role', () => {
    const warning =
      'Doctor is a built-in role: the next system update puts it back on its bundles and ' +
      'discards this matrix.'
    // The same sentence the matrix page shows under its badges (UX-32): one wording.
    expect(builtInRoleWarning('Doctor')).toBe(warning)
    const builtIn = confirmation({ roleName: 'Doctor', scope: 'portal', isSystem: true })
    expect(builtIn.description).toContain(warning)
    expect(builtIn.description.endsWith(warning)).toBe(true)
    const custom = confirmation({ roleName: 'Doctor', scope: 'portal', isSystem: false })
    expect(custom.description).not.toContain('built-in')
    expect(custom.description).not.toContain('system update')
  })

  it('a role that does not use the app is told the save changes nothing', () => {
    const c = confirmation({ roleName: 'Doctor', appAccess: false })
    expect(c.description).toContain(
      'Doctor does not use the Team app, so this would not change what it can do.'
    )
    expect(c.description).not.toContain('takes effect straight away')
  })

  it("never says 'inherited'", () => {
    for (const mode of ['bundle'] as const) {
      for (const scope of ['portal', 'pwa', 'hr'] as const) {
        for (const bundleCount of [0, 1, 4]) {
          for (const isSystem of [true, false]) {
            for (const appAccess of [true, false]) {
              const c = confirmation({ mode, scope, bundleCount, isSystem, appAccess })
              expect(JSON.stringify(c)).not.toMatch(/inherit/i)
              expect(JSON.stringify(c)).not.toMatch(/\bpwa\b/i)
            }
          }
        }
      }
    }
  })
})

describe('returnToBundlesConfirmation', () => {
  it('asks first, discards the ticks and says what the bundles give back', () => {
    expect(
      returnToBundlesConfirmation({ roleName: 'Receptionist', scope: 'pwa', bundleCount: 2 })
    ).toEqual({
      title: 'Return Receptionist to its bundles?',
      description:
        'The permissions ticked here are discarded. Receptionist gets its access in the Team ' +
        'app from its 2 permission bundles again, straight away for everyone with this role.',
      confirmLabel: 'Return to bundles',
      tone: 'default',
      itemName: 'Receptionist in the Team app',
    })
    expect(
      returnToBundlesConfirmation({ roleName: 'Staff', scope: 'pwa', bundleCount: 1 }).description
    ).toContain('from its 1 permission bundle again')
  })

  it('warns that a role with no bundles there is left with no access', () => {
    const c = returnToBundlesConfirmation({ roleName: 'Cleaner', scope: 'portal', bundleCount: 0 })
    expect(c.description).toBe(
      'The permissions ticked here are discarded. Cleaner has no permission bundles that apply ' +
        'in the portal, so it will have no access there.'
    )
  })
})

// UX-11: a click on another role's tab used to throw away the ticks that had not been saved. The
// matrix now asks first, in the discard dialog's own words ("Discard changes" / "Keep editing").
describe('discardMatrixChanges', () => {
  it('asks about the role being left, and says what is lost', () => {
    expect(discardMatrixChanges('Receptionist')).toEqual({
      title: 'Discard unsaved changes to Receptionist?',
      description:
        'You changed some ticks for Receptionist and have not saved them. If you switch to ' +
        'another role now, those changes are lost.',
      confirmLabel: 'Discard changes',
      cancelLabel: 'Keep editing',
    })
  })

  it('names the role it is given, whatever it is called', () => {
    expect(discardMatrixChanges('Lab Technician').title).toBe(
      'Discard unsaved changes to Lab Technician?'
    )
  })
})

describe('app names', () => {
  it('names each app the way people read it, never by its key', () => {
    expect(matrixAppName('portal')).toBe('the portal')
    expect(matrixAppName('pwa')).toBe('the Team app')
    expect(matrixAppName('hr')).toBe('the HR app')
  })

  it('names a module no screen labels in plain words, in Title Case like the labelled ones (UX-32)', () => {
    expect(humaniseModuleName('access_management')).toBe('Access Management')
    expect(humaniseModuleName('services')).toBe('Services')
    expect(humaniseModuleName('my_payslips')).toBe('My Payslips')
    expect(humaniseModuleName('staff_performance')).toBe('Staff Performance')
    expect(humaniseModuleName('')).toBe('')
  })

  it('writes the modules whose id is an abbreviation the way the matrix does', () => {
    expect(humaniseModuleName('sms')).toBe('SMS')
    expect(humaniseModuleName('xrays')).toBe('X-rays')
    expect(humaniseModuleName('sync')).toBe('Data Sync')
    // What `{}['constructor']` finds is inherited, not a name.
    expect(humaniseModuleName('constructor')).toBe('Constructor')
  })

  it('lists apps in a sentence', () => {
    expect(joinAppNames(['portal'])).toBe('the portal')
    expect(joinAppNames(['pwa', 'portal'])).toBe('the portal and the Team app')
    expect(joinAppNames(['hr', 'pwa', 'portal'])).toBe('the portal, the Team app and the HR app')
    expect(joinAppNames([])).toBe('')
    expect(joinAppNames(['kiosk', 'hr'])).toBe('the HR app')
  })
})
