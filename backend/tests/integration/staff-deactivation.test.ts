/**
 * "Deactivated means deactivated" (Task 4.8), on the real stack.
 *
 * Deactivating or deleting a staff record ended the person's sessions and closed the Team app, but
 * a password sign-in to the portal or the HR app still worked: only `user.banned` stops one, and
 * nothing set it. Real app, real Better Auth sign-ins, real database: a Receptionist signs in, is
 * deactivated through the route by an Administrator, and their old cookie dies, a new password
 * sign-in is refused (a password reset changes nothing), every trusted phone of their login is gone;
 * reactivated, they sign in again. A login an administrator suspended stays suspended through both.
 * Deleting a record cuts its login off the same way. Nobody deactivates or deletes their own
 * account. A person who is both a staff member and a specialist stays out until both records are
 * active again, whichever was deactivated first — and a specialist retired by the HR "clinical
 * practitioner" switch does not keep them out. Offboarding writes its own reason, so reactivating a
 * specialist cannot undo it. Fix round 1: a refused sign-in says the account has been deactivated
 * (Better Auth's `bannedUserMessage`), and the text-code password reset texts a deactivated or deleted
 * person nothing and makes them no code (the phones used are ones no staff record has).
 *
 * Local Postgres only. Every login, staff record, specialist, session, trusted device, audit entry
 * and auth event made here carries the run's tag and is removed in afterAll; nothing sends a text or
 * an e-mail (both are mocked).
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/staff-deactivation.test.ts
 */
import { SUSPENDED_SIGN_IN_MESSAGE } from '@denel/rbac'
import { eq, ilike, inArray, or } from 'drizzle-orm'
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
  specialists,
  staff,
  staffOtpCodes,
  staffTrustedDevices,
  user,
  userScopes,
} from '../../src/db/schema'
import {
  OFFBOARDED_BAN_REASON,
  SPECIALIST_DEACTIVATED_BAN_REASON,
  STAFF_DEACTIVATED_BAN_REASON,
} from '../../src/lib/login-suspension'
import { sendSMS } from '../../src/lib/sms'
import { setSpecialistActive } from '../../src/lib/specialist-status'
import { formatPhoneNumber } from '../../src/lib/utils/phone'
import { waitForSettled } from '../_wait'
import {
  callAs,
  createLoginUser,
  deleteLoginUsers,
  hasBackendSecrets,
  INTERFACES,
  type Interface,
  isLocalDb,
  localDb,
  signInAs,
  TEST_PASSWORD,
  type TestApp,
} from './_session'

const skip = !(isLocalDb && hasBackendSecrets)
/** The first real-stack file a worker runs imports the whole app cold; allow for it. */
const APP_BOOT_TIMEOUT_MS = 180_000
const db = localDb() as DB

const TAG = `deact-${Date.now()}`
const IP_HEADER = (process.env.TRUSTED_IP_HEADER ?? 'cf-connecting-ip').toLowerCase()
/** The password an Administrator sets while the Receptionist is deactivated (the one rule accepts it). */
const NEW_PASSWORD = 'Harmattan-Kente-Lagoon-58'
const FOREIGN_REASON = 'Access suspended pending investigation'

let app: TestApp
const email = (label: string) => `${label}-${TAG}@deactivation.test`
const loginUserIds: string[] = []
const staffRecordIds: string[] = []

interface Person {
  userId: string
  staffId: string
}
const people: Record<string, Person> = {}
const cookies: Record<string, string> = {}
/** The specialist record of the person who is both. */
let doctorSpecialistId = ''
/** The specialist of a doctor with a login and no staff record (offboarded below). */
let portalDoctor = { userId: '', specialistId: '' }

/** A login holding `roleId`, with a staff record linked to it (and a phone number, if given). */
async function person(label: string, roleId: string, phone: string | null = null): Promise<Person> {
  const userId = await createLoginUser(db, {
    email: email(label),
    name: `Deactivation ${label} ${TAG}`,
    roleId,
    baRole: roleId === 'admin' ? 'admin' : undefined,
  })
  loginUserIds.push(userId)
  const [row] = await db
    .insert(staff)
    .values({
      staffId: `IT-${TAG}-${label}`,
      userId,
      fullName: `Deactivation ${label} ${TAG}`,
      email: email(label),
      phone,
      employmentType: 'permanent',
      status: 'active',
      staffType: 'internal',
    })
    .returning({ id: staff.id })
  staffRecordIds.push(row.id)
  return { userId, staffId: row.id }
}

