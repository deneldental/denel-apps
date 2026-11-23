/**
 * P1-23 — a first sign-in and a password change leave a record: who, when, from where. See
 * project-docs/production-walkthrough-plan.md (Task 4.2).
 *
 * Before: nothing reached `audit_logs` for either. The audit middleware names the actor from the
 * request's session, and a first sign-in has none (a stale cookie put it down to the PREVIOUS
 * person), while /change-password deletes the caller's session before it answers. `auth_events`
 * had the sign-in, with no account id. Now the Better Auth catch-all writes one audit row for
 * each through lib/auth-audit.ts, and the auth event names the account too.
 *
 * Real stack: the real app, a real sign-in and a real password change, and the two tables read
 * back. The rows are written without holding up the answer, so the reads wait for them.
 *
 * ── Safety ── commits fixtures; local Postgres only. Tagged `authtrail-…`; the logins are removed
 * in afterAll (their audit rows go with them) and so are the auth events this file caused.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/auth-audit-trail.test.ts
 */
import { eq, ilike, inArray, or } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
  getHubtelCredentials: vi.fn(async () => null),
}))
// Nothing here sends e-mail; real sending is on where this runs, so make sure of it.
vi.mock('../../src/email', () => ({ sendEmail: vi.fn(async () => ({ success: true })) }))

import type { DB } from '../../src/db'
import { auditLogs, authEvents, user } from '../../src/db/schema'
import { checkPasswordPolicy } from '../../src/lib/password-policy'
import { waitForSettled, waitForValue } from '../_wait'
import {
  createLoginUser,
  deleteLoginUsers,
  hasBackendSecrets,
  INTERFACES,
  type Interface,
  isLocalDb,
  localDb,
  TEST_PASSWORD,
  type TestApp,
} from './_session'

const skip = !(isLocalDb && hasBackendSecrets)
/** The first real-stack file a worker runs imports the whole app cold; allow for it. */
const APP_BOOT_TIMEOUT_MS = 180_000
const db = localDb() as DB

const TAG = `authtrail-${Date.now()}`
const CHOSEN = 'Chosen-By-Abena-Alone-48'
const IP_HEADER = (process.env.TRUSTED_IP_HEADER ?? 'cf-connecting-ip').toLowerCase()
const BROWSER = 'Mozilla/5.0 (auth-audit-trail test)'

let app: TestApp
const loginUserIds: string[] = []

const email = (label: string) => `${label}-${TAG}@authtrail.test`

/** A request from one of the apps, from a given address. */
function send(iface: Interface, ip: string, path: string, body: unknown, cookie?: string) {
  const { origin, appId } = INTERFACES[iface]
  return app.request(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: origin,
      'X-App-Id': appId,
      'User-Agent': BROWSER,
      [IP_HEADER]: ip,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  })
}

const cookieFrom = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')

/** Every audit row by or about this person. */
const auditRowsOf = (userId: string) =>
  db
    .select()
    .from(auditLogs)
    .where(or(eq(auditLogs.userId, userId), eq(auditLogs.entityId, userId)))

const eventsOf = (userId: string) =>
  db.select().from(authEvents).where(eq(authEvents.userId, userId))

async function makePerson(label: string, roleId: string, flagged: boolean) {
  const id = await createLoginUser(db, {
    email: email(label),
    name: `AuthTrail ${label} ${TAG}`,
    roleId,
  })
  loginUserIds.push(id)
  if (flagged) await db.update(user).set({ mustChangePassword: true }).where(eq(user.id, id))
  return id
}

