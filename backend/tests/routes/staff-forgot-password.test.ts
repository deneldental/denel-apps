/**
 * The text-code password reset (POST /api/staff-portal/forgot-password/*, behind the portal's and the
 * HR app's "Forgot password?") answers only to an active staff record (Task 4.8, fix round 1).
 *
 * It looked the phone up in every staff record, whatever its status, so a deactivated, suspended or
 * deleted person was still texted a code — not a way back in (their sign-in is refused), but a text
 * to someone who must not get one, and against the rule the Team app's sign-in already follows: an
 * unknown or inactive phone gets the generic answer, NO text and no code. It now uses that same
 * finder (lib/staff-phone.ts): only an active, undeleted record with a login answers to a number.
 * The answer is the same, word for word, whoever the number belongs to — nothing to enumerate.
 *
 * Sending the code (requestStaffOtp) and checking it (verifyStaffOtp) are mocked: what matters here
 * is whether they are reached. The real code table and the mocked SMS sender are exercised on
 * Postgres in tests/integration/staff-deactivation.test.ts.
 *
 * The routes are unauthenticated, so they are also throttled by address - 30 requests in 5 minutes,
 * known numbers or not, the three routes together - before any lookup (audit 2, L2-10).
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

vi.mock('../../src/db', () => ({ getDb: vi.fn() }))
vi.mock('../../src/lib/staff-otp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/staff-otp')>()),
  requestStaffOtp: vi.fn(async () => ({ ok: true })),
  verifyStaffOtp: vi.fn(async () => ({ ok: true })),
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))
vi.mock('../../src/lib/account-sessions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/account-sessions')>()),
  getCredentialHash: vi.fn(async () => 'the-current-hash'),
  setUserPassword: vi.fn(async () => {}),
}))
vi.mock('../../src/lib/pdf-render', () => ({ renderHtmlToPdf: vi.fn() }))
vi.mock('../../src/lib/push', () => ({ sendPushToUsers: vi.fn(async () => {}) }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { getDb } from '../../src/db'
import { setUserPassword } from '../../src/lib/account-sessions'
import { sendSMS } from '../../src/lib/sms'
import { OTP_GENERIC_ERROR, requestStaffOtp, verifyStaffOtp } from '../../src/lib/staff-otp'
import { staffPortalApp } from '../../src/routes/staff-portal'

const app = new Hono<HonoEnv>().route('/api/staff-portal', staffPortalApp)

const PHONE = '0241234567'
/** The same number written another way: the finder compares numbers, not spellings. */
const PHONE_SPACED = '024 123 4567'

interface Row {
  status: string
  deletedAt: Date | null
  userId: string | null
  phone?: string
}

/**
 * The fake database answers the active-staff finder's two reads: the narrow one (id, staff ID, phone,
 * login, status, deletion) with every record that has a login - whatever its status, the finder
 * decides who answers - and the full `{ staff, user }` one with the first active record; and
 * `query.staff.findFirst` with its first row (as a lookup by phone or by id would find it).
 */
