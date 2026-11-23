/**
 * sec-9 (fix batch S1) — `routes/users.ts` is a parallel people-management door, and it had none of
 * the rules the staff, access-management and specialist routes now share:
 *
 *   PATCH  /api/users/:id         set a role, an e-mail, a phone, a password, for anyone; the other
 *                                 fields were saved BEFORE a weak password was refused
 *   POST   /api/users             create a login with any role
 *   PUT    /api/users/:id/scopes  replace a person's app-access exceptions (including offboarding's)
 *   DELETE /api/users/:id         hard-delete any login, the caller's own included
 *
 * Who calls them: the reports app's Settings → Users → Edit calls PATCH (name, phone, role, password).
 * Nothing calls POST, PUT scopes or DELETE (the portal's copies of those actions are never imported;
 * the reports app's Add dialog is never rendered). So:
 *
 *   PATCH   keeps working for whoever holds `users:update`, under the shared rules: a role changes
 *           only as `canDelegateRoleChange` allows (and never to `doctor`, which needs a specialist
 *           record, nor your own); a password, e-mail, phone or name changes only for a login the
 *           caller may manage (`canManageLoginOf`; your own is always yours); the password rule is
 *           checked before any field is saved.
 *   POST, PUT scopes and DELETE are Administrator-only, and nobody deletes their own login or edits
 *           their own app access here.
 *
 * The database is a fake that answers fixed rows and records every write.
 */
import { getTableName } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Module mocks ──────────────────────────────────────────────────────────────

vi.mock('../../src/lib/rbac', () => ({
  getCurrentUser: vi.fn(),
  checkPermission: vi.fn(),
  isAdminUser: (u: { roleId?: string | null } | null | undefined) => u?.roleId === 'admin',
  invalidateSessionCache: vi.fn(),
}))
vi.mock('../../src/db', () => ({ getDb: vi.fn() }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(async () => null) }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/account-sessions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/account-sessions')>()),
  setUserPassword: vi.fn(async () => {}),
}))
vi.mock('../../src/lib/password', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/password')>()),
  hashPassword: vi.fn(async () => 'hashed-for-the-test'),
}))
vi.mock('../../src/lib/password-change', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/password-change')>()),
  requirePasswordChange: vi.fn(async () => {}),
}))

// ── Imports ───────────────────────────────────────────────────────────────────

import { LOGIN_ACTION_REFUSALS, OWN_ACCOUNT_REFUSALS } from '@denel/rbac'
import { getDb } from '../../src/db'
import { setUserPassword } from '../../src/lib/account-sessions'
import { createAuditLog } from '../../src/lib/audit'
import { logError } from '../../src/lib/logger'
import { requirePasswordChange } from '../../src/lib/password-change'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { usersApp } from '../../src/routes/users'

const app = new Hono<HonoEnv>().route('/api/users', usersApp)

// ── Callers ───────────────────────────────────────────────────────────────────

interface Caller {
  id: string
  roleId: string
  grants: string[]
}
const ALL = ['read', 'create', 'update', 'delete'].map((a) => `users:${a}`)
const ADMIN: Caller = { id: 'user-admin', roleId: 'admin', grants: ALL }
// A role the clinic made, holding the whole users module (bundle_users_manage): not an Administrator.
const MANAGER: Caller = { id: 'user-manager', roleId: 'people_manager', grants: ALL }

function signIn(caller: Caller) {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: caller.id,
    email: `${caller.id}@clinic.test`,
    name: caller.id,
    role: null,
    roleId: caller.roleId,
  })
  vi.mocked(checkPermission).mockImplementation(async (_c, userId, module, action) =>
    userId === caller.id ? caller.grants.includes(`${module}:${action}`) : false
  )
}

// ── Targets ───────────────────────────────────────────────────────────────────

interface Target {
  label: string
  id?: string
  roleId?: string | null
  baRole?: string | null
  bundles?: Array<{ bundleId: string; grantSource: string }>
  scopes?: Array<{ interfaceScope: string; granted: boolean }>
}

