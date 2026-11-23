/**
 * sec-1 (Critical, fix batch S1) — the phone number and the e-mail on a staff record that has a
 * login are how that person signs in and recovers their password: the portal's and the HR app's
 * "Forgot password?" texts a code to the number on the staff record, and the e-mailed link goes to
 * the address. So editing them is taking the login over, and it follows the owner's OQ-5a rule
 * (`canManageLoginOf`), like a password reset, a status change, a delete and a sign-out:
 *
 *   PATCH /api/staff/:id { phone | email }   a CHANGE of either, on a record that has a login
 *   POST  /api/staff/:id/setup-credentials   links a login-less record to an EXISTING login
 *
 * An Administrator may change anyone's. An HR Administrator only the people whose role they may
 * manage — Staff, Receptionist, Lab Technician or no role (and an Administrator's own deliberate
 * extras count: see staff-login-elevated.test.ts) — and always their OWN record. Everyone else's
 * answers 403 `ADMINISTRATOR_ONLY` BEFORE anything is written. A record with no login has nothing
 * to take over, and a value an editor merely echoes back unchanged is never a change.
 *
 * Without this, one PATCH plus three public calls did more than every refusal the round added:
 * HR sets the Administrator's phone to a SIM they hold, asks "Forgot password?" for that number,
 * types the code, sets a password, and signs in to the portal as the Administrator.
 *
 * Sign-in, permissions, the password hash and the session revocations are mocked; the database is
 * a fake that answers each table with fixed rows (in order, for a table read twice) and records
 * every write.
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
vi.mock('../../src/lib/password', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/password')>()),
  hashPassword: vi.fn(async () => 'hashed-for-the-test'),
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))
vi.mock('../../src/lib/pdf-render', () => ({ renderHtmlToPdf: vi.fn() }))

// ── Imports ───────────────────────────────────────────────────────────────────

import { canManageLoginOf, LOGIN_ACTION_REFUSALS } from '@denel/rbac'
import { getDb } from '../../src/db'
import { createAuditLog } from '../../src/lib/audit'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { findActiveStaffByPhone } from '../../src/lib/staff-phone'
import { formatPhoneNumber } from '../../src/lib/utils/phone'
import { staffCoreApp } from '../../src/routes/staff-core'

const app = new Hono<HonoEnv>()
app.route('/api/staff', staffCoreApp)

// The sentence is the owner-approved copy (fix batch S1): the server answers it and the HR screens
// write it beside the disabled fields, from this one constant.
const CHANGE_CONTACT_REFUSAL =
  "Only an Administrator can change this person's phone number or email, because it is how they sign in and recover their password."
const LINK_REFUSAL = "Only an Administrator can link a record to this person's existing login."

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
// A role the clinic made, holding the HR permission: not an Administrator either.
const HR_CUSTOM: Caller = {
  id: 'user-custom',
  roleId: 'people_manager',
  grants: ['staff:read', 'staff:update'],
}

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
  /** The login's RBAC role; ignored when the record has no login. */
  roleId?: string | null
  /** Better Auth's own `role` column. */
  baRole?: string | null
  hasLogin?: boolean
  /** The record's login id (default someone else's: 'user-target'). */
  loginId?: string
  /** What an Administrator gave the login on purpose (user_bundles / user_scopes rows). */
  bundles?: Array<{ bundleId: string; grantSource: string }>
  scopes?: Array<{ interfaceScope: string; granted: boolean }>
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
const OLD_PHONE = '0240000001'
const OLD_EMAIL = 'ama@clinic.test'
/** A SIM the attacker holds. */
const PLANTED_PHONE = '0245550100'

let writes: string[] = []

type Answer = unknown[] | (() => unknown[])
/** Answers a table's rows in order: the first read gets the first list, and the last list repeats. */
const inOrder =
  (...lists: unknown[][]): (() => unknown[]) =>
  () =>
    lists.length > 1 ? (lists.shift() as unknown[]) : lists[0]

