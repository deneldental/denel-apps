/**
 * P1-25 — the staff page's Sessions tab, on the real stack (production walkthrough, Task 4.5).
 *
 * The tab read the legacy `staff_sessions` table, which no flow writes any more, so it was empty
 * for everyone. It now lists the person's Better Auth sessions, each stamped with its app
 * (migration 0237, the `session.create.before` hook in auth.ts), and signs them out.
 *
 * Real app, real sign-ins, real database: a target receptionist signs in to the portal and the HR
 * app (the hook must stamp `portal` and `hr`), and gets a Team-app session the way the Team app's
 * sign-in makes one (`issueUserSession`, which must now record the phone and its address) plus a
 * trusted-device row — and a second staff record linked to the same login, with a trusted phone of
 * its own (`staff.userId` is not unique). Fix round 1 adds: the trust of every record of the login
 * goes with "sign out everywhere"; someone the caller may not sign out is listed without network
 * addresses; and an HR Administrator cannot reset, deactivate or delete a login they may not manage.
 * Local Postgres only; every user, staff record, session, trusted device and audit entry made here
 * is removed in afterAll.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/staff-sessions.test.ts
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
import { account, auditLogs, session, staff, staffTrustedDevices, user } from '../../src/db/schema'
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

const TAG = `sesstab-${Date.now()}`
const IP_HEADER = (process.env.TRUSTED_IP_HEADER ?? 'cf-connecting-ip').toLowerCase()
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'

let app: TestApp
const email = (label: string) => `${label}-${TAG}@sessions.test`
const loginUserIds: string[] = []
const staffRecordIds: string[] = []

interface Person {
  userId: string
  staffId: string
}
const people: Record<string, Person> = {}
const cookies: Record<string, string> = {}
/** The target's session tokens, read from the database: none may ever leave it. */
const targetTokens: string[] = []
/** The second staff record linked to the target's login. */
let secondTargetRecord = ''

/** A login holding `roleId`, with a staff record linked to it. */
async function person(label: string, roleId: string): Promise<Person> {
  const userId = await createLoginUser(db, {
    email: email(label),
    name: `Sessions ${label} ${TAG}`,
    roleId,
    baRole: roleId === 'admin' ? 'admin' : undefined,
  })
  loginUserIds.push(userId)
  const [row] = await db
    .insert(staff)
    .values({
      staffId: `IT-${TAG}-${label}`,
      userId,
      fullName: `Sessions ${label} ${TAG}`,
      email: email(label),
      employmentType: 'permanent',
      status: 'active',
      staffType: 'internal',
    })
    .returning({ id: staff.id })
  staffRecordIds.push(row.id)
  return { userId, staffId: row.id }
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
      [IP_HEADER]: '41.66.10.20',
    },
  })
  if (res.status !== 200) throw new Error(`issueUserSession failed: HTTP ${res.status}`)
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
}

const as = (who: string, iface: Interface, method: string, path: string) =>
  callAs(app, iface, cookies[who], method, path)

const sessionsOf = (userId: string) =>
  db
    .select({ id: session.id, appScope: session.appScope, token: session.token })
    .from(session)
    .where(eq(session.userId, userId))

const trustedDevicesOf = (staffId: string) =>
  db.select().from(staffTrustedDevices).where(eq(staffTrustedDevices.staffId, staffId))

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
    await db.delete(session).where(inArray(session.userId, userIds))
    await deleteLoginUsers(db, userIds)
  }
}

