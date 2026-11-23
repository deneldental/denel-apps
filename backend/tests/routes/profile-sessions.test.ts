/**
 * Task 4.7 — My profile's "Where you're signed in", the self-service counterpart of the staff
 * page's Sessions tab (tests/routes/staff-sessions.test.ts), attacked from every side:
 *
 *   GET    /api/profile/sessions          your own live sessions, and whether this one was told
 *   DELETE /api/profile/sessions/others   every one of them but the one this request is using
 *
 * Self-only by construction: no id in any path, nothing read from the body or the query string.
 * The login is the caller's (`getCurrentUser`) and the session kept is the one this request uses
 * (`getCurrentSessionId`): a request that names another person or another session changes nothing.
 * Portal and HR app only; a signed-in person needs no module permission. When the session in use
 * cannot be told, nothing is ended (409). The trust of the person's phones ends BEFORE their
 * sessions, in the same transaction; the session cache is cleared again once committed; one audit
 * entry, never a token.
 *
 * Sign-in, permissions and Better Auth are mocked; the database is a fake that answers each table
 * with fixed rows and records every write, in order, with the transaction around them. The
 * real-database version is tests/integration/profile-sessions.test.ts.
 */
import { getTableName, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Module mocks ──────────────────────────────────────────────────────────────

/** Every write, revoke, cache clear and audit entry, in the order they happened. */
const log: string[] = []

const getSession = vi.fn<() => Promise<unknown>>()
vi.mock('../../src/auth', () => ({
  getAuth: () => ({ api: { getSession } }),
  resolveCookiePrefix: () => 'portal',
}))
vi.mock('../../src/lib/rbac', () => ({
  getCurrentUser: vi.fn(),
  checkPermission: vi.fn(async () => true),
  invalidateSessionCache: vi.fn(() => {
    log.push('cache:cleared')
  }),
}))
vi.mock('../../src/db', () => ({ getDb: vi.fn() }))
vi.mock('../../src/lib/audit', () => ({
  createAuditLog: vi.fn(async () => {
    log.push('audit')
    return null
  }),
}))
vi.mock('../../src/lib/staff-trusted-device', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/staff-trusted-device')>()),
  revokeTrustedDevicesOfLogin: vi.fn(async () => {
    log.push('revoke:devices-of-login')
  }),
}))
// Spies that still do the real work: whose sessions are read and ended, and which one is kept.
vi.mock('../../src/lib/user-sessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/user-sessions')>()
  return {
    ...actual,
    listUserSessions: vi.fn(actual.listUserSessions),
    revokeOtherSessions: vi.fn(actual.revokeOtherSessions),
  }
})

// ── Imports ───────────────────────────────────────────────────────────────────

import { getDb } from '../../src/db'
import { createAuditLog } from '../../src/lib/audit'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { revokeTrustedDevicesOfLogin } from '../../src/lib/staff-trusted-device'
import {
  CURRENT_SESSION_UNKNOWN_ERROR,
  listUserSessions,
  revokeOtherSessions,
} from '../../src/lib/user-sessions'
import { profileSessionsApp } from '../../src/routes/profile-sessions'

/** What the generic audit middleware would read once the route has answered. */
let skipAuditSeen: boolean | undefined
const app = new Hono<HonoEnv>()
app.use('*', async (c, next) => {
  await next()
  skipAuditSeen = c.get('skipAudit')
})
app.route('/api/profile', profileSessionsApp)

// ── People and sessions ───────────────────────────────────────────────────────

const CALLER = { id: 'user-ama', name: 'Ama Owusu' }
const SOMEONE_ELSE = 'user-kofi'
const CURRENT = 'AmasCurrentPortalSession00000001'
const HR_SESSION = 'AmasHrSession0000000000000000001'
const TEAM_SESSION = 'AmasTeamAppSession00000000000001'
const OTHERS_SESSION = 'KofisPortalSession00000000000001'
const TOKEN = 'the-cookie-token-that-must-never-leave'

function signIn(caller: typeof CALLER | null) {
  vi.mocked(getCurrentUser).mockResolvedValue(
    caller
      ? {
          id: caller.id,
          email: 'ama@clinic.test',
          name: caller.name,
          role: null,
          roleId: 'receptionist',
        }
      : null
  )
}

