/**
 * The clinic's name at the start of a sign-in or registration code text (Task 4.4, fix round 1).
 *
 * The patient and staff sign-in codes and the staff registration code begin "<clinic>: your … code
 * is …". They read Clinic Info's Short name directly and fell back to "Denel" when the branding read
 * failed — and to an empty name when the Short name was blank. Every other patient text names the
 * clinic through `clinicNameForSms()` (the Short name, else the clinic's name, else "Denel Dental");
 * these four now do too.
 *
 * DB-free: the OTP libraries get a small database double, the registration route a fake invite.
 * (The real-database tests of these senders, tests/integration/sms-sensitive-call-sites, commit
 * fixtures; the clinic's name does not need them.)
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  branding: null as { name?: string; shortName?: string } | null,
  brandingFails: false,
}))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => fakeDb()) }))
vi.mock('../../src/lib/branding', () => ({
  getBranding: vi.fn(async () => {
    if (state.brandingFails) throw new Error('branding read failed')
    return state.branding
  }),
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))
vi.mock('../../src/lib/otp-hash', () => ({
  hashOtp: vi.fn(async () => 'digest'),
  timingSafeEqualHex: vi.fn(() => false),
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))

/** No recent codes; the registration invite is pending, unexpired and has no code yet. */
function fakeDb() {
  const invite = {
    id: 'inv-1',
    token: 'tok-1',
    status: 'pending',
    expiresAt: new Date(Date.now() + 86_400_000),
    otpExpiresAt: null,
  }
  return {
    select: () => ({
      from: () => ({ where: async () => [{ value: 0, ...invite }] }),
    }),
    insert: () => ({ values: async () => undefined }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  }
}

import type { DB } from '../../src/db'
import { requestOtp, requestOtpByPhone } from '../../src/lib/patient-otp'
import { sendSMS } from '../../src/lib/sms'
import { requestStaffOtp } from '../../src/lib/staff-otp'
import { staffRegistrationApp } from '../../src/routes/staff-registration'

const db = fakeDb() as unknown as DB

/** The one text the sender handed to `sendSMS`. */
async function sentText(): Promise<string> {
  await vi.waitFor(() => expect(sendSMS).toHaveBeenCalledTimes(1))
  return vi.mocked(sendSMS).mock.calls[0][0][0].message
}

const SITES: Array<[string, () => Promise<unknown>, RegExp]> = [
  [
    'patient sign-in code (by patient)',
    () => requestOtp(db, 'p-1', 'login_phone', '233240000001'),
    /: your patient portal verification code is \d{6}\./,
  ],
  [
    'patient sign-in code (by phone)',
    () => requestOtpByPhone(db, '233240000001', 'password_reset'),
    /: your password reset code is \d{6}\./,
  ],
  [
    'staff sign-in code',
    () => requestStaffOtp(db, 's-1', 'login_phone', '233240000002'),
    /: your staff portal login code is \d{6}\./,
  ],
  [
    'staff registration code',
    async () => {
      const app = new Hono<HonoEnv>()
      app.route('/api/staff-registration', staffRegistrationApp)
      const res = await app.request('/api/staff-registration/public/tok-1/send-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phone: '0240000003' }),
      })
      expect(res.status).toBe(200)
    },
    /: your staff registration code is \d{6}\. Valid for 10 minutes\./,
  ],
]

beforeEach(() => {
  state.branding = { name: 'Denel Dental Clinic', shortName: 'Denel Dental' }
  state.brandingFails = false
})
afterEach(() => vi.clearAllMocks())

describe.each(SITES)("the clinic's name in the %s text", (_site, send, rest) => {
  it('is the Short name in Clinic Info', async () => {
    state.branding = { name: 'Smile Dental Clinic', shortName: 'Smile' }
    await send()
    const text = await sentText()
    expect(text).toMatch(/^Smile: /)
    expect(text).toMatch(rest)
  })

  it('a failing branding read gives a text that starts "Denel Dental"', async () => {
    state.brandingFails = true
    await send()
    expect(await sentText()).toMatch(/^Denel Dental: /)
  })

  it("a blank Short name falls back to the clinic's name", async () => {
    state.branding = { name: 'Smile Dental Clinic', shortName: '  ' }
    await send()
    expect(await sentText()).toMatch(/^Smile Dental Clinic: /)
  })

  it('no name at all falls back to "Denel Dental"', async () => {
    state.branding = { name: '', shortName: '' }
    await send()
    expect(await sentText()).toMatch(/^Denel Dental: /)
  })
})
