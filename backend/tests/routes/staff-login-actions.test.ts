/**
 * The staff routes that take over or cut off a person's LOGIN follow the owner's OQ-5a rule
 * (Task 4.5, review finding I2):
 *
 *   POST   /api/staff/:id/reset-password  sets a password the caller knows, and signs the person out
 *   PATCH  /api/staff/:id  { status }      deactivating signs out everywhere and blocks the Team app
 *   DELETE /api/staff/:id                  soft-deletes the record, signs out everywhere
 *
 * An Administrator may do them to anyone. An HR Administrator only to people whose role they may
 * already manage — Staff, Receptionist, Lab Technician, or no role (`canManageLoginOf`, the same
 * body as `canManageSessionsOf`) — so a Doctor, another HR Administrator, an External Trainer, an
 * Administrator, or a login Better Auth's own role column makes an administrator, answers 403
 * `ADMINISTRATOR_ONLY` before anything is written. A record with no login has nothing to take over,
 * and profile edits are not touched.
 *
 * Task 4.8 ("Deactivated means deactivated"): a status change and a delete go through
 * lib/staff-status.ts, which suspends the login as well — called only once every refusal has been
 * given. And nobody deactivates, suspends or deletes their OWN record, nor any record whose login
 * is theirs: `400 OWN_ACCOUNT`, before anything else is decided or done, so the only Administrator
 * cannot lock themself out.
 *
 * Sign-in, permissions, the password hash and the session revocations are mocked; the database is a
 * fake that answers each table with fixed rows and records every write. The status helper is a spy
 * that still does its real work against that fake.
 */
import { getTableName } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Module mocks ──────────────────────────────────────────────────────────────

vi.mock('../../src/auth', () => ({
  getAuth: () => ({ api: { getSession: vi.fn(async () => null) } }),
  resolveCookiePrefix: () => 'hr',
}))
vi.mock('../../src/lib/rbac', () => ({
  getCurrentUser: vi.fn(),
  checkPermission: vi.fn(),
  isAdminUser: (u: { roleId?: string | null } | null | undefined) => u?.roleId === 'admin',
  invalidateSessionCache: vi.fn(),
}))
vi.mock('../../src/db', () => ({ getDb: vi.fn() }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(async () => null) }))
vi.mock('../../src/lib/account-sessions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/account-sessions')>()),
  revokeAllSessionsForUser: vi.fn(async () => {}),
}))
vi.mock('../../src/lib/staff-trusted-device', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/staff-trusted-device')>()),
  revokeAllStaffDevices: vi.fn(async () => {}),
  revokeTrustedDevicesOfLogin: vi.fn(async () => {}),
}))
// Spies that still do the real work: which record, and when, the routes hand to the helper.
vi.mock('../../src/lib/staff-status', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/staff-status')>()
  return {
    ...actual,
    setStaffStatus: vi.fn(actual.setStaffStatus),
    softDeleteStaff: vi.fn(actual.softDeleteStaff),
  }
})
vi.mock('../../src/lib/password', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/password')>()),
  hashPassword: vi.fn(async () => 'hashed-for-the-test'),
}))
vi.mock('../../src/lib/password-change', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/password-change')>()),
  requirePasswordChange: vi.fn(async () => {}),
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))
vi.mock('../../src/lib/pdf-render', () => ({ renderHtmlToPdf: vi.fn() }))

// ── Imports ───────────────────────────────────────────────────────────────────

import { LOGIN_ACTION_REFUSALS, OWN_ACCOUNT_REFUSALS } from '@denel/rbac'
import { getDb } from '../../src/db'
import { revokeAllSessionsForUser } from '../../src/lib/account-sessions'
import { createAuditLog } from '../../src/lib/audit'
import { hashPassword } from '../../src/lib/password'
import { requirePasswordChange } from '../../src/lib/password-change'
import { checkPermission, getCurrentUser, invalidateSessionCache } from '../../src/lib/rbac'
import { setStaffStatus, softDeleteStaff } from '../../src/lib/staff-status'
import {
  revokeAllStaffDevices,
  revokeTrustedDevicesOfLogin,
} from '../../src/lib/staff-trusted-device'
import { staffCoreApp } from '../../src/routes/staff-core'