describe.skipIf(skip)('a sign-in and a password change leave a record (P1-23)', () => {
  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const { validateBackendEnv } = await import('../../src/config/env')
    validateBackendEnv()
    app = (await import('../../src/app')).app as unknown as TestApp
  }, APP_BOOT_TIMEOUT_MS)

  afterAll(async () => {
    if (loginUserIds.length) {
      await db.delete(authEvents).where(inArray(authEvents.userId, loginUserIds))
    }
    await db.delete(authEvents).where(ilike(authEvents.identifier, `%${TAG}%`))
    await deleteLoginUsers(db, loginUserIds)
  })

  it('a first sign-in and a password change each leave one audit row naming that person, the app and the address, and nothing else is recorded for them', async () => {
    // A receptionist whose first password an administrator set.
    const id = await makePerson('first', 'receptionist', true)

    const signIn = await send('portal', '203.0.113.21', '/api/auth/sign-in/email', {
      email: email('first'),
      password: TEST_PASSWORD,
    })
    expect(signIn.status).toBe(200)
    const cookie = cookieFrom(signIn)
    const sessionToken = /session_token=([^;.]+)/.exec(cookie)?.[1] ?? ''
    expect(sessionToken.length).toBeGreaterThan(10)

    const afterSignIn = await waitForValue(
      () => auditRowsOf(id),
      (rows) => rows.length > 0
    )
    expect(afterSignIn).toHaveLength(1)
    expect(afterSignIn[0]).toMatchObject({
      userId: id,
      module: 'auth',
      action: 'sign_in',
      entityId: id,
      entityName: `AuthTrail first ${TAG}`,
      ipAddress: '203.0.113.21',
      userAgent: BROWSER,
      changes: { appScope: 'portal', wasForced: true, by: 'self' },
    })

    // The change they are sent to, from another address.
    const change = await send(
      'portal',
      '203.0.113.22',
      '/api/auth/change-password',
      { currentPassword: TEST_PASSWORD, newPassword: CHOSEN, revokeOtherSessions: true },
      cookie
    )
    expect(change.status).toBe(200)
    const freshToken = ((await change.json()) as { token?: string }).token ?? ''
    expect(freshToken.length).toBeGreaterThan(10)

    const rows = await waitForValue(
      () => auditRowsOf(id),
      (all) => all.length > 1
    )
    // Give a stray row (the generic middleware's, say) the chance to arrive before counting: read
    // until the count has stayed put for a moment, instead of sleeping and hoping.
    const all = await waitForSettled(() => auditRowsOf(id), {
      what: `the audit rows of ${id} to settle`,
    })
    expect(all).toHaveLength(2)
    expect(rows.find((r) => r.action === 'password_changed')).toMatchObject({
      userId: id,
      module: 'auth',
      entityId: id,
      entityName: `AuthTrail first ${TAG}`,
      ipAddress: '203.0.113.22',
      userAgent: BROWSER,
      changes: { appScope: 'portal', wasForced: true, by: 'self' },
    })

    // No password and no session token in either row.
    const recorded = JSON.stringify(all)
    for (const secret of [TEST_PASSWORD, CHOSEN, sessionToken, freshToken]) {
      expect(recorded).not.toContain(secret)
    }

    // The authentication trail names the account as well, once for each.
    const events = await waitForValue(
      () => eventsOf(id),
      (list) => list.length > 1
    )
    expect(events.map((e) => `${e.event}:${e.outcome}`).sort()).toEqual([
      'password_changed:success',
      'sign_in:success',
    ])
  })

  it('says which app it was: a sign-in through the HR app is recorded as hr', async () => {
    const id = await makePerson('hr', 'hr_admin', false)

    const signIn = await send('hr', '203.0.113.23', '/api/auth/sign-in/email', {
      email: email('hr'),
      password: TEST_PASSWORD,
    })
    expect(signIn.status).toBe(200)

    const rows = await waitForValue(
      () => auditRowsOf(id),
      (list) => list.length > 0
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      action: 'sign_in',
      ipAddress: '203.0.113.23',
      changes: { appScope: 'hr', wasForced: false, by: 'self' },
    })
  })

  it('a refused sign-in or change leaves the auth event only, and a weak password is refused with the rule', async () => {
    const id = await makePerson('refused', 'receptionist', true)

    const wrong = await send('portal', '203.0.113.24', '/api/auth/sign-in/email', {
      email: email('refused'),
      password: 'not-the-password-at-all',
    })
    expect(wrong.status).toBe(401)

    const signIn = await send('portal', '203.0.113.25', '/api/auth/sign-in/email', {
      email: email('refused'),
      password: TEST_PASSWORD,
    })
    expect(signIn.status).toBe(200)
    const cookie = cookieFrom(signIn)

    // Better Auth's own endpoint, under the same rule as every route (the `before` hook).
    const weak = 'Denel-Dental-2026'
    const refused = await send(
      'portal',
      '203.0.113.26',
      '/api/auth/change-password',
      { currentPassword: TEST_PASSWORD, newPassword: weak, revokeOtherSessions: true },
      cookie
    )
    expect(refused.status).toBe(400)
    expect(((await refused.json()) as { message?: string }).message).toBe(
      checkPasswordPolicy(weak).error
    )

    const events = await waitForValue(
      () => eventsOf(id),
      (list) => list.length > 1
    )
    expect(events.map((e) => `${e.event}:${e.outcome}`).sort()).toEqual([
      'password_changed:failure',
      'sign_in:success',
    ])
    // The wrong password is on record against the address it was tried with.
    const attempts = await waitForValue(
      () =>
        db
          .select()
          .from(authEvents)
          .where(eq(authEvents.identifier, email('refused'))),
      (list) => list.some((e) => e.outcome === 'failure')
    )
    expect(attempts.find((e) => e.outcome === 'failure')).toMatchObject({
      event: 'sign_in',
      userId: null,
    })

    // Only the successful sign-in reached the audit log (read until the rows have stopped changing).
    const rows = await waitForSettled(() => auditRowsOf(id), {
      what: `the audit rows of ${id} to settle`,
    })
    expect(rows.map((r) => r.action)).toEqual(['sign_in'])
  })
})