/**
 * A phone number no staff record in the database has, compared the way the phone finder compares
 * them — so the password-reset requests below could reach no real person even if they went wrong.
 * Nothing is printed.
 */
async function freePhone(): Promise<string> {
  const taken = new Set(
    (await db.select({ phone: staff.phone }).from(staff)).map((r) => formatPhoneNumber(r.phone))
  )
  for (;;) {
    const candidate = `059${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`
    if (!taken.has(formatPhoneNumber(candidate))) return candidate
  }
}

const phones: Record<string, string> = {}

/** The portal's "Forgot password?": ask for a text code for this phone, as the screen does. */
async function requestResetCode(phone: string) {
  const token = crypto.randomUUID()
  const res = await app.request('/api/staff-portal/forgot-password/request-otp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: INTERFACES.portal.origin,
      'X-App-Id': INTERFACES.portal.appId,
      Cookie: `csrf_${INTERFACES.portal.appId}=${token}`,
      'X-CSRF-Token': token,
    },
    body: JSON.stringify({ phone }),
  })
  return { status: res.status, body: await res.json() }
}

/**
 * How many texts the app has handed to the sender since the last `mockClear`. The send is detached
 * from the request, so a text that WOULD go out can arrive after the answer: read the count until
 * it has stopped changing (bounded), not once after a fixed sleep.
 */
const textsSent = () => waitForSettled(() => vi.mocked(sendSMS).mock.calls.length, { quietMs: 200 })

/** What the reset request answers every phone number, whoever it belongs to. */
const RESET_CODE_ANSWER = {
  status: 200,
  body: { success: true, message: 'If the phone number is valid, an OTP has been sent.' },
}

const resetCodesOf = (staffIds: string[]) =>
  db
    .select({ id: staffOtpCodes.id })
    .from(staffOtpCodes)
    .where(inArray(staffOtpCodes.staffId, staffIds))

let signInAttempt = 0

/**
 * A password sign-in that may be refused: its status, and the session cookie when one was set.
 * Each attempt comes from its own address, as signInAs's do, so Better Auth's per-address limit
 * on sign-ins never answers for the account.
 */
async function trySignIn(
  who: string,
  iface: Interface,
  password = TEST_PASSWORD
): Promise<{ status: number; cookie: string | null }> {
  const { origin, appId } = INTERFACES[iface]
  const n = signInAttempt++
  const res = await app.request('/api/auth/sign-in/email', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: origin,
      'X-App-Id': appId,
      [IP_HEADER]: `10.48.${Math.floor(n / 250)}.${(n % 250) + 1}`,
    },
    body: JSON.stringify({ email: email(who), password }),
  })
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .filter((c) => c.includes('session_token=') && !c.endsWith('session_token='))
    .join('; ')
  return { status: res.status, cookie: cookie || null }
}