const app = new Hono<HonoEnv>()
app.route('/api/staff', staffCoreApp)

// ── Callers ───────────────────────────────────────────────────────────────────

interface Caller {
  id: string
  roleId: string
  grants: string[]
}
const ADMIN: Caller = {
  id: 'user-admin',
  roleId: 'admin',
  grants: ['staff:read', 'staff:update', 'staff:delete'],
}
const HR_ADMIN: Caller = {
  id: 'user-hr',
  roleId: 'hr_admin',
  grants: ['staff:read', 'staff:update', 'staff:delete'],
}
// A doctor holds no staff permission: refused before anything is read.
const DOCTOR_CALLER: Caller = { id: 'user-doctor-caller', roleId: 'doctor', grants: [] }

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
  /** The login's RBAC role; undefined = the staff record has no login at all. */
  roleId?: string | null
  /** Better Auth's own `role` column. */
  baRole?: string | null
  hasLogin?: boolean
  /** The record's status before the request (default active). */
  status?: string
  /** The record's login id (default someone else's: 'user-target'). */
  loginId?: string
}

const MANAGEABLE: Target[] = [
  { label: 'staff', roleId: 'staff' },
  { label: 'a receptionist', roleId: 'receptionist' },
  { label: 'a lab technician', roleId: 'lab_technician' },
  { label: 'someone with no role', roleId: null },
  { label: 'a record with no login', hasLogin: false },
]
const NOT_MANAGEABLE: Target[] = [
  { label: 'a doctor with a staff record', roleId: 'doctor' },
  { label: 'another HR administrator', roleId: 'hr_admin' },
  { label: 'an external trainer', roleId: 'external_trainer' },
  { label: 'an administrator', roleId: 'admin', baRole: 'admin' },
  {
    label: 'a login Better Auth’s role column makes an administrator',
    roleId: null,
    baRole: 'admin',
  },
  { label: 'someone with a role the clinic made', roleId: 'clinic_manager' },
]

const STAFF_ID = '11111111-2222-3333-4444-555555555555'
const PASSWORD = 'Correct-Horse-Battery-93'

let writes: string[] = []

/** The fake database: every select of a table answers its fixed rows; every write is recorded. */
function withDb(target: Target) {
  writes = []
  const hasLogin = target.hasLogin !== false
  const userId = hasLogin ? (target.loginId ?? 'user-target') : null
  const staffRow = {
    id: STAFF_ID,
    staffId: STAFF_ID,
    fullName: 'Ama Owusu',
    email: 'ama@clinic.test',
    phone: null,
    userId,
    status: target.status ?? 'active',
    deletedAt: null,
    isClinicalPractitioner: false,
    isExternal: false,
    specialistId: null,
    staffType: 'internal',
    receivesCommission: false,
    positionTag: 'staff',
    roleId: hasLogin ? (target.roleId ?? null) : null,
    baRole: hasLogin ? (target.baRole ?? null) : null,
  }
  const answers = new Map<string, unknown[]>([
    ['select:staff', [staffRow]],
    [
      'select:user',
      hasLogin
        ? [{ roleId: target.roleId ?? null, role: target.baRole ?? null, email: 'ama@clinic.test' }]
        : [],
    ],
    ['select:account', []],
    ['update:staff', [staffRow]],
  ])
  const builder = (key: () => string) => {
    const b = {
      from: () => b,
      leftJoin: () => b,
      innerJoin: () => b,
      where: () => b,
      orderBy: () => b,
      limit: () => b,
      for: () => b,
      set: () => b,
      values: () => b,
      returning: () => b,
      onConflictDoNothing: () => b,
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
        return Promise.resolve(answers.get(key()) ?? []).then(resolve, reject)
      },
    }
    return b
  }
  const db = {
    select() {
      let table = ''
      const b = builder(() => `select:${table}`)
      b.from = ((t: Parameters<typeof getTableName>[0]) => {
        table = getTableName(t)
        return b
      }) as typeof b.from
      return b
    },
    insert(t: Parameters<typeof getTableName>[0]) {
      writes.push(`insert:${getTableName(t)}`)
      return builder(() => `insert:${getTableName(t)}`)
    },
    delete(t: Parameters<typeof getTableName>[0]) {
      writes.push(`delete:${getTableName(t)}`)
      return builder(() => `delete:${getTableName(t)}`)
    },
    update(t: Parameters<typeof getTableName>[0]) {
      writes.push(`update:${getTableName(t)}`)
      return builder(() => `update:${getTableName(t)}`)
    },
    async transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
      return work(db)
    },
  }
  vi.mocked(getDb).mockReturnValue(db as never)
}

