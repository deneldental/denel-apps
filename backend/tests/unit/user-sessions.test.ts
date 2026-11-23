/**
 * P1-25 — the staff page's Sessions tab (production walkthrough, Task 4.5).
 *
 * The tab read the legacy `staff_sessions` table, which no flow writes any more: every sign-in is a
 * Better Auth `session` row now, so the tab was empty for everyone. These pin the pieces it is
 * rebuilt from, with the database faked (no rows are read or written):
 *   - which app a session belongs to, from the cookie prefix of the Better Auth instance that made
 *     it (`appScopeForCookiePrefix`, the same mapping the sign-in audit uses);
 *   - who may sign whom out (`canManageSessionsOf`, owner's answer OQ-5a);
 *   - what the list carries (never the token) and how a session is found and ended (always together
 *     with its owner's id, so an id that belongs to someone else matches nothing);
 *   - "sign out everywhere" for yourself keeps the session you are using.
 */
import { canManageLoginOf, canManageSessionsOf } from '@denel/rbac'
import { listLimitNote } from '@denel/utils'
import { getTableName, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const getSession = vi.fn<() => Promise<unknown>>()
vi.mock('../../src/auth', () => ({
  getAuth: () => ({ api: { getSession } }),
  resolveCookiePrefix: () => 'hr',
}))
vi.mock('../../src/lib/rbac', () => ({ getCurrentUser: vi.fn() }))
vi.mock('../../src/rbac/session-cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/rbac/session-cache')>()),
  invalidateSessionCache: vi.fn(),
}))

import type { DbLike } from '../../src/lib/account-sessions'
import { getCurrentUser } from '../../src/lib/rbac'
import { appScopeForCookiePrefix } from '../../src/lib/session-app'
import {
  countLiveSessions,
  findUserSession,
  getCurrentSessionId,
  listUserSessions,
  revokeOtherSessions,
  revokeUserSession,
  SESSION_LIST_LIMIT,
} from '../../src/lib/user-sessions'
import { invalidateSessionCache } from '../../src/rbac/session-cache'

// ── A fake database that records every query and answers each table with fixed rows ──────────

interface Op {
  kind: 'select' | 'delete' | 'update'
  table: string
  projection?: Record<string, unknown>
  where?: SQL
  set?: Record<string, unknown>
  limit?: number
}

function fakeDb(answers: Record<string, unknown[]> = {}) {
  const ops: Op[] = []
  const thenable = (op: Op) => {
    const builder = {
      from(t: Parameters<typeof getTableName>[0]) {
        op.table = getTableName(t)
        return builder
      },
      where(w: SQL) {
        op.where = w
        return builder
      },
      set(v: Record<string, unknown>) {
        op.set = v
        return builder
      },
      orderBy: () => builder,
      limit(n: number) {
        op.limit = n
        return builder
      },
      returning: () => builder,
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
        return Promise.resolve(answers[`${op.kind}:${op.table}`] ?? []).then(resolve, reject)
      },
    }
    return builder
  }
  const db = {
    select(projection?: Record<string, unknown>) {
      const op: Op = { kind: 'select', table: '', projection }
      ops.push(op)
      return thenable(op)
    },
    delete(t: Parameters<typeof getTableName>[0]) {
      const op: Op = { kind: 'delete', table: getTableName(t) }
      ops.push(op)
      return thenable(op)
    },
    update(t: Parameters<typeof getTableName>[0]) {
      const op: Op = { kind: 'update', table: getTableName(t) }
      ops.push(op)
      return thenable(op)
    },
  }
  return { db: db as unknown as DbLike, ops }
}

const dialect = new PgDialect()
/** The SQL text and parameters a recorded `where` would send. */
const rendered = (where: SQL | undefined) => {
  if (!where) throw new Error('the query had no WHERE')
  return dialect.sqlToQuery(where)
}

