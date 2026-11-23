/**
 * Task 4.7 — My profile's "Sign out my other devices", on the real stack.
 *
 * One person is signed in three times: the portal and the HR app (real sign-ins, so the sessions
 * are stamped `portal` and `hr`) and the Team app the way its sign-in makes a session
 * (`issueUserSession`), with a trusted phone on each of two staff records of the login
 * (`staff.userId` is not unique) and one expired session row nobody can use any more. From the
 * portal they list their devices and sign the others out, with a body that names someone else:
 * the HR-app and Team-app sessions die, the portal cookie keeps working, no trusted phone is left,
 * the expired row is cleared but not counted, and one audit entry records it, without a token. A
 * second person's session and trusted phone are untouched. The Team app is refused, and a session
 * id in the path matches no route.
 *
 * Local Postgres only; every user, staff record, session, trusted device, audit entry and auth
 * event made here is removed in afterAll. A token is only ever checked as a yes/no, so a failing
 * assertion cannot print one.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/profile-sessions.test.ts
 */
import { and, eq, ilike, inArray } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
  getHubtelCredentials: vi.fn(async () => null),
}))
vi.mock('../../src/email', () => ({
  sendEmail: vi.fn(async () => ({ success: true })),
}))
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn(async () => null),
  syncAppointmentCreated: vi.fn(async () => null),
  syncAppointmentDeleted: vi.fn(async () => null),
  syncAppointmentUpdated: vi.fn(async () => null),
}))

import type { DB } from '../../src/db'
import {
  auditLogs,
  authEvents,
  session,
  staff,
  staffTrustedDevices,
  user,
} from '../../src/db/schema'
import type { HonoEnv } from '../../src/lib/types'
import {
  callAs,
  createLoginUser,
  deleteLoginUsers,
  hasBackendSecrets,
  type Interface,
  isLocalDb,
  localDb,
  signInAs,
  type TestApp,
} from './_session'

const skip = !(isLocalDb && hasBackendSecrets)
/** The first real-stack file a worker runs imports the whole app cold; allow for it. */
const APP_BOOT_TIMEOUT_MS = 180_000
const db = localDb() as DB

const TAG = `profsess-${Date.now()}`
const IP_HEADER = (process.env.TRUSTED_IP_HEADER ?? 'cf-connecting-ip').toLowerCase()
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'

let app: TestApp
const email = (label: string) => `${label}-${TAG}@profilesessions.test`
const loginUserIds: string[] = []
const staffRecordIds: string[] = []

interface Person {
  userId: string
  staffId: string
}
const people: Record<string, Person> = {}
const cookies: Record<string, string> = {}
/** Every session token of the person, read from the database: none may ever leave it. */
const myTokens: string[] = []
/** The second staff record of the person's login. */
let mySecondRecord = ''
/** The expired row's id. */
const EXPIRED_ID = `it-${TAG}-expired`

/** A login holding `roleId`, with a staff record linked to it. */
async function person(label: string, roleId: string): Promise<Person> {
  const userId = await createLoginUser(db, {
    email: email(label),
    name: `ProfileSessions ${label} ${TAG}`,
    roleId,
  })
  loginUserIds.push(userId)
  const [row] = await db
    .insert(staff)
    .values({
      staffId: `IT-${TAG}-${label}`,
      userId,
      fullName: `ProfileSessions ${label} ${TAG}`,
      email: email(label),
      employmentType: 'permanent',
      status: 'active',
      staffType: 'internal',
    })
    .returning({ id: staff.id })
  staffRecordIds.push(row.id)
  return { userId, staffId: row.id }
}

/** A trusted phone on a staff record, as the Team app's sign-in leaves one. */
async function trustPhone(staffId: string, label: string) {
  await db.insert(staffTrustedDevices).values({
    staffId,
    tokenHash: `it-${TAG}-${label}`,
    userAgent: IPHONE,
    lastUsedAt: new Date(),
    expiresAt: new Date(Date.now() + 30 * 86_400_000),
  })
}

/** A session made the way the Team app's sign-in makes one, from a phone. Returns its cookie. */
async function teamAppSession(userId: string): Promise<string> {
  const { issueUserSession } = await import('../../src/lib/issue-session')
  const issuer = new Hono<HonoEnv>()
  issuer.post('/issue', async (c) => {
    await issueUserSession(c, userId)
    return c.json({ ok: true })
  })
  const res = await issuer.request('http://localhost/issue', {
    method: 'POST',
    headers: {
      Origin: 'http://localhost:5175',
      'X-App-Id': 'pwa',
      'User-Agent': IPHONE,
      [IP_HEADER]: '41.66.10.21',
    },
  })
  if (res.status !== 200) throw new Error(`issueUserSession failed: HTTP ${res.status}`)
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
}