const HR = { Origin: 'http://localhost:5176', 'X-App-Id': 'hr', 'Content-Type': 'application/json' }

const send = (method: string, path: string, body?: unknown) =>
  app.request(`/api/staff${path}`, {
    method,
    headers: HR,
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const json = async (res: Response) => (await res.json()) as Record<string, unknown>

/** Nothing was written, nobody was signed out, no password was made, nothing was audited. */
function expectNothingDone() {
  expect(writes).toEqual([])
  expect(setStaffStatus).not.toHaveBeenCalled()
  expect(softDeleteStaff).not.toHaveBeenCalled()
  expect(revokeAllSessionsForUser).not.toHaveBeenCalled()
  expect(revokeAllStaffDevices).not.toHaveBeenCalled()
  expect(revokeTrustedDevicesOfLogin).not.toHaveBeenCalled()
  expect(hashPassword).not.toHaveBeenCalled()
  expect(requirePasswordChange).not.toHaveBeenCalled()
  expect(createAuditLog).not.toHaveBeenCalled()
}

afterEach(() => {
  vi.clearAllMocks()
})

const ACTIONS = {
  'reset the password': {
    run: () => send('POST', `/${STAFF_ID}/reset-password`, { newPassword: PASSWORD }),
    refusal: LOGIN_ACTION_REFUSALS.resetPassword,
    // A record with no login has no password to reset: setup-credentials makes the first one.
    withoutLogin: 409,
  },
  deactivate: {
    run: () => send('PATCH', `/${STAFF_ID}`, { status: 'inactive' }),
    refusal: LOGIN_ACTION_REFUSALS.changeStatus,
    withoutLogin: 200,
  },
  'delete the record': {
    run: () => send('DELETE', `/${STAFF_ID}`),
    refusal: LOGIN_ACTION_REFUSALS.delete,
    withoutLogin: 200,
  },
} as const

/** What an allowed action answers for this target. */
const allowedStatus = (action: (typeof ACTIONS)[keyof typeof ACTIONS], target: Target) =>
  target.hasLogin === false ? action.withoutLogin : 200

describe.each(Object.entries(ACTIONS))('%s', (_name, action) => {
  it.each(
    NOT_MANAGEABLE
  )('an HR administrator acting on $label gets 403 ADMINISTRATOR_ONLY, and nothing happens', async (target) => {
    signIn(HR_ADMIN)
    withDb(target)
    const res = await action.run()

    expect(res.status).toBe(403)
    const body = await json(res)
    // The administrator target of reset-password keeps its own, older sentence.
    if (!(_name === 'reset the password' && target.roleId === 'admin')) {
      expect(body).toMatchObject({ error: action.refusal, code: 'ADMINISTRATOR_ONLY' })
    }
    expectNothingDone()
  })

  it.each(MANAGEABLE)('an HR administrator may still act on $label', async (target) => {
    signIn(HR_ADMIN)
    withDb(target)
    const res = await action.run()
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(allowedStatus(action, target))
  })

  it.each([
    ...MANAGEABLE,
    ...NOT_MANAGEABLE,
  ])('an administrator may act on $label', async (target) => {
    signIn(ADMIN)
    withDb(target)
    const res = await action.run()
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(allowedStatus(action, target))
  })

  it('a doctor (no staff permission) gets 403 before anything is read or done', async () => {
    signIn(DOCTOR_CALLER)
    withDb({ label: 'a receptionist', roleId: 'receptionist' })
    const res = await action.run()
    expect(res.status).toBe(403)
    expectNothingDone()
  })
})

describe('what each action does when it is allowed', () => {
  it('reset-password: writes the password, signs the person out and flags the change', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'a receptionist', roleId: 'receptionist' })
    expect((await ACTIONS['reset the password'].run()).status).toBe(200)
    expect(hashPassword).toHaveBeenCalledWith(PASSWORD)
    expect(revokeAllSessionsForUser).toHaveBeenCalledWith(expect.anything(), 'user-target')
    expect(requirePasswordChange).toHaveBeenCalledWith(expect.anything(), 'user-target')
  })

  it('deactivating: goes through the status helper, which suspends the login, signs the person out everywhere and ends the trust of the phones of every record of the login', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'a receptionist', roleId: 'receptionist' })
    const res = await ACTIONS.deactivate.run()

    expect(res.status).toBe(200)
    expect(setStaffStatus).toHaveBeenCalledTimes(1)
    expect(setStaffStatus).toHaveBeenCalledWith(expect.anything(), STAFF_ID, 'inactive')
    expect(writes).toContain('update:user')
    expect(revokeTrustedDevicesOfLogin).toHaveBeenCalledWith(expect.anything(), 'user-target')
    expect(revokeAllSessionsForUser).toHaveBeenCalledWith(expect.anything(), 'user-target')
    // The old one-record clean-up is not done beside the shared one.
    expect(revokeAllStaffDevices).not.toHaveBeenCalled()
    // What happened to the login comes back for the screen to say.
    expect((await json(res)).login).toEqual({
      state: 'suspended',
      changed: true,
      heldBy: 'staff-record',
    })
    // And the cross-request session cache is cleared again once the transaction is committed.
    expect(invalidateSessionCache).toHaveBeenCalled()
  })

  it('suspending goes through the same helper', async () => {
    signIn(ADMIN)
    withDb({ label: 'a receptionist', roleId: 'receptionist' })
    expect((await send('PATCH', `/${STAFF_ID}`, { status: 'suspended' })).status).toBe(200)
    expect(setStaffStatus).toHaveBeenCalledWith(expect.anything(), STAFF_ID, 'suspended')
  })

  it('reactivating goes through the helper too, which ends nothing', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'a receptionist', roleId: 'receptionist', status: 'inactive' })
    expect((await send('PATCH', `/${STAFF_ID}`, { status: 'active' })).status).toBe(200)
    expect(setStaffStatus).toHaveBeenCalledWith(expect.anything(), STAFF_ID, 'active')
    expect(revokeAllSessionsForUser).not.toHaveBeenCalled()
    expect(revokeTrustedDevicesOfLogin).not.toHaveBeenCalled()
  })

  it('deleting: goes through the delete helper, which archives the record and cuts the login off', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'a receptionist', roleId: 'receptionist' })
    const res = await ACTIONS['delete the record'].run()

    expect(res.status).toBe(200)
    expect(softDeleteStaff).toHaveBeenCalledTimes(1)
    expect(softDeleteStaff).toHaveBeenCalledWith(expect.anything(), STAFF_ID, HR_ADMIN.id)
    expect(writes).toContain('update:staff')
    expect(writes).toContain('update:user')
    expect(revokeTrustedDevicesOfLogin).toHaveBeenCalledWith(expect.anything(), 'user-target')
    expect(revokeAllSessionsForUser).toHaveBeenCalledWith(expect.anything(), 'user-target')
    expect(revokeAllStaffDevices).not.toHaveBeenCalled()
    expect((await json(res)).login).toMatchObject({ state: 'suspended' })
  })

  it('deleting keeps the reason given, in the audit entry', async () => {
    signIn(ADMIN)
    withDb({ label: 'a receptionist', roleId: 'receptionist' })
    const res = await send('DELETE', `/${STAFF_ID}`, { reason: 'Left the clinic on 28 October.' })
    expect(res.status).toBe(200)
    expect(vi.mocked(createAuditLog).mock.calls[0][1]).toMatchObject({
      action: 'soft_delete',
      entityId: STAFF_ID,
      reason: 'Left the clinic on 28 October.',
    })
  })

  it('the helper is called only after every permission check', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'a receptionist', roleId: 'receptionist' })
    await ACTIONS.deactivate.run()
    const lastCheck = Math.max(...vi.mocked(checkPermission).mock.invocationCallOrder)
    expect(vi.mocked(setStaffStatus).mock.invocationCallOrder[0]).toBeGreaterThan(lastCheck)

    vi.clearAllMocks()
    signIn(HR_ADMIN)
    withDb({ label: 'a receptionist', roleId: 'receptionist' })
    await ACTIONS['delete the record'].run()
    const lastDeleteCheck = Math.max(...vi.mocked(checkPermission).mock.invocationCallOrder)
    expect(vi.mocked(softDeleteStaff).mock.invocationCallOrder[0]).toBeGreaterThan(lastDeleteCheck)
  })

  it('reset-password keeps the older protection: only an administrator resets an administrator', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'an administrator', roleId: 'admin' })
    const res = await ACTIONS['reset the password'].run()
    expect(res.status).toBe(403)
    expect((await json(res)).error).toBe(
      "Only an administrator can reset an administrator's password."
    )
  })
})