/** A direct sign-in call: what Better Auth answers, status and body (fix round 1, F1). */
async function signInAnswer(who: string, iface: Interface) {
  const { origin, appId } = INTERFACES[iface]
  const n = signInAttempt++
  const res = await app.request('/api/auth/sign-in/email', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: origin,
      'X-App-Id': appId,
      [IP_HEADER]: `10.48.${Math.floor(n / 250)}.${(n % 250) + 1}`,
    },
    body: JSON.stringify({ email: email(who), password: TEST_PASSWORD }),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

const asAdmin = (method: string, path: string, body?: unknown) =>
  callAs(app, 'hr', cookies.admin, method, path, body)

async function loginOf(userId: string) {
  const [row] = await db
    .select({ banned: user.banned, banReason: user.banReason })
    .from(user)
    .where(eq(user.id, userId))
  return row
}

const sessionsOf = (userId: string) =>
  db.select({ id: session.id }).from(session).where(eq(session.userId, userId))

const trustedPhonesOf = (staffIds: string[]) =>
  db
    .select({ id: staffTrustedDevices.id })
    .from(staffTrustedDevices)
    .where(inArray(staffTrustedDevices.staffId, staffIds))

async function trustPhone(staffId: string, label: string) {
  await db.insert(staffTrustedDevices).values({
    staffId,
    tokenHash: `it-${TAG}-${label}`,
    userAgent: 'IT phone',
    lastUsedAt: new Date(),
    expiresAt: new Date(Date.now() + 30 * 86_400_000),
  })
}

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

  await db.delete(specialists).where(ilike(specialists.name, `%${TAG}%`))
  if (staffIds.length) {
    await db.delete(staffTrustedDevices).where(inArray(staffTrustedDevices.staffId, staffIds))
    await db.delete(staff).where(inArray(staff.id, staffIds))
  }
  await db.delete(authEvents).where(ilike(authEvents.identifier, `%${TAG}%`))
  if (userIds.length) {
    await db
      .delete(authEvents)
      .where(or(inArray(authEvents.userId, userIds), ilike(authEvents.identifier, `%${TAG}%`)))
    await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds))
    await db.delete(session).where(inArray(session.userId, userIds))
    await db.delete(userScopes).where(inArray(userScopes.userId, userIds))
    await deleteLoginUsers(db, userIds)
  }
}

