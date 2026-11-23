/**
 * The kiosk (routes/kiosk.ts): PIN unlock, the scoped session it hands out, and how an operator is
 * provisioned — audit sec-3 and sec-14.
 *
 * - A PIN unlock and every later kiosk request checked `staff.status` / `deletedAt` only, never the
 *   LOGIN. A person deactivated only as a specialist (login banned, staff record still active)
 *   walked up to a paired station, typed a PIN and got a session that lists patients' names and
 *   phones and signs consents. Both gates read the login's suspension now (`isAccountDisabled`),
 *   and refuse with the same uniform 401 as every other refusal.
 * - Every unlock also wrote `user_scopes(portal) = granted:true` over whatever an administrator had
 *   decided, and gave a login with no role the `doctor` role (`COALESCE`), and renamed the login to
 *   "Dr. …" / "DT. …". The unlock writes to `user` and `user_scopes` NOTHING now. What an operator
 *   needs is made once, where the operator is provisioned (`PUT /operators/:staffId`): a login, if
 *   the person has none — with the doctor role only for an active specialist — and no scope row. The
 *   stations that hand the person over to the portal (clinical, doctor_station, dashboard) refuse
 *   the unlock when the login does not hold the portal scope on its own entitlement.
 * - The address in the audit entries is `clientIp(c)`, not a header the caller sets.
 *
 * The database is a fake keyed by table that records every write; Better Auth, the audit writer and
 * the permission engine are mocks.
 */
import { getTableName } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