function withStaff(rows: Row[]) {
  const staffRows = rows.map((r, i) => ({
    id: `aaaaaaaa-0000-4000-8000-00000000000${i}`,
    staffId: `FDM-S00${i}`,
    fullName: `Person ${i}`,
    email: `person${i}@clinic.test`,
    phone: r.phone ?? PHONE,
    status: r.status,
    deletedAt: r.deletedAt,
    userId: r.userId,
    createdAt: new Date('2026-01-01T00:00:00Z'),
  }))
  const builder = (answer: () => unknown[]) => {
    const b = {
      from: () => b,
      innerJoin: () => b,
      where: () => b,
      orderBy: () => b,
      limit: () => b,
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
        return Promise.resolve(answer()).then(resolve, reject)
      },
    }
    return b
  }
  const db = {
    select(projection?: Record<string, unknown>) {
      return builder(() => {
        // The narrow read: `select({ id, staffId, phone, userId, status, deletedAt }).from(staff)`.
        if (projection && 'staffId' in projection && !('staff' in projection)) {
          return staffRows
            .filter((s) => s.userId)
            .map(({ id, staffId, phone, userId, status, deletedAt }) => ({
              id,
              staffId,
              phone,
              userId,
              status,
              deletedAt,
            }))
        }
        // The full read of the one match: `select({ staff, user }).from(staff).innerJoin(user, ...)`.
        if (projection && 'staff' in projection && 'user' in projection) {
          const one = staffRows.find((s) => s.userId && s.status === 'active' && !s.deletedAt)
          return one ? [{ staff: one, user: { id: one.userId, name: one.fullName } }] : []
        }
        return []
      })
    },
    query: {
      staff: { findFirst: vi.fn(async () => staffRows[0] ?? null) },
    },
  }
  vi.mocked(getDb).mockReturnValue(db as never)
}