/** Logins only an Administrator may touch. */
const OFF_LIMITS: Target[] = [
  { label: 'an administrator', roleId: 'admin', baRole: 'admin' },
  { label: 'a doctor', roleId: 'doctor' },
  { label: 'an HR administrator', roleId: 'hr_admin' },
  { label: 'an external trainer', roleId: 'external_trainer' },
  { label: 'a role the clinic made', roleId: 'clinic_manager' },
  { label: 'a login Better Auth makes an administrator', roleId: null, baRole: 'admin' },
  {
    label: 'a login with no role that an Administrator gave a bundle',
    roleId: null,
    bundles: [{ bundleId: 'bundle_financial_full', grantSource: 'manual' }],
  },
  {
    label: 'a login with no role that an Administrator gave the HR app',
    roleId: null,
    scopes: [{ interfaceScope: 'hr', granted: true }],
  },
]
/** Logins a caller who is not an Administrator may manage, as HR may. */
const MANAGEABLE: Target[] = [
  { label: 'staff', roleId: 'staff' },
  { label: 'a receptionist', roleId: 'receptionist' },
  { label: 'a lab technician', roleId: 'lab_technician' },
  { label: 'someone with no role', roleId: null },
]

const TARGET_ID = 'user-target'
const STRONG = 'Correct-Horse-Battery-93'

let writes: string[] = []
let selects: string[] = []

function withDb(
  target: Target | null,
  opts: { existingEmail?: boolean; callerRow?: Target; updateError?: unknown } = {}
) {
  writes = []
  selects = []
  const id = target?.id ?? TARGET_ID
  const userRow = target
    ? {
        id,
        name: 'Ama Owusu',
        email: 'ama@clinic.test',
        phone: '0240000001',
        roleId: target.roleId ?? null,
        role: target.baRole ?? null,
      }
    : undefined
  const answers = new Map<string, unknown[]>([
    ['select:user_bundles', (target?.bundles ?? []).map((b) => ({ userId: id, ...b }))],
    ['select:user_scopes', (target?.scopes ?? []).map((s) => ({ userId: id, ...s }))],
  ])
  const builder = (key: () => string) => {
    const b = {
      from: () => b,
      where: () => b,
      limit: () => b,
      set: () => b,
      values: () => b,
      returning: () => b,
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
        return Promise.resolve(answers.get(key()) ?? []).then(resolve, reject)
      },
    }
    return b
  }
  const db = {
    query: {
      user: {
        // POST asks "is this e-mail taken?", PATCH / DELETE ask for the target by its id.
        findFirst: async () => (opts.existingEmail ? { id: 'someone' } : userRow),
      },
    },
    select() {
      let table = ''
      const b = builder(() => `select:${table}`)
      b.from = ((t: Parameters<typeof getTableName>[0]) => {
        table = getTableName(t)
        selects.push(table)
        return b
      }) as typeof b.from
      return b
    },
    insert(t: Parameters<typeof getTableName>[0]) {
      writes.push(`insert:${getTableName(t)}`)
      return builder(() => `insert:${getTableName(t)}`)
    },
    update(t: Parameters<typeof getTableName>[0]) {
      writes.push(`update:${getTableName(t)}`)
      const b = builder(() => `update:${getTableName(t)}`)
      if (opts.updateError === undefined) return b
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      b.then = (_resolve: unknown, reject: (e: unknown) => unknown) =>
        Promise.reject(opts.updateError).catch(reject)
      return b
    },
    delete(t: Parameters<typeof getTableName>[0]) {
      writes.push(`delete:${getTableName(t)}`)
      return builder(() => `delete:${getTableName(t)}`)
    },
    async transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
      return work(db)
    },
  }
  vi.mocked(getDb).mockReturnValue(db as never)
}