describe('profile edits are not touched', () => {
  it('an HR administrator may still edit a doctor’s profile', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'a doctor', roleId: 'doctor' })
    const res = await send('PATCH', `/${STAFF_ID}`, { position: 'Senior dentist' })
    expect(res.status).toBe(200)
    expect(revokeAllSessionsForUser).not.toHaveBeenCalled()
    expect(setStaffStatus).not.toHaveBeenCalled()
    expect((await json(res)).login).toBeUndefined()
  })

  it('a status sent unchanged (an editor echoing it) is not a status change', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'a doctor', roleId: 'doctor' })
    const res = await send('PATCH', `/${STAFF_ID}`, {
      status: 'active',
      position: 'Senior dentist',
    })
    expect(res.status).toBe(200)
    expect(setStaffStatus).not.toHaveBeenCalled()
  })

  it('a status of null (the schema allows it) is no status change, and is not written', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'a doctor', roleId: 'doctor' })
    const res = await send('PATCH', `/${STAFF_ID}`, { status: null, position: 'Senior dentist' })
    expect(res.status).toBe(200)
    expect(setStaffStatus).not.toHaveBeenCalled()
  })

  it('reactivating someone the caller may not manage is refused too', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'a doctor', roleId: 'doctor', status: 'inactive' })
    const res = await send('PATCH', `/${STAFF_ID}`, { status: 'active' })
    expect(res.status).toBe(403)
    expect((await json(res)).error).toBe(LOGIN_ACTION_REFUSALS.changeStatus)
    expectNothingDone()
  })

  it('an HR administrator may still reactivate a receptionist', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'a receptionist', roleId: 'receptionist', status: 'inactive' })
    expect((await send('PATCH', `/${STAFF_ID}`, { status: 'active' })).status).toBe(200)
  })
})

