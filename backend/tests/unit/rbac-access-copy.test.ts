/**
 * The words and small decisions the access screens share, in @denel/rbac (fix batch F2a).
 *
 * The portal and the HR app both show a role's apps, who may offboard whom, why a login cannot sign
 * in, and what a permission is called. Each used to word them itself, so the Roles table said
 * "Pwa" while its own select said "Team app", and the Offboard dialogs did not match. One copy in
 * `@denel/rbac` now, tested here because `packages/rbac` has no test runner of its own.
 */
import {
  ADMINISTRATOR_NOT_CHECKED,
  APP_SCOPE_OPTIONS,
  appScopeLabel,
  BUILT_IN_ROLE_APPS_NOTE,
  BUNDLE_SCOPE_OPTIONS,
  describeActions,
  humaniseActionName,
  LOGIN_SUSPENSION_SENTENCES,
  offboardRule,
  stillCannotSignIn,
} from '@denel/rbac'
import { describe, expect, it } from 'vitest'

describe('appScopeLabel — one name for each app on every screen (UX-10)', () => {
  it('names each app the way people read it, never by its key', () => {
    expect(appScopeLabel('portal')).toBe('Portal')
    expect(appScopeLabel('pwa')).toBe('Team app')
    expect(appScopeLabel('hr')).toBe('HR app')
    expect(appScopeLabel('all')).toBe('All apps')
  })

  it('a key it does not know reads as words, never as an inherited property or a raw key', () => {
    expect(appScopeLabel('kiosk')).toBe('Kiosk')
    expect(appScopeLabel('patient_app')).toBe('Patient App')
    // What `{}['constructor']` finds is inherited, not a name.
    expect(appScopeLabel('constructor')).toBe('Constructor')
    expect(appScopeLabel('toString')).toBe('ToString')
  })

  it('nothing at all reads "No app", not an empty badge', () => {
    expect(appScopeLabel(null)).toBe('No app')
    expect(appScopeLabel(undefined)).toBe('No app')
    expect(appScopeLabel('  ')).toBe('No app')
  })

  it('never says Pwa or PWA for the Team app', () => {
    for (const key of ['pwa', 'PWA', 'Pwa']) {
      expect(appScopeLabel(key)).not.toMatch(/pwa/i)
    }
  })
})

describe('the app pickers (UX-10)', () => {
  it('a role can be given any of the three apps, the HR app included', () => {
    expect(APP_SCOPE_OPTIONS).toEqual([
      { value: 'portal', label: 'Portal' },
      { value: 'pwa', label: 'Team app' },
      { value: 'hr', label: 'HR app' },
    ])
  })

  it('a bundle is for one app or for all of them, in the words of the same map', () => {
    expect(BUNDLE_SCOPE_OPTIONS).toEqual([
      { value: 'portal', label: 'Portal' },
      { value: 'pwa', label: 'Team app' },
      { value: 'all', label: 'All apps' },
    ])
  })

  it('a built-in role’s boxes say why they are switched off, in one sentence for both apps', () => {
    expect(BUILT_IN_ROLE_APPS_NOTE).toBe('Built-in roles keep the apps they come with.')
  })

  it('every option is named by appScopeLabel, so the two cannot drift apart', () => {
    for (const option of [...APP_SCOPE_OPTIONS, ...BUNDLE_SCOPE_OPTIONS]) {
      expect(option.label).toBe(appScopeLabel(option.value))
    }
  })
})

describe('offboardRule — who may offboard, and the reason written beside the button (UX-15)', () => {
  it('is never offered on your own account, and only to an Administrator, with the reason written', () => {
    expect(offboardRule({ canOffboard: true, viewingSelf: true })).toBe(
      'You cannot offboard yourself.'
    )
    expect(offboardRule({ canOffboard: false, viewingSelf: true })).toBe(
      'You cannot offboard yourself.'
    )
    expect(offboardRule({ canOffboard: false, viewingSelf: false })).toBe(
      'Only an Administrator can offboard someone.'
    )
    expect(offboardRule({ canOffboard: true, viewingSelf: false })).toBeNull()
  })
})

