/**
 * P1-25 — the staff page's Sessions routes, attacked from every side (production walkthrough,
 * Task 4.5):
 *
 *   GET    /api/staff/:id/sessions             the person's signed-in devices (staff:read)
 *   DELETE /api/staff/:id/sessions/:sessionId  sign one device out (staff:update)
 *   DELETE /api/staff/:id/sessions             sign out everywhere (staff:update)
 *
 * All three answer only the portal and the HR app. Who may be signed out follows the owner's
 * answer to OQ-5a (`canManageSessionsOf`): an Administrator anyone; an HR Administrator only Staff,
 * Receptionist, Lab Technician or no-role people. Nobody ends the session they are using through
 * this route, and "everywhere" for yourself keeps it. A session is found only together with the
 * person's own id, so an id of anyone else's session answers 404 (the SQL itself is pinned in
 * tests/unit/user-sessions.test.ts; the real-database version is
 * tests/integration/staff-sessions.test.ts).
 *
 * Fix round 1 (review M1–M3, M13): the trust of the person's phones ends BEFORE their sessions, in
 * the same transaction, for every staff record of the login; someone the caller may not sign out
 * is listed without network addresses; and the session ended is always the target's.
 *
 * Sign-in, permissions and Better Auth are mocked; the database is a fake that answers each table
 * with fixed rows and records every write, in order, with the transaction around them.
 */
import { getTableName } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Module mocks ──────────────────────────────────────────────────────────────

/** Every write and every revoke, in the order they happened. */
const log: string[] = []

const getSession = vi.fn<() => Promise<unknown>>()
vi.mock('../../src/auth', () => ({
  getAuth: () => ({ api: { getSession } }),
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
  revokeAllSessionsForUser: vi.fn(async () => {
    log.push('revoke:all-sessions')
  }),
}))
vi.mock('../../src/lib/staff-trusted-device', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/staff-trusted-device')>()),
  revokeAllStaffDevices: vi.fn(async () => {
    log.push('revoke:devices-of-one-record')
  }),
  revokeTrustedDevicesOfLogin: vi.fn(async () => {
    log.push('revoke:devices-of-login')
  }),
}))
// A spy that still does the real work: which session, of whom, is asked to end.
vi.mock('../../src/lib/user-sessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/user-sessions')>()
  return { ...actual, revokeUserSession: vi.fn(actual.revokeUserSession) }
})
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))
vi.mock('../../src/lib/pdf-render', () => ({ renderHtmlToPdf: vi.fn() }))

// ── Imports ───────────────────────────────────────────────────────────────────

import { getDb } from '../../src/db'
import { revokeAllSessionsForUser } from '../../src/lib/account-sessions'
import { createAuditLog } from '../../src/lib/audit'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import {
  revokeAllStaffDevices,
  revokeTrustedDevicesOfLogin,
} from '../../src/lib/staff-trusted-device'
import { revokeUserSession } from '../../src/lib/user-sessions'
import { staffCoreApp } from '../../src/routes/staff-core'

const app = new Hono<HonoEnv>()
app.route('/api/staff', staffCoreApp)

// ── People ────────────────────────────────────────────────────────────────────

const ROLE_GRANTS: Record<string, string[]> = {
  admin: ['staff:read', 'staff:update'],
  hr_admin: ['staff:read', 'staff:update'],
  // A receptionist holds no staff permission at all; one who could read staff records still
  // could not sign anyone out.
  receptionist: ['staff:read'],
}

interface Caller {
  id: string
  roleId: string
}
const ADMIN: Caller = { id: 'user-admin', roleId: 'admin' }
const HR_ADMIN: Caller = { id: 'user-hr', roleId: 'hr_admin' }
const RECEPTIONIST: Caller = { id: 'user-recep', roleId: 'receptionist' }

function signIn(caller: Caller | null) {
  vi.mocked(getCurrentUser).mockResolvedValue(
    caller
      ? {
          id: caller.id,
          email: `${caller.id}@clinic.test`,
          name: caller.id,
          role: null,
          roleId: caller.roleId,
        }
      : null
  )
  vi.mocked(checkPermission).mockImplementation(async (_c, userId, module, action) => {
    const who = [ADMIN, HR_ADMIN, RECEPTIONIST].find((p) => p.id === userId)
    return !!who && (ROLE_GRANTS[who.roleId] ?? []).includes(`${module}:${action}`)
  })
}

