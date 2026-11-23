/**
 * lib/login-guard.ts — who may take over, lock out or reach someone's LOGIN (OQ-5a), as one copy for
 * every route that acts on a login through a staff record, a specialist record or a user row
 * (fix batch S1: sec-1, sec-2, sec-9, sec-10).
 *
 * `resolveLoginRoles` is the backend's reading of "what role is this login judged by":
 *   - the RBAC role, or `admin` when Better Auth's own `role` column says so (that column makes
 *     someone an administrator even when `roleId` was never set);
 *   - and, for a login with NO role that an Administrator gave something on purpose (a bundle that is
 *     not the clinic tag's own, or the clinic portal / HR app as a one-off exception), a role that is
 *     not one HR may manage — `ELEVATED_NO_ROLE` — so it is Administrator-only like a Doctor.
 *
 * `refuseLoginAction` is the refusal itself: your own account first (400 `OWN_ACCOUNT`), then
 * whether the caller may manage that login (403 `ADMINISTRATOR_ONLY`).
 *
 * The database is a fake that answers each table with fixed rows and remembers which it was asked.
 */
import {
  canManageLoginOf,
  ELEVATED_NO_ROLE,
  HR_ASSIGNABLE_ROLES,
  LOGIN_ACTION_REFUSALS,
  OWN_ACCOUNT_REFUSALS,
} from '@denel/rbac'
import { getTableName } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import {
  changesContact,
  loginRoleById,
  loginRoleOf,
  refuseLoginAction,
  resolveLoginRole,
  resolveLoginRoles,
} from '../../src/lib/login-guard'

type Rows = Record<string, unknown[]>

function fakeDb(rows: Rows) {
  const asked: string[] = []
  const builder = (table: () => string) => {
    const b = {
      from: (t: Parameters<typeof getTableName>[0]) => {
        const name = getTableName(t)
        asked.push(name)
        table = () => name
        return b
      },
      where: () => b,
      limit: () => b,
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
        return Promise.resolve(rows[table()] ?? []).then(resolve, reject)
      },
    }
    return b
  }
  const db = { select: () => builder(() => '') }
  return { db: db as never, asked }
}

const login = (
  id: string,
  roleId: string | null,
  role: string | null = null
): { id: string; roleId: string | null; role: string | null } => ({ id, roleId, role })

const bundle = (userId: string, grantSource: string) => ({
  userId,
  bundleId: 'bundle_x',
  grantSource,
})
const scope = (userId: string, interfaceScope: string, granted: boolean) => ({
  userId,
  interfaceScope,
  granted,
})

describe('loginRoleOf — the role a login is judged by, from its own row', () => {
  it('is the RBAC role', () => {
    expect(loginRoleOf({ roleId: 'receptionist', role: null })).toBe('receptionist')
    expect(loginRoleOf({ roleId: 'clinic_manager', role: 'user' })).toBe('clinic_manager')
  })

  it('is admin when Better Auth’s role column says so, whatever the RBAC role', () => {
    expect(loginRoleOf({ roleId: null, role: 'admin' })).toBe('admin')
    expect(loginRoleOf({ roleId: 'receptionist', role: 'admin' })).toBe('admin')
  })

  it('is null for no role, and for no login at all', () => {
    expect(loginRoleOf({ roleId: null, role: null })).toBeNull()
    expect(loginRoleOf({ roleId: null, role: 'user' })).toBeNull()
    expect(loginRoleOf(null)).toBeNull()
    expect(loginRoleOf(undefined)).toBeNull()
  })
})

describe('ELEVATED_NO_ROLE', () => {
  it('is a role HR may not manage, and that no real role can be called', () => {
    expect(typeof ELEVATED_NO_ROLE).toBe('string')
    expect(ELEVATED_NO_ROLE.length).toBeGreaterThan(0)
    expect(HR_ASSIGNABLE_ROLES).not.toContain(ELEVATED_NO_ROLE)
    expect(canManageLoginOf(false, ELEVATED_NO_ROLE)).toBe(false)
    expect(canManageLoginOf(true, ELEVATED_NO_ROLE)).toBe(true)
  })
})