const post = (path: string, body: unknown) =>
  app.request(`/api/staff-portal/forgot-password/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

/** Status and body of an answer, for comparing answers to each other. */
const answerOf = async (res: Response) => ({ status: res.status, body: await res.json() })

const ACTIVE: Row = { status: 'active', deletedAt: null, userId: 'login-1' }
const NOT_ANSWERING: Array<[string, Row]> = [
  ['an inactive (deactivated) record', { status: 'inactive', deletedAt: null, userId: 'login-1' }],
  ['a suspended record', { status: 'suspended', deletedAt: null, userId: 'login-1' }],
  [
    'a deleted record',
    { status: 'inactive', deletedAt: new Date('2026-10-01T09:00:00Z'), userId: 'login-1' },
  ],
  ['an active record with no login', { status: 'active', deletedAt: null, userId: null }],
]

// The throttle is off in development; these tests are about who is texted. The throttle's own tests
// (the last block) switch it on. The reset token is signed with BETTER_AUTH_SECRET, which the route
// reads from the environment as it answers; a test run without Doppler's `dev` secrets injected has
// none, so the test brings its own rather than lean on the shell it runs in.
beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'development')
  vi.stubEnv('BETTER_AUTH_SECRET', 'forgot-password-test-secret-0123456789abcdef')
})
afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
})

describe('POST /forgot-password/request-otp — who is texted a code', () => {
  it('an active staff member with a login is sent one, to the number on their record', async () => {
    withStaff([ACTIVE])
    const res = await post('request-otp', { phone: PHONE_SPACED })

    expect(res.status).toBe(200)
    expect(requestStaffOtp).toHaveBeenCalledTimes(1)
    expect(requestStaffOtp).toHaveBeenCalledWith(
      expect.anything(),
      'aaaaaaaa-0000-4000-8000-000000000000',
      'password_reset',
      PHONE
    )
  })

  it.each(NOT_ANSWERING)('%s is sent nothing: no code made, no text', async (_label, row) => {
    withStaff([row])
    const res = await post('request-otp', { phone: PHONE })

    expect(res.status).toBe(200)
    expect(requestStaffOtp).not.toHaveBeenCalled()
    expect(sendSMS).not.toHaveBeenCalled()
  })

  it('every answer is the same, word for word — an unknown number, a deactivated person, an active one', async () => {
    withStaff([])
    const unknown = await answerOf(await post('request-otp', { phone: PHONE }))
    withStaff([ACTIVE])
    const active = await answerOf(await post('request-otp', { phone: PHONE }))

    expect(active).toEqual(unknown)
    for (const [label, row] of NOT_ANSWERING) {
      withStaff([row])
      expect(await answerOf(await post('request-otp', { phone: PHONE })), label).toEqual(unknown)
    }
    expect(unknown).toEqual({
      status: 200,
      body: { success: true, message: 'If the phone number is valid, an OTP has been sent.' },
    })
  })

  it('a number two active records share is nobody: no text (the sign-in refuses it the same way)', async () => {
    withStaff([ACTIVE, { ...ACTIVE, userId: 'login-2' }])
    await post('request-otp', { phone: PHONE })
    expect(requestStaffOtp).not.toHaveBeenCalled()
  })
})

describe('POST /forgot-password/verify-otp — only an active record can use a code', () => {
  it.each(
    NOT_ANSWERING
  )('%s gets the one generic answer, and no code is checked', async (_label, row) => {
    withStaff([row])
    const res = await post('verify-otp', { phone: PHONE, code: '123456' })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: OTP_GENERIC_ERROR })
    expect(verifyStaffOtp).not.toHaveBeenCalled()
  })

  it('an active record’s code is checked and a reset token comes back', async () => {
    withStaff([ACTIVE])
    const res = await post('verify-otp', { phone: PHONE_SPACED, code: '123456' })

    expect(res.status).toBe(200)
    expect(verifyStaffOtp).toHaveBeenCalledTimes(1)
    expect(typeof ((await res.json()) as { resetToken?: unknown }).resetToken).toBe('string')
  })
})

describe('POST /forgot-password/reset — a record deactivated after its code was checked', () => {
  it('cannot have its password set: the same answer as for a record that does not exist', async () => {
    withStaff([ACTIVE])
    const verified = await post('verify-otp', { phone: PHONE, code: '123456' })
    const { resetToken } = (await verified.json()) as { resetToken: string }

    withStaff([{ ...ACTIVE, status: 'inactive' }])
    const res = await post('reset', { resetToken, newPassword: 'Harmattan-Kente-Lagoon-58' })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Invalid request' })
    expect(setUserPassword).not.toHaveBeenCalled()
  })
})

// -- A body that is not an object (final review R1-3) --------------------------------------------

// Anyone can call these two routes. A body that is the literal `null`, a list, or not JSON at all
// made `const { phone, code } = body` / `await c.req.json()` throw: a 500 and a Sentry event per
// request. Each is a 400 sentence now (CLAUDE.md: a route must not throw on a body that is `null`).
describe('a body that is not an object is a 400 sentence, never a throw', () => {
  const rawPost = (path: string, rawBody: string) =>
    app.request(`/api/staff-portal/forgot-password/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawBody,
    })
  const BODIES: Array<[string, string]> = [
    ['the literal null', 'null'],
    ['a list', '[1,2]'],
    ['a bare string', '"abc"'],
    ['not JSON at all', 'this is not json'],
    ['an empty body', ''],
  ]

  it.each(BODIES)('verify-otp with %s answers 400', async (_label, raw) => {
    withStaff([ACTIVE])
    const res = await rawPost('verify-otp', raw)

    expect(res.status).toBe(400)
    expect(typeof ((await res.json()) as { error?: unknown }).error).toBe('string')
    expect(verifyStaffOtp).not.toHaveBeenCalled()
  })

  it.each(BODIES)('reset with %s answers 400', async (_label, raw) => {
    withStaff([ACTIVE])
    const res = await rawPost('reset', raw)

    expect(res.status).toBe(400)
    expect(typeof ((await res.json()) as { error?: unknown }).error).toBe('string')
    expect(setUserPassword).not.toHaveBeenCalled()
  })

  it('reset with a token or password that is not text answers 400', async () => {
    withStaff([ACTIVE])
    const asNumber = await post('reset', {
      resetToken: 12345,
      newPassword: 'Harmattan-Kente-Lagoon-58',
    })
    const asObject = await post('reset', { resetToken: 'a.b', newPassword: { x: 1 } })

    expect(asNumber.status).toBe(400)
    expect(asObject.status).toBe(400)
    expect(setUserPassword).not.toHaveBeenCalled()
  })
})

// -- The throttle (audit 2, L2-10) ---------------------------------------------------------------

