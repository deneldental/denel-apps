/**
 * sec-10 (fix batch S1) — `canManageLoginOf` judges a login by its role label, and "no role" counts as
 * manageable by an HR Administrator. But an Administrator can give a person with NO role real access
 * on purpose: a bundle of their own (Access Management → Edit access → bundles), or the clinic portal
 * or the HR app as a one-off exception (`user_scopes`). Such a login is not "nobody in particular": it
 * can reach what the bundle or the app opens. Left as "no role", HR could reset its password,
 * deactivate it, sign it out — and, with sec-1, take it over by editing its phone number.
 *
 * So the backend's resolution of a login's role (lib/login-guard.ts, used by every route that acts on
 * a login through a staff record) reports such a login as a role that is NOT one HR may manage
 * (`ELEVATED_NO_ROLE`, not in `HR_ASSIGNABLE_ROLES`): Administrator-only. The HR screens already
 * disable their buttons from the `loginRole` the staff routes send, so they follow.
 *
 * What does NOT count: what HR's own onboarding writes for everyone — the Team app (`pwa`) scope and
 * the standard bundle granted by the clinic tag (`auto_position_tag`) — and a scope that was revoked.
 * Otherwise every person HR creates without a role would be out of HR's reach, which is the opposite
 * of the rule.
 *
 * The database is a fake that answers each table with fixed rows and records every write.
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
// The status helpers have their own tests; here they only show whether the route got that far.
vi.mock('../../src/lib/staff-status', () => ({
  setStaffStatus: vi.fn(async () => ({
    status: 'inactive',
    login: { state: 'suspended', changed: true, heldBy: 'staff-record' },
  })),
  softDeleteStaff: vi.fn(async () => ({
    login: { state: 'suspended', changed: true, heldBy: 'staff-record' },
  })),
}))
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

import { canManageLoginOf, ELEVATED_NO_ROLE, LOGIN_ACTION_REFUSALS } from '@denel/rbac'
import { getDb } from '../../src/db'
import { revokeAllSessionsForUser } from '../../src/lib/account-sessions'
import { createAuditLog } from '../../src/lib/audit'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { setStaffStatus, softDeleteStaff } from '../../src/lib/staff-status'
import { revokeTrustedDevicesOfLogin } from '../../src/lib/staff-trusted-device'
import { staffCoreApp } from '../../src/routes/staff-core'

const app = new Hono<HonoEnv>()
app.route('/api/staff', staffCoreApp)

// ── Callers ───────────────────────────────────────────────────────────────────

interface Caller {
  id: string
  roleId: string
  grants: string[]
}
const GRANTS = ['staff:read', 'staff:update', 'staff:delete']
const ADMIN: Caller = { id: 'user-admin', roleId: 'admin', grants: GRANTS }
const HR_ADMIN: Caller = { id: 'user-hr', roleId: 'hr_admin', grants: GRANTS }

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

// ── Targets: people with NO role, with and without extras an Administrator gave ─

interface Target {
  label: string
  roleId?: string | null
  baRole?: string | null
  bundles?: Array<{ bundleId: string; grantSource: string }>
  scopes?: Array<{ interfaceScope: string; granted: boolean }>
}

const MANUAL = { bundleId: 'bundle_financial_full', grantSource: 'manual' }
const ON_ONBOARDING = { bundleId: 'bundle_pwa_standard', grantSource: 'auto_position_tag' }

/** A login with no role that an Administrator gave something on purpose. */
const ELEVATED: Target[] = [
  { label: 'no role + a bundle an Administrator granted', bundles: [MANUAL] },
  {
    label: 'no role + a bundle whose source is not the clinic tag',
    bundles: [{ bundleId: 'bundle_x', grantSource: 'imported' }],
  },
  {
    label: 'no role + the standard bundle AND a manual one',
    bundles: [ON_ONBOARDING, MANUAL],
  },
  {
    label: 'no role + the clinic portal as an exception',
    scopes: [{ interfaceScope: 'portal', granted: true }],
  },
  {
    label: 'no role + the HR app as an exception',
    scopes: [{ interfaceScope: 'hr', granted: true }],
  },
  {
    label: 'no role + the Team app AND the HR app',
    scopes: [
      { interfaceScope: 'pwa', granted: true },
      { interfaceScope: 'hr', granted: true },
    ],
  },
]
/** A login with no role and nothing beyond what HR's own onboarding writes. */
const ORDINARY: Target[] = [
  { label: 'no role and nothing else' },
  {
    label: 'no role + exactly what HR onboarding gives (the Team app and the standard bundle)',
    bundles: [ON_ONBOARDING],
    scopes: [{ interfaceScope: 'pwa', granted: true }],
  },
  {
    label: 'no role + a portal that was revoked',
    scopes: [{ interfaceScope: 'portal', granted: false }],
  },
  {
    label: 'no role + an HR app that was revoked',
    scopes: [{ interfaceScope: 'hr', granted: false }],
  },
]
/** Where a role is set, the role decides — extras change nothing. */
const WITH_A_ROLE: Target[] = [
  { label: 'a receptionist with a manual bundle', roleId: 'receptionist', bundles: [MANUAL] },
  {
    label: 'staff with the portal as an exception',
    roleId: 'staff',
    scopes: [{ interfaceScope: 'portal', granted: true }],
  },
]