type Row = Record<string, unknown>
type Write = { op: 'insert' | 'update' | 'delete'; table: string; values?: Row }

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  writes: [] as Array<{ op: string; table: string; values?: Record<string, unknown> }>,
  /** Per login: the scopes the permission engine reports. */
  scopes: {} as Record<string, Record<string, boolean>>,
  /** A write that fails, keyed `op:table` (e.g. `insert:user`). */
  failures: {} as Record<string, unknown>,
  admin: { id: 'admin-1', email: 'admin@clinic.test', name: 'Admin', roleId: 'admin' },
}))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://unit:unit@127.0.0.1:9/unit',
    BETTER_AUTH_SECRET: 'unit-test-secret-that-is-at-least-32-characters',
  },
  isDevEnvironment: () => false,
}))
vi.mock('../../src/db', () => ({ getDb: () => fakeDb() }))
vi.mock('../../src/auth', () => ({
  getAuth: () => ({ api: { signOut: async () => ({ headers: new Headers() }) } }),
}))
vi.mock('../../src/lib/issue-session', () => ({ issueUserSession: vi.fn(async () => {}) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(async () => null) }))
vi.mock('../../src/lib/rbac', () => ({
  getCurrentUser: vi.fn(async () => state.admin),
  checkPermission: vi.fn(async () => true),
}))
vi.mock('../../src/rbac/engine/PermissionEngine', () => ({
  PermissionEngine: class {
    checkScope = async (userId: string, scope: string) => state.scopes[userId]?.[scope] ?? false
  },
}))
vi.mock('../../src/lib/staff-session', () => ({ clearStaffSession: vi.fn(async () => {}) }))
vi.mock('../../src/lib/storage-router', () => ({ uploadToCategory: vi.fn() }))
vi.mock('../../src/lib/upload-validation', () => ({
  uploadProfiles: { image: {} },
  validateUpload: vi.fn(),
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logWarn: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

/** The drizzle surface the kiosk uses, answering from `state.tables` and noting every write. */
function fakeDb() {
  const select = () => {
    let table = ''
    const b = {
      from: (t: Parameters<typeof getTableName>[0]) => {
        table = getTableName(t)
        return b
      },
      leftJoin: () => b,
      innerJoin: () => b,
      where: () => b,
      orderBy: () => b,
      limit: () => b,
      for: () => b,
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
        return Promise.resolve(state.tables[table] ?? []).then(resolve, reject)
      },
    }
    return b
  }
  const writer = (op: Write['op']) => (t: Parameters<typeof getTableName>[0]) => {
    const table = getTableName(t)
    let values: Row | undefined
    const done = () => {
      state.writes.push({ op, table, values })
      const failure = state.failures[`${op}:${table}`]
      if (failure !== undefined) return Promise.reject(failure)
      return Promise.resolve([values ?? {}])
    }
    const b = {
      values: (v: Row) => {
        values = v
        return b
      },
      set: (v: Row) => {
        values = v
        return b
      },
      where: () => b,
      onConflictDoNothing: () => b,
      onConflictDoUpdate: () => b,
      returning: () => done(),
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then(resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) {
        return done().then(resolve, reject)
      },
    }
    return b
  }
  const db = {
    select,
    insert: writer('insert'),
    update: writer('update'),
    delete: writer('delete'),
    transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  }
  return db
}

import { createAuditLog } from '../../src/lib/audit'
import { issueUserSession } from '../../src/lib/issue-session'
import { hashPin, signSession } from '../../src/lib/kiosk-crypto'
import { logWarn } from '../../src/lib/logger'
import { kioskApp } from '../../src/routes/kiosk'

const app = new Hono<HonoEnv>().route('/api/kiosk', kioskApp)

const IP_HEADER = (process.env.TRUSTED_IP_HEADER ?? 'cf-connecting-ip').toLowerCase()
const PIN = '482916'
const UNIFORM = { error: 'Invalid operator or PIN' }
const NO_SESSION = { error: 'No active kiosk session' }
const HOUR = 60 * 60 * 1000

let n = 0
/** Fresh ids per test: the unlock's throttle is keyed on the device id. */
function ids() {
  n++
  return {
    deviceId: `device-${n}`,
    operatorId: `operator-${n}`,
    staffId: `staff-${n}`,
    userId: `user-${n}`,
  }
}

type Setup = {
  surface?: string
  staff?: Partial<Row>
  /** `null` = the staff member has no login at all. */
  login?: { banned?: boolean; banExpires?: Date | null } | null
  specialist?: boolean
  capabilities?: Record<string, string[]>
}

function seed(setup: Setup = {}) {
  const { deviceId, operatorId, staffId, userId } = ids()
  const surface = setup.surface ?? 'xrays'
  const hasLogin = setup.login !== null
  state.tables = {
    kiosk_devices: [
      { id: deviceId, surface, isActive: true, pairedById: 'admin-1', label: 'Station' },
    ],
    kiosk_operators: [
      {
        id: operatorId,
        staffId,
        pinHash: hashPin(PIN),
        capabilities: setup.capabilities ?? { [surface]: ['can_capture'] },
        isActive: true,
        failedAttempts: 0,
        lockedUntil: null,
        sessionEpoch: 3,
      },
    ],
    staff: [
      {
        id: staffId,
        fullName: 'Ama Owusu',
        email: 'ama@clinic.test',
        userId: hasLogin ? userId : null,
        status: 'active',
        deletedAt: null,
        banned: setup.login?.banned ?? null,
        banExpires: setup.login?.banExpires ?? null,
        ...setup.staff,
      },
    ],
    specialists: setup.specialist ? [{ id: 'spec-1', specialty: 'Dentist' }] : [],
  }
  state.scopes = {}
  return { deviceId, operatorId, staffId, userId, surface }
}

const unlock = (
  s: { deviceId: string; operatorId: string },
  pin = PIN,
  headers: Record<string, string> = {}
) =>
  app.request('/api/kiosk/session', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: 'kiosk_device=paired-token',
      ...headers,
    },
    body: JSON.stringify({ operatorId: s.operatorId, pin }),
  })

const sessionCookieOf = (res: Response) =>
  res.headers.getSetCookie().find((cookie) => cookie.startsWith('kiosk_session='))

const writesTo = (...tables: string[]) => state.writes.filter((w) => tables.includes(w.table))