describe.skipIf(skip)('deactivated means deactivated, on the real stack', () => {
  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const { validateBackendEnv } = await import('../../src/config/env')
    validateBackendEnv()
    app = (await import('../../src/app')).app as unknown as TestApp

    phones.recep = await freePhone()
    phones.gone = await freePhone()
    while (phones.gone === phones.recep) phones.gone = await freePhone()

    people.admin = await person('admin', 'admin')
    people.recep = await person('recep', 'receptionist', phones.recep)
    people.foreign = await person('foreign', 'receptionist')
    people.gone = await person('gone', 'receptionist', phones.gone)
    people.doctor = await person('doctor', 'doctor')

    cookies.admin = await signInAs(app, email('admin'), 'hr')
    cookies.recep = await signInAs(app, email('recep'), 'portal')
    cookies.gone = await signInAs(app, email('gone'), 'portal')

    // The person who is both: their staff record is a clinical practitioner, linked both ways to
    // a specialist record that holds the same login.
    const [spec] = await db
      .insert(specialists)
      .values({
        name: `Deactivation doctor ${TAG}`,
        specialistType: 'internal',
        userId: people.doctor.userId,
        isActive: true,
        staffId: people.doctor.staffId,
      })
      .returning({ id: specialists.id })
    doctorSpecialistId = spec.id
    await db
      .update(staff)
      .set({ isClinicalPractitioner: true, specialistId: spec.id })
      .where(eq(staff.id, people.doctor.staffId))

    // A doctor with a login and no staff record, as the portal's Add specialist makes one.
    const portalDoctorUserId = await createLoginUser(db, {
      email: email('portal-doctor'),
      name: `Deactivation portal doctor ${TAG}`,
      roleId: 'doctor',
    })
    loginUserIds.push(portalDoctorUserId)
    const [portalSpec] = await db
      .insert(specialists)
      .values({
        name: `Deactivation portal doctor ${TAG}`,
        specialistType: 'internal',
        userId: portalDoctorUserId,
        isActive: true,
      })
      .returning({ id: specialists.id })
    portalDoctor = { userId: portalDoctorUserId, specialistId: portalSpec.id }
  }, APP_BOOT_TIMEOUT_MS)

  afterAll(async () => {
    await sweep()
  })

  it('deactivating a Receptionist suspends their login: the old cookie dies, a new password sign-in is refused in the portal and the HR app, and no phone of the login stays trusted', async () => {
    // The cookie works first (and the cross-request session cache now holds it).
    expect(
      (await callAs(app, 'portal', cookies.recep, 'GET', '/api/patients?limit=1')).status
    ).toBe(200)
    // A second staff record of the same login (`staff.userId` is not unique), each with a phone.
    const [second] = await db
      .insert(staff)
      .values({
        staffId: `IT-${TAG}-recep-2`,
        userId: people.recep.userId,
        fullName: `Deactivation recep second record ${TAG}`,
        employmentType: 'permanent',
        status: 'active',
        staffType: 'internal',
      })
      .returning({ id: staff.id })
    staffRecordIds.push(second.id)
    await trustPhone(people.recep.staffId, 'recep-phone')
    await trustPhone(second.id, 'recep-phone-2')

    const res = await asAdmin('PATCH', `/api/staff/${people.recep.staffId}`, { status: 'inactive' })

    expect(res.status).toBe(200)
    expect(res.json?.login).toEqual({ state: 'suspended', changed: true, heldBy: 'staff-record' })
    expect(await loginOf(people.recep.userId)).toEqual({
      banned: true,
      banReason: STAFF_DEACTIVATED_BAN_REASON,
    })
    expect(await sessionsOf(people.recep.userId)).toEqual([])
    expect(await trustedPhonesOf([people.recep.staffId, second.id])).toEqual([])
    expect(
      (await callAs(app, 'portal', cookies.recep, 'GET', '/api/patients?limit=1')).status
    ).toBe(401)
    for (const iface of ['portal', 'hr'] as const) {
      const attempt = await trySignIn('recep', iface)
      expect(attempt, iface).toEqual({ status: 403, cookie: null })
    }
    // Fix round 1, F1: the refusal says so, in the clinic's words (Better Auth's `bannedUserMessage`),
    // only after the password was checked.
    expect(await signInAnswer('recep', 'portal')).toMatchObject({
      status: 403,
      body: { code: 'BANNED_USER', message: SUSPENDED_SIGN_IN_MESSAGE },
    })
  })

  it('the text-code password reset sends a deactivated person nothing: the generic answer, no code made, no text', async () => {
    vi.mocked(sendSMS).mockClear()

    expect(await requestResetCode(phones.recep)).toEqual(RESET_CODE_ANSWER)

    // Nothing was sent (the send is detached from the request: read the count until it has stayed
    // at zero for a moment, rather than sleeping and hoping a text would have shown up by then)…
    expect(await textsSent()).toBe(0)
    // …and no code was made for any record of their login.
    const records = await db
      .select({ id: staff.id })
      .from(staff)
      .where(eq(staff.userId, people.recep.userId))
    expect(await resetCodesOf(records.map((r) => r.id))).toEqual([])
  })

  it('a password reset is no way back in while they are deactivated', async () => {
    const reset = await asAdmin('POST', `/api/staff/${people.recep.staffId}/reset-password`, {
      newPassword: NEW_PASSWORD,
    })
    expect(reset.status).toBe(200)

    expect(await trySignIn('recep', 'portal', NEW_PASSWORD)).toEqual({ status: 403, cookie: null })
    expect((await loginOf(people.recep.userId)).banReason).toBe(STAFF_DEACTIVATED_BAN_REASON)
  })

  it('reactivating lifts the suspension, and they can sign in again', async () => {
    const res = await asAdmin('PATCH', `/api/staff/${people.recep.staffId}`, { status: 'active' })

    expect(res.status).toBe(200)
    expect(res.json?.login).toEqual({ state: 'open', changed: true, heldBy: null })
    expect(await loginOf(people.recep.userId)).toEqual({ banned: false, banReason: null })
    const again = await trySignIn('recep', 'portal', NEW_PASSWORD)
    expect(again.status).toBe(200)
    expect(again.cookie).toBeTruthy()
  })

  it('a login suspended by someone else stays suspended, with its reason, through deactivation and reactivation', async () => {
    await db
      .update(user)
      .set({ banned: true, banReason: FOREIGN_REASON })
      .where(eq(user.id, people.foreign.userId))

    const down = await asAdmin('PATCH', `/api/staff/${people.foreign.staffId}`, {
      status: 'inactive',
    })
    expect(down.status).toBe(200)
    expect(down.json?.login).toEqual({ state: 'suspended', changed: false, heldBy: 'other' })

    const up = await asAdmin('PATCH', `/api/staff/${people.foreign.staffId}`, { status: 'active' })
    expect(up.status).toBe(200)
    expect(up.json?.login).toEqual({ state: 'suspended', changed: false, heldBy: 'other' })
    expect(await loginOf(people.foreign.userId)).toEqual({
      banned: true,
      banReason: FOREIGN_REASON,
    })
    expect(await trySignIn('foreign', 'portal')).toEqual({ status: 403, cookie: null })
  })

  it('deleting a staff record cuts the login off the same way, and keeps the reason in the audit', async () => {
    const res = await asAdmin('DELETE', `/api/staff/${people.gone.staffId}`, {
      reason: `Left the clinic ${TAG}`,
    })

    expect(res.status).toBe(200)
    expect(res.json?.login).toEqual({ state: 'suspended', changed: true, heldBy: 'staff-record' })
    const [record] = await db
      .select({ deletedAt: staff.deletedAt, status: staff.status })
      .from(staff)
      .where(eq(staff.id, people.gone.staffId))
    expect(record.deletedAt).toBeInstanceOf(Date)
    expect(record.status).toBe('inactive')
    expect(await loginOf(people.gone.userId)).toEqual({
      banned: true,
      banReason: STAFF_DEACTIVATED_BAN_REASON,
    })
    expect((await callAs(app, 'portal', cookies.gone, 'GET', '/api/patients?limit=1')).status).toBe(
      401
    )
    expect(await trySignIn('gone', 'portal')).toEqual({ status: 403, cookie: null })
    // Fix round 1, F3: nor is a deleted person texted a reset code.
    vi.mocked(sendSMS).mockClear()
    expect(await requestResetCode(phones.gone)).toEqual(RESET_CODE_ANSWER)
    expect(await textsSent()).toBe(0)
    expect(await resetCodesOf([people.gone.staffId])).toEqual([])
    const [entry] = await db
      .select({ reason: auditLogs.reason, action: auditLogs.action })
      .from(auditLogs)
      .where(eq(auditLogs.entityId, people.gone.staffId))
    expect(entry).toEqual({ reason: `Left the clinic ${TAG}`, action: 'soft_delete' })
  })

  it('the only Administrator cannot deactivate, suspend or delete their own account — and stays signed in', async () => {
    for (const status of ['inactive', 'suspended']) {
      const res = await asAdmin('PATCH', `/api/staff/${people.admin.staffId}`, { status })
      expect(res.status, status).toBe(400)
      expect(res.json?.code).toBe('OWN_ACCOUNT')
    }
    const remove = await asAdmin('DELETE', `/api/staff/${people.admin.staffId}`)
    expect(remove.status).toBe(400)
    expect(remove.json?.code).toBe('OWN_ACCOUNT')

    const [record] = await db
      .select({ status: staff.status, deletedAt: staff.deletedAt })
      .from(staff)
      .where(eq(staff.id, people.admin.staffId))
    expect(record).toEqual({ status: 'active', deletedAt: null })
    expect((await loginOf(people.admin.userId)).banned).toBe(false)
    expect((await asAdmin('GET', `/api/staff/${people.admin.staffId}/sessions`)).status).toBe(200)
  })

  it('a person who is both: deactivated as a specialist first, they stay out until both records are active again', async () => {
    expect((await trySignIn('doctor', 'portal')).status).toBe(200)

    await setSpecialistActive(db, doctorSpecialistId, false)
    expect((await loginOf(people.doctor.userId)).banReason).toBe(SPECIALIST_DEACTIVATED_BAN_REASON)

    const down = await asAdmin('PATCH', `/api/staff/${people.doctor.staffId}`, {
      status: 'inactive',
    })
    expect(down.json?.login).toEqual({ state: 'suspended', changed: false, heldBy: 'specialist' })

    // The specialist comes back, the staff record is still inactive: the suspension is handed over.
    await setSpecialistActive(db, doctorSpecialistId, true)
    expect(await loginOf(people.doctor.userId)).toEqual({
      banned: true,
      banReason: STAFF_DEACTIVATED_BAN_REASON,
    })
    expect(await trySignIn('doctor', 'portal')).toEqual({ status: 403, cookie: null })

    const up = await asAdmin('PATCH', `/api/staff/${people.doctor.staffId}`, { status: 'active' })
    expect(up.json?.login).toEqual({ state: 'open', changed: true, heldBy: null })
    expect((await trySignIn('doctor', 'portal')).status).toBe(200)
  })

  it('a person who is both: deactivated as staff first, they stay out until both records are active again', async () => {
    const down = await asAdmin('PATCH', `/api/staff/${people.doctor.staffId}`, {
      status: 'inactive',
    })
    expect(down.json?.login).toEqual({ state: 'suspended', changed: true, heldBy: 'staff-record' })
    expect((await setSpecialistActive(db, doctorSpecialistId, false))?.loginChanged).toBe(false)

    // The staff record comes back, the specialist is still inactive: the specialist side holds it.
    const up = await asAdmin('PATCH', `/api/staff/${people.doctor.staffId}`, { status: 'active' })
    expect(up.json?.login).toEqual({ state: 'suspended', changed: false, heldBy: 'specialist' })
    expect(await loginOf(people.doctor.userId)).toEqual({
      banned: true,
      banReason: SPECIALIST_DEACTIVATED_BAN_REASON,
    })
    expect(await trySignIn('doctor', 'portal')).toEqual({ status: 403, cookie: null })

    expect((await setSpecialistActive(db, doctorSpecialistId, true))?.loginChanged).toBe(true)
    expect(await loginOf(people.doctor.userId)).toEqual({ banned: false, banReason: null })
    expect((await trySignIn('doctor', 'portal')).status).toBe(200)
  })

  it('a specialist retired by the HR "clinical practitioner" switch does not keep the person out', async () => {
    const retire = await asAdmin('PATCH', `/api/staff/${people.doctor.staffId}`, {
      isClinicalPractitioner: false,
    })
    expect(retire.status).toBe(200)
    const [spec] = await db
      .select({ isActive: specialists.isActive })
      .from(specialists)
      .where(eq(specialists.id, doctorSpecialistId))
    expect(spec.isActive).toBe(false)
    // Retiring a specialist that way never suspended the login.
    expect((await loginOf(people.doctor.userId)).banned).toBe(false)

    await asAdmin('PATCH', `/api/staff/${people.doctor.staffId}`, { status: 'inactive' })
    const up = await asAdmin('PATCH', `/api/staff/${people.doctor.staffId}`, { status: 'active' })

    expect(up.json?.login).toEqual({ state: 'open', changed: true, heldBy: null })
    expect((await trySignIn('doctor', 'portal')).status).toBe(200)
  })

  it('offboarding writes its own reason, so reactivating a specialist cannot undo it', async () => {
    await setSpecialistActive(db, portalDoctor.specialistId, false)
    expect((await loginOf(portalDoctor.userId)).banReason).toBe(SPECIALIST_DEACTIVATED_BAN_REASON)

    const offboard = await asAdmin(
      'POST',
      `/api/access-management/staff/${portalDoctor.userId}/offboard`,
      { reason: `Offboarded by the test ${TAG}` }
    )
    expect(offboard.status).toBe(200)
    expect(await loginOf(portalDoctor.userId)).toEqual({
      banned: true,
      banReason: OFFBOARDED_BAN_REASON,
    })

    expect((await setSpecialistActive(db, portalDoctor.specialistId, true))?.loginChanged).toBe(
      false
    )
    expect(await loginOf(portalDoctor.userId)).toEqual({
      banned: true,
      banReason: OFFBOARDED_BAN_REASON,
    })
    expect(await trySignIn('portal-doctor', 'portal')).toEqual({ status: 403, cookie: null })
  })

  // Final review R1-6: an external clinical specialist made from the staff page holds no login
  // (`specialists.userId` null) and is linked only through `specialists.staffId`.
  it('offboarding also takes a specialist linked only through the staff record out of the book', async () => {
    const external = await person('ext-spec', 'receptionist')
    const [spec] = await db
      .insert(specialists)
      .values({
        name: `Deactivation external specialist ${TAG}`,
        specialistType: 'external',
        userId: null,
        isActive: true,
        staffId: external.staffId,
      })
      .returning({ id: specialists.id })

    const offboard = await asAdmin(
      'POST',
      `/api/access-management/staff/${external.userId}/offboard`,
      { reason: `Offboarded by the test ${TAG}` }
    )

    expect(offboard.status).toBe(200)
    expect(offboard.json?.data).toMatchObject({ offboarded: true, specialistsDeactivated: 1 })
    const [row] = await db
      .select({ isActive: specialists.isActive })
      .from(specialists)
      .where(eq(specialists.id, spec.id))
    expect(row.isActive).toBe(false)
  })
})