const as = (who: string, iface: Interface, method: string, path: string, body?: unknown) =>
  callAs(app, iface, cookies[who], method, path, body)

const sessionsOf = (userId: string) =>
  db
    .select({ id: session.id, appScope: session.appScope, token: session.token })
    .from(session)
    .where(eq(session.userId, userId))

const trustedDevicesOf = (staffId: string) =>
  db.select().from(staffTrustedDevices).where(eq(staffTrustedDevices.staffId, staffId))

/** Is this cookie's session still alive? Better Auth's own read, which no cache answers. */
async function alive(who: string, iface: Interface): Promise<boolean> {
  const res = await as(who, iface, 'GET', '/api/auth/get-session')
  return Boolean(res.json?.session)
}

/** Does this text carry any of the person's tokens? Asked as a yes/no, never printed. */
const carriesMyToken = (text: string) => myTokens.some((token) => text.includes(token))

async function sweep() {
  const users = await db
    .select({ id: user.id })
    .from(user)
    .where(ilike(user.email, `%${TAG}%`))
  const userIds = [...new Set([...loginUserIds, ...users.map((u) => u.id)])]
  const staffRows = await db
    .select({ id: staff.id })
    .from(staff)
    .where(ilike(staff.fullName, `%${TAG}%`))
  const staffIds = [...new Set([...staffRecordIds, ...staffRows.map((s) => s.id)])]
  if (staffIds.length) {
    await db.delete(staffTrustedDevices).where(inArray(staffTrustedDevices.staffId, staffIds))
    await db.delete(staff).where(inArray(staff.id, staffIds))
  }
  if (userIds.length) {
    await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds))
    await db.delete(authEvents).where(inArray(authEvents.userId, userIds))
    await db.delete(session).where(inArray(session.userId, userIds))
    await deleteLoginUsers(db, userIds)
  }
  await db.delete(authEvents).where(ilike(authEvents.identifier, `%${TAG}%`))
}