/** Better Auth's answer for the session the request is using. */
function usingSession(userId: string | null, sessionId: string | null) {
  getSession.mockResolvedValue(
    userId && sessionId ? { user: { id: userId }, session: { id: sessionId } } : null
  )
}

// ── A fake database ───────────────────────────────────────────────────────────

const STAFF_ID = '11111111-2222-3333-4444-555555555555'
const PORTAL_SESSION = 'PortalSession0000000000000000001'
const TEAM_SESSION = 'TeamAppSession000000000000000001'
const OLD_SESSION = 'OldSessionNoApp00000000000000001'
const CURRENT_SESSION = 'AdminsCurrentSession000000000001'
const TOKEN = 'the-cookie-token-that-must-never-leave'

interface Target {
  userId: string | null
  roleId?: string | null
  baRole?: string | null
}

const sessionRow = (id: string, appScope: string | null, userId?: string) => ({
  id,
  appScope,
  token: TOKEN,
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36',
  ipAddress: '41.66.10.20',
  createdAt: new Date('2026-10-29T08:00:00Z'),
  updatedAt: new Date('2026-10-29T09:30:00Z'),
  expiresAt: new Date('2026-11-05T09:30:00Z'),
  userId,
})

function withDb(target: Target | null, sessions: ReturnType<typeof sessionRow>[] = []) {
  log.length = 0
  // A session belongs to the target unless the test says otherwise.
  const rows = sessions.map((s) => ({ ...s, userId: s.userId ?? target?.userId ?? undefined }))
  const answers = new Map<string, unknown[]>([
    [
      'select:staff',
      target
        ? [
            {
              staffId: STAFF_ID,
              fullName: 'Ama Owusu',
              userId: target.userId,
              roleId: target.roleId ?? null,
              baRole: target.baRole ?? null,
            },
          ]
        : [],
    ],
    ['select:session', rows],
    // A delete answers with the rows it removed; the fake removes every row it was given.
    ['delete:session', rows.map(({ id, appScope }) => ({ id, appScope }))],
  ])
  const builder = (key: () => string) => {
    const b = {
      from: () => b,
      leftJoin: () => b,
      innerJoin: () => b,
      where: () => b,
      orderBy: () => b,
      limit: () => b,
      set: () => b,
      returning: () => b,
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
        // A count asks for one row with `n`.
        if (key() === 'select:session:count') {
          return Promise.resolve([{ n: rows.length }]).then(resolve, reject)
        }
        return Promise.resolve(answers.get(key()) ?? []).then(resolve, reject)
      },
    }
    return b
  }
  const db = {
    select(projection?: Record<string, unknown>) {
      let table = ''
      const isCount = !!projection && 'n' in projection
      const b = builder(() => `select:${table}${isCount ? ':count' : ''}`)
      b.from = ((t: Parameters<typeof getTableName>[0]) => {
        table = getTableName(t)
        return b
      }) as typeof b.from
      return b
    },
    delete(t: Parameters<typeof getTableName>[0]) {
      log.push(`delete:${getTableName(t)}`)
      return builder(() => `delete:${getTableName(t)}`)
    },
    update(t: Parameters<typeof getTableName>[0]) {
      log.push(`update:${getTableName(t)}`)
      return builder(() => `update:${getTableName(t)}`)
    },
    async transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
      log.push('transaction:begin')
      const result = await work(db)
      log.push('transaction:commit')
      return result
    },
  }
  vi.mocked(getDb).mockReturnValue(db as never)
  return db
}

const HR = { Origin: 'http://localhost:5176', 'X-App-Id': 'hr' }
const PORTAL = { Origin: 'http://localhost:5173', 'X-App-Id': 'portal' }
const TEAM = { Origin: 'http://localhost:5175', 'X-App-Id': 'pwa' }

const call = (method: string, path: string, headers: Record<string, string> = HR) =>
  app.request(`/api/staff${path}`, { method, headers })

const body = async (res: Response) => (await res.json()) as Record<string, unknown>

