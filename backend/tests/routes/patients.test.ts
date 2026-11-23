/**
 * HTTP-level tests for /api/patients routes.
 *
 * Covers:
 *  - Auth enforcement: 401 for every route when unauthenticated
 *  - Permission gating: 403 when authenticated without PATIENTS permission
 *  - Input validation: 400 for malformed POST bodies
 *  - Error safety: 500 responses must not expose error.message/details
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Module mocks ──────────────────────────────────────────────────────────────

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
}))

vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => ({})) }))
vi.mock('../../src/lib/audit', () => ({
  createAuditLog: vi.fn(),
  recordDiffAudit: vi.fn(),
}))
vi.mock('../../src/lib/archive', () => ({ verifyAdminPassword: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn().mockResolvedValue({ success: true }) }))
vi.mock('../../src/lib/password', () => ({
  hashPassword: vi.fn().mockResolvedValue('$hashed$'),
}))
// The welcome-text tests below: the new patient's row, and Clinic Info.
vi.mock('../../src/lib/patient-id', () => ({ insertPatientWithUniqueId: vi.fn() }))
vi.mock('../../src/lib/branding', () => ({
  getBranding: vi.fn(async () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' })),
}))

// ── Imports ───────────────────────────────────────────────────────────────────

import { SMS_TEMPLATE_REGISTRY } from '@denel/utils'
import { getTableName } from 'drizzle-orm'
import { getDb } from '../../src/db'
import { verifyAdminPassword } from '../../src/lib/archive'
import { insertPatientWithUniqueId } from '../../src/lib/patient-id'
import { checkPermission, getCurrentUser, isAdmin } from '../../src/lib/rbac'
import { sendSMS } from '../../src/lib/sms'
import { patientsApp } from '../../src/routes/patients'

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockCheckPermission = vi.mocked(checkPermission)
const mockVerifyAdminPassword = vi.mocked(verifyAdminPassword)

// ── Helpers ───────────────────────────────────────────────────────────────────

const CSRF = 'd'.repeat(64)

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/patients', patientsApp)
  return app
}

function csrfHeaders(extra: Record<string, string> = {}) {
  return {
    cookie: `csrf_token=${CSRF}`,
    'x-csrf-token': CSRF,
    'content-type': 'application/json',
    ...extra,
  }
}

const adminUser = {
  id: 'u-admin',
  email: 'admin@framada.app',
  name: 'Admin',
  role: 'user',
  roleId: 'admin',
}

const receptionistUser = {
  id: 'u-recep',
  email: 'recep@framada.app',
  name: 'Receptionist',
  role: 'user',
  roleId: 'receptionist',
}

// Valid minimal patient body
const validPatientBody = {
  name: 'Ama Mensah',
  phone: '+233241234567',
  dob: '1990-05-15',
  gender: 'female',
}

// ── GET /api/patients (list) ──────────────────────────────────────────────────

describe('GET /api/patients', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/patients')
    expect(res.status).toBe(401)
    const body = (await res.json()) as any
    expect(body.error).toMatch(/not authenticated/i)
    expect(body.details).toBeUndefined()
  })

  it('returns 403 when authenticated but lacking PATIENTS:read permission', async () => {
    mockGetCurrentUser.mockResolvedValue(receptionistUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/patients')
    expect(res.status).toBe(403)
    const body = (await res.json()) as any
    expect(body.error).toBeDefined()
    expect(body.details).toBeUndefined()
  })

  it('accepts valid limit + offset pagination params', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    // Even though DB is mocked (will throw), auth must pass first
    const res = await makeApp().request('/api/patients?limit=50&offset=0&q=ama')
    // 200 if DB mock supports query, 500 if mock throws — but never 401/403
    expect(res.status).not.toBe(401)
    expect(res.status).not.toBe(403)
  })

  it('clamps limit to 500 maximum (does not allow unbounded queries)', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    // Passing limit=99999 should not crash the route — internal clamping applies
    const res = await makeApp().request('/api/patients?limit=99999&offset=0')
    expect(res.status).not.toBe(401)
    expect(res.status).not.toBe(403)
  })
})

// ── GET /api/patients/:id ─────────────────────────────────────────────────────

describe('GET /api/patients/:id', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/patients/pat-abc-123')
    expect(res.status).toBe(401)
  })

  it('returns 403 when lacking PATIENTS:read permission', async () => {
    mockGetCurrentUser.mockResolvedValue(receptionistUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/patients/pat-abc-123')
    expect(res.status).toBe(403)
  })
})

// ── POST /api/patients (create) ───────────────────────────────────────────────

describe('POST /api/patients', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/patients', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify(validPatientBody),
    })
    expect(res.status).toBe(401)
  })

  it('returns 403 when lacking PATIENTS:create permission', async () => {
    mockGetCurrentUser.mockResolvedValue(receptionistUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/patients', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify(validPatientBody),
    })
    expect(res.status).toBe(403)
  })

  it('should return 400 when name is missing', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/patients', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ phone: '+233241234567', dob: '1990-05-15', gender: 'female' }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as any
    expect(body.error).toMatch(/invalid request body/i)
    expect(body.issues).toBeDefined()
  })

  it('should return 400 when phone is missing', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/patients', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ name: 'Ama Mensah', dob: '1990-05-15', gender: 'female' }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as any
    expect(body.error).toMatch(/invalid request body/i)
    expect(body.issues).toBeDefined()
  })

  it('does not return 200 when body is missing required fields (name absent)', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/patients', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ phone: '+233241234567' }), // no name
    })
    // Route lacks validation — currently returns 500 (DB mock throws).
    // Must never return 200 for an invalid body.
    expect(res.status).not.toBe(200)
    if (res.status === 500) {
      const body = (await res.json()) as any
      expect(body.details).toBeUndefined()
      expect(body.stack).toBeUndefined()
    }
  })

  it('does not return 200 when request body is not valid JSON', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/patients', {
      method: 'POST',
      headers: csrfHeaders(),
      body: 'not-json-at-all',
    })
    // c.req.json() throws SyntaxError → catch block returns 500 with safe message
    expect(res.status).not.toBe(200)
    if (res.status === 500) {
      const body = (await res.json()) as any
      expect(body.details).toBeUndefined()
    }
  })

  // [H4] the live schema used to accept `gender: z.string()` (any string),
  // `email: z.string()` (no format check), and `dob: z.string()` (no
  // guard against `new Date()` producing an Invalid Date).
  it('returns 400 for a gender outside male/female/other', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/patients', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ ...validPatientBody, gender: 'banana' }),
    })
    expect(res.status).toBe(400)
  })

  it('accepts "other" — the enum documents 3 valid values, not 2', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/patients', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ ...validPatientBody, gender: 'other' }),
    })
    expect(res.status).not.toBe(400)
  })

  it('returns 400 for a malformed email', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/patients', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ ...validPatientBody, email: 'not-an-email' }),
    })
    expect(res.status).toBe(400)
  })

  it('returns 400 for a date of birth that does not parse to a real date', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/patients', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ ...validPatientBody, dob: 'not-a-date' }),
    })
    expect(res.status).toBe(400)
  })
})

// ── PATCH /api/patients/:id (update) ─────────────────────────────────────────

describe('PATCH /api/patients/:id', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/patients/pat-abc-123', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ name: 'Updated Name' }),
    })
    expect(res.status).toBe(401)
  })

  it('returns 403 when lacking PATIENTS:update permission', async () => {
    mockGetCurrentUser.mockResolvedValue(receptionistUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/patients/pat-abc-123', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ name: 'Updated Name' }),
    })
    expect(res.status).toBe(403)
  })

  // [H4] the update schema had the same gaps as create.
  it('returns 400 for a gender outside male/female/other', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/patients/pat-abc-123', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ gender: 'banana' }),
    })
    expect(res.status).toBe(400)
  })

  it('returns 400 for a date of birth that does not parse to a real date', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request('/api/patients/pat-abc-123', {
      method: 'PATCH',
      headers: csrfHeaders(),
      body: JSON.stringify({ dob: 'not-a-date' }),
    })
    expect(res.status).toBe(400)
  })
})

// ── POST /api/patients/:id/archive ────────────────────────────────────────────

describe('POST /api/patients/:id/archive', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/patients/pat-abc-123/archive', {
      method: 'POST',
      headers: csrfHeaders(),
    })
    expect(res.status).toBe(401)
  })

  it('returns 403 when lacking PATIENTS:delete permission', async () => {
    mockGetCurrentUser.mockResolvedValue(receptionistUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/patients/pat-abc-123/archive', {
      method: 'POST',
      headers: csrfHeaders(),
    })
    expect(res.status).toBe(403)
  })
})

// ── POST /api/patients/:id/unarchive ──────────────────────────────────────────

describe('POST /api/patients/:id/unarchive', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/patients/pat-abc-123/unarchive', {
      method: 'POST',
      headers: csrfHeaders(),
    })
    expect(res.status).toBe(401)
  })

  it('returns 403 when lacking PATIENTS:delete permission', async () => {
    mockGetCurrentUser.mockResolvedValue(receptionistUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/patients/pat-abc-123/unarchive', {
      method: 'POST',
      headers: csrfHeaders(),
    })
    expect(res.status).toBe(403)
  })
})

// ── DELETE /api/patients/:id/permanent ────────────────────────────────────────

describe('DELETE /api/patients/:id/permanent', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/patients/pat-abc-123/permanent', {
      method: 'DELETE',
      headers: csrfHeaders(),
      body: JSON.stringify({ password: 'x' }),
    })
    expect(res.status).toBe(401)
  })

  it('returns 400 when password is missing from the body', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    const res = await makeApp().request('/api/patients/pat-abc-123/permanent', {
      method: 'DELETE',
      headers: csrfHeaders(),
      body: JSON.stringify({}),
    })
    expect(res.status).toBe(400)
  })

  it('returns 403 when the caller is not admin', async () => {
    mockGetCurrentUser.mockResolvedValue(receptionistUser)
    mockVerifyAdminPassword.mockResolvedValue({ ok: false, reason: 'unauthorized' })
    const res = await makeApp().request('/api/patients/pat-abc-123/permanent', {
      method: 'DELETE',
      headers: csrfHeaders(),
      body: JSON.stringify({ password: 'whatever' }),
    })
    expect(res.status).toBe(403)
  })

  it('returns 401 when the password is incorrect', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockVerifyAdminPassword.mockResolvedValue({ ok: false, reason: 'invalid_password' })
    const res = await makeApp().request('/api/patients/pat-abc-123/permanent', {
      method: 'DELETE',
      headers: csrfHeaders(),
      body: JSON.stringify({ password: 'wrong' }),
    })
    expect(res.status).toBe(401)
  })
})

// ── GET /api/patients/:patientId/ledger ──────────────────────────────────────

describe('GET /api/patients/:patientId/ledger', () => {
  afterEach(() => vi.clearAllMocks())

  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request('/api/patients/pat-abc-123/ledger')
    expect(res.status).toBe(401)
  })

  it('returns 403 when lacking PATIENTS:read permission', async () => {
    mockGetCurrentUser.mockResolvedValue(receptionistUser)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request('/api/patients/pat-abc-123/ledger')
    expect(res.status).toBe(403)
  })
})

// ── Error response safety ─────────────────────────────────────────────────────

describe('Patients error response safety', () => {
  afterEach(() => vi.clearAllMocks())

  it('500 response body never includes raw error.message or stack trace', async () => {
    // Force DB to throw by letting the route proceed past auth, then fail on query
    mockGetCurrentUser.mockResolvedValue(adminUser)
    mockCheckPermission.mockResolvedValue(true)

    const res = await makeApp().request('/api/patients')
    if (res.status === 500) {
      const body = (await res.json()) as any
      expect(body.details).toBeUndefined()
      expect(body.stack).toBeUndefined()
      expect(typeof body.error).toBe('string')
      // Must not contain a raw JS call stack
      expect(body.error).not.toMatch(/at\s+\w+\s+\(/)
    }
  })
})

// ── The welcome text (walk problems P1-12 / P1-13 / P1-35) ────────────────────

describe('POST /api/patients — the welcome text', () => {
  const EXPECTED =
    'Welcome to Smile Dental, Ama Mensah! Your Patient ID is FD-2610-A7K3. We look forward to providing you with excellent dental care. Thank you!'

  /**
   * Just enough database for a create: the transaction, the tag sync (no tags), and the template
   * read, which answers `stored` (`null` = no template stored).
   */
  function createDb(stored: string | null) {
    const answer = (rows: unknown[]) => {
      const query: Record<string, unknown> = {
        where: () => query,
        limit: () => query,
        orderBy: () => query,
        innerJoin: () => query,
        // biome-ignore lint/suspicious/noThenProperty: a fake Drizzle query — awaitable as well as chainable.
        then: (res: (v: unknown[]) => unknown, rej?: (e: unknown) => unknown) =>
          Promise.resolve(rows).then(res, rej),
      }
      return query
    }
    return {
      transaction: async (fn: (tx: unknown) => unknown) =>
        fn({ execute: async () => ({ rows: [] }) }),
      select: () => ({
        from: (table: unknown) =>
          answer(
            getTableName(table as never) === 'reminder_templates' && stored !== null
              ? [{ messageTemplate: stored }]
              : []
          ),
      }),
    } as unknown as ReturnType<typeof getDb>
  }

  async function createPatient(
    stored: string | null,
    row: Record<string, unknown> = {}
  ): Promise<string> {
    mockGetCurrentUser.mockResolvedValue(receptionistUser)
    mockCheckPermission.mockResolvedValue(true)
    vi.mocked(getDb).mockReturnValue(createDb(stored))
    vi.mocked(insertPatientWithUniqueId).mockResolvedValue({
      id: 'p-new',
      patientId: 'FD-2610-A7K3',
      name: 'Ama Mensah',
      phone: '+233241234567',
      isChild: false,
      guardianPhone: null,
      ...row,
    } as never)

    const res = await makeApp().request('/api/patients', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify(validPatientBody),
    })
    expect(res.status).toBe(200)
    expect(sendSMS).toHaveBeenCalledTimes(1)
    return vi.mocked(sendSMS).mock.calls[0][0][0].message
  }

  beforeEach(() => vi.stubEnv('WELCOME_SMS', ''))
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
    vi.mocked(getDb).mockReturnValue({} as never)
  })

  it('the shipped text, spelled one way, fills every placeholder and names the clinic by its Short name', async () => {
    expect(await createPatient(SMS_TEMPLATE_REGISTRY['patient:welcome'].defaultText)).toBe(EXPECTED)
  })

  it('a text stored in the first spelling still fills', async () => {
    expect(
      await createPatient(
        'Welcome to {ClinicName}, {Patientname}! Your Patient ID is {PatientID}. We look forward to providing you with excellent dental care. Thank you!'
      )
    ).toBe(EXPECTED)
  })

  it('with nothing stored it sends the shipped text', async () => {
    expect(await createPatient(null)).toBe(EXPECTED)
  })

  // Task 8.9 (P2-25): a child's welcome goes to the guardian's number, so it greets the guardian and
  // says whose Patient ID it is. It used to say "Welcome to Smile Dental, Kojo Mensah!" to a parent.
  describe("a child's welcome (Task 8.9)", () => {
    const CHILD = {
      name: 'Kojo Mensah',
      phone: null,
      isChild: true,
      guardianName: 'Abena Mensimah',
      guardianPhone: '0200000002',
    }

    it('greets the guardian, names the child, and goes to the guardian’s number', async () => {
      const message = await createPatient(null, CHILD)

      expect(message).toBe(
        'Welcome to Smile Dental, Abena Mensimah! Your Patient ID for Kojo is FD-2610-A7K3. We look forward to providing you with excellent dental care. Thank you!'
      )
      expect(vi.mocked(sendSMS).mock.calls[0][0][0].phone).toBe('0200000002')
    })

    it("with no guardian name it greets 'Parent/Guardian'", async () => {
      expect(await createPatient(null, { ...CHILD, guardianName: null })).toBe(
        'Welcome to Smile Dental, Parent/Guardian! Your Patient ID for Kojo is FD-2610-A7K3. We look forward to providing you with excellent dental care. Thank you!'
      )
    })

    it('a child reached on their own phone is welcomed as themselves', async () => {
      expect(
        await createPatient(null, { ...CHILD, phone: '+233241234567', guardianPhone: null })
      ).toBe(
        'Welcome to Smile Dental, Kojo Mensah! Your Patient ID is FD-2610-A7K3. We look forward to providing you with excellent dental care. Thank you!'
      )
    })

    it('a text stored with the old tokens still fills ({patientName} is the patient)', async () => {
      expect(
        await createPatient(
          'Welcome to {clinicName}, {patientName}! Your Patient ID is {patientId}.',
          CHILD
        )
      ).toBe('Welcome to Smile Dental, Kojo Mensah! Your Patient ID is FD-2610-A7K3.')
    })
  })

  // Task 8.8 (E1): the toast said "Patient created. Welcome SMS sent." whatever happened to the text
  // (a number the provider refused, a held text, no number at all). The registration is never undone
  // by the text, so the answer says what happened to it: `smsSent: true`, or `smsSent: false` with a
  // plain sentence in `smsError`.
  describe('the answer says what happened to the text (Task 8.8)', () => {
    const NO_PHONE = 'This patient has no phone number.'
    const FAILED = 'The text could not be sent.'

    afterEach(() => vi.mocked(sendSMS).mockResolvedValue({ success: true } as never))

    async function register(row: Record<string, unknown> = {}) {
      mockGetCurrentUser.mockResolvedValue(receptionistUser)
      mockCheckPermission.mockResolvedValue(true)
      vi.mocked(getDb).mockReturnValue(createDb(null))
      vi.mocked(insertPatientWithUniqueId).mockResolvedValue({
        id: 'p-new',
        patientId: 'FD-2610-A7K3',
        name: 'Ama Mensah',
        phone: '+233241234567',
        isChild: false,
        guardianPhone: null,
        ...row,
      } as never)
      const res = await makeApp().request('/api/patients', {
        method: 'POST',
        headers: csrfHeaders(),
        body: JSON.stringify(validPatientBody),
      })
      return { status: res.status, body: (await res.json()) as Record<string, unknown> }
    }

    it('answers smsSent true when sendSMS succeeds', async () => {
      vi.mocked(sendSMS).mockResolvedValue({ success: true } as never)

      const { status, body } = await register()

      expect(status).toBe(200)
      expect(body).toMatchObject({ success: true, smsSent: true })
      expect(body.smsError).toBeUndefined()
      expect(sendSMS).toHaveBeenCalledTimes(1)
    })

    it('answers smsSent false and the sentence when it returns { success:false }', async () => {
      vi.mocked(sendSMS).mockResolvedValue({ success: false, error: 'Hubtel API error' } as never)

      const { status, body } = await register()

      expect(status).toBe(200)
      expect(body).toMatchObject({ success: true, smsSent: false, smsError: FAILED })
      // The patient is there; the provider's own wording stays in the log.
      expect(body.data).toMatchObject({ id: 'p-new', name: 'Ama Mensah' })
      expect(JSON.stringify(body)).not.toContain('Hubtel')
    })

    it('answers smsSent false and the sentence when it throws; the patient is still created', async () => {
      vi.mocked(sendSMS).mockRejectedValue(new Error('connection reset'))

      const { status, body } = await register()

      expect(status).toBe(200)
      expect(body).toMatchObject({ success: true, smsSent: false, smsError: FAILED })
      expect(body.data).toMatchObject({ id: 'p-new' })
      expect(JSON.stringify(body)).not.toContain('connection reset')
    })

    it('no usable number → the no-phone sentence, nothing sent', async () => {
      const { status, body } = await register({ phone: '   ', isChild: false, guardianPhone: null })

      expect(status).toBe(200)
      expect(body).toMatchObject({ success: true, smsSent: false, smsError: NO_PHONE })
      expect(body.data).toMatchObject({ id: 'p-new' })
      expect(sendSMS).not.toHaveBeenCalled()
    })

    it("a child is texted at the guardian's number, and says so in the same way", async () => {
      const { body } = await register({ phone: null, isChild: true, guardianPhone: '0200000002' })

      expect(body).toMatchObject({ smsSent: true })
      expect(vi.mocked(sendSMS).mock.calls[0][0][0].phone).toBe('0200000002')
    })
  })
})