function makeDb(answers: Map<string, Answer>) {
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
        const answer = answers.get(key()) ?? []
        return Promise.resolve(typeof answer === 'function' ? answer() : answer).then(
          resolve,
          reject
        )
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
  return db
}

/** What the fake holds for a login: its row, and the rows of the two extras tables. */
function loginTables(target: Target, loginId: string) {
  return [
    [
      'select:user',
      [
        {
          id: loginId,
          roleId: target.roleId ?? null,
          role: target.baRole ?? null,
          email: OLD_EMAIL,
        },
      ],
    ],
    ['select:user_bundles', (target.bundles ?? []).map((b) => ({ userId: loginId, ...b }))],
    ['select:user_scopes', (target.scopes ?? []).map((s) => ({ userId: loginId, ...s }))],
  ] as Array<[string, Answer]>
}

/** The record being edited, with a login (or none), as the fake database holds it. */
function withDb(target: Target) {
  writes = []
  const hasLogin = target.hasLogin !== false
  const userId = hasLogin ? (target.loginId ?? 'user-target') : null
  const staffRow = {
    id: STAFF_ID,
    staffId: 'FDM-S0001',
    fullName: 'Ama Owusu',
    email: OLD_EMAIL,
    phone: OLD_PHONE,
    userId,
    status: 'active',
    deletedAt: null,
    isClinicalPractitioner: false,
    isExternal: false,
    specialistId: null,
    staffType: 'internal',
    receivesCommission: false,
    positionTag: 'staff',
  }
  const answers = new Map<string, Answer>([
    ['select:staff', [staffRow]],
    ...(hasLogin ? loginTables(target, userId as string) : []),
    ['select:account', []],
    ['update:staff', [staffRow]],
  ])
  makeDb(answers)
  return { staffRow, userId }
}

const HR = { Origin: 'http://localhost:5176', 'X-App-Id': 'hr', 'Content-Type': 'application/json' }

const send = (method: string, path: string, body?: unknown) =>
  app.request(`/api/staff${path}`, {
    method,
    headers: HR,
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const json = async (res: Response) => (await res.json()) as Record<string, unknown>

/** Nothing was written and nothing was audited. */
function expectNothingDone() {
  expect(writes).toEqual([])
  expect(createAuditLog).not.toHaveBeenCalled()
}

afterEach(() => {
  vi.clearAllMocks()
})

// ── The sentence ──────────────────────────────────────────────────────────────

describe('the refusal copy', () => {
  it('is one sentence, shared by the server and the HR screens', () => {
    expect(LOGIN_ACTION_REFUSALS.changeContact).toBe(CHANGE_CONTACT_REFUSAL)
    expect(LOGIN_ACTION_REFUSALS.linkLogin).toBe(LINK_REFUSAL)
  })
})

// ── PATCH /api/staff/:id — a change of phone or e-mail ───────────────────────

const CHANGES = {
  'the phone number': { phone: PLANTED_PHONE },
  'the e-mail address': { email: 'someone.else@clinic.test' },
  'both the phone number and the e-mail address': {
    phone: PLANTED_PHONE,
    email: 'someone.else@clinic.test',
  },
  'the phone number to nothing': { phone: null },
  'the e-mail address to nothing': { email: null },
  'the phone number, with the e-mail echoed back unchanged': {
    phone: PLANTED_PHONE,
    email: OLD_EMAIL,
  },
  'the e-mail address, with the phone echoed back unchanged': {
    phone: OLD_PHONE,
    email: 'someone.else@clinic.test',
  },
  'the phone number among other profile edits': {
    position: 'Senior nurse',
    phone: PLANTED_PHONE,
    fullName: 'Ama Owusu-Ansah',
  },
}

describe('an HR administrator changing a phone number or e-mail on a record with a login', () => {
  describe.each(Object.entries(CHANGES))('changing %s', (_what, change) => {
    it.each(
      NOT_MANAGEABLE
    )('on $label is refused 403 ADMINISTRATOR_ONLY, and nothing is written', async (target) => {
      signIn(HR_ADMIN)
      withDb(target)
      const res = await send('PATCH', `/${STAFF_ID}`, change)

      expect(res.status).toBe(403)
      expect(await json(res)).toEqual({ error: CHANGE_CONTACT_REFUSAL, code: 'ADMINISTRATOR_ONLY' })
      expectNothingDone()
    })

    it.each(MANAGEABLE)('on $label is still allowed', async (target) => {
      signIn(HR_ADMIN)
      withDb(target)
      const res = await send('PATCH', `/${STAFF_ID}`, change)

      expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
      expect(writes).toContain('update:staff')
    })

    it.each([
      ...MANAGEABLE,
      ...NOT_MANAGEABLE,
    ])('by an Administrator on $label is allowed', async (target) => {
      signIn(ADMIN)
      withDb(target)
      const res = await send('PATCH', `/${STAFF_ID}`, change)

      expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
      expect(writes).toContain('update:staff')
    })
  })

  it('a custom role that holds the HR permission is no more than an HR administrator', async () => {
    signIn(HR_CUSTOM)
    withDb({ label: 'an administrator', roleId: 'admin', baRole: 'admin' })
    const res = await send('PATCH', `/${STAFF_ID}`, { phone: PLANTED_PHONE })

    expect(res.status).toBe(403)
    expect((await json(res)).code).toBe('ADMINISTRATOR_ONLY')
    expectNothingDone()
  })

  it('is refused before the rest of the same request is acted on (a status change rides along)', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'a doctor', roleId: 'doctor' })
    const res = await send('PATCH', `/${STAFF_ID}`, {
      phone: PLANTED_PHONE,
      status: 'active',
      position: 'Dentist',
    })

    expect(res.status).toBe(403)
    expectNothingDone()
  })
})