const STAFF_ID = '11111111-2222-3333-4444-555555555555'
const PASSWORD = 'Correct-Horse-Battery-93'

let writes: string[] = []
let selects: string[] = []

interface Fake {
  staffRow: Record<string, unknown>
  queryRows: Array<Record<string, unknown>>
}

/** The fake database: a table answers fixed rows; the staff `query` helpers answer the list and the record. */
function withDb(target: Target, sessionRows: unknown[] = []): Fake {
  writes = []
  selects = []
  const loginId = 'user-target'
  const staffRow = {
    id: STAFF_ID,
    staffId: 'FDM-S0001',
    fullName: 'Ama Owusu',
    email: 'ama@clinic.test',
    phone: '0240000001',
    userId: loginId,
    status: 'active',
    deletedAt: null,
    isClinicalPractitioner: false,
    isExternal: false,
    specialistId: null,
    staffType: 'internal',
    receivesCommission: false,
    positionTag: 'staff',
    roleId: target.roleId ?? null,
    baRole: target.baRole ?? null,
  }
  const loginRow = {
    id: loginId,
    roleId: target.roleId ?? null,
    role: target.baRole ?? null,
    email: 'ama@clinic.test',
  }
  const queryRows = [
    {
      ...staffRow,
      documents: [],
      requests: [],
      performanceScores: [],
      trainingProgress: [],
      authUser: { roleId: loginRow.roleId, role: loginRow.role, banned: false },
    },
  ]
  const answers = new Map<string, unknown[]>([
    ['select:staff', [staffRow]],
    ['select:user', [loginRow]],
    ['select:user_bundles', (target.bundles ?? []).map((b) => ({ userId: loginId, ...b }))],
    ['select:user_scopes', (target.scopes ?? []).map((s) => ({ userId: loginId, ...s }))],
    ['select:account', []],
    ['select:session', sessionRows],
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
    query: {
      staff: {
        findMany: async () => queryRows,
        findFirst: async () => queryRows[0],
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
  return { staffRow, queryRows }
}

const HR = { Origin: 'http://localhost:5176', 'X-App-Id': 'hr', 'Content-Type': 'application/json' }

const send = (method: string, path: string, body?: unknown) =>
  app.request(`/api/staff${path}`, {
    method,
    headers: HR,
    body: body === undefined ? undefined : JSON.stringify(body),
  })

// biome-ignore lint/suspicious/noExplicitAny: a test reads a JSON body of a shape it asserts as it goes
const json = async (res: Response) => (await res.json()) as Record<string, any>

function expectNothingDone() {
  expect(writes).toEqual([])
  expect(setStaffStatus).not.toHaveBeenCalled()
  expect(softDeleteStaff).not.toHaveBeenCalled()
  expect(revokeAllSessionsForUser).not.toHaveBeenCalled()
  expect(revokeTrustedDevicesOfLogin).not.toHaveBeenCalled()
  expect(createAuditLog).not.toHaveBeenCalled()
}

afterEach(() => {
  vi.clearAllMocks()
})

// ── Every door that acts on a login judges the same role ─────────────────────

const DOORS = {
  'reset the password': {
    run: () => send('POST', `/${STAFF_ID}/reset-password`, { newPassword: PASSWORD }),
    refusal: LOGIN_ACTION_REFUSALS.resetPassword,
  },
  deactivate: {
    run: () => send('PATCH', `/${STAFF_ID}`, { status: 'inactive' }),
    refusal: LOGIN_ACTION_REFUSALS.changeStatus,
  },
  'delete the record': {
    run: () => send('DELETE', `/${STAFF_ID}`),
    refusal: LOGIN_ACTION_REFUSALS.delete,
  },
  'change the phone number': {
    run: () => send('PATCH', `/${STAFF_ID}`, { phone: '0245550100' }),
    refusal: LOGIN_ACTION_REFUSALS.changeContact,
  },
  'sign out everywhere': {
    run: () => send('DELETE', `/${STAFF_ID}/sessions`),
    refusal: LOGIN_ACTION_REFUSALS.signOut,
  },
} as const

describe.each(Object.entries(DOORS))('%s', (_name, door) => {
  it.each(
    ELEVATED
  )('an HR administrator is refused 403 ADMINISTRATOR_ONLY for $label, and nothing happens', async (target) => {
    signIn(HR_ADMIN)
    withDb(target)
    const res = await door.run()

    expect(res.status).toBe(403)
    expect(await json(res)).toMatchObject({ error: door.refusal, code: 'ADMINISTRATOR_ONLY' })
    expectNothingDone()
  })

  it.each([
    ...ORDINARY,
    ...WITH_A_ROLE,
  ])('an HR administrator may still act on $label', async (target) => {
    signIn(HR_ADMIN)
    withDb(target)
    const res = await door.run()
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
  })

  it.each([...ELEVATED, ...ORDINARY])('an Administrator may act on $label', async (target) => {
    signIn(ADMIN)
    withDb(target)
    const res = await door.run()
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
  })
})

// ── What the HR screens are sent ─────────────────────────────────────────────

describe('the loginRole the staff routes send, which the HR screens disable their buttons from', () => {
  it.each(ELEVATED)('the staff list reports $label as a role HR may not manage', async (target) => {
    signIn(HR_ADMIN)
    withDb(target)
    const res = await send('GET', '')
    const [row] = (await json(res)).data
    expect(row.loginRole).toBeTruthy()
    expect(canManageLoginOf(false, row.loginRole)).toBe(false)
    expect(canManageLoginOf(true, row.loginRole)).toBe(true)
    // The record's own role is still what it is: none.
    expect(row.role).toBeNull()
  })

  it.each(
    ELEVATED
  )('the staff record reports $label as a role HR may not manage', async (target) => {
    signIn(HR_ADMIN)
    withDb(target)
    const res = await send('GET', `/${STAFF_ID}`)
    const { data } = await json(res)
    expect(data.loginRole).toBeTruthy()
    expect(canManageLoginOf(false, data.loginRole)).toBe(false)
    expect(data.role).toBeNull()
  })

  it.each(
    ORDINARY
  )('the list and the record report $label as no role, which HR manages', async (target) => {
    signIn(HR_ADMIN)
    withDb(target)
    expect((await json(await send('GET', ''))).data[0].loginRole).toBeNull()
    expect((await json(await send('GET', `/${STAFF_ID}`))).data.loginRole).toBeNull()
  })

  it('a role set wins over any extra, and Better Auth’s administrator column still counts', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'a receptionist', roleId: 'receptionist', bundles: [MANUAL] })
    expect((await json(await send('GET', ''))).data[0].loginRole).toBe('receptionist')

    withDb({ label: 'an administrator by column', roleId: null, baRole: 'admin' })
    expect((await json(await send('GET', ''))).data[0].loginRole).toBe('admin')
  })

  // T1 / 6-9: the field itself, exactly. The HR screens decide Offboard / reset / status from
  // `staff.loginRole ?? staff.role`, so a route that stopped sending it would offer an
  // Administrator's record actions the server then refuses; the cases above only check what the
  // value lets a caller do, these pin the three values.
  describe('the three values the screens read', () => {
    it('an Administrator login is reported as admin, by role id and by Better Auth’s column', async () => {
      signIn(HR_ADMIN)
      withDb({ label: 'an administrator by role', roleId: 'admin' })
      expect((await json(await send('GET', ''))).data[0].loginRole).toBe('admin')
      expect((await json(await send('GET', `/${STAFF_ID}`))).data.loginRole).toBe('admin')

      withDb({ label: 'an administrator by column', roleId: null, baRole: 'admin' })
      expect((await json(await send('GET', ''))).data[0].loginRole).toBe('admin')
      expect((await json(await send('GET', `/${STAFF_ID}`))).data.loginRole).toBe('admin')
    })

    it('a login with no role that holds a bundle an Administrator gave is the sentinel, exactly', async () => {
      signIn(HR_ADMIN)
      withDb({ label: 'no role + a manual bundle', bundles: [MANUAL] })

      expect((await json(await send('GET', ''))).data[0].loginRole).toBe(ELEVATED_NO_ROLE)
      expect((await json(await send('GET', `/${STAFF_ID}`))).data.loginRole).toBe(ELEVATED_NO_ROLE)
    })

    it('a record with no login at all is null, whatever the database holds for the login', async () => {
      signIn(HR_ADMIN)
      const fake = withDb({
        label: 'no login, but extras that would elevate one',
        bundles: [MANUAL],
      })
      fake.queryRows[0].userId = null
      fake.queryRows[0].authUser = null

      const list = (await json(await send('GET', ''))).data[0]
      expect(list.loginRole).toBeNull()
      expect(list.role).toBeNull()
      const record = (await json(await send('GET', `/${STAFF_ID}`))).data
      expect(record.loginRole).toBeNull()
      expect(record.role).toBeNull()
    })
  })

  it('the extras are looked up only for people with no role (no wasted queries for everyone else)', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'a receptionist', roleId: 'receptionist' })
    await send('GET', '')
    expect(selects).not.toContain('user_bundles')
    expect(selects).not.toContain('user_scopes')

    withDb({ label: 'no role', roleId: null })
    await send('GET', '')
    expect(selects.filter((t) => t === 'user_bundles')).toHaveLength(1)
    expect(selects.filter((t) => t === 'user_scopes')).toHaveLength(1)
  })
})

describe('the Sessions tab judges the same role', () => {
  const session = {
    id: 'PortalSession0000000000000000001',
    appScope: 'portal',
    userAgent: 'Mozilla/5.0',
    ipAddress: '41.66.10.20',
    createdAt: new Date('2026-10-29T08:00:00Z'),
    updatedAt: new Date('2026-10-29T09:30:00Z'),
    expiresAt: new Date('2026-11-05T09:30:00Z'),
  }

  it('hides the network addresses of a login only an Administrator may manage', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'elevated', roleId: null, bundles: [MANUAL] }, [session])
    const res = await send('GET', `/${STAFF_ID}/sessions`)
    expect(res.status).toBe(200)
    expect((await json(res)).data[0].ipAddress).toBeNull()
  })

  it('shows them for an ordinary no-role login', async () => {
    signIn(HR_ADMIN)
    withDb({ label: 'ordinary', roleId: null }, [session])
    const res = await send('GET', `/${STAFF_ID}/sessions`)
    expect((await json(res)).data[0].ipAddress).toBe('41.66.10.20')
  })
})