/** Nothing was signed out and no device trust was cleared. */
function expectNothingEnded() {
  expect(log).toEqual([])
  expect(revokeAllSessionsForUser).not.toHaveBeenCalled()
  expect(revokeAllStaffDevices).not.toHaveBeenCalled()
  expect(revokeTrustedDevicesOfLogin).not.toHaveBeenCalled()
  expect(createAuditLog).not.toHaveBeenCalled()
}

beforeEach(() => {
  usingSession(null, null)
})

afterEach(() => {
  vi.clearAllMocks()
})

// ── The list ─────────────────────────────────────────────────────────────────

describe('GET /:id/sessions — the signed-in devices', () => {
  it('lists the person’s sessions with their apps, and never a token', async () => {
    signIn(HR_ADMIN)
    withDb({ userId: 'user-target', roleId: 'receptionist' }, [
      sessionRow(PORTAL_SESSION, 'portal'),
      sessionRow(TEAM_SESSION, 'pwa'),
      sessionRow(OLD_SESSION, null),
    ])
    const res = await call('GET', `/${STAFF_ID}/sessions`)

    expect(res.status).toBe(200)
    const text = await res.clone().text()
    expect(text).not.toContain(TOKEN)
    expect(text.toLowerCase()).not.toContain('token')
    const data = (await body(res)).data as Array<Record<string, unknown>>
    expect(data.map((s) => [s.id, s.app, s.isCurrent])).toEqual([
      [PORTAL_SESSION, 'portal', false],
      [TEAM_SESSION, 'pwa', false],
      [OLD_SESSION, null, false],
    ])
    expect(Object.keys(data[0]).sort()).toEqual(
      [
        'app',
        'createdAt',
        'expiresAt',
        'id',
        'ipAddress',
        'isCurrent',
        'lastActiveAt',
        'userAgent',
      ].sort()
    )
    // Someone the HR administrator may sign out: the addresses are shown.
    expect(data.map((s) => s.ipAddress)).toEqual(['41.66.10.20', '41.66.10.20', '41.66.10.20'])
  })

  it('someone the caller may not sign out is listed without network addresses (app, device and times kept)', async () => {
    signIn(HR_ADMIN)
    withDb({ userId: 'user-target', roleId: 'doctor' }, [
      sessionRow(PORTAL_SESSION, 'portal'),
      sessionRow(TEAM_SESSION, 'pwa'),
    ])
    const data = (await body(await call('GET', `/${STAFF_ID}/sessions`))).data as Array<
      Record<string, unknown>
    >
    expect(data.map((s) => s.ipAddress)).toEqual([null, null])
    expect(data.map((s) => s.app)).toEqual(['portal', 'pwa'])
    expect(data[0].userAgent).toContain('Chrome')
    expect(data[0].lastActiveAt).toBeTruthy()
  })

  // Task 4.8, carry-over (a): the rule above hides an address from someone who may not sign the
  // person out — applied literally it also hid an HR Administrator's OWN addresses on their own
  // record. A person always sees their own.
  it('a person always sees their own network addresses, even where they could not sign themselves out', async () => {
    signIn(HR_ADMIN)
    usingSession(HR_ADMIN.id, CURRENT_SESSION)
    withDb({ userId: HR_ADMIN.id, roleId: 'hr_admin' }, [
      sessionRow(CURRENT_SESSION, 'hr'),
      sessionRow(PORTAL_SESSION, 'portal'),
    ])
    const data = (await body(await call('GET', `/${STAFF_ID}/sessions`))).data as Array<
      Record<string, unknown>
    >
    expect(data.map((s) => [s.id, s.ipAddress, s.isCurrent])).toEqual([
      [CURRENT_SESSION, '41.66.10.20', true],
      [PORTAL_SESSION, '41.66.10.20', false],
    ])
  })

  it('…but only their own: another HR administrator’s addresses stay hidden', async () => {
    signIn(HR_ADMIN)
    withDb({ userId: 'user-another-hr', roleId: 'hr_admin' }, [sessionRow(PORTAL_SESSION, 'hr')])
    const data = (await body(await call('GET', `/${STAFF_ID}/sessions`))).data as Array<
      Record<string, unknown>
    >
    expect(data.map((s) => s.ipAddress)).toEqual([null])
  })

  it('an administrator sees the addresses of anyone', async () => {
    signIn(ADMIN)
    withDb({ userId: 'user-target', roleId: 'doctor' }, [sessionRow(PORTAL_SESSION, 'portal')])
    const data = (await body(await call('GET', `/${STAFF_ID}/sessions`))).data as Array<
      Record<string, unknown>
    >
    expect(data[0].ipAddress).toBe('41.66.10.20')
  })

  it('marks the session the caller is using when they look at their own record', async () => {
    signIn(ADMIN)
    usingSession(ADMIN.id, CURRENT_SESSION)
    withDb({ userId: ADMIN.id, roleId: 'admin' }, [
      sessionRow(CURRENT_SESSION, 'hr'),
      sessionRow(PORTAL_SESSION, 'portal'),
    ])
    const data = (await body(await call('GET', `/${STAFF_ID}/sessions`))).data as Array<
      Record<string, unknown>
    >
    expect(data.map((s) => [s.id, s.isCurrent])).toEqual([
      [CURRENT_SESSION, true],
      [PORTAL_SESSION, false],
    ])
  })

  it('a staff member with no login has no sessions', async () => {
    signIn(HR_ADMIN)
    withDb({ userId: null })
    const res = await call('GET', `/${STAFF_ID}/sessions`)
    expect(res.status).toBe(200)
    expect((await body(res)).data).toEqual([])
  })

  it('an unknown staff member answers 404', async () => {
    signIn(HR_ADMIN)
    withDb(null)
    expect((await call('GET', `/${STAFF_ID}/sessions`)).status).toBe(404)
  })

  it('a Team-app session is refused by the app gate, before anything is read', async () => {
    signIn(ADMIN)
    withDb({ userId: 'user-target', roleId: 'staff' }, [sessionRow(TEAM_SESSION, 'pwa')])
    const res = await call('GET', `/${STAFF_ID}/sessions`, TEAM)
    expect(res.status).toBe(403)
    expect(getDb).not.toHaveBeenCalled()
  })

  it('needs staff:read, and says so in a sentence the screen can show', async () => {
    signIn({ id: 'user-nobody', roleId: 'staff' })
    withDb({ userId: 'user-target', roleId: 'staff' }, [sessionRow(TEAM_SESSION, 'pwa')])
    const res = await call('GET', `/${STAFF_ID}/sessions`)
    expect(res.status).toBe(403)
    expect(await body(res)).toEqual({
      error: "You are not allowed to see this person's devices.",
      code: 'NOT_ALLOWED',
    })
  })

  it('answers 401 to nobody', async () => {
    signIn(null)
    withDb({ userId: 'user-target' })
    expect((await call('GET', `/${STAFF_ID}/sessions`)).status).toBe(401)
  })
})