const send = (method: string, path: string, body?: unknown) =>
  app.request(`/api/users${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

// biome-ignore lint/suspicious/noExplicitAny: a test reads a JSON body of a shape it asserts as it goes
const json = async (res: Response) => (await res.json()) as Record<string, any>

function expectNothingDone() {
  expect(writes).toEqual([])
  expect(setUserPassword).not.toHaveBeenCalled()
  expect(requirePasswordChange).not.toHaveBeenCalled()
  expect(createAuditLog).not.toHaveBeenCalled()
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('the copy', () => {
  it('is shared with the staff and specialist routes and the HR screens', () => {
    expect(LOGIN_ACTION_REFUSALS.editLogin).toBe(
      "Only an Administrator can edit this person's login."
    )
    expect(OWN_ACCOUNT_REFUSALS.changeRole).toBe('You cannot change your own role.')
    expect(OWN_ACCOUNT_REFUSALS.changeAccess).toBe('You cannot change your own app access.')
  })
})

// ── PATCH /api/users/:id ──────────────────────────────────────────────────────

describe('PATCH /api/users/:id — the password rule comes before any field is saved', () => {
  it('a weak password is refused 400 and nothing else in the request is saved', async () => {
    signIn(ADMIN)
    withDb({ label: 'staff', roleId: 'staff' })
    const res = await send('PATCH', `/${TARGET_ID}`, {
      name: 'A New Name',
      phone: '0245550100',
      password: 'short',
    })

    expect(res.status).toBe(400)
    expect(typeof (await json(res)).error).toBe('string')
    expectNothingDone()
  })

  it('a password that is the account’s own e-mail is refused too, before anything is saved', async () => {
    signIn(ADMIN)
    withDb({ label: 'staff', roleId: 'staff' })
    const res = await send('PATCH', `/${TARGET_ID}`, { name: 'X Y', password: 'ama@clinic.test' })

    expect(res.status).toBe(400)
    expectNothingDone()
  })

  it('a good password is set, the fields are saved, and the person must replace it', async () => {
    signIn(ADMIN)
    withDb({ label: 'staff', roleId: 'staff' })
    const res = await send('PATCH', `/${TARGET_ID}`, { name: 'A New Name', password: STRONG })

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(writes).toContain('update:user')
    expect(setUserPassword).toHaveBeenCalledWith(expect.anything(), TARGET_ID, STRONG)
    expect(requirePasswordChange).toHaveBeenCalledWith(expect.anything(), TARGET_ID)
  })

  it('an Administrator choosing their OWN password is not "someone else’s": nothing to change', async () => {
    signIn(ADMIN)
    withDb({ label: 'the caller', id: ADMIN.id, roleId: 'admin' })
    const res = await send('PATCH', `/${ADMIN.id}`, { password: STRONG })

    expect(res.status).toBe(200)
    expect(setUserPassword).toHaveBeenCalledWith(expect.anything(), ADMIN.id, STRONG)
    expect(requirePasswordChange).not.toHaveBeenCalled()
  })

  it('answers 404 for a login that does not exist, before anything is decided or written', async () => {
    signIn(ADMIN)
    withDb(null)
    const res = await send('PATCH', `/${TARGET_ID}`, { password: STRONG })

    expect(res.status).toBe(404)
    expectNothingDone()
  })
})

describe('PATCH /api/users/:id — whose login a caller who is not an Administrator may change', () => {
  const CHANGES = {
    'the name': { change: { name: 'A New Name' }, refusal: LOGIN_ACTION_REFUSALS.editLogin },
    'the phone number': {
      change: { phone: '0245550100' },
      refusal: LOGIN_ACTION_REFUSALS.changeContact,
    },
    'the e-mail address': {
      change: { email: 'someone.else@clinic.test' },
      refusal: LOGIN_ACTION_REFUSALS.changeContact,
    },
    'the password': { change: { password: STRONG }, refusal: LOGIN_ACTION_REFUSALS.resetPassword },
  }

  describe.each(Object.entries(CHANGES))('changing %s', (_what, { change, refusal }) => {
    it.each(
      OFF_LIMITS
    )('on $label is refused 403 ADMINISTRATOR_ONLY, and nothing is written', async (target) => {
      signIn(MANAGER)
      withDb(target)
      const res = await send('PATCH', `/${TARGET_ID}`, change)

      expect(res.status).toBe(403)
      expect(await json(res)).toEqual({ error: refusal, code: 'ADMINISTRATOR_ONLY' })
      expectNothingDone()
    })

    it.each(MANAGEABLE)('on $label goes through', async (target) => {
      signIn(MANAGER)
      withDb(target)
      const res = await send('PATCH', `/${TARGET_ID}`, change)

      expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
      // A password is written through the credential helper; everything else is a row update.
      if ('password' in change) {
        expect(setUserPassword).toHaveBeenCalledWith(expect.anything(), TARGET_ID, STRONG)
      } else {
        expect(writes).toContain('update:user')
      }
    })

    it.each([
      ...OFF_LIMITS,
      ...MANAGEABLE,
    ])('by an Administrator on $label goes through', async (target) => {
      signIn(ADMIN)
      withDb(target)
      const res = await send('PATCH', `/${TARGET_ID}`, change)
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    })
  })

  it('the contact sentence wins when contact and a password change together', async () => {
    signIn(MANAGER)
    withDb({ label: 'a doctor', roleId: 'doctor' })
    const res = await send('PATCH', `/${TARGET_ID}`, {
      password: STRONG,
      email: 'someone.else@clinic.test',
    })

    expect(res.status).toBe(403)
    expect((await json(res)).error).toBe(LOGIN_ACTION_REFUSALS.changeContact)
    expectNothingDone()
  })

  it('values the Edit dialog echoes back unchanged are not changes: nothing is refused, and nothing is written', async () => {
    signIn(MANAGER)
    withDb({ label: 'a doctor', roleId: 'doctor' })
    const res = await send('PATCH', `/${TARGET_ID}`, {
      name: 'Ama Owusu',
      phone: '0240000001',
      roleId: 'doctor',
      password: '',
    })

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(await json(res)).toMatchObject({ success: true, updatedFields: [] })
    expect(writes).toEqual([])
    expect(setUserPassword).not.toHaveBeenCalled()
  })

  it('your own record is always yours to edit (name, phone, password)', async () => {
    signIn(MANAGER)
    withDb({ label: 'the caller', id: MANAGER.id, roleId: 'people_manager' })
    const res = await send('PATCH', `/${MANAGER.id}`, {
      name: 'A New Name',
      phone: '0245550100',
      password: STRONG,
    })

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(setUserPassword).toHaveBeenCalledWith(expect.anything(), MANAGER.id, STRONG)
    expect(requirePasswordChange).not.toHaveBeenCalled()
  })
})

describe('PATCH /api/users/:id — roles', () => {
  const setRole = (roleId: string, id = TARGET_ID) => send('PATCH', `/${id}`, { roleId })

  it.each([
    ['staff', 'receptionist'],
    ['receptionist', 'lab_technician'],
    [null, 'staff'],
  ])('a caller who is not an Administrator may move %s to %s', async (from, to) => {
    signIn(MANAGER)
    withDb({ label: 'someone', roleId: from })
    const res = await setRole(to)

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(writes).toContain('update:user')
  })

  it.each([
    'admin',
    'hr_admin',
    'external_trainer',
    'clinic_manager',
  ])('a caller who is not an Administrator may not give %s', async (to) => {
    signIn(MANAGER)
    withDb({ label: 'staff', roleId: 'staff' })
    const res = await setRole(to)

    expect(res.status).toBe(403)
    expect(await json(res)).toMatchObject({ code: 'ROLE_REQUIRES_ADMINISTRATOR' })
    expectNothingDone()
  })

  it.each(
    OFF_LIMITS
  )('a caller who is not an Administrator may not move $label to anything', async (target) => {
    signIn(MANAGER)
    withDb(target)
    const res = await setRole('staff')

    expect(res.status).toBe(403)
    expectNothingDone()
  })

  it('nobody gives doctor here — it needs a specialist record — not even an Administrator', async () => {
    for (const caller of [MANAGER, ADMIN]) {
      vi.clearAllMocks()
      signIn(caller)
      withDb({ label: 'staff', roleId: 'staff' })
      const res = await setRole('doctor')

      expect(res.status, caller.id).toBe(400)
      expect((await json(res)).error).toMatch(/specialist/i)
      expectNothingDone()
    }
  })

  it('an Administrator may give any other role, including one the clinic made', async () => {
    for (const to of ['admin', 'hr_admin', 'external_trainer', 'receptionist', 'clinic_manager']) {
      vi.clearAllMocks()
      signIn(ADMIN)
      withDb({ label: 'staff', roleId: 'staff' })
      const res = await setRole(to)
      expect(res.status, to).toBe(200)
    }
  })

  it('a doctor’s role echoed back unchanged is not "giving doctor"', async () => {
    signIn(ADMIN)
    withDb({ label: 'a doctor', roleId: 'doctor' })
    const res = await send('PATCH', `/${TARGET_ID}`, { name: 'Dr A. Owusu', roleId: 'doctor' })
    expect(res.status).toBe(200)
  })

  it('nobody changes their own role here (not even an Administrator away from admin) — 400 OWN_ACCOUNT', async () => {
    for (const [caller, to] of [
      [ADMIN, 'receptionist'],
      [MANAGER, 'staff'],
    ] as const) {
      vi.clearAllMocks()
      signIn(caller)
      withDb({ label: 'the caller', id: caller.id, roleId: caller.roleId })
      const res = await setRole(to, caller.id)

      expect(res.status, caller.id).toBe(400)
      expect(await json(res)).toEqual({
        error: OWN_ACCOUNT_REFUSALS.changeRole,
        code: 'OWN_ACCOUNT',
      })
      expectNothingDone()
    }
  })

  it('your own role echoed back unchanged is fine (the Edit dialog always sends it)', async () => {
    signIn(ADMIN)
    withDb({ label: 'the caller', id: ADMIN.id, roleId: 'admin' })
    const res = await send('PATCH', `/${ADMIN.id}`, { name: 'Clinic Owner', roleId: 'admin' })
    expect(res.status).toBe(200)
  })
})

describe('PATCH /api/users/:id — the permission check still comes first', () => {
  it('without users:update the answer is plain 403 and the login is not even read', async () => {
    signIn({ ...MANAGER, grants: ['users:read'] })
    withDb({ label: 'a doctor', roleId: 'doctor' })
    const res = await send('PATCH', `/${TARGET_ID}`, { name: 'A New Name' })

    expect(res.status).toBe(403)
    expect(await json(res)).toEqual({ error: 'Unauthorized' })
    expectNothingDone()
  })
})

// Final review R1-4: an e-mail another login already has was an unexplained 500 "Failed", and
// nothing was logged (every error in the handler was swallowed).
describe('PATCH /api/users/:id — an address another login has, and any other failure', () => {
  /** What drizzle throws: its own wrapper, the Postgres error on `cause`. */
  const wrapped = (constraint: string) =>
    Object.assign(new Error('Failed query: update "user" set "email" = $1'), {
      cause: { code: '23505', constraint },
    })

  it('an e-mail that another account already uses is a 409 with a sentence', async () => {
    signIn(ADMIN)
    withDb({ label: 'staff', roleId: 'staff' }, { updateError: wrapped('user_email_unique') })
    const res = await send('PATCH', `/${TARGET_ID}`, { email: 'taken@clinic.test' })

    expect(res.status).toBe(409)
    expect(await json(res)).toEqual({
      error: 'Another account already uses this email.',
      code: 'EMAIL_TAKEN',
    })
    expect(createAuditLog).not.toHaveBeenCalled()
  })

  it('any other failure is still a 500 "Failed", and it is logged with the user it was for', async () => {
    signIn(ADMIN)
    const failure = new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2')
    withDb({ label: 'staff', roleId: 'staff' }, { updateError: failure })
    const res = await send('PATCH', `/${TARGET_ID}`, { name: 'A New Name' })

    expect(res.status).toBe(500)
    expect(await res.text()).toBe(JSON.stringify({ error: 'Failed' }))
    expect(logError).toHaveBeenCalledWith(failure, expect.objectContaining({ userId: TARGET_ID }))
  })

  it('a unique violation on another index is not mistaken for a taken e-mail', async () => {
    signIn(ADMIN)
    withDb({ label: 'staff', roleId: 'staff' }, { updateError: wrapped('user_phone_unique') })
    const res = await send('PATCH', `/${TARGET_ID}`, { phone: '0245550100' })

    expect(res.status).toBe(500)
    expect(logError).toHaveBeenCalledTimes(1)
  })
})

// ── POST /api/users ───────────────────────────────────────────────────────────

describe('POST /api/users — Administrator-only', () => {
  const create = (over: Record<string, unknown> = {}) =>
    send('POST', '', {
      email: 'new.person@clinic.test',
      name: 'New Person',
      password: STRONG,
      roleId: 'staff',
      ...over,
    })

  it('a caller who is not an Administrator is refused 403 ADMINISTRATOR_ONLY, and nothing is created', async () => {
    signIn(MANAGER)
    withDb(null)
    const res = await create()

    expect(res.status).toBe(403)
    expect(await json(res)).toEqual({
      error: 'Only an Administrator can create a login here.',
      code: 'ADMINISTRATOR_ONLY',
    })
    expectNothingDone()
  })

  it('an Administrator creates the login, with a password the person must replace', async () => {
    signIn(ADMIN)
    withDb(null)
    const res = await create()

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(writes).toEqual(['insert:user', 'insert:account'])
  })

  it('nobody creates a doctor here: it needs a specialist record', async () => {
    signIn(ADMIN)
    withDb(null)
    const res = await create({ roleId: 'doctor' })

    expect(res.status).toBe(400)
    expect((await json(res)).error).toMatch(/specialist/i)
    expect(writes).toEqual([])
  })

  it('keeps its older refusals (a weak password 400, a taken e-mail 409)', async () => {
    signIn(ADMIN)
    withDb(null)
    expect((await create({ password: 'short' })).status).toBe(400)

    withDb(null, { existingEmail: true })
    expect((await create()).status).toBe(409)
    expect(writes).toEqual([])
  })

  it('still needs users:create before anything else: plain 403', async () => {
    signIn({ ...ADMIN, grants: ['users:read'] })
    withDb(null)
    const res = await create()
    expect(res.status).toBe(403)
    expect(await json(res)).toEqual({ error: 'Unauthorized' })
  })
})

// ── PUT /api/users/:id/scopes ─────────────────────────────────────────────────

describe('PUT /api/users/:id/scopes — Administrator-only', () => {
  const setScopes = (id: string, scopes: string[] = ['portal']) =>
    send('PUT', `/${id}/scopes`, { scopes })

  it('a caller who is not an Administrator is refused 403 ADMINISTRATOR_ONLY, and nothing is changed', async () => {
    signIn(MANAGER)
    withDb({ label: 'staff', roleId: 'staff' })
    const res = await setScopes(TARGET_ID)

    expect(res.status).toBe(403)
    expect(await json(res)).toEqual({
      error: "Only an Administrator can change someone's app access.",
      code: 'ADMINISTRATOR_ONLY',
    })
    expectNothingDone()
  })

  it('nobody edits their own app access here — 400 OWN_ACCOUNT — not even to leave it as it is', async () => {
    signIn(ADMIN)
    withDb({ label: 'the caller', id: ADMIN.id, roleId: 'admin' })
    for (const scopes of [[], ['portal'], ['portal', 'pwa']]) {
      const res = await setScopes(ADMIN.id, scopes)
      expect(res.status, JSON.stringify(scopes)).toBe(400)
      expect(await json(res)).toEqual({
        error: OWN_ACCOUNT_REFUSALS.changeAccess,
        code: 'OWN_ACCOUNT',
      })
    }
    expectNothingDone()
  })

  it('an Administrator replaces someone else’s exceptions', async () => {
    signIn(ADMIN)
    withDb({ label: 'staff', roleId: 'staff' })
    const res = await setScopes(TARGET_ID, ['portal', 'pwa'])

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(writes).toEqual(['delete:user_scopes', 'insert:user_scopes'])
  })

  it('keeps its older refusal for an app that is not one', async () => {
    signIn(ADMIN)
    withDb({ label: 'staff', roleId: 'staff' })
    expect((await setScopes(TARGET_ID, ['reports'])).status).toBe(400)
    expect(writes).toEqual([])
  })
})

// ── DELETE /api/users/:id ─────────────────────────────────────────────────────

describe('DELETE /api/users/:id — Administrator-only, and never your own', () => {
  it('a caller who is not an Administrator is refused 403 ADMINISTRATOR_ONLY, and nothing is deleted', async () => {
    signIn(MANAGER)
    withDb({ label: 'staff', roleId: 'staff' })
    const res = await send('DELETE', `/${TARGET_ID}`)

    expect(res.status).toBe(403)
    expect(await json(res)).toEqual({
      error: 'Only an Administrator can delete a login.',
      code: 'ADMINISTRATOR_ONLY',
    })
    expectNothingDone()
  })

  it('nobody deletes their own login — 400 OWN_ACCOUNT — and the only Administrator cannot erase themself', async () => {
    signIn(ADMIN)
    withDb({ label: 'the caller', id: ADMIN.id, roleId: 'admin' })
    const res = await send('DELETE', `/${ADMIN.id}`)

    expect(res.status).toBe(400)
    expect(await json(res)).toEqual({ error: OWN_ACCOUNT_REFUSALS.delete, code: 'OWN_ACCOUNT' })
    expectNothingDone()
  })

  it('an Administrator deletes someone else’s login', async () => {
    signIn(ADMIN)
    withDb({ label: 'staff', roleId: 'staff' })
    const res = await send('DELETE', `/${TARGET_ID}`)

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(writes).toEqual(['delete:user'])
  })

  it('still needs users:delete before anything else: plain 403', async () => {
    signIn({ ...ADMIN, grants: ['users:read', 'users:update'] })
    withDb({ label: 'staff', roleId: 'staff' })
    const res = await send('DELETE', `/${TARGET_ID}`)
    expect(res.status).toBe(403)
    expect(await json(res)).toEqual({ error: 'Unauthorized' })
  })
})