beforeEach(() => {
  state.writes = []
  state.scopes = {}
  state.failures = {}
})
afterEach(() => {
  vi.clearAllMocks()
})

describe('unlocking a station with a PIN', () => {
  it('control: an active operator with a live login unlocks, and a session is made for the login', async () => {
    const s = seed()

    const res = await unlock(s)

    expect(res.status).toBe(200)
    expect(sessionCookieOf(res)).toBeDefined()
    const body = (await res.json()) as { data: { operator: unknown } }
    expect(body.data.operator).toMatchObject({ staffId: s.staffId, displayName: 'DT. Ama Owusu' })
    expect(issueUserSession).toHaveBeenCalledWith(expect.anything(), s.userId)
  })

  describe('a suspended login (audit sec-3)', () => {
    it('is refused with the uniform 401, no cookie, no session — and no failed-PIN count', async () => {
      const s = seed({ login: { banned: true } })

      const res = await unlock(s)

      expect(res.status).toBe(401)
      expect(await res.json()).toEqual(UNIFORM)
      expect(sessionCookieOf(res)).toBeUndefined()
      expect(issueUserSession).not.toHaveBeenCalled()
      expect(writesTo('kiosk_operators')).toHaveLength(0)
    })

    it('gets the very answer a wrong PIN and an unknown operator get: nothing tells them apart', async () => {
      const banned = seed({ login: { banned: true } })
      const bannedRes = await unlock(banned)

      const wrongPin = seed()
      const wrongRes = await unlock(wrongPin, '000000')

      // The fake answers from its tables: an empty operator table is an operator nobody knows.
      const unknown = seed()
      state.tables.kiosk_operators = []
      const unknownRes = await unlock(unknown)

      for (const res of [bannedRes, wrongRes, unknownRes]) {
        expect({ status: res.status, body: await res.json() }).toEqual({
          status: 401,
          body: UNIFORM,
        })
        expect(sessionCookieOf(res)).toBeUndefined()
      }
    })

    it('holds while the ban has not run out, and lifts when it has', async () => {
      const held = seed({ login: { banned: true, banExpires: new Date(Date.now() + HOUR) } })
      expect((await unlock(held)).status).toBe(401)

      const lapsed = seed({ login: { banned: true, banExpires: new Date(Date.now() - HOUR) } })
      expect((await unlock(lapsed)).status).toBe(200)
    })

    it('is checked on a staff record that is still active (the whole point: staff.status was all that was read)', async () => {
      const s = seed({ login: { banned: true }, staff: { status: 'active', deletedAt: null } })

      expect((await unlock(s)).status).toBe(401)
    })
  })

  describe('what the unlock leaves alone (audit sec-3)', () => {
    it("writes nothing to the login or its scopes: a role, a name and an administrator's revocation stay", async () => {
      const s = seed()
      // An administrator took the portal scope away from this login.
      state.scopes[s.userId] = { portal: false }
      state.tables.user_scopes = [{ userId: s.userId, interfaceScope: 'portal', granted: false }]
      state.tables.user = [{ id: s.userId, name: 'Ama Owusu', roleId: 'receptionist', role: null }]

      const res = await unlock(s)

      expect(res.status).toBe(200)
      expect(writesTo('user', 'user_scopes')).toEqual([])
      expect(writesTo('staff')).toEqual([])
    })

    it('does not give a login that has no role the doctor role', async () => {
      const s = seed()
      state.tables.user = [{ id: s.userId, name: 'Ama Owusu', roleId: null, role: null }]

      await unlock(s)

      expect(writesTo('user')).toEqual([])
    })

    it('does not make a login for a staff member who has none', async () => {
      const s = seed({ login: null })

      const res = await unlock(s)

      expect(res.status).toBe(200)
      expect(writesTo('user', 'user_scopes', 'staff')).toEqual([])
      // …so there is nobody to make a session for; the station's own session (the cookie) is enough.
      expect(issueUserSession).not.toHaveBeenCalled()
      expect(sessionCookieOf(res)).toBeDefined()
    })
  })

  describe('a station that hands the person over to the portal', () => {
    for (const surface of ['clinical', 'doctor_station', 'dashboard']) {
      it(`${surface}: opens only for a login that holds the portal scope itself`, async () => {
        const s = seed({ surface })
        state.scopes[s.userId] = { portal: true }

        const res = await unlock(s)

        expect(res.status).toBe(200)
        expect(issueUserSession).toHaveBeenCalledWith(expect.anything(), s.userId)
      })

      it(`${surface}: is refused (uniform 401, no cookie) when the scope is revoked or was never there — and is not granted`, async () => {
        const s = seed({ surface })
        state.scopes[s.userId] = { portal: false }

        const res = await unlock(s)

        expect(res.status).toBe(401)
        expect(await res.json()).toEqual(UNIFORM)
        expect(sessionCookieOf(res)).toBeUndefined()
        expect(issueUserSession).not.toHaveBeenCalled()
        expect(writesTo('user', 'user_scopes')).toEqual([])
      })
    }

    // Final review R1-9: the refusal answered the uniform 401 and left no trace, so an operator
    // provisioned before the unlock stopped granting the scope typed a right PIN again and again
    // and the administrator had nothing to read. The answer stays uniform; the server log says why.
    it('a refused hand-off leaves a warning in the server log, with no personal data, and the answer stays uniform', async () => {
      const s = seed({ surface: 'doctor_station' })
      state.scopes[s.userId] = { portal: false }

      const res = await unlock(s)

      expect(res.status).toBe(401)
      expect(await res.json()).toEqual(UNIFORM)
      expect(logWarn).toHaveBeenCalledTimes(1)
      const [message, data] = vi.mocked(logWarn).mock.calls[0]
      expect(message).toMatch(/hand-off refused.*portal scope/i)
      expect(data).toEqual({ operatorId: s.operatorId, surface: 'doctor_station' })
      expect(JSON.stringify(vi.mocked(logWarn).mock.calls)).not.toMatch(
        new RegExp(`${s.userId}|${s.staffId}|Ama|ama@clinic`)
      )
    })

    it('an unlock that hands over fine logs no warning', async () => {
      const s = seed({ surface: 'doctor_station' })
      state.scopes[s.userId] = { portal: true }

      expect((await unlock(s)).status).toBe(200)
      expect(logWarn).not.toHaveBeenCalled()
    })

    it('is refused for a person with no login: there is nothing to hand over', async () => {
      const s = seed({ surface: 'doctor_station', login: null })

      const res = await unlock(s)

      expect(res.status).toBe(401)
      expect(sessionCookieOf(res)).toBeUndefined()
    })

    it('a station that stays inside the kiosk (x-rays, consents) needs no portal scope', async () => {
      for (const surface of ['xrays', 'consents']) {
        const s = seed({ surface })
        state.scopes[s.userId] = { portal: false }

        expect((await unlock(s)).status, surface).toBe(200)
      }
    })
  })

  describe('the address in its audit entry (audit sec-14)', () => {
    it('is the one the trusted proxy reports', async () => {
      const s = seed()

      await unlock(s, PIN, { [IP_HEADER]: '203.0.113.9', 'x-forwarded-for': '6.6.6.6' })

      expect(createAuditLog).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ ipAddress: '203.0.113.9' })
      )
    })

    it('is not an x-forwarded-for the caller wrote', async () => {
      const s = seed()

      await unlock(s, PIN, { 'x-forwarded-for': '6.6.6.6' })

      expect(createAuditLog).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ ipAddress: null })
      )
    })
  })
})