// ── Signing one device out ───────────────────────────────────────────────────

describe('DELETE /:id/sessions/:sessionId — sign one device out', () => {
  it('an HR administrator signs a receptionist out of the portal; the audit names the person, not the token', async () => {
    signIn(HR_ADMIN)
    withDb({ userId: 'user-target', roleId: 'receptionist' }, [
      sessionRow(PORTAL_SESSION, 'portal'),
    ])
    const res = await call('DELETE', `/${STAFF_ID}/sessions/${PORTAL_SESSION}`)

    expect(res.status).toBe(200)
    expect(log).toEqual(['transaction:begin', 'delete:session', 'transaction:commit'])
    // A portal session leaves the person's trusted phones alone.
    expect(revokeTrustedDevicesOfLogin).not.toHaveBeenCalled()
    expect(createAuditLog).toHaveBeenCalledTimes(1)
    const entry = vi.mocked(createAuditLog).mock.calls[0][1]
    expect(entry).toMatchObject({
      userId: HR_ADMIN.id,
      action: 'revoke_staff_session',
      module: 'staff',
      entityId: STAFF_ID,
      entityName: 'Ama Owusu',
    })
    expect(JSON.stringify(entry)).not.toContain(TOKEN)
    expect(await res.clone().text()).not.toContain(TOKEN)
  })

  it("the session ended is the staff member's, by their own user id — never the caller's", async () => {
    signIn(HR_ADMIN)
    withDb({ userId: 'user-target', roleId: 'receptionist' }, [
      sessionRow(PORTAL_SESSION, 'portal'),
    ])
    expect((await call('DELETE', `/${STAFF_ID}/sessions/${PORTAL_SESSION}`)).status).toBe(200)

    expect(revokeUserSession).toHaveBeenCalledTimes(1)
    expect(revokeUserSession).toHaveBeenCalledWith(expect.anything(), 'user-target', PORTAL_SESSION)
    for (const args of vi.mocked(revokeUserSession).mock.calls) {
      expect(args[1]).not.toBe(HR_ADMIN.id)
    }
  })

  it.each([
    ['a Team-app session', TEAM_SESSION, 'pwa'],
    ['a session whose app was never recorded', OLD_SESSION, null],
  ])('%s ends the trust of every phone of the login first, in the same transaction', async (_l, id, appScope) => {
    signIn(ADMIN)
    withDb({ userId: 'user-target', roleId: 'staff' }, [sessionRow(id, appScope)])
    const res = await call('DELETE', `/${STAFF_ID}/sessions/${id}`)

    expect(res.status).toBe(200)
    // Every staff record of the login (staff.userId is not unique), not only the one in the URL.
    expect(revokeTrustedDevicesOfLogin).toHaveBeenCalledWith(expect.anything(), 'user-target')
    expect(revokeAllStaffDevices).not.toHaveBeenCalled()
    // Trust first, then the session, both inside one transaction.
    expect(log).toEqual([
      'transaction:begin',
      'revoke:devices-of-login',
      'delete:session',
      'transaction:commit',
    ])
  })

  it('a receptionist gets 403 and nothing is ended', async () => {
    signIn(RECEPTIONIST)
    withDb({ userId: 'user-target', roleId: 'staff' }, [sessionRow(TEAM_SESSION, 'pwa')])
    const res = await call('DELETE', `/${STAFF_ID}/sessions/${TEAM_SESSION}`, PORTAL)
    expect(res.status).toBe(403)
    expectNothingEnded()
  })

  it.each([
    ['a doctor', { roleId: 'doctor' }],
    ['another HR administrator', { roleId: 'hr_admin' }],
    ['an external trainer', { roleId: 'external_trainer' }],
    ['an administrator', { roleId: 'admin' }],
    ['an administrator by Better Auth’s own role column', { roleId: null, baRole: 'admin' }],
    ['someone with a role the clinic made', { roleId: 'clinic_manager' }],
  ])('an HR administrator acting on %s gets 403 and nothing is ended', async (_label, roles) => {
    signIn(HR_ADMIN)
    withDb({ userId: 'user-target', ...roles }, [sessionRow(PORTAL_SESSION, 'portal')])
    const res = await call('DELETE', `/${STAFF_ID}/sessions/${PORTAL_SESSION}`)

    expect(res.status).toBe(403)
    expect((await body(res)).error).toBe('Only an Administrator can sign this person out.')
    expectNothingEnded()
  })

  it.each([
    ['staff', 'staff'],
    ['a lab technician', 'lab_technician'],
    ['someone with no role', null],
  ])('an HR administrator may sign out %s', async (_label, roleId) => {
    signIn(HR_ADMIN)
    withDb({ userId: 'user-target', roleId }, [sessionRow(TEAM_SESSION, 'pwa')])
    expect((await call('DELETE', `/${STAFF_ID}/sessions/${TEAM_SESSION}`)).status).toBe(200)
  })

  it('an administrator may sign out a doctor and an HR administrator', async () => {
    for (const roleId of ['doctor', 'hr_admin']) {
      signIn(ADMIN)
      withDb({ userId: 'user-target', roleId }, [sessionRow(PORTAL_SESSION, 'portal')])
      expect((await call('DELETE', `/${STAFF_ID}/sessions/${PORTAL_SESSION}`)).status, roleId).toBe(
        200
      )
    }
  })

  it('ending your own current session answers 400 CURRENT_SESSION and ends nothing', async () => {
    signIn(ADMIN)
    usingSession(ADMIN.id, CURRENT_SESSION)
    withDb({ userId: ADMIN.id, roleId: 'admin' }, [sessionRow(CURRENT_SESSION, 'hr')])
    const res = await call('DELETE', `/${STAFF_ID}/sessions/${CURRENT_SESSION}`)

    expect(res.status).toBe(400)
    expect((await body(res)).code).toBe('CURRENT_SESSION')
    expectNothingEnded()
  })

  it('an administrator may end their own OTHER session', async () => {
    signIn(ADMIN)
    usingSession(ADMIN.id, CURRENT_SESSION)
    withDb({ userId: ADMIN.id, roleId: 'admin' }, [sessionRow(PORTAL_SESSION, 'portal')])
    expect((await call('DELETE', `/${STAFF_ID}/sessions/${PORTAL_SESSION}`)).status).toBe(200)
  })

  it('on your own record, a current session that cannot be identified answers 409 and ends nothing', async () => {
    signIn(ADMIN)
    usingSession(null, null)
    withDb({ userId: ADMIN.id, roleId: 'admin' }, [sessionRow(PORTAL_SESSION, 'portal')])
    const res = await call('DELETE', `/${STAFF_ID}/sessions/${PORTAL_SESSION}`)

    expect(res.status).toBe(409)
    expect((await body(res)).code).toBe('CURRENT_SESSION_UNKNOWN')
    expectNothingEnded()
  })

  it('a session id that is not one of this person’s answers 404 — not 500, not 200', async () => {
    signIn(ADMIN)
    // The person has no such session.
    withDb({ userId: 'user-target', roleId: 'staff' }, [])
    const res = await call('DELETE', `/${STAFF_ID}/sessions/SomeoneElsesSession0000000000001`)

    expect(res.status).toBe(404)
    expect(revokeTrustedDevicesOfLogin).not.toHaveBeenCalled()
    expect(revokeUserSession).not.toHaveBeenCalled()
    expect(createAuditLog).not.toHaveBeenCalled()
  })

  it('a session row that belongs to someone else is not taken for this person’s, even if the database hands it back', async () => {
    signIn(ADMIN)
    withDb({ userId: 'user-target', roleId: 'staff' }, [
      sessionRow('SomeoneElsesSession0000000000001', 'pwa', 'user-someone-else'),
    ])
    const res = await call('DELETE', `/${STAFF_ID}/sessions/SomeoneElsesSession0000000000001`)

    expect(res.status).toBe(404)
    expect(revokeTrustedDevicesOfLogin).not.toHaveBeenCalled()
    expect(revokeUserSession).not.toHaveBeenCalled()
  })

  it.each([
    ['too short', `/${STAFF_ID}/sessions/abc`],
    ['too long', `/${STAFF_ID}/sessions/${'a'.repeat(65)}`],
    ['punctuation', `/${STAFF_ID}/sessions/abcdefghijklmnop.qrst`],
    ['an encoded quote', `/${STAFF_ID}/sessions/abcdefghijklmnop%27qrst`],
    ['a staff id that is not one', '/not-a-staff-id/sessions/PortalSession0000000000000000001'],
  ])('a malformed id (%s) matches no route: 404, nothing read or ended', async (_label, path) => {
    signIn(ADMIN)
    withDb({ userId: 'user-target', roleId: 'staff' }, [sessionRow(PORTAL_SESSION, 'portal')])
    const res = await call('DELETE', path)
    expect(res.status).toBe(404)
    expect(getDb).not.toHaveBeenCalled()
    expectNothingEnded()
  })

  it('a Team-app session is refused by the app gate', async () => {
    signIn(ADMIN)
    withDb({ userId: 'user-target', roleId: 'staff' }, [sessionRow(TEAM_SESSION, 'pwa')])
    const res = await call('DELETE', `/${STAFF_ID}/sessions/${TEAM_SESSION}`, TEAM)
    expect(res.status).toBe(403)
    expectNothingEnded()
  })

  it('a staff member with no login answers 404', async () => {
    signIn(ADMIN)
    withDb({ userId: null })
    expect((await call('DELETE', `/${STAFF_ID}/sessions/${PORTAL_SESSION}`)).status).toBe(404)
    expectNothingEnded()
  })
})