describe('humaniseActionName — plain words for what someone can do (UX-23)', () => {
  it('names the four actions the way a clinic reads them', () => {
    expect(humaniseActionName('read')).toBe('View')
    expect(humaniseActionName('create')).toBe('Add')
    expect(humaniseActionName('update')).toBe('Edit')
    expect(humaniseActionName('delete')).toBe('Delete')
  })

  it('an action it does not know reads as words', () => {
    expect(humaniseActionName('export_data')).toBe('Export Data')
    expect(humaniseActionName('approve')).toBe('Approve')
    expect(humaniseActionName('')).toBe('')
    // Inherited properties are not names.
    expect(humaniseActionName('constructor')).toBe('Constructor')
  })
})

describe('describeActions — a module’s actions as one line (UX-23)', () => {
  it('lists each action once, in the same order every time, whatever order they came in', () => {
    expect(describeActions(['update', 'read'])).toBe('View · Edit')
    expect(describeActions(['delete', 'update', 'create', 'read'])).toBe(
      'View · Add · Edit · Delete'
    )
    expect(describeActions(['read', 'read', 'read'])).toBe('View')
  })

  it('an action nobody named follows the four, A to Z', () => {
    expect(describeActions(['export', 'read', 'approve'])).toBe('View · Approve · Export')
  })

  it('nothing is an empty line', () => {
    expect(describeActions([])).toBe('')
  })

  it('never prints an action id', () => {
    expect(describeActions(['read', 'create', 'update', 'delete'])).not.toMatch(
      /\b(read|create|update)\b/
    )
  })
})

describe('the sentences about a login that cannot sign in (UX-21)', () => {
  it('say "deactivated" for a login that cannot sign in until it is reactivated, and "offboarded" for someone who has left', () => {
    expect(LOGIN_SUSPENSION_SENTENCES).toEqual({
      offboarded: 'Already offboarded',
      staffRecord: 'Cannot sign in: the staff record is deactivated',
      specialist: 'Cannot sign in: this specialist is deactivated',
      other: 'Cannot sign in: the login is deactivated',
    })
  })

  it('none of them says suspended, banned or bans', () => {
    for (const sentence of Object.values(LOGIN_SUSPENSION_SENTENCES)) {
      expect(sentence).not.toMatch(/suspend|\bban/i)
    }
  })

  it('an administrator is "not checked", not "bypassed through a short-circuit"', () => {
    expect(ADMINISTRATOR_NOT_CHECKED).toBe(
      'Administrators are not checked: they can do everything.'
    )
    expect(ADMINISTRATOR_NOT_CHECKED).not.toMatch(/bypass|short-circuit/i)
  })
})

describe('stillCannotSignIn — said after reactivating someone whose login stays closed (UX-21)', () => {
  const said = (
    reactivating: 'staff-record' | 'specialist',
    heldBy: 'staff-record' | 'specialist' | 'other' | null
  ) => stillCannotSignIn({ name: 'Ama Owusu', reactivating, heldBy })

  it('a login held by the other record says which record, and where to reactivate it', () => {
    expect(said('staff-record', 'specialist')).toBe(
      'Ama Owusu is active again, but still cannot sign in: their specialist record is inactive. An Administrator can reactivate it in the portal, under Specialists.'
    )
    expect(said('staff-record', 'staff-record')).toBe(
      'Ama Owusu is active again, but still cannot sign in: another staff record with the same login is inactive or deleted.'
    )
    expect(said('specialist', 'staff-record')).toBe(
      'Ama Owusu is active again, but still cannot sign in: their staff record is inactive or deleted. Ask HR to look at it in the HR app.'
    )
  })

  it('a login closed for another reason is deactivated separately, for example when the person was offboarded', () => {
    for (const side of ['staff-record', 'specialist'] as const) {
      expect(said(side, 'other')).toBe(
        'Ama Owusu is active again, but still cannot sign in: their login was deactivated separately, for example when they were offboarded.'
      )
      expect(said(side, null)).toBe(said(side, 'other'))
    }
  })

  it('never says suspended', () => {
    for (const side of ['staff-record', 'specialist'] as const) {
      for (const heldBy of ['staff-record', 'specialist', 'other', null] as const) {
        expect(said(side, heldBy)).not.toMatch(/suspend/i)
      }
    }
  })
})