describe('the scoped session on later requests (verifyKioskSession)', () => {
  /** A signed kiosk session cookie for the seeded device and operator. */
  function sessionFor(s: { deviceId: string; operatorId: string }, surface = 'xrays') {
    const token = signSession({
      deviceId: s.deviceId,
      operatorId: s.operatorId,
      surface,
      epoch: 3,
      exp: Date.now() + HOUR,
    })
    return { Cookie: `kiosk_session=${token}` }
  }
  const askTypes = (headers: Record<string, string>) =>
    app.request('/api/kiosk/xrays/types', { headers })

  it('control: a live operator keeps working', async () => {
    const s = seed()
    state.tables.xray_types = [{ id: 'type-1', name: 'Bitewing' }]

    const res = await askTypes(sessionFor(s))

    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown }).data).toEqual([
      { id: 'type-1', name: 'Bitewing' },
    ])
  })

  it('a login suspended after the unlock cuts the session off on its very next request', async () => {
    const s = seed({ login: { banned: true } })

    const res = await askTypes(sessionFor(s))

    expect(res.status).toBe(401)
    expect(await res.json()).toEqual(NO_SESSION)
  })

  it('every kiosk route behind the guard refuses it, not only the one list', async () => {
    const s = seed({ login: { banned: true }, surface: 'consents' })
    const headers = sessionFor(s, 'consents')

    for (const path of ['/api/kiosk/consents/templates', '/api/kiosk/consents/patients?q=ama']) {
      const res = await app.request(path, { headers })
      expect(res.status, path).toBe(401)
    }
  })

  it('a ban that has run out no longer cuts it off', async () => {
    const s = seed({ login: { banned: true, banExpires: new Date(Date.now() - HOUR) } })

    expect((await askTypes(sessionFor(s))).status).toBe(200)
  })

  it('a kiosk-only operator with no login is not affected', async () => {
    const s = seed({ login: null })

    expect((await askTypes(sessionFor(s))).status).toBe(200)
  })

  it('control: an inactive staff record still cuts it off', async () => {
    const s = seed({ staff: { status: 'inactive' } })

    expect((await askTypes(sessionFor(s))).status).toBe(401)
  })
})