describe('a value an editor echoes back unchanged is never a change', () => {
  // The HR Identity sheet sends the whole identity block every time it saves.
  const ECHOES = {
    'the same phone number and e-mail': { phone: OLD_PHONE, email: OLD_EMAIL },
    'the same phone number in another format': { phone: '+233 24 000 0001' },
    'the same phone number with the country code': { phone: '233240000001' },
    'the same e-mail in another case, with spaces': { email: ' Ama@Clinic.TEST ' },
  }

  describe.each(Object.entries(ECHOES))('%s', (_what, echo) => {
    it.each(
      NOT_MANAGEABLE
    )('on $label saves the other fields and refuses nothing', async (target) => {
      signIn(HR_ADMIN)
      withDb(target)
      const res = await send('PATCH', `/${STAFF_ID}`, { ...echo, position: 'Senior dentist' })

      expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
      expect(writes).toContain('update:staff')
    })
  })

  it('a profile edit that sends no contact field at all is not touched', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'a doctor', roleId: 'doctor' })
    const res = await send('PATCH', `/${STAFF_ID}`, { position: 'Senior dentist' })
    expect(res.status).toBe(200)
  })

  it('clearing a phone that was never set is not a change either', async () => {
    signIn(HR_ADMIN)
    const { staffRow } = withDb({ label: 'a doctor', roleId: 'doctor' })
    staffRow.phone = null as never
    const res = await send('PATCH', `/${STAFF_ID}`, { phone: null, position: 'Senior dentist' })
    expect(res.status).toBe(200)
  })
})

describe('a person’s own record', () => {
  it('an HR administrator may change the phone number and e-mail on their own record', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'the caller', roleId: 'hr_admin', loginId: HR_ADMIN.id })
    const res = await send('PATCH', `/${STAFF_ID}`, {
      phone: PLANTED_PHONE,
      email: 'my.new.address@clinic.test',
    })

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(writes).toContain('update:staff')
  })

  it('and so may any record whose login is theirs', async () => {
    signIn(HR_CUSTOM)
    withDb({
      label: 'a second record of the caller',
      roleId: 'people_manager',
      loginId: HR_CUSTOM.id,
    })
    expect((await send('PATCH', `/${STAFF_ID}`, { phone: PLANTED_PHONE })).status).toBe(200)
  })
})