describe.skipIf(skip)('My profile’s "Sign out my other devices", on the real stack', () => {
  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const { validateBackendEnv } = await import('../../src/config/env')
    validateBackendEnv()
    app = (await import('../../src/app')).app as unknown as TestApp

    people.me = await person('me', 'receptionist')
    people.other = await person('other', 'receptionist')

    cookies.mePortal = await signInAs(app, email('me'), 'portal')
    cookies.meHr = await signInAs(app, email('me'), 'hr')
    cookies.meTeam = await teamAppSession(people.me.userId)
    cookies.otherPortal = await signInAs(app, email('other'), 'portal')

    // A second staff record of the same login, each with a trusted phone; and the other person's.
    const [second] = await db
      .insert(staff)
      .values({
        staffId: `IT-${TAG}-me-2`,
        userId: people.me.userId,
        fullName: `ProfileSessions me second record ${TAG}`,
        employmentType: 'permanent',
        status: 'active',
        staffType: 'internal',
      })
      .returning({ id: staff.id })
    staffRecordIds.push(second.id)
    mySecondRecord = second.id
    await trustPhone(people.me.staffId, 'my-phone')
    await trustPhone(mySecondRecord, 'my-phone-2')
    await trustPhone(people.other.staffId, 'other-phone')

    // A row nobody can use: expired a day ago, never read again, so nothing purged it.
    const dayAgo = new Date(Date.now() - 86_400_000)
    await db.insert(session).values({
      id: EXPIRED_ID,
      token: `it-${TAG}-expired-${crypto.randomUUID()}`,
      userId: people.me.userId,
      appScope: 'portal',
      userAgent: IPHONE,
      ipAddress: null,
      createdAt: new Date(Date.now() - 8 * 86_400_000),
      updatedAt: dayAgo,
      expiresAt: dayAgo,
    })

    for (const row of await sessionsOf(people.me.userId)) myTokens.push(row.token)
  }, APP_BOOT_TIMEOUT_MS)

  afterAll(async () => {
    await sweep()
  })

  it('lists the three live sessions, marks the portal one as this device, leaves the expired one out, and carries no token', async () => {
    expect(myTokens).toHaveLength(4)
    const res = await as('mePortal', 'portal', 'GET', '/api/profile/sessions')

    expect(res.status).toBe(200)
    const data = res.json?.data as {
      sessions: Array<{ id: string; app: string | null; isCurrent: boolean }>
      currentKnown: boolean
    }
    expect(data.currentKnown).toBe(true)
    expect(data.sessions.map((s) => s.app).sort()).toEqual(['hr', 'portal', 'pwa'])
    expect(data.sessions.filter((s) => s.isCurrent).map((s) => s.app)).toEqual(['portal'])
    expect(data.sessions.some((s) => s.id === EXPIRED_ID)).toBe(false)
    expect(carriesMyToken(JSON.stringify(res.json))).toBe(false)
  })

  it('the Team app is refused, and nothing is signed out', async () => {
    const list = await as('meTeam', 'pwa', 'GET', '/api/profile/sessions')
    const others = await as('meTeam', 'pwa', 'DELETE', '/api/profile/sessions/others')

    expect(list.status).toBe(403)
    expect(others.status).toBe(403)
    expect(await sessionsOf(people.me.userId)).toHaveLength(4)
    expect(await alive('meTeam', 'pwa')).toBe(true)
  })

  it('a session id in the path matches no route, and that session survives', async () => {
    const hr = (await sessionsOf(people.me.userId)).find((s) => s.appScope === 'hr')
    expect(hr).toBeTruthy()

    const res = await as('mePortal', 'portal', 'DELETE', `/api/profile/sessions/${hr?.id}`)

    expect(res.status).toBe(404)
    expect(await alive('meHr', 'hr')).toBe(true)
  })

  it('signs out every other device and keeps this one; no trusted phone is left; a body naming someone else changes nothing', async () => {
    expect(await alive('meHr', 'hr')).toBe(true)
    expect(await alive('meTeam', 'pwa')).toBe(true)
    const otherSessionsBefore = await sessionsOf(people.other.userId)
    expect(otherSessionsBefore).toHaveLength(1)

    const res = await as('mePortal', 'portal', 'DELETE', '/api/profile/sessions/others', {
      userId: people.other.userId,
      sessionId: otherSessionsBefore[0].id,
      keepSessionId: otherSessionsBefore[0].id,
    })

    expect(res.status).toBe(200)
    // The expired row went too, but no device was signed in with it.
    expect(res.json).toEqual({ success: true, data: { sessionsEnded: 2 } })
    expect((await sessionsOf(people.me.userId)).map((s) => s.appScope)).toEqual(['portal'])
    expect(await alive('meHr', 'hr')).toBe(false)
    expect(await alive('meTeam', 'pwa')).toBe(false)
    expect(await trustedDevicesOf(people.me.staffId)).toEqual([])
    expect(await trustedDevicesOf(mySecondRecord)).toEqual([])

    // This device still works, and now stands alone.
    const after = await as('mePortal', 'portal', 'GET', '/api/profile/sessions')
    expect(after.status).toBe(200)
    const left = (after.json?.data as { sessions: Array<{ app: string; isCurrent: boolean }> })
      .sessions
    expect(left.map((s) => [s.app, s.isCurrent])).toEqual([['portal', true]])

    // The other person: untouched.
    expect(await sessionsOf(people.other.userId)).toHaveLength(1)
    expect(await trustedDevicesOf(people.other.staffId)).toHaveLength(1)
    expect(await alive('otherPortal', 'portal')).toBe(true)
  })

  it('one audit entry: the person as actor and entity, the count, and no token; nothing else recorded for the call', async () => {
    const entries = await db
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.userId, people.me.userId), inArray(auditLogs.module, ['auth', 'profile']))
      )
    const signOuts = entries.filter((e) => e.action === 'signed_out_other_devices')
    expect(signOuts).toHaveLength(1)
    expect(signOuts[0]).toMatchObject({
      module: 'auth',
      entityId: people.me.userId,
      entityName: `ProfileSessions me ${TAG}`,
    })
    expect(signOuts[0].changes).toEqual({ sessionsEnded: 2, trustedDevicesCleared: true })
    expect(carriesMyToken(JSON.stringify(signOuts[0]))).toBe(false)
    // The generic middleware's entry would say module "profile": the route wrote its own instead.
    expect(entries.filter((e) => e.module === 'profile')).toEqual([])
  })

  it('pressed again, it ends nothing more and this device keeps working', async () => {
    const res = await as('mePortal', 'portal', 'DELETE', '/api/profile/sessions/others')

    expect(res.status).toBe(200)
    expect(res.json).toEqual({ success: true, data: { sessionsEnded: 0 } })
    expect(await alive('mePortal', 'portal')).toBe(true)
    expect(await sessionsOf(people.other.userId)).toHaveLength(1)
  })
})