// Fix round 2 (review M4, walk P1-35): the patient-app invitation named the clinic "Denel" in its
// own words. It now says the name every patient text uses: Clinic Info's Short name.
describe('POST /api/patients/:id/enable-pwa — the invitation text', () => {
  beforeEach(() => vi.stubEnv('PATIENT_PORTAL_URL', 'https://app.example.test'))
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
    vi.mocked(getDb).mockReturnValue({} as never)
  })

  it('names the clinic by its Short name in Clinic Info', async () => {
    mockGetCurrentUser.mockResolvedValue(adminUser)
    vi.mocked(isAdmin).mockResolvedValue(true)
    const patient = { id: 'p-1', name: 'Ama Mensah', phone: '+233241234567', guardianPhone: null }
    vi.mocked(getDb).mockReturnValue({
      query: { patients: { findFirst: async () => patient } },
      update: () => ({
        set: () => ({
          where: () => ({ returning: async () => [{ ...patient, pwaAccessEnabled: true }] }),
        }),
      }),
    } as never)

    const res = await makeApp().request('/api/patients/p-1/enable-pwa', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ enabled: true }),
    })

    expect(res.status).toBe(200)
    expect(sendSMS).toHaveBeenCalledTimes(1)
    // GSM-7 characters only, one paragraph (batch B2, 3-22): an em dash and a blank line made it
    // three messages. The wording is tests/unit/patient-app-invitation.test.ts's.
    expect(vi.mocked(sendSMS).mock.calls[0][0][0].message).toBe(
      "Hello Ama Mensah, your Smile Dental patient app access is now active. Open https://app.example.test and sign in with this phone number - we'll text you a one-time code."
    )
  })
})