const TOKEN = 'secret-session-token-abc123'
const T0 = new Date('2026-10-29T08:00:00Z')
const sessionRow = (over: Record<string, unknown> = {}) => ({
  id: 'sess-portal-0000001',
  token: TOKEN,
  appScope: 'portal',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36',
  ipAddress: '41.66.10.20',
  createdAt: T0,
  updatedAt: new Date('2026-10-29T09:30:00Z'),
  expiresAt: new Date('2026-11-05T09:30:00Z'),
  userId: 'user-ama',
  ...over,
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('which app a session belongs to', () => {
  it('cookie prefix to app', () => {
    expect(appScopeForCookiePrefix('portal')).toBe('portal')
    expect(appScopeForCookiePrefix('hr')).toBe('hr')
    expect(appScopeForCookiePrefix('reports')).toBe('reports')
    expect(appScopeForCookiePrefix('patient')).toBe('patient')
    // The Team app keeps the legacy prefix, and so does every caller auth.ts cannot place.
    expect(appScopeForCookiePrefix('staff-pwa')).toBe('pwa')
    expect(appScopeForCookiePrefix('')).toBe('pwa')
    expect(appScopeForCookiePrefix('something-else')).toBe('pwa')
  })
})

describe('who may sign whom out (owner, OQ-5a)', () => {
  it('an HR Administrator may act on Staff, Receptionist, Lab Technician and no-role people — and on no Doctor, HR Administrator, External Trainer or Administrator', () => {
    for (const role of ['staff', 'receptionist', 'lab_technician', null, undefined]) {
      expect(canManageSessionsOf(false, role), String(role)).toBe(true)
    }
    for (const role of ['doctor', 'hr_admin', 'external_trainer', 'admin', 'clinic_manager']) {
      expect(canManageSessionsOf(false, role), role).toBe(false)
    }
  })

  it('one rule, two names: who may take over or cut off a login is who may sign it out', () => {
    for (const admin of [true, false]) {
      for (const role of [
        'admin',
        'hr_admin',
        'doctor',
        'external_trainer',
        'staff',
        'receptionist',
        'lab_technician',
        'clinic_manager',
        null,
        undefined,
      ]) {
        expect(canManageLoginOf(admin, role), `${admin} ${role}`).toBe(
          canManageSessionsOf(admin, role)
        )
      }
    }
    expect(canManageLoginOf(false, 'hr_admin')).toBe(false)
    expect(canManageLoginOf(false, 'receptionist')).toBe(true)
  })

  it('an Administrator may act on anyone', () => {
    for (const role of [
      'admin',
      'hr_admin',
      'doctor',
      'external_trainer',
      'staff',
      'receptionist',
      'lab_technician',
      'clinic_manager',
      null,
      undefined,
    ]) {
      expect(canManageSessionsOf(true, role), String(role)).toBe(true)
    }
  })
})

describe('the list of signed-in devices', () => {
  it('the list never carries a token', async () => {
    const { db, ops } = fakeDb({ 'select:session': [sessionRow()] })
    const list = await listUserSessions(db, 'user-ama', null)

    // What is asked of the database: the token column is never selected…
    const projection = ops[0]?.projection ?? {}
    expect(Object.keys(projection)).not.toContain('token')
    expect(JSON.stringify(Object.keys(projection))).not.toMatch(/token/i)
    // …and even a row that carried one would not pass it on.
    expect(JSON.stringify(list)).not.toContain(TOKEN)
    expect(Object.keys(list[0]).sort()).toEqual(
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

  it('reads only the live sessions of the one person asked about', async () => {
    const { db, ops } = fakeDb({ 'select:session': [] })
    await listUserSessions(db, 'user-ama', null)

    expect(ops[0]?.table).toBe('session')
    const { sql, params } = rendered(ops[0]?.where)
    expect(sql).toMatch(/"session"\."userId" = \$\d/)
    expect(sql).toMatch(/"session"\."expiresAt" > \$\d/)
    expect(params).toContain('user-ama')
  })

  it('names the app, marks only the current session, and lists an old session as app not recorded', async () => {
    const { db } = fakeDb({
      'select:session': [
        sessionRow({ id: 'sess-hr-000000001', appScope: 'hr' }),
        sessionRow({ id: 'sess-old-00000001', appScope: null, userAgent: '', ipAddress: '' }),
        sessionRow({ id: 'sess-team-0000001', appScope: 'pwa' }),
        sessionRow({ id: 'sess-odd-00000001', appScope: 'not-an-app' }),
      ],
    })
    const list = await listUserSessions(db, 'user-ama', 'sess-hr-000000001')

    expect(list.map((s) => [s.id, s.app, s.isCurrent])).toEqual([
      ['sess-hr-000000001', 'hr', true],
      ['sess-old-00000001', null, false],
      ['sess-team-0000001', 'pwa', false],
      ['sess-odd-00000001', null, false],
    ])
    // Better Auth stored "" where it had no headers: shown as not recorded, not as an empty string.
    expect(list[1].userAgent).toBeNull()
    expect(list[1].ipAddress).toBeNull()
    // "Last active" is the row's updatedAt (Better Auth refreshes it at most once a day).
    expect(list[0].lastActiveAt).toEqual(new Date('2026-10-29T09:30:00Z'))
  })

  it('lists at most the 200 most recently active sessions', async () => {
    const { db, ops } = fakeDb({ 'select:session': [] })
    await listUserSessions(db, 'user-ama', null)
    expect(SESSION_LIST_LIMIT).toBe(200)
    expect(ops[0]?.limit).toBe(200)
  })

  // Final review R2-9c: the limit the list carries is the one the screens announce, in the screens'
  // words ("sign-ins", not "most recent" alone).
  it('the limit is the one the screens announce, in their words', () => {
    expect(listLimitNote(SESSION_LIST_LIMIT)).toBe('Showing the 200 most recent sign-ins.')
  })

  it('counts the live sessions of the one person, with no limit', async () => {
    const { db, ops } = fakeDb({ 'select:session': [{ n: 3 }] })
    expect(await countLiveSessions(db, 'user-ama')).toBe(3)
    const { sql, params } = rendered(ops[0]?.where)
    expect(sql).toMatch(/"session"\."userId" = \$\d/)
    expect(sql).toMatch(/"session"\."expiresAt" > \$\d/)
    expect(params).toContain('user-ama')
    expect(ops[0]?.limit).toBeUndefined()
  })

  it('marks nothing as current when the current session is not known', async () => {
    const { db } = fakeDb({ 'select:session': [sessionRow()] })
    const list = await listUserSessions(db, 'user-ama', null)
    expect(list.every((s) => !s.isCurrent)).toBe(true)
  })
})

describe('ending sessions', () => {
  it("a session is ended only together with its owner's id, so another person's id matches nothing", async () => {
    const { db, ops } = fakeDb({
      'delete:session': [{ id: 'sess-portal-0000001', appScope: 'portal' }],
    })
    const ended = await revokeUserSession(db, 'user-ama', 'sess-portal-0000001')

    expect(ended).toEqual({ id: 'sess-portal-0000001', app: 'portal' })
    const del = ops.find((o) => o.kind === 'delete' && o.table === 'session')
    const { sql, params } = rendered(del?.where)
    expect(sql).toMatch(/"session"\."id" = \$\d/)
    expect(sql).toMatch(/"session"\."userId" = \$\d/)
    expect(sql).toMatch(/ and /)
    expect(params).toEqual(expect.arrayContaining(['sess-portal-0000001', 'user-ama']))
    // The signed-out cookie stops working on the next request, not after the cache's few seconds.
    expect(invalidateSessionCache).toHaveBeenCalled()
  })

  it("a session is found only together with its owner's id, and a row of anyone else is not taken", async () => {
    const own = fakeDb({
      'select:session': [{ id: 'sess-1', userId: 'user-ama', appScope: 'pwa' }],
    })
    expect(await findUserSession(own.db, 'user-ama', 'sess-1')).toEqual({
      id: 'sess-1',
      app: 'pwa',
    })
    const { sql, params } = rendered(own.ops[0]?.where)
    expect(sql).toMatch(/"session"\."id" = \$\d/)
    expect(sql).toMatch(/"session"\."userId" = \$\d/)
    expect(params).toEqual(expect.arrayContaining(['sess-1', 'user-ama']))
    // Never the token.
    expect(Object.keys(own.ops[0]?.projection ?? {})).not.toContain('token')

    // Whatever the database answers, a row of another person, or another id, is not this one.
    const other = fakeDb({
      'select:session': [{ id: 'sess-1', userId: 'user-kofi', appScope: 'pwa' }],
    })
    expect(await findUserSession(other.db, 'user-ama', 'sess-1')).toBeNull()
    const wrongId = fakeDb({
      'select:session': [{ id: 'sess-2', userId: 'user-ama', appScope: 'pwa' }],
    })
    expect(await findUserSession(wrongId.db, 'user-ama', 'sess-1')).toBeNull()
  })

  it('answers null when nothing of that person was ended', async () => {
    const { db } = fakeDb({ 'delete:session': [] })
    expect(await revokeUserSession(db, 'user-ama', 'sess-of-someone-else')).toBeNull()
  })

  it("'everywhere' for yourself keeps the current session", async () => {
    const live = new Date(Date.now() + 7 * 86_400_000)
    const { db, ops } = fakeDb({
      'delete:session': [{ expiresAt: live }, { expiresAt: live }],
    })
    const ended = await revokeOtherSessions(db, 'user-ama', 'sess-keep-0000001')

    expect(ended).toBe(2)
    const del = ops.find((o) => o.kind === 'delete' && o.table === 'session')
    const { sql, params } = rendered(del?.where)
    expect(sql).toMatch(/"session"\."userId" = \$\d/)
    expect(sql).toMatch(/"session"\."id" <> \$\d/)
    expect(params).toEqual(expect.arrayContaining(['user-ama', 'sess-keep-0000001']))
    // The other mechanisms of "signed in" end too: the legacy staff sessions and the kiosk
    // operator tokens (their epoch moves on), as revokeAllSessionsForUser does.
    const legacy = ops.find((o) => o.kind === 'delete' && o.table === 'staff_sessions')
    expect(rendered(legacy?.where).params).toEqual(['user-ama'])
    expect(ops.some((o) => o.kind === 'update' && o.table === 'kiosk_operators')).toBe(true)
    expect(invalidateSessionCache).toHaveBeenCalled()
  })

  // Task 4.7: nothing purges an expired row, so a person can hold some. They are cleared with the
  // others, but the answer counts only the sessions a device was signed in with — the ones the list
  // (`listUserSessions`, live only) showed — so "Signed out of N other devices" is the truth.
  it("'everywhere' for yourself clears an expired row too, but counts only the live ones", async () => {
    const { db } = fakeDb({
      'delete:session': [
        { expiresAt: new Date(Date.now() + 86_400_000) },
        { expiresAt: new Date(Date.now() - 86_400_000) },
        { expiresAt: new Date(Date.now() - 30 * 86_400_000) },
      ],
    })
    expect(await revokeOtherSessions(db, 'user-ama', 'sess-keep-0000001')).toBe(1)
  })
})

describe('the session this request is using', () => {
  const app = new Hono<HonoEnv>()
  app.get('/probe', async (c) => c.json({ id: await getCurrentSessionId(c) }))
  const probe = async () => (await (await app.request('/probe')).json()) as { id: string | null }

  it('is the Better Auth session that signed this request in', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({
      id: 'user-ama',
      email: 'ama@clinic.test',
      name: 'Ama',
      role: null,
      roleId: 'admin',
    })
    getSession.mockResolvedValue({ user: { id: 'user-ama' }, session: { id: 'sess-hr-000000001' } })
    expect((await probe()).id).toBe('sess-hr-000000001')
  })

  it("is unknown when Better Auth's session is someone else's, or none, or cannot be read", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({
      id: 'user-ama',
      email: 'ama@clinic.test',
      name: 'Ama',
      role: null,
      roleId: 'admin',
    })
    getSession.mockResolvedValue({
      user: { id: 'user-kofi' },
      session: { id: 'sess-kofi-0000001' },
    })
    expect((await probe()).id).toBeNull()

    getSession.mockResolvedValue(null)
    expect((await probe()).id).toBeNull()

    getSession.mockRejectedValue(new Error('database down'))
    expect((await probe()).id).toBeNull()

    vi.mocked(getCurrentUser).mockResolvedValue(null)
    getSession.mockResolvedValue({ user: { id: 'user-ama' }, session: { id: 'sess-hr-000000001' } })
    expect((await probe()).id).toBeNull()
  })
})
