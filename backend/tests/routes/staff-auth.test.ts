/**
 * The Team app's phone sign-in (routes/staff-auth.ts), audit sec-6 and sec-14.
 *
 * - A code request and the code check used to answer an unknown number one way and a real one
 *   another, and the check answered an unknown number differently from a wrong code — a free way
 *   (no text sent) to ask which numbers belong to current staff. Every number that cannot sign in
 *   (unknown, inactive, suspended, deleted, no login, shared by two people) now gets the same
 *   sentence at the request step and at the trusted-device step; the code check answers it exactly
 *   what a wrong code answers (400, the generic invalid-code sentence), after a stand-in
 *   verification so the time is alike (final review R1-1).
 * - A login that was suspended after the code was typed made `issueUserSession` throw
 *   BANNED_USER: a 500 and a Sentry report, after the device had already been trusted. It is a 403
 *   with the deactivated sentence now, and a device is trusted only once the session exists.
 * - The per-IP limit read X-Forwarded-For, which a caller can rotate to get a fresh allowance
 *   every request. It reads `clientIp(c)` now — the one header the trusted proxy sets.
 *
 * Every collaborator that reaches a database, a text message or Better Auth is mocked.
 */
import { SUSPENDED_SIGN_IN_MESSAGE } from '@denel/rbac'
import { APIError } from 'better-auth/api'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({ dev: false, hasScope: true }))