describe('resolveLoginRoles — a login with no role that an Administrator gave something on purpose', () => {
  it.each([
    ['a bundle an Administrator granted', { user_bundles: [bundle('u1', 'manual')] }],
    [
      'a bundle of a source nobody knows (fails closed)',
      { user_bundles: [bundle('u1', 'imported')] },
    ],
    [
      'the standard bundle AND a manual one',
      { user_bundles: [bundle('u1', 'auto_position_tag'), bundle('u1', 'manual')] },
    ],
    ['the clinic portal as an exception', { user_scopes: [scope('u1', 'portal', true)] }],
    ['the HR app as an exception', { user_scopes: [scope('u1', 'hr', true)] }],
    [
      'the Team app AND the HR app',
      { user_scopes: [scope('u1', 'pwa', true), scope('u1', 'hr', true)] },
    ],
    [
      'an app of a kind not yet known (fails closed)',
      { user_scopes: [scope('u1', 'reports', true)] },
    ],
  ] as Array<[string, Rows]>)('is Administrator-only: %s', async (_what, rows) => {
    const { db } = fakeDb(rows)
    expect(await resolveLoginRole(db, login('u1', null))).toBe(ELEVATED_NO_ROLE)
  })

  it.each([
    ['nothing else', {}],
    [
      'exactly what HR onboarding writes (the Team app and the clinic tag’s standard bundle)',
      {
        user_bundles: [bundle('u1', 'auto_position_tag')],
        user_scopes: [scope('u1', 'pwa', true)],
      },
    ],
    ['a portal that was revoked', { user_scopes: [scope('u1', 'portal', false)] }],
    ['an HR app that was revoked', { user_scopes: [scope('u1', 'hr', false)] }],
    ['only the Team app', { user_scopes: [scope('u1', 'pwa', true)] }],
  ] as Array<[string, Rows]>)('stays HR’s to manage: %s', async (_what, rows) => {
    const { db } = fakeDb(rows)
    expect(await resolveLoginRole(db, login('u1', null))).toBeNull()
  })

  it('leaves a login whose role is set, or that Better Auth makes an administrator, as it is — without asking about extras', async () => {
    const { db, asked } = fakeDb({
      user_bundles: [bundle('u1', 'manual'), bundle('u2', 'manual')],
      user_scopes: [scope('u1', 'portal', true), scope('u2', 'hr', true)],
    })
    expect(await resolveLoginRole(db, login('u1', 'receptionist'))).toBe('receptionist')
    expect(await resolveLoginRole(db, login('u2', null, 'admin'))).toBe('admin')
    expect(asked).toEqual([])
  })

  it('reads the extras of only the logins with no role, in two look-ups however many there are', async () => {
    const { db, asked } = fakeDb({
      user_bundles: [bundle('u3', 'manual')],
      user_scopes: [scope('u5', 'hr', true), scope('u4', 'pwa', true)],
    })
    const roles = await resolveLoginRoles(db, [
      login('u1', 'doctor'),
      login('u2', null, 'admin'),
      login('u3', null),
      login('u4', null),
      login('u5', null),
      login('u6', null),
    ])

    expect(roles.get('u1')).toBe('doctor')
    expect(roles.get('u2')).toBe('admin')
    expect(roles.get('u3')).toBe(ELEVATED_NO_ROLE)
    expect(roles.get('u4')).toBeNull()
    expect(roles.get('u5')).toBe(ELEVATED_NO_ROLE)
    expect(roles.get('u6')).toBeNull()
    expect(asked).toEqual(['user_bundles', 'user_scopes'])
  })

  it('asks nothing at all when no login lacks a role', async () => {
    const { db, asked } = fakeDb({})
    expect((await resolveLoginRoles(db, [login('u1', 'staff')])).get('u1')).toBe('staff')
    expect((await resolveLoginRoles(db, [])).size).toBe(0)
    expect(asked).toEqual([])
  })

  it('answers null for no login', async () => {
    const { db } = fakeDb({})
    expect(await resolveLoginRole(db, null)).toBeNull()
    expect(await resolveLoginRole(db, undefined)).toBeNull()
  })
})

describe('loginRoleById', () => {
  it('reads the login, then judges it', async () => {
    const { db } = fakeDb({
      user: [{ id: 'u1', roleId: null, role: null }],
      user_scopes: [scope('u1', 'hr', true)],
    })
    expect(await loginRoleById(db, 'u1')).toBe(ELEVATED_NO_ROLE)
  })

  it('is null when there is no such login', async () => {
    const { db } = fakeDb({ user: [] })
    expect(await loginRoleById(db, 'nobody')).toBeNull()
  })
})