describe.skipIf(skip)('the staff page’s Sessions tab, on the real stack', () => {
  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const { validateBackendEnv } = await import('../../src/config/env')
    validateBackendEnv()
    app = (await import('../../src/app')).app as unknown as TestApp

    people.admin = await person('admin', 'admin')
    people.hr = await person('hr', 'hr_admin')
    people.recep = await person('recep', 'receptionist')
    people.target = await person('target', 'receptionist')
    people.doctor = await person('doctor', 'doctor')
    people.hr2 = await person('hr2', 'hr_admin')
    people.admin2 = await person('admin2', 'admin')

    cookies.admin = await signInAs(app, email('admin'), 'hr')
    cookies.hr = await signInAs(app, email('hr'), 'hr')
    cookies.recep = await signInAs(app, email('recep'), 'portal')
    cookies.targetPortal = await signInAs(app, email('target'), 'portal')
    cookies.targetHr = await signInAs(app, email('target'), 'hr')
    cookies.targetTeam = await teamAppSession(people.target.userId)
    cookies.doctor = await signInAs(app, email('doctor'), 'portal')
    cookies.hr2 = await signInAs(app, email('hr2'), 'hr')
    cookies.admin2 = await signInAs(app, email('admin2'), 'portal')

    await db.insert(staffTrustedDevices).values({
      staffId: people.target.staffId,
      tokenHash: `it-${TAG}-trusted-phone`,
      userAgent: IPHONE,
      lastUsedAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
    })

    // A second staff record of the same login, with a trusted phone of its own.
    const [second] = await db
      .insert(staff)
      .values({
        staffId: `IT-${TAG}-target-2`,
        userId: people.target.userId,
        fullName: `Sessions target second record ${TAG}`,
        employmentType: 'permanent',
        status: 'active',
        staffType: 'internal',
      })
      .returning({ id: staff.id })
    staffRecordIds.push(second.id)
    secondTargetRecord = second.id
    await db.insert(staffTrustedDevices).values({
      staffId: second.id,
      tokenHash: `it-${TAG}-trusted-phone-2`,
      userAgent: IPHONE,
      lastUsedAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
    })
  }, APP_BOOT_TIMEOUT_MS)

  afterAll(async () => {
    await sweep()
  })

  it('a session made by the Team app’s sign-in records its app, the phone and its address', async () => {
    const team = await db
      .select()
      .from(session)
      .where(and(eq(session.userId, people.target.userId), eq(session.appScope, 'pwa')))
    expect(team).toHaveLength(1)
    expect(team[0].userAgent).toContain('iPhone')
    expect(team[0].ipAddress).toBe('41.66.10.20')
  })

  it('the list shows the three sessions with the right apps, and no token', async () => {
    const res = await as('admin', 'hr', 'GET', `/api/staff/${people.target.staffId}/sessions`)

    expect(res.status).toBe(200)
    const data = res.json?.data as Array<Record<string, unknown>>
    expect(data.map((s) => s.app).sort()).toEqual(['hr', 'portal', 'pwa'])
    expect(data.every((s) => s.isCurrent === false)).toBe(true)
    const text = JSON.stringify(res.json)
    for (const row of await sessionsOf(people.target.userId)) {
      targetTokens.push(row.token)
      expect(text).not.toContain(row.token)
    }
    expect(targetTokens).toHaveLength(3)
  })

  it('a receptionist gets 403, and nothing is signed out', async () => {
    const before = await sessionsOf(people.target.userId)
    const portal = before.find((s) => s.appScope === 'portal')
    const one = await as(
      'recep',
      'portal',
      'DELETE',
      `/api/staff/${people.target.staffId}/sessions/${portal?.id}`
    )
    const all = await as(
      'recep',
      'portal',
      'DELETE',
      `/api/staff/${people.target.staffId}/sessions`
    )

    expect(one.status).toBe(403)
    expect(all.status).toBe(403)
    expect(await sessionsOf(people.target.userId)).toHaveLength(before.length)
  })

  it('an HR administrator acting on a doctor, on another HR administrator or on an administrator gets 403, and on a receptionist succeeds', async () => {
    for (const who of ['doctor', 'hr2', 'admin2']) {
      const before = await sessionsOf(people[who].userId)
      expect(before.length, who).toBeGreaterThan(0)
      const one = await as(
        'hr',
        'hr',
        'DELETE',
        `/api/staff/${people[who].staffId}/sessions/${before[0].id}`
      )
      const all = await as('hr', 'hr', 'DELETE', `/api/staff/${people[who].staffId}/sessions`)
      expect(one.status, who).toBe(403)
      expect(all.status, who).toBe(403)
      expect(await sessionsOf(people[who].userId), who).toHaveLength(before.length)
    }

    const hrSession = (await sessionsOf(people.target.userId)).find((s) => s.appScope === 'hr')
    const res = await as(
      'hr',
      'hr',
      'DELETE',
      `/api/staff/${people.target.staffId}/sessions/${hrSession?.id}`
    )
    expect(res.status).toBe(200)
    const left = await sessionsOf(people.target.userId)
    expect(left.map((s) => s.appScope).sort()).toEqual(['portal', 'pwa'])
  })

  it('revoking the portal session makes that cookie fail at once', async () => {
    // Used once first, so the cross-request session cache holds it.
    expect((await as('targetPortal', 'portal', 'GET', '/api/patients?limit=1')).status).toBe(200)
    const portal = (await sessionsOf(people.target.userId)).find((s) => s.appScope === 'portal')

    const res = await as(
      'admin',
      'hr',
      'DELETE',
      `/api/staff/${people.target.staffId}/sessions/${portal?.id}`
    )

    expect(res.status).toBe(200)
    expect((await as('targetPortal', 'portal', 'GET', '/api/patients?limit=1')).status).toBe(401)
    // A portal session leaves the person's trusted phone alone.
    expect(await trustedDevicesOf(people.target.staffId)).toHaveLength(1)
  })

  it('a session id that belongs to someone else answers 404, and that session survives', async () => {
    const doctors = await sessionsOf(people.doctor.userId)
    const res = await as(
      'admin',
      'hr',
      'DELETE',
      `/api/staff/${people.target.staffId}/sessions/${doctors[0].id}`
    )

    expect(res.status).toBe(404)
    expect(await sessionsOf(people.doctor.userId)).toHaveLength(doctors.length)
  })

  it('an HR administrator sees a doctor’s devices without network addresses; an administrator sees them', async () => {
    const asHr = await as('hr', 'hr', 'GET', `/api/staff/${people.doctor.staffId}/sessions`)
    expect(asHr.status).toBe(200)
    const hrList = asHr.json?.data as Array<Record<string, unknown>>
    expect(hrList.length).toBeGreaterThan(0)
    expect(hrList.every((s) => s.ipAddress === null)).toBe(true)
    expect(hrList.every((s) => s.app === 'portal')).toBe(true)

    const asAdmin = await as('admin', 'hr', 'GET', `/api/staff/${people.doctor.staffId}/sessions`)
    const adminList = asAdmin.json?.data as Array<Record<string, unknown>>
    expect(adminList.some((s) => typeof s.ipAddress === 'string' && s.ipAddress)).toBe(true)
  })

  it('an HR administrator cannot reset, deactivate or delete a login they may not manage; nothing changes', async () => {
    const passwordBefore = await db
      .select({ password: account.password })
      .from(account)
      .where(eq(account.userId, people.hr2.userId))
    const sessionsBefore = await sessionsOf(people.hr2.userId)

    const reset = await callAs(
      app,
      'hr',
      cookies.hr,
      'POST',
      `/api/staff/${people.hr2.staffId}/reset-password`,
      {
        newPassword: 'Chosen-By-Someone-Else-77',
      }
    )
    const deactivate = await callAs(
      app,
      'hr',
      cookies.hr,
      'PATCH',
      `/api/staff/${people.doctor.staffId}`,
      {
        status: 'inactive',
      }
    )
    const remove = await callAs(
      app,
      'hr',
      cookies.hr,
      'DELETE',
      `/api/staff/${people.admin2.staffId}`
    )

    for (const res of [reset, deactivate, remove]) {
      expect(res.status).toBe(403)
      expect(res.json?.code).toBe('ADMINISTRATOR_ONLY')
    }
    expect(
      await db
        .select({ password: account.password })
        .from(account)
        .where(eq(account.userId, people.hr2.userId))
    ).toEqual(passwordBefore)
    expect(await sessionsOf(people.hr2.userId)).toHaveLength(sessionsBefore.length)
    const [doctorRecord] = await db
      .select({ status: staff.status })
      .from(staff)
      .where(eq(staff.id, people.doctor.staffId))
    expect(doctorRecord.status).toBe('active')
    const [admin2Record] = await db
      .select({ deletedAt: staff.deletedAt })
      .from(staff)
      .where(eq(staff.id, people.admin2.staffId))
    expect(admin2Record.deletedAt).toBeNull()
  })

  it('a Team-app session is refused by the app gate', async () => {
    const res = await as('targetTeam', 'pwa', 'GET', `/api/staff/${people.target.staffId}/sessions`)
    expect(res.status).toBe(403)
  })

  it('ending your own current session answers 400, and the session keeps working', async () => {
    const mine = await as('admin', 'hr', 'GET', `/api/staff/${people.admin.staffId}/sessions`)
    const current = (mine.json?.data as Array<{ id: string; isCurrent: boolean }>).find(
      (s) => s.isCurrent
    )
    expect(current).toBeTruthy()

    const res = await as(
      'admin',
      'hr',
      'DELETE',
      `/api/staff/${people.admin.staffId}/sessions/${current?.id}`
    )

    expect(res.status).toBe(400)
    expect(res.json?.code).toBe('CURRENT_SESSION')
    expect(
      (await as('admin', 'hr', 'GET', `/api/staff/${people.admin.staffId}/sessions`)).status
    ).toBe(200)
  })

  it('sign out everywhere for yourself keeps the session you are using', async () => {
    cookies.adminPortal = await signInAs(app, email('admin'), 'portal')
    expect(await sessionsOf(people.admin.userId)).toHaveLength(2)

    const res = await as('admin', 'hr', 'DELETE', `/api/staff/${people.admin.staffId}/sessions`)

    expect(res.status).toBe(200)
    expect(res.json?.data).toMatchObject({ sessionsEnded: 1, keptCurrentSession: true })
    expect((await sessionsOf(people.admin.userId)).map((s) => s.appScope)).toEqual(['hr'])
    expect(
      (await as('admin', 'hr', 'GET', `/api/staff/${people.admin.staffId}/sessions`)).status
    ).toBe(200)
    expect((await as('adminPortal', 'portal', 'GET', '/api/patients?limit=1')).status).toBe(401)
  })

  it('sign out everywhere leaves no session and no trusted device, on every staff record of the login', async () => {
    expect(await trustedDevicesOf(people.target.staffId)).toHaveLength(1)
    expect(await trustedDevicesOf(secondTargetRecord)).toHaveLength(1)
    const teamBefore = await as('targetTeam', 'pwa', 'GET', '/api/auth/get-session')
    expect(teamBefore.json?.session).toBeTruthy()

    const res = await as('admin', 'hr', 'DELETE', `/api/staff/${people.target.staffId}/sessions`)

    expect(res.status).toBe(200)
    expect(await sessionsOf(people.target.userId)).toEqual([])
    expect(await trustedDevicesOf(people.target.staffId)).toEqual([])
    // The other record of the same login too (review M2).
    expect(await trustedDevicesOf(secondTargetRecord)).toEqual([])
    const teamNow = await as('targetTeam', 'pwa', 'GET', '/api/auth/get-session')
    expect(teamNow.json?.session ?? null).toBeNull()
  })

  it('the audit names the person signed out, and never a token', async () => {
    const entries = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.entityId, people.target.staffId),
          inArray(auditLogs.action, ['revoke_staff_session', 'revoke_staff_sessions_all'])
        )
      )
    expect(entries.map((e) => e.action).sort()).toEqual([
      'revoke_staff_session',
      'revoke_staff_session',
      'revoke_staff_sessions_all',
    ])
    for (const e of entries) {
      expect(e.module).toBe('staff')
      expect(e.entityName).toBe(`Sessions target ${TAG}`)
      const recorded = JSON.stringify(e)
      for (const token of targetTokens) expect(recorded).not.toContain(token)
    }
  })
})