// The per-person throttle (requestStaffOtp) only applies to a number that matches a person, so an
// unknown number was never throttled, and each call read the staff table. Nothing sits in front of
// these routes but this: 30 requests in 5 minutes from one address - the sign-in request's own
// budget - across all three, whoever the number belongs to, answered before any lookup.
describe('the forgot-password routes are throttled by address', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production')
    withStaff([])
  })

  const from = (ip: string | null, path = 'request-otp', body: unknown = { phone: PHONE }) =>
    app.request(`/api/staff-portal/forgot-password/${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(ip ? { 'cf-connecting-ip': ip } : {}),
      },
      body: JSON.stringify(body),
    })
  const unknownNumber = (n: number) => ({ phone: `0551${String(100000 + n)}` })

  it('the 31st request in five minutes from one address is refused: 429, Retry-After, no lookup', async () => {
    const ip = '203.0.113.10'
    for (let i = 0; i < 30; i++) {
      const res = await from(ip, 'request-otp', unknownNumber(i))
      expect(res.status, `request ${i + 1}`).toBe(200)
    }
    vi.mocked(getDb).mockClear()

    const refused = await from(ip, 'request-otp', unknownNumber(31))

    expect(refused.status).toBe(429)
    expect(await refused.json()).toEqual({ error: 'Too many requests. Please try again later.' })
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(Number(refused.headers.get('Retry-After'))).toBeLessThanOrEqual(300)
    expect(getDb).not.toHaveBeenCalled()
    expect(requestStaffOtp).not.toHaveBeenCalled()
  })

  it('numbers nobody has count like any other: that is the point', async () => {
    const ip = '203.0.113.11'
    const statuses: number[] = []
    for (let i = 0; i < 32; i++) {
      statuses.push((await from(ip, 'verify-otp', { ...unknownNumber(i), code: '123456' })).status)
    }
    expect(statuses.filter((s) => s === 400)).toHaveLength(30) // the generic "invalid or expired code"
    expect(statuses.filter((s) => s === 429)).toHaveLength(2)
  })

  it('the three routes share one budget', async () => {
    const ip = '203.0.113.12'
    for (let i = 0; i < 10; i++) {
      await from(ip, 'request-otp', unknownNumber(i))
      await from(ip, 'verify-otp', { ...unknownNumber(i), code: '123456' })
      await from(ip, 'reset', { resetToken: 'x.y', newPassword: 'whatever' })
    }
    expect((await from(ip, 'request-otp', unknownNumber(99))).status).toBe(429)
    expect((await from(ip, 'verify-otp', { ...unknownNumber(99), code: '123456' })).status).toBe(
      429
    )
    expect((await from(ip, 'reset', { resetToken: 'x.y', newPassword: 'whatever' })).status).toBe(
      429
    )
  })

  it('another address is not held up by it', async () => {
    const busy = '203.0.113.13'
    for (let i = 0; i < 31; i++) await from(busy, 'request-otp', unknownNumber(i))
    expect((await from(busy)).status).toBe(429)
    expect((await from('203.0.113.14')).status).toBe(200)
  })

  it('a request with no client address is refused rather than put in a shared bucket', async () => {
    const res = await from(null)
    expect(res.status).toBe(429)
    expect(getDb).not.toHaveBeenCalled()
  })

  it('in development there is no throttle', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    for (let i = 0; i < 40; i++) {
      expect((await from(null, 'request-otp', unknownNumber(i))).status).toBe(200)
    }
  })

  it('other staff-portal routes are not behind it', async () => {
    const ip = '203.0.113.15'
    for (let i = 0; i < 31; i++) await from(ip, 'request-otp', unknownNumber(i))
    expect((await from(ip)).status).toBe(429)
    const other = await app.request('/api/staff-portal/me', { headers: { 'cf-connecting-ip': ip } })
    expect(other.status).not.toBe(429)
  })
})