/** Better Auth's answer for the session the request is using. */
function usingSession(userId: string | null, sessionId: string | null) {
  getSession.mockResolvedValue(
    userId && sessionId ? { user: { id: userId }, session: { id: sessionId } } : null
  )
}

const LIVE = new Date(Date.now() + 7 * 86_400_000)
const EXPIRED = new Date(Date.now() - 86_400_000)

const sessionRow = (id: string, appScope: string | null, expiresAt = LIVE) => ({
  id,
  appScope,
  token: TOKEN,
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36',
  ipAddress: '41.66.10.20',
  createdAt: new Date('2026-10-29T08:00:00Z'),
  updatedAt: new Date('2026-10-29T09:30:00Z'),
  expiresAt,
  userId: CALLER.id,
})

// ── A fake database ───────────────────────────────────────────────────────────

interface Op {
  kind: 'select' | 'delete' | 'update'
  table: string
  where?: SQL
}

let ops: Op[] = []

/**
 * Answers a read of `session` with `rows`, and a delete of it with the rows it would remove
 * (every row but `CURRENT`, as the real `<>` would), so the count can be checked.
 */
function withDb(rows: ReturnType<typeof sessionRow>[] = [], fail = false) {
  log.length = 0
  ops = []
  const builder = (op: Op) => {
    const b = {
      from(t: Parameters<typeof getTableName>[0]) {
        op.table = getTableName(t)
        return b
      },
      where(w: SQL) {
        op.where = w
        return b
      },
      orderBy: () => b,
      limit: () => b,
      set: () => b,
      returning: () => b,
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
        if (fail) return Promise.reject(new Error('database down')).then(resolve, reject)
        const key = `${op.kind}:${op.table}`
        const answer =
          key === 'select:session'
            ? rows
            : key === 'delete:session'
              ? rows.filter((r) => r.id !== CURRENT).map(({ expiresAt }) => ({ expiresAt }))
              : []
        return Promise.resolve(answer).then(resolve, reject)
      },
    }
    return b
  }
  const db = {
    select() {
      const op: Op = { kind: 'select', table: '' }
      ops.push(op)
      return builder(op)
    },
    delete(t: Parameters<typeof getTableName>[0]) {
      const op: Op = { kind: 'delete', table: getTableName(t) }
      ops.push(op)
      log.push(`delete:${op.table}`)
      return builder(op)
    },
    update(t: Parameters<typeof getTableName>[0]) {
      const op: Op = { kind: 'update', table: getTableName(t) }
      ops.push(op)
      log.push(`update:${op.table}`)
      return builder(op)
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

const dialect = new PgDialect()
/** The SQL text and parameters a recorded `where` would send. */
const rendered = (where: SQL | undefined) => {
  if (!where) throw new Error('the query had no WHERE')
  return dialect.sqlToQuery(where)
}

const PORTAL = { Origin: 'http://localhost:5173', 'X-App-Id': 'portal' }
const HR = { Origin: 'http://localhost:5176', 'X-App-Id': 'hr' }
const TEAM = { Origin: 'http://localhost:5175', 'X-App-Id': 'pwa' }

const call = (
  method: string,
  path: string,
  headers: Record<string, string> = PORTAL,
  body?: unknown
) =>
  app.request(`/api/profile${path}`, {
    method,
    headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const json = async (res: Response) => (await res.json()) as Record<string, unknown>

/** True when the text carries the token — asked as a yes/no, so a failure never prints it. */
const carriesToken = (text: string) => text.includes(TOKEN)

/** Nothing was signed out, no phone lost its trust, and nothing was written to the audit. */
function expectNothingEnded() {
  expect(log).toEqual([])
  expect(revokeTrustedDevicesOfLogin).not.toHaveBeenCalled()
  expect(revokeOtherSessions).not.toHaveBeenCalled()
  expect(createAuditLog).not.toHaveBeenCalled()
}

beforeEach(() => {
  skipAuditSeen = undefined
  signIn(CALLER)
  usingSession(CALLER.id, CURRENT)
})

afterEach(() => {
  vi.clearAllMocks()
})

// ── The list ──────────────────────────────────────────────────────────────────

describe('GET /api/profile/sessions — where you are signed in', () => {
  it('lists the caller’s own sessions, marks the one in use, and never a token', async () => {
    withDb([
      sessionRow(CURRENT, 'portal'),
      sessionRow(HR_SESSION, 'hr'),
      sessionRow(TEAM_SESSION, 'pwa'),
    ])
    const res = await call('GET', '/sessions')

    expect(res.status).toBe(200)
    const text = await res.clone().text()
    expect(carriesToken(text)).toBe(false)
    expect(text.toLowerCase()).not.toContain('token')
    const body = await json(res)
    expect(body.success).toBe(true)
    const data = body.data as { sessions: Array<Record<string, unknown>>; currentKnown: boolean }
    expect(Object.keys(data).sort()).toEqual(['currentKnown', 'sessions'])
    expect(data.currentKnown).toBe(true)
    expect(data.sessions.map((s) => [s.id, s.app, s.isCurrent])).toEqual([
      [CURRENT, 'portal', true],
      [HR_SESSION, 'hr', false],
      [TEAM_SESSION, 'pwa', false],
    ])
    expect(Object.keys(data.sessions[0]).sort()).toEqual(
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
  })

  it('reads only the caller’s own rows: their id, in the query itself', async () => {
    withDb([sessionRow(CURRENT, 'portal')])
    await call('GET', '/sessions')

    expect(listUserSessions).toHaveBeenCalledTimes(1)
    expect(listUserSessions).toHaveBeenCalledWith(expect.anything(), CALLER.id, CURRENT)
    const read = ops.find((o) => o.kind === 'select' && o.table === 'session')
    const { sql, params } = rendered(read?.where)
    expect(sql).toMatch(/"session"\."userId" = \$\d/)
    expect(params).toContain(CALLER.id)
  })

  it('a query string naming someone else is ignored', async () => {
    withDb([sessionRow(CURRENT, 'portal')])
    const res = await call('GET', `/sessions?userId=${SOMEONE_ELSE}&sessionId=${OTHERS_SESSION}`)

    expect(res.status).toBe(200)
    expect(listUserSessions).toHaveBeenCalledWith(expect.anything(), CALLER.id, CURRENT)
    for (const args of vi.mocked(listUserSessions).mock.calls) {
      expect(args[1]).toBe(CALLER.id)
    }
  })

  it('says when the session in use could not be told, and marks none', async () => {
    usingSession(null, null)
    withDb([sessionRow(CURRENT, 'portal'), sessionRow(HR_SESSION, 'hr')])
    const res = await call('GET', '/sessions')

    expect(res.status).toBe(200)
    const data = (await json(res)).data as {
      sessions: Array<{ isCurrent: boolean }>
      currentKnown: boolean
    }
    expect(data.currentKnown).toBe(false)
    expect(data.sessions.every((s) => s.isCurrent === false)).toBe(true)
    expect(listUserSessions).toHaveBeenCalledWith(expect.anything(), CALLER.id, null)
  })

  it('a Better Auth session of someone else is not "this one"', async () => {
    usingSession(SOMEONE_ELSE, OTHERS_SESSION)
    withDb([sessionRow(CURRENT, 'portal')])
    const data = (await json(await call('GET', '/sessions'))).data as { currentKnown: boolean }
    expect(data.currentKnown).toBe(false)
  })

  it('the HR app may ask too', async () => {
    withDb([sessionRow(CURRENT, 'hr')])
    expect((await call('GET', '/sessions', HR)).status).toBe(200)
  })

  it('needs no module permission: every signed-in role has My profile', async () => {
    withDb([sessionRow(CURRENT, 'portal')])
    expect((await call('GET', '/sessions')).status).toBe(200)
    expect(checkPermission).not.toHaveBeenCalled()
  })

  it('the Team app is refused before anything is read', async () => {
    withDb([sessionRow(CURRENT, 'pwa')])
    const res = await call('GET', '/sessions', TEAM)

    expect(res.status).toBe(403)
    expect(await json(res)).toEqual({
      error: 'This is only available in the portal and the HR app.',
      code: 'NOT_ALLOWED',
    })
    expect(getDb).not.toHaveBeenCalled()
    expect(getSession).not.toHaveBeenCalled()
  })

  it('answers 401 to nobody, and reads nothing', async () => {
    signIn(null)
    withDb([sessionRow(CURRENT, 'portal')])
    expect((await call('GET', '/sessions')).status).toBe(401)
    expect(getDb).not.toHaveBeenCalled()
  })

  it('a database failure is a sentence, with no detail', async () => {
    withDb([], true)
    const res = await call('GET', '/sessions')
    expect(res.status).toBe(500)
    expect(await json(res)).toEqual({ error: 'Could not load where you are signed in.' })
  })
})

// ── Signing out the others ────────────────────────────────────────────────────

describe('DELETE /api/profile/sessions/others — sign out my other devices', () => {
  it('ends the trust of every phone first, then every other session, in one transaction; clears the cache once committed; then one audit entry', async () => {
    withDb([
      sessionRow(CURRENT, 'portal'),
      sessionRow(HR_SESSION, 'hr'),
      sessionRow(TEAM_SESSION, 'pwa'),
    ])
    const res = await call('DELETE', '/sessions/others')

    expect(res.status).toBe(200)
    expect(log).toEqual([
      'transaction:begin',
      'revoke:devices-of-login',
      'delete:session',
      'delete:staff_sessions',
      'update:kiosk_operators',
      'transaction:commit',
      'cache:cleared',
      'audit',
    ])
    expect(revokeTrustedDevicesOfLogin).toHaveBeenCalledTimes(1)
    expect(revokeTrustedDevicesOfLogin).toHaveBeenCalledWith(expect.anything(), CALLER.id)
    expect(revokeOtherSessions).toHaveBeenCalledTimes(1)
    expect(revokeOtherSessions).toHaveBeenCalledWith(expect.anything(), CALLER.id, CURRENT)
  })

  it('the session kept is the one in use, and only the caller’s rows are ended — in the query itself', async () => {
    withDb([sessionRow(CURRENT, 'portal'), sessionRow(HR_SESSION, 'hr')])
    await call('DELETE', '/sessions/others')

    const del = ops.find((o) => o.kind === 'delete' && o.table === 'session')
    const { sql, params } = rendered(del?.where)
    expect(sql).toMatch(/"session"\."userId" = \$\d/)
    expect(sql).toMatch(/"session"\."id" <> \$\d/)
    expect(params).toEqual([CALLER.id, CURRENT])
  })

  it('answers how many devices were signed out, and nothing else — never a token', async () => {
    withDb([
      sessionRow(CURRENT, 'portal'),
      sessionRow(HR_SESSION, 'hr'),
      sessionRow(TEAM_SESSION, 'pwa'),
    ])
    const res = await call('DELETE', '/sessions/others')

    const text = await res.clone().text()
    expect(carriesToken(text)).toBe(false)
    expect(await json(res)).toEqual({ success: true, data: { sessionsEnded: 2 } })
  })

  it('an expired row is cleared too, but not counted: no device was signed in with it', async () => {
    withDb([
      sessionRow(CURRENT, 'portal'),
      sessionRow(HR_SESSION, 'hr'),
      sessionRow('AmasLongExpiredSession0000000001', 'portal', EXPIRED),
    ])
    const res = await call('DELETE', '/sessions/others')
    expect(((await json(res)).data as { sessionsEnded: number }).sessionsEnded).toBe(1)
  })

  it('the audit entry names the person as actor and entity, the count, and no token', async () => {
    withDb([sessionRow(CURRENT, 'portal'), sessionRow(TEAM_SESSION, 'pwa')])
    await call('DELETE', '/sessions/others', PORTAL)

    expect(createAuditLog).toHaveBeenCalledTimes(1)
    const entry = vi.mocked(createAuditLog).mock.calls[0][1]
    expect(entry).toMatchObject({
      userId: CALLER.id,
      module: 'auth',
      action: 'signed_out_other_devices',
      entityId: CALLER.id,
      entityName: CALLER.name,
    })
    expect(entry.changes).toEqual({ sessionsEnded: 1, trustedDevicesCleared: true })
    expect(carriesToken(JSON.stringify(entry))).toBe(false)
    // The generic audit middleware writes nothing beside it.
    expect(skipAuditSeen).toBe(true)
  })

  it('a body and a query string that name someone else, or another session, change nothing', async () => {
    withDb([sessionRow(CURRENT, 'portal'), sessionRow(HR_SESSION, 'hr')])
    const res = await call(
      'DELETE',
      `/sessions/others?userId=${SOMEONE_ELSE}&keep=${HR_SESSION}`,
      PORTAL,
      {
        userId: SOMEONE_ELSE,
        sessionId: OTHERS_SESSION,
        keepSessionId: HR_SESSION,
        currentSessionId: HR_SESSION,
      }
    )

    expect(res.status).toBe(200)
    expect(revokeTrustedDevicesOfLogin).toHaveBeenCalledWith(expect.anything(), CALLER.id)
    expect(revokeOtherSessions).toHaveBeenCalledWith(expect.anything(), CALLER.id, CURRENT)
    for (const args of vi.mocked(revokeOtherSessions).mock.calls) {
      expect(args[1]).toBe(CALLER.id)
      expect(args[2]).toBe(CURRENT)
    }
    for (const args of vi.mocked(revokeTrustedDevicesOfLogin).mock.calls) {
      expect(args[1]).toBe(CALLER.id)
    }
    const del = ops.find((o) => o.kind === 'delete' && o.table === 'session')
    expect(rendered(del?.where).params).toEqual([CALLER.id, CURRENT])
  })

  it('when the session in use cannot be told: 409, the staff route’s sentence, and nothing ended', async () => {
    usingSession(null, null)
    withDb([sessionRow(CURRENT, 'portal'), sessionRow(HR_SESSION, 'hr')])
    const res = await call('DELETE', '/sessions/others')

    expect(res.status).toBe(409)
    expect(await json(res)).toEqual({
      error: CURRENT_SESSION_UNKNOWN_ERROR,
      code: 'CURRENT_SESSION_UNKNOWN',
    })
    expect(CURRENT_SESSION_UNKNOWN_ERROR).toBe(
      'Could not tell which session you are using now, so nothing was signed out. Reload the page and try again.'
    )
    expectNothingEnded()
  })

  it('a Better Auth session of someone else is not "this one": 409, nothing ended', async () => {
    usingSession(SOMEONE_ELSE, OTHERS_SESSION)
    withDb([sessionRow(CURRENT, 'portal')])
    expect((await call('DELETE', '/sessions/others')).status).toBe(409)
    expectNothingEnded()
  })

  it('the HR app may do it too', async () => {
    withDb([sessionRow(CURRENT, 'hr'), sessionRow(HR_SESSION, 'portal')])
    expect((await call('DELETE', '/sessions/others', HR)).status).toBe(200)
  })

  it('needs no module permission', async () => {
    withDb([sessionRow(CURRENT, 'portal'), sessionRow(HR_SESSION, 'hr')])
    expect((await call('DELETE', '/sessions/others')).status).toBe(200)
    expect(checkPermission).not.toHaveBeenCalled()
  })

  it('the Team app is refused, and nothing is ended', async () => {
    usingSession(CALLER.id, TEAM_SESSION)
    withDb([sessionRow(TEAM_SESSION, 'pwa'), sessionRow(CURRENT, 'portal')])
    const res = await call('DELETE', '/sessions/others', TEAM)

    expect(res.status).toBe(403)
    expect((await json(res)).code).toBe('NOT_ALLOWED')
    expect(getDb).not.toHaveBeenCalled()
    expectNothingEnded()
  })

  it('answers 401 to nobody, and ends nothing', async () => {
    signIn(null)
    withDb([sessionRow(CURRENT, 'portal')])
    expect((await call('DELETE', '/sessions/others')).status).toBe(401)
    expect(getDb).not.toHaveBeenCalled()
    expectNothingEnded()
  })

  it.each([
    ['a session id in the path', `/sessions/${HR_SESSION}`],
    ['the list itself', '/sessions'],
    ['something after "others"', '/sessions/others/everyone'],
    ['another spelling', '/sessions/OTHERS'],
  ])('%s matches no route: 404, nothing read or ended', async (_label, path) => {
    withDb([sessionRow(CURRENT, 'portal'), sessionRow(HR_SESSION, 'hr')])
    const res = await call('DELETE', path)
    expect(res.status).toBe(404)
    expect(getDb).not.toHaveBeenCalled()
    expectNothingEnded()
  })

  it('a failure part-way leaves nothing claimed: a sentence, no detail, no audit', async () => {
    withDb([sessionRow(CURRENT, 'portal')], true)
    const res = await call('DELETE', '/sessions/others')

    expect(res.status).toBe(500)
    expect(await json(res)).toEqual({ error: 'Could not sign your other devices out. Try again.' })
    expect(createAuditLog).not.toHaveBeenCalled()
  })
})