// ── Signing out everywhere ───────────────────────────────────────────────────

describe('DELETE /:id/sessions — sign out everywhere', () => {
  it('ends every trusted phone of the login, then every session, in one transaction, and says so in the audit', async () => {
    signIn(HR_ADMIN)
    withDb({ userId: 'user-target', roleId: 'staff' }, [
      sessionRow(PORTAL_SESSION, 'portal'),
      sessionRow(TEAM_SESSION, 'pwa'),
    ])
    const res = await call('DELETE', `/${STAFF_ID}/sessions`)

    expect(res.status).toBe(200)
    expect(revokeTrustedDevicesOfLogin).toHaveBeenCalledWith(expect.anything(), 'user-target')
    expect(revokeAllSessionsForUser).toHaveBeenCalledWith(expect.anything(), 'user-target')
    expect(revokeAllStaffDevices).not.toHaveBeenCalled()
    expect(log).toEqual([
      'transaction:begin',
      'revoke:devices-of-login',
      'revoke:all-sessions',
      'transaction:commit',
    ])
    expect((await body(res)).data).toMatchObject({ sessionsEnded: 2, keptCurrentSession: false })
    const entry = vi.mocked(createAuditLog).mock.calls[0][1]
    expect(entry).toMatchObject({
      userId: HR_ADMIN.id,
      action: 'revoke_staff_sessions_all',
      module: 'staff',
      entityId: STAFF_ID,
      entityName: 'Ama Owusu',
    })
    expect(JSON.stringify(entry)).not.toContain(TOKEN)
  })

  it("'everywhere' for yourself keeps the current session", async () => {
    signIn(ADMIN)
    usingSession(ADMIN.id, CURRENT_SESSION)
    withDb({ userId: ADMIN.id, roleId: 'admin' }, [sessionRow(PORTAL_SESSION, 'portal')])
    const res = await call('DELETE', `/${STAFF_ID}/sessions`)

    expect(res.status).toBe(200)
    // Not the whole-account revoke, which would sign the caller out too…
    expect(revokeAllSessionsForUser).not.toHaveBeenCalled()
    // …but the phones' trust first, then every other session and the legacy staff sessions.
    expect(revokeTrustedDevicesOfLogin).toHaveBeenCalledWith(expect.anything(), ADMIN.id)
    expect(log.slice(0, 4)).toEqual([
      'transaction:begin',
      'revoke:devices-of-login',
      'delete:session',
      'delete:staff_sessions',
    ])
    expect(log.at(-1)).toBe('transaction:commit')
    expect((await body(res)).data).toMatchObject({ keptCurrentSession: true })
  })

  it('for yourself, a current session that cannot be identified answers 409 and ends nothing', async () => {
    signIn(ADMIN)
    usingSession(null, null)
    withDb({ userId: ADMIN.id, roleId: 'admin' }, [sessionRow(PORTAL_SESSION, 'portal')])
    const res = await call('DELETE', `/${STAFF_ID}/sessions`)
    expect(res.status).toBe(409)
    expectNothingEnded()
  })

  it('an HR administrator acting on a doctor gets 403 and nothing is ended', async () => {
    signIn(HR_ADMIN)
    withDb({ userId: 'user-target', roleId: 'doctor' }, [sessionRow(PORTAL_SESSION, 'portal')])
    const res = await call('DELETE', `/${STAFF_ID}/sessions`)
    expect(res.status).toBe(403)
    expectNothingEnded()
  })

  it('a receptionist gets 403 and nothing is ended', async () => {
    signIn(RECEPTIONIST)
    withDb({ userId: 'user-target', roleId: 'staff' }, [sessionRow(PORTAL_SESSION, 'portal')])
    expect((await call('DELETE', `/${STAFF_ID}/sessions`, PORTAL)).status).toBe(403)
    expectNothingEnded()
  })

  it('a Team-app session is refused by the app gate', async () => {
    signIn(ADMIN)
    withDb({ userId: 'user-target', roleId: 'staff' }, [sessionRow(TEAM_SESSION, 'pwa')])
    expect((await call('DELETE', `/${STAFF_ID}/sessions`, TEAM)).status).toBe(403)
    expectNothingEnded()
  })

  it('a staff member with no login answers 404', async () => {
    signIn(ADMIN)
    withDb({ userId: null })
    expect((await call('DELETE', `/${STAFF_ID}/sessions`)).status).toBe(404)
    expectNothingEnded()
  })
})