// ── The whole attack, step by step ───────────────────────────────────────────

/**
 * A database that holds exactly one staff record and its login, whatever the phone lookup asks:
 * every query chain resolves to that record, in the shape of what is selected (the joined record and
 * login, or a few columns of the record). The lookup then decides, as it does in production, by
 * checking the number it was given against the record's own — so this does not depend on how
 * `findActiveStaffByPhone` builds its query, only on what the records say.
 */
function recordsAsTheyStand(staffRow: Record<string, unknown>, login: Record<string, unknown>) {
  return {
    select(projection: Record<string, unknown>) {
      const rows =
        'staff' in projection && 'user' in projection
          ? [{ staff: staffRow, user: login }]
          : [
              {
                id: staffRow.id,
                staffId: staffRow.staffId,
                phone: staffRow.phone,
                userId: staffRow.userId,
                status: staffRow.status,
                deletedAt: staffRow.deletedAt,
              },
            ]
      const chain: unknown = new Proxy(() => undefined, {
        get: (_target, prop) =>
          prop === 'then'
            ? (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
                Promise.resolve(rows).then(resolve, reject)
            : () => chain,
      })
      return chain
    },
  }
}

describe('the take-over this closes: plant a SIM on an Administrator’s record, then use "Forgot password?"', () => {
  const ADMIN_PHONE = '0241112222'

  it('is stopped at the first step, so the planted number never resolves to the Administrator’s login', async () => {
    signIn(HR_ADMIN)
    const { staffRow } = withDb({ label: 'an administrator', roleId: 'admin', baRole: 'admin' })
    staffRow.phone = ADMIN_PHONE

    // Step 1 — HR sets the Administrator's phone number to a SIM they hold.
    const res = await send('PATCH', `/${STAFF_ID}`, { phone: PLANTED_PHONE })
    expect(res.status).toBe(403)
    expect((await json(res)).code).toBe('ADMINISTRATOR_ONLY')
    expectNothingDone()

    // Step 2 — "Forgot password?" finds the staff record by phone number
    // (routes/staff-portal.ts → lib/staff-phone.ts). The records are as they were, because nothing
    // was written: the planted number finds nobody, and the Administrator's own number still finds
    // the Administrator.
    const lookupDb = recordsAsTheyStand(staffRow, { id: 'user-target', roleId: 'admin' })
    expect(
      await findActiveStaffByPhone(lookupDb as never, formatPhoneNumber(PLANTED_PHONE))
    ).toBeNull()
    expect(
      (await findActiveStaffByPhone(lookupDb as never, formatPhoneNumber(ADMIN_PHONE)))?.user.id
    ).toBe('user-target')
  })

  it('and the same request from an Administrator goes through (they may hand a login to a new number)', async () => {
    signIn(ADMIN)
    withDb({ label: 'an administrator', roleId: 'admin', baRole: 'admin' })
    expect((await send('PATCH', `/${STAFF_ID}`, { phone: PLANTED_PHONE })).status).toBe(200)
  })
})

// ── POST /api/staff/:id/setup-credentials — linking to an EXISTING login ──────

describe('linking a record with no login to an existing login (setup-credentials)', () => {
  const OTHER_RECORD = { id: '99999999-8888-4777-8666-555555555555' }

  /**
   * A staff record with no login whose e-mail equals an existing login's: the route links them.
   * `ownedElsewhere` puts another staff record on that login already.
   */
  function withLink(login: Target, ownedElsewhere = false) {
    writes = []
    const staffRow = {
      id: STAFF_ID,
      staffId: 'FDM-S0001',
      fullName: 'Ama Owusu',
      email: OLD_EMAIL,
      phone: OLD_PHONE,
      userId: null,
      status: 'active',
      deletedAt: null,
    }
    makeDb(
      new Map<string, Answer>([
        // The record being set up, then (the new check) any other record already on the login.
        ['select:staff', inOrder([staffRow], ownedElsewhere ? [OTHER_RECORD] : [])],
        ...loginTables(login, 'user-existing'),
        ['update:staff', [staffRow]],
      ])
    )
  }

  const run = () => send('POST', `/${STAFF_ID}/setup-credentials`, {})

  it.each(
    NOT_MANAGEABLE
  )('an HR administrator may not link a record to the existing login of $label: 403 ADMINISTRATOR_ONLY, nothing written', async (target) => {
    signIn(HR_ADMIN)
    withLink(target)
    const res = await run()

    expect(res.status).toBe(403)
    expect(await json(res)).toEqual({ error: LINK_REFUSAL, code: 'ADMINISTRATOR_ONLY' })
    expectNothingDone()
  })

  it.each(
    MANAGEABLE.filter((t) => t.hasLogin !== false)
  )('an HR administrator may still link a record to the existing login of $label', async (target) => {
    signIn(HR_ADMIN)
    withLink(target)
    const res = await run()

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(await json(res)).toMatchObject({ success: true, linked: true })
    expect(writes).toEqual(['update:staff'])
    expect(vi.mocked(createAuditLog).mock.calls[0][1]).toMatchObject({
      action: 'setup_credentials',
      changes: { method: 'linked_existing_user', linkedUserId: 'user-existing' },
    })
  })

  it.each(
    NOT_MANAGEABLE
  )('an Administrator may link a record to the existing login of $label', async (target) => {
    signIn(ADMIN)
    withLink(target)
    const res = await run()

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(writes).toEqual(['update:staff'])
  })

  it('a login that already belongs to another staff record is never linked a second time: 409, nothing written', async () => {
    for (const caller of [HR_ADMIN, ADMIN]) {
      vi.clearAllMocks()
      signIn(caller)
      withLink({ label: 'a receptionist', roleId: 'receptionist' }, true)
      const res = await run()

      expect(res.status, caller.id).toBe(409)
      expect(await json(res)).toMatchObject({ code: 'LOGIN_ALREADY_LINKED' })
      expectNothingDone()
    }
  })

  it('the role is judged first, so a refusal does not tell HR whether the login is already taken', async () => {
    signIn(HR_ADMIN)
    withLink({ label: 'an administrator', roleId: 'admin', baRole: 'admin' }, true)
    const res = await run()

    expect(res.status).toBe(403)
    expect((await json(res)).code).toBe('ADMINISTRATOR_ONLY')
    expectNothingDone()
  })

  it('a record whose e-mail matches no login still gets a new one (the route’s other branch)', async () => {
    signIn(HR_ADMIN)
    writes = []
    const staffRow = {
      id: STAFF_ID,
      fullName: 'Ama Owusu',
      email: OLD_EMAIL,
      phone: OLD_PHONE,
      userId: null,
    }
    makeDb(
      new Map<string, Answer>([
        ['select:staff', [staffRow]],
        ['select:user', []],
      ])
    )
    const res = await send('POST', `/${STAFF_ID}/setup-credentials`, {
      defaultPassword: 'Correct-Horse-Battery-93',
    })

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(writes).toEqual(['insert:user', 'insert:account', 'update:staff'])
  })
})

// Pure rule, for the reader: the screens and the server judge the same role the same way.
describe('canManageLoginOf, the rule these routes apply', () => {
  it('an HR administrator manages only the everyday roles and no role', () => {
    for (const role of ['staff', 'receptionist', 'lab_technician', null]) {
      expect(canManageLoginOf(false, role), String(role)).toBe(true)
    }
    for (const role of ['admin', 'hr_admin', 'doctor', 'external_trainer', 'clinic_manager']) {
      expect(canManageLoginOf(false, role), role).toBe(false)
    }
  })
})