describe('changesContact — does an update change the phone number or the e-mail a person signs in and recovers with?', () => {
  const stored = { phone: '0240000001', email: 'ama@clinic.test' }

  it.each([
    ['another phone number', { phone: '0245550100' }],
    ['another e-mail address', { email: 'someone.else@clinic.test' }],
    ['both', { phone: '0245550100', email: 'someone.else@clinic.test' }],
    ['a phone number cleared', { phone: null }],
    ['an e-mail address cleared', { email: null }],
    ['an e-mail address blanked', { email: '' }],
    ['a phone number that only looks like the stored one', { phone: '0240000002' }],
    [
      'the phone number changed with the e-mail echoed back',
      { phone: '0245550100', email: stored.email },
    ],
    [
      'the e-mail changed with the phone echoed back',
      { phone: stored.phone, email: 'x@clinic.test' },
    ],
  ] as Array<[string, Record<string, unknown>]>)('is a change: %s', (_what, patch) => {
    expect(changesContact(patch, stored)).toBe(true)
  })

  it.each([
    ['nothing sent', {}],
    ['the same phone number', { phone: '0240000001' }],
    ['the same phone number with the country code', { phone: '233240000001' }],
    ['the same phone number written with spaces and a plus', { phone: '+233 24 000 0001' }],
    ['the same e-mail in capitals with spaces', { email: ' Ama@Clinic.TEST ' }],
    ['both, unchanged', { phone: '0240000001', email: 'ama@clinic.test' }],
    ['other fields only', { position: 'Senior nurse', fullName: 'Ama O.' }],
  ] as Array<[string, Record<string, unknown>]>)('is not a change: %s', (_what, patch) => {
    expect(changesContact(patch, stored)).toBe(false)
  })

  it('clearing what was never set is not a change', () => {
    expect(changesContact({ phone: null, email: null }, { phone: null, email: null })).toBe(false)
    expect(changesContact({ phone: '', email: '' }, { phone: null, email: null })).toBe(false)
    expect(changesContact({ phone: '  ' }, { phone: null, email: null })).toBe(false)
  })

  it('setting what was never set is a change', () => {
    expect(changesContact({ phone: '0245550100' }, { phone: null, email: null })).toBe(true)
    expect(changesContact({ email: 'a@b.co' }, { phone: null, email: null })).toBe(true)
  })

  it('a value that is not text cannot be a spelling of the stored one', () => {
    expect(changesContact({ phone: 240000001 }, stored)).toBe(true)
    expect(changesContact({ email: ['ama@clinic.test'] }, stored)).toBe(true)
  })
})

describe('refuseLoginAction', () => {
  const ASKS = {
    callerId: 'caller',
    targetUserId: 'target',
    action: 'changeStatus',
  } as const

  it('refuses your own account first, with the own-account sentence, before the role is even read', async () => {
    for (const callerIsAdministrator of [true, false]) {
      const { db, asked } = fakeDb({ user: [{ id: 'caller', roleId: 'admin', role: 'admin' }] })
      const refusal = await refuseLoginAction(db, {
        ...ASKS,
        targetUserId: 'caller',
        callerIsAdministrator,
        ownAccount: OWN_ACCOUNT_REFUSALS.changeStatus,
      })
      expect(refusal).toEqual({
        status: 400,
        body: { error: 'You cannot deactivate your own account.', code: 'OWN_ACCOUNT' },
      })
      expect(asked).toEqual([])
    }
  })

  it('does not refuse your own account when the action does not lock it (a reactivation)', async () => {
    const { db } = fakeDb({ user: [{ id: 'caller', roleId: 'receptionist', role: null }] })
    expect(
      await refuseLoginAction(db, {
        ...ASKS,
        targetUserId: 'caller',
        callerIsAdministrator: false,
      })
    ).toBeNull()
  })

  it.each([
    'doctor',
    'hr_admin',
    'external_trainer',
    'admin',
    'clinic_manager',
  ])('refuses a caller who is not an Administrator for a login holding %s: 403 ADMINISTRATOR_ONLY with the action’s own sentence', async (roleId) => {
    for (const action of Object.keys(LOGIN_ACTION_REFUSALS) as Array<
      keyof typeof LOGIN_ACTION_REFUSALS
    >) {
      const { db } = fakeDb({ user: [{ id: 'target', roleId, role: null }] })
      const refusal = await refuseLoginAction(db, {
        ...ASKS,
        action,
        callerIsAdministrator: false,
      })
      expect(refusal, action).toEqual({
        status: 403,
        body: { error: LOGIN_ACTION_REFUSALS[action], code: 'ADMINISTRATOR_ONLY' },
      })
    }
  })

  it('refuses a login with no role that an Administrator gave extras', async () => {
    const { db } = fakeDb({
      user: [{ id: 'target', roleId: null, role: null }],
      user_bundles: [bundle('target', 'manual')],
    })
    const refusal = await refuseLoginAction(db, { ...ASKS, callerIsAdministrator: false })
    expect(refusal?.status).toBe(403)
  })

  it.each([
    'staff',
    'receptionist',
    'lab_technician',
    null,
  ])('lets a caller who is not an Administrator act on a login holding %s', async (roleId) => {
    const { db } = fakeDb({ user: [{ id: 'target', roleId, role: null }] })
    expect(await refuseLoginAction(db, { ...ASKS, callerIsAdministrator: false })).toBeNull()
  })

  it('lets an Administrator act on anyone else, without looking the role up', async () => {
    const { db, asked } = fakeDb({ user: [{ id: 'target', roleId: 'admin', role: 'admin' }] })
    expect(await refuseLoginAction(db, { ...ASKS, callerIsAdministrator: true })).toBeNull()
    expect(asked).toEqual([])
  })

  it('treats a login that cannot be found as one with no role (the route answers its own 404)', async () => {
    const { db } = fakeDb({ user: [] })
    expect(await refuseLoginAction(db, { ...ASKS, callerIsAdministrator: false })).toBeNull()
  })
})