describe('provisioning an operator (PUT /operators/:staffId) — the one place a login is made', () => {
  const put = (staffId: string, body: Record<string, unknown>) =>
    app.request(`/api/kiosk/operators/${staffId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const NEW_OPERATOR = { pin: PIN, capabilities: { xrays: ['can_capture'] } }

  it('a new operator who has no login gets one, linked to the staff record — with no role for a technician', async () => {
    const s = seed({ login: null })
    state.tables.kiosk_operators = []

    const res = await put(s.staffId, NEW_OPERATOR)

    expect(res.status).toBe(200)
    const created = writesTo('user')
    expect(created).toHaveLength(1)
    expect(created[0].op).toBe('insert')
    expect(created[0].values).toMatchObject({
      id: `kiosk-user-${s.staffId}`,
      email: 'ama@clinic.test',
      emailVerified: true,
    })
    expect(created[0].values).not.toHaveProperty('roleId')
    expect(created[0].values).not.toHaveProperty('role')
    expect(writesTo('staff')).toEqual([
      { op: 'update', table: 'staff', values: { userId: `kiosk-user-${s.staffId}` } },
    ])
    // The login made on the way is named in the audit entry of the save.
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ changes: { createdLogin: `kiosk-user-${s.staffId}` } })
    )
  })

  it('…and the doctor role when the person is an active specialist', async () => {
    const s = seed({ login: null, specialist: true })
    state.tables.kiosk_operators = []

    await put(s.staffId, NEW_OPERATOR)

    expect(writesTo('user')[0].values).toMatchObject({ roleId: 'doctor', role: 'doctor' })
  })

  it('a person who already has a login keeps it exactly as it is: no login, no role, no staff change', async () => {
    const s = seed()
    state.tables.kiosk_operators = []

    const res = await put(s.staffId, NEW_OPERATOR)

    expect(res.status).toBe(200)
    expect(writesTo('user', 'staff')).toEqual([])
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ changes: null })
    )
  })

  it('writes no scope row, for anyone: the administrator decides who reaches the portal', async () => {
    const withLogin = seed()
    state.tables.kiosk_operators = []
    await put(withLogin.staffId, NEW_OPERATOR)

    const without = seed({ login: null, specialist: true })
    state.tables.kiosk_operators = []
    await put(without.staffId, NEW_OPERATOR)

    expect(writesTo('user_scopes')).toEqual([])
  })

  // Final review R1-8: a login was made for ANY staff record, a deactivated or deleted one included,
  // and nothing suspended it, so it could still be given a password by the e-mailed reset link.
  describe('a staff record that is not active gets no login (R1-8)', () => {
    const NOT_ACTIVE: Array<[string, Partial<Row>]> = [
      ['inactive', { status: 'inactive' }],
      ['suspended', { status: 'suspended' }],
      ['deleted', { deletedAt: new Date('2026-05-01') }],
    ]

    it.each(NOT_ACTIVE)('%s: the save says so, and nothing is written', async (_label, staff) => {
      const s = seed({ login: null, staff })
      state.tables.kiosk_operators = []

      const res = await put(s.staffId, NEW_OPERATOR)

      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'This staff member is not active.' })
      expect(writesTo('user', 'staff', 'kiosk_operators', 'user_scopes')).toEqual([])
    })

    it('an operator saved again for a record that is not active and has no login is refused too', async () => {
      const s = seed({ login: null, staff: { status: 'inactive' } })

      const res = await put(s.staffId, { pin: '135790' })

      expect(res.status).toBe(400)
      expect(writesTo('user', 'staff')).toEqual([])
    })

    it('control: an inactive record that already has a login is not refused, and gets no second login', async () => {
      const s = seed({ staff: { status: 'inactive' } })
      state.tables.kiosk_operators = []

      const res = await put(s.staffId, NEW_OPERATOR)

      expect(res.status).toBe(200)
      expect(writesTo('user', 'staff')).toEqual([])
    })
  })

  describe('an e-mail that belongs to another login (R1-8)', () => {
    /** What drizzle throws: its wrapper, the Postgres error on `cause`. */
    const emailTaken = Object.assign(new Error('Failed query: insert into "user"'), {
      cause: { code: '23505', constraint: 'user_email_unique' },
    })

    it('is told in a sentence, not as "Failed to set operator PIN"', async () => {
      const s = seed({ login: null })
      state.tables.kiosk_operators = []
      state.failures['insert:user'] = emailTaken

      const res = await put(s.staffId, NEW_OPERATOR)

      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ error: 'That email already belongs to another login.' })
    })

    it('any other failure is still the generic 500', async () => {
      const s = seed({ login: null })
      state.tables.kiosk_operators = []
      state.failures['insert:user'] = new Error('connection lost')

      const res = await put(s.staffId, NEW_OPERATOR)

      expect(res.status).toBe(500)
      expect(await res.json()).toEqual({ error: 'Failed to set operator PIN' })
    })
  })

  it('an operator saved again (new PIN) who still has no login gets one then', async () => {
    const s = seed({ login: null })

    const res = await put(s.staffId, { pin: '135790' })

    expect(res.status).toBe(200)
    expect(writesTo('user')).toHaveLength(1)
    expect(writesTo('user_scopes')).toEqual([])
  })
})

describe('pairing a device (POST /pair) records the trusted address too', () => {
  it('not an x-forwarded-for the caller wrote', async () => {
    const s = seed()
    state.tables.kiosk_devices = [
      {
        id: s.deviceId,
        surface: 'xrays',
        label: 'Station',
        isActive: true,
        pairedById: 'admin-1',
        pairingExpiresAt: new Date(Date.now() + HOUR),
      },
    ]

    const res = await app.request('/api/kiosk/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '6.6.6.6' },
      body: JSON.stringify({ code: 'ABCDEFGH' }),
    })

    expect(res.status).toBe(200)
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ ipAddress: null })
    )
  })
})