vi.mock('../../src/config/env', () => ({
  env: { DATABASE_URL: 'postgresql://unit:unit@127.0.0.1:9/unit' },
  isDevEnvironment: () => state.dev,
}))
vi.mock('../../src/db', () => ({ getDb: () => ({}) }))
vi.mock('../../src/auth', () => ({ getAuth: () => ({ api: { signOut: vi.fn() } }) }))
vi.mock('../../src/lib/auth-events', () => ({ recordAuthEvent: vi.fn() }))
vi.mock('../../src/lib/issue-session', () => ({ issueUserSession: vi.fn(async () => {}) }))
vi.mock('../../src/lib/staff-phone', () => ({ findActiveStaffByPhone: vi.fn() }))
vi.mock('../../src/lib/staff-otp', () => ({
  OTP_GENERIC_ERROR: 'Invalid or expired code. Request a new one if you need to.',
  requestStaffOtp: vi.fn(async () => ({ ok: true })),
  verifyStaffOtp: vi.fn(async () => ({ ok: true })),
}))
vi.mock('../../src/lib/staff-trusted-device', () => ({
  isTrustedStaffDevice: vi.fn(async () => false),
  trustStaffDevice: vi.fn(async () => {}),
  clearCurrentStaffDeviceTrust: vi.fn(async () => {}),
}))
vi.mock('../../src/lib/staff-session', () => ({ clearStaffSession: vi.fn(async () => {}) }))
vi.mock('../../src/lib/rbac', () => ({ getCurrentUser: vi.fn(async () => null) }))
vi.mock('../../src/rbac/engine/PermissionEngine', () => ({
  PermissionEngine: class {
    checkScope = async () => state.hasScope
  },
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logWarn: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { issueUserSession } from '../../src/lib/issue-session'
import { OTP_GENERIC_ERROR, requestStaffOtp, verifyStaffOtp } from '../../src/lib/staff-otp'
import { findActiveStaffByPhone } from '../../src/lib/staff-phone'
import { isTrustedStaffDevice, trustStaffDevice } from '../../src/lib/staff-trusted-device'
import { staffAuthApp } from '../../src/routes/staff-auth'

const app = new Hono<HonoEnv>().route('/api/staff-auth', staffAuthApp)

const CANNOT_SIGN_IN = "We can't sign you in with this number. Please contact your administrator."
const PHONE = '0241234567'
const IP_HEADER = (process.env.TRUSTED_IP_HEADER ?? 'cf-connecting-ip').toLowerCase()

const FOUND = {
  staff: {
    id: 'staff-1',
    staffId: 'FDM-S0001',
    fullName: 'Ama Owusu',
    position: 'Receptionist',
    phone: PHONE,
    profileImage: null,
    isBreakfastLead: false,
  },
  user: {
    id: 'user-1',
    name: 'Ama Owusu',
    email: 'ama@clinic.test',
    image: null,
    role: null,
    roleId: 'staff',
    phone: PHONE,
    banned: false,
    banExpires: null,
  },
}

let ipCounter = 0
/** A fresh address per call, so the per-IP allowance of one test never reaches another. */
const freshIp = () => `198.51.100.${++ipCounter}`

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(`/api/staff-auth/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [IP_HEADER]: freshIp(), ...headers },
    body: JSON.stringify(body),
  })

const answerOf = async (res: Response) => ({
  status: res.status,
  body: (await res.json()) as Record<string, unknown>,
})

const bannedError = () =>
  new APIError('FORBIDDEN', { message: 'Account is banned', code: 'BANNED_USER' })

beforeEach(() => {
  state.dev = false
  state.hasScope = true
  vi.stubEnv('TRUSTED_IP_MODE', 'enforce')
  vi.mocked(findActiveStaffByPhone).mockResolvedValue(FOUND as never)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  vi.mocked(isTrustedStaffDevice).mockResolvedValue(false)
  vi.mocked(requestStaffOtp).mockResolvedValue({ ok: true })
  vi.mocked(verifyStaffOtp).mockResolvedValue({ ok: true })
  vi.mocked(issueUserSession).mockResolvedValue(undefined)
})

describe('asking for a code (POST /login)', () => {
  it('a number that is not active staff with a login gets one sentence and no text', async () => {
    vi.mocked(findActiveStaffByPhone).mockResolvedValue(null)

    const { status, body } = await answerOf(await post('login', { phone: PHONE }))

    expect(status).toBe(200)
    expect(body).toEqual({ success: false, enabled: false, error: CANNOT_SIGN_IN })
    expect(requestStaffOtp).not.toHaveBeenCalled()
  })

  it('control: a real number is sent a code and told the last four digits', async () => {
    const { status, body } = await answerOf(await post('login', { phone: PHONE }))

    expect(status).toBe(200)
    expect(body).toEqual({ success: true, requiresOtp: true, phoneHint: '4567' })
    expect(requestStaffOtp).toHaveBeenCalledTimes(1)
  })

  it('control: a trusted device skips the code', async () => {
    vi.mocked(isTrustedStaffDevice).mockResolvedValue(true)

    const { body } = await answerOf(await post('login', { phone: PHONE }))

    expect(body).toEqual({ success: true, requiresOtp: false })
    expect(requestStaffOtp).not.toHaveBeenCalled()
  })

  it('a person who asked for too many codes is told to wait (only a real number can be that person)', async () => {
    vi.mocked(requestStaffOtp).mockResolvedValue({
      ok: false,
      error: 'Too many code requests. Please wait a few minutes and try again.',
    })

    const { status, body } = await answerOf(await post('login', { phone: PHONE }))

    expect(status).toBe(429)
    expect(body).toEqual({
      error: 'Too many code requests. Please wait a few minutes and try again.',
    })
  })
})

describe('checking a code (POST /verify-otp)', () => {
  it('an unknown or inactive number gets EXACTLY what a wrong code gets (final review R1-1)', async () => {
    // The code check costs nothing and sends no text, so it must not tell a number that is not
    // current staff (once a 401 with its own sentence) from one that is (a 400 "invalid code").
    vi.mocked(verifyStaffOtp).mockResolvedValue({
      ok: false,
      error: OTP_GENERIC_ERROR,
      reason: 'wrong_code',
    })
    const wrongCode = await answerOf(await post('verify-otp', { phone: PHONE, code: '000000' }))

    vi.mocked(findActiveStaffByPhone).mockResolvedValue(null)
    vi.mocked(verifyStaffOtp).mockClear()
    // Whatever the stand-in verification answers, the caller is told the wrong-code sentence.
    vi.mocked(verifyStaffOtp).mockResolvedValue({ ok: true })
    const unknown = await answerOf(await post('verify-otp', { phone: PHONE, code: '000000' }))

    expect(wrongCode.status).toBe(400)
    expect(unknown).toEqual(wrongCode)
    expect(unknown.body).toEqual({ error: OTP_GENERIC_ERROR })
    expect(issueUserSession).not.toHaveBeenCalled()
    expect(trustStaffDevice).not.toHaveBeenCalled()
  })

  it('an unknown number still runs one stand-in verification (a similar time), against nobody', async () => {
    vi.mocked(findActiveStaffByPhone).mockResolvedValue(null)

    await post('verify-otp', { phone: PHONE, code: '123456' })

    expect(verifyStaffOtp).toHaveBeenCalledTimes(1)
    const [, standInFor, purpose, code] = vi.mocked(verifyStaffOtp).mock.calls[0]
    expect(standInFor).not.toBe('staff-1')
    expect(purpose).toBe('login_phone')
    expect(code).toBe('123456')
  })

  it('the code REQUEST keeps its own sentence for a number that cannot sign in', async () => {
    vi.mocked(findActiveStaffByPhone).mockResolvedValue(null)

    const asked = await answerOf(await post('login', { phone: PHONE }))

    expect(asked.body.error).toBe(CANNOT_SIGN_IN)
  })

  it('a wrong code keeps its own sentence', async () => {
    vi.mocked(verifyStaffOtp).mockResolvedValue({
      ok: false,
      error: 'Invalid or expired code. Request a new one if you need to.',
      reason: 'wrong_code',
    })

    const { status, body } = await answerOf(
      await post('verify-otp', { phone: PHONE, code: '000000' })
    )

    expect(status).toBe(400)
    expect(body).toEqual({ error: 'Invalid or expired code. Request a new one if you need to.' })
    expect(issueUserSession).not.toHaveBeenCalled()
    expect(trustStaffDevice).not.toHaveBeenCalled()
  })

  it('control: a right code signs in, trusts the device and answers the staff payload', async () => {
    const { status, body } = await answerOf(
      await post('verify-otp', { phone: PHONE, code: '123456' })
    )

    expect(status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.staff).toMatchObject({ id: 'user-1', staffId: 'FDM-S0001', fullName: 'Ama Owusu' })
    expect(issueUserSession).toHaveBeenCalledWith(expect.anything(), 'user-1')
    expect(trustStaffDevice).toHaveBeenCalledTimes(1)
  })

  it('a right code from someone with no Team-app access opens nothing and trusts nothing', async () => {
    state.hasScope = false

    const { status, body } = await answerOf(
      await post('verify-otp', { phone: PHONE, code: '123456' })
    )

    expect(status).toBe(403)
    expect(body).toEqual({ error: 'Your account does not have access to the Team app.' })
    expect(issueUserSession).not.toHaveBeenCalled()
    expect(trustStaffDevice).not.toHaveBeenCalled()
  })
})

describe('a login that is suspended (BANNED_USER from the session) is a 403, not a 500', () => {
  it('after a right code: the deactivated sentence, and the device is NOT trusted', async () => {
    vi.mocked(issueUserSession).mockRejectedValue(bannedError())

    const { status, body } = await answerOf(
      await post('verify-otp', { phone: PHONE, code: '123456' })
    )

    expect(status).toBe(403)
    expect(body).toEqual({ error: SUSPENDED_SIGN_IN_MESSAGE })
    expect(trustStaffDevice).not.toHaveBeenCalled()
  })

  it('on a trusted device: the same 403 and sentence', async () => {
    vi.mocked(isTrustedStaffDevice).mockResolvedValue(true)
    vi.mocked(issueUserSession).mockRejectedValue(bannedError())

    const { status, body } = await answerOf(await post('session', { phone: PHONE }))

    expect(status).toBe(403)
    expect(body).toEqual({ error: SUSPENDED_SIGN_IN_MESSAGE })
  })

  it('any other failure to make the session is not mistaken for a suspension, and trusts nothing', async () => {
    vi.mocked(issueUserSession).mockRejectedValue(new Error('database unreachable'))

    const res = await post('verify-otp', { phone: PHONE, code: '123456' })

    expect(res.status).toBe(500)
    expect(trustStaffDevice).not.toHaveBeenCalled()
  })

  it('the device is trusted only AFTER the session exists', async () => {
    await post('verify-otp', { phone: PHONE, code: '123456' })

    const [sessionOrder] = vi.mocked(issueUserSession).mock.invocationCallOrder
    const [trustOrder] = vi.mocked(trustStaffDevice).mock.invocationCallOrder
    expect(sessionOrder).toBeLessThan(trustOrder)
  })
})

describe('the trusted-device step (POST /session) does not tell numbers apart either', () => {
  it('an unknown number and a known number on a device that is not trusted get the same answer', async () => {
    vi.mocked(findActiveStaffByPhone).mockResolvedValue(null)
    const unknown = await answerOf(await post('session', { phone: PHONE }))

    vi.mocked(findActiveStaffByPhone).mockResolvedValue(FOUND as never)
    vi.mocked(isTrustedStaffDevice).mockResolvedValue(false)
    const untrusted = await answerOf(await post('session', { phone: PHONE }))

    expect(unknown.status).toBe(401)
    expect(untrusted).toEqual(unknown)
    expect(issueUserSession).not.toHaveBeenCalled()
  })

  it('control: a trusted device signs in', async () => {
    vi.mocked(isTrustedStaffDevice).mockResolvedValue(true)

    const { status, body } = await answerOf(await post('session', { phone: PHONE }))

    expect(status).toBe(200)
    expect(body.success).toBe(true)
    expect(issueUserSession).toHaveBeenCalledWith(expect.anything(), 'user-1')
  })
})

describe('the per-IP limit (30 requests in 5 minutes) reads the trusted address (audit sec-14)', () => {
  const loginFrom = (headers: Record<string, string>) =>
    app.request('/api/staff-auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ phone: PHONE }),
    })

  it('rotating X-Forwarded-For does not buy a fresh allowance', async () => {
    const ip = freshIp()
    let last = 0
    for (let i = 1; i <= 31; i++) {
      last = (await loginFrom({ [IP_HEADER]: ip, 'x-forwarded-for': `10.0.0.${i}` })).status
    }

    expect(last).toBe(429)
  })

  it('X-Forwarded-For alone names no caller: the request is refused, not given a bucket of its own', async () => {
    const res = await loginFrom({ 'x-forwarded-for': '10.1.2.3' })

    expect(res.status).toBe(429)
    expect(requestStaffOtp).not.toHaveBeenCalled()
  })

  it('with TRUSTED_IP_MODE=dryrun a request with no trusted address is let through', async () => {
    vi.stubEnv('TRUSTED_IP_MODE', 'dryrun')

    const res = await loginFrom({ 'x-forwarded-for': '10.1.2.3' })

    expect(res.status).toBe(200)
  })

  it('control: two different trusted addresses are counted apart', async () => {
    const busy = freshIp()
    for (let i = 0; i < 31; i++) await loginFrom({ [IP_HEADER]: busy })

    expect((await loginFrom({ [IP_HEADER]: busy })).status).toBe(429)
    expect((await loginFrom({ [IP_HEADER]: freshIp() })).status).toBe(200)
  })

  it('control: in development the limit is not applied', async () => {
    state.dev = true
    const ip = freshIp()
    let last = 0
    for (let i = 0; i < 35; i++) last = (await loginFrom({ [IP_HEADER]: ip })).status

    expect(last).toBe(200)
  })
})