// Task 4.8 — otherwise the only Administrator could lock themself out, with nobody left to undo it.
describe('nobody deactivates, suspends or deletes their own account', () => {
  /** A second staff record linked to the same login as the caller (`staff.userId` is not unique). */
  const SECOND_RECORD = '99999999-8888-4777-8666-555555555555'

  it.each([
    'inactive',
    'suspended',
  ])('the only Administrator setting their own record to %s gets 400 OWN_ACCOUNT, and nothing happens', async (status) => {
    signIn(ADMIN)
    withDb({ label: 'the caller', roleId: 'admin', baRole: 'admin', loginId: ADMIN.id })
    const res = await send('PATCH', `/${STAFF_ID}`, { status })

    expect(res.status).toBe(400)
    expect(await json(res)).toEqual({
      error: 'You cannot deactivate your own account.',
      code: 'OWN_ACCOUNT',
    })
    expect(OWN_ACCOUNT_REFUSALS.changeStatus).toBe('You cannot deactivate your own account.')
    expectNothingDone()
  })

  it('deleting their own record gets 400 OWN_ACCOUNT, and nothing happens', async () => {
    signIn(ADMIN)
    withDb({ label: 'the caller', roleId: 'admin', baRole: 'admin', loginId: ADMIN.id })
    const res = await send('DELETE', `/${STAFF_ID}`)

    expect(res.status).toBe(400)
    expect(await json(res)).toEqual({
      error: 'You cannot delete your own account.',
      code: 'OWN_ACCOUNT',
    })
    expect(OWN_ACCOUNT_REFUSALS.delete).toBe('You cannot delete your own account.')
    expectNothingDone()
  })

  it('so is any other staff record whose login is the caller’s', async () => {
    signIn(ADMIN)
    withDb({ label: 'a second record of the caller', roleId: 'admin', loginId: ADMIN.id })
    const patch = await send('PATCH', `/${SECOND_RECORD}`, { status: 'inactive' })
    const remove = await send('DELETE', `/${SECOND_RECORD}`)

    expect([patch.status, (await json(patch)).code]).toEqual([400, 'OWN_ACCOUNT'])
    expect([remove.status, (await json(remove)).code]).toEqual([400, 'OWN_ACCOUNT'])
    expectNothingDone()
  })

  it('an HR administrator on their own record is told it is their own (not "only an Administrator")', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'the caller', roleId: 'hr_admin', loginId: HR_ADMIN.id })
    const patch = await send('PATCH', `/${STAFF_ID}`, { status: 'inactive' })
    const remove = await send('DELETE', `/${STAFF_ID}`)

    expect([patch.status, (await json(patch)).code]).toEqual([400, 'OWN_ACCOUNT'])
    expect([remove.status, (await json(remove)).code]).toEqual([400, 'OWN_ACCOUNT'])
    expectNothingDone()
  })

  it('the permission check still comes first: without staff:update or staff:delete the answer is 403', async () => {
    signIn({ id: 'user-nobody', roleId: 'staff', grants: ['staff:read'] })
    withDb({ label: 'the caller', roleId: 'staff', loginId: 'user-nobody' })
    expect((await send('PATCH', `/${STAFF_ID}`, { status: 'inactive' })).status).toBe(403)
    expect((await send('DELETE', `/${STAFF_ID}`)).status).toBe(403)
    expectNothingDone()
  })

  it('their own profile edits, and reactivating their own record, are not refused', async () => {
    signIn(ADMIN)
    withDb({ label: 'the caller', roleId: 'admin', loginId: ADMIN.id })
    expect((await send('PATCH', `/${STAFF_ID}`, { position: 'Clinic manager' })).status).toBe(200)

    withDb({ label: 'the caller', roleId: 'admin', loginId: ADMIN.id, status: 'inactive' })
    expect((await send('PATCH', `/${STAFF_ID}`, { status: 'active' })).status).toBe(200)
  })

  it('a record with no login is nobody’s own account', async () => {
    signIn(ADMIN)
    withDb({ label: 'a record with no login', hasLogin: false })
    expect((await send('PATCH', `/${STAFF_ID}`, { status: 'inactive' })).status).toBe(200)
    expect((await send('DELETE', `/${STAFF_ID}`)).status).toBe(200)
  })
})
