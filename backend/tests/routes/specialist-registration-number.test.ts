/**
 * Task 8.16 (P2-18, owner answer 5) — the doctor's registration number on `PATCH /api/specialists/:id`.
 *
 * A pharmacy does not accept a prescription with no registration number on it, and the system had nowhere
 * to keep one. The number lives on the specialist (migration 0246, `registration_number`), is typed by an
 * administrator on the Specialists page, and is printed on the doctor's prescriptions. The route takes it
 * as text: trimmed, at most 60 characters, and an empty text is stored as NULL ("not entered yet") so a
 * prescription prints a blank line to write by hand, never an empty string and never the word "null".
 *
 * It is a profile field, not a login field: the same permission as the rest of the edit
 * (`specialists:update`), and none of the login rules (`refuseLoginAction` runs only for `isActive`).
 *
 * No database: a fake one records what the update was given. (The real-database counterpart is
 * tests/integration/specialist-sync.test.ts.)
 */
import { getTableName } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

vi.mock('../../src/lib/rbac', () => ({
  getCurrentUser: vi.fn(),
  checkPermission: vi.fn(),
  isAdminUser: (u: { roleId?: string | null } | null | undefined) => u?.roleId === 'admin',
}))
vi.mock('../../src/db', () => ({ getDb: vi.fn() }))
vi.mock('../../src/lib/audit', () => ({ recordDiffAudit: vi.fn(async () => null) }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/specialist-status', () => ({ setSpecialistActive: vi.fn() }))
vi.mock('../../src/lib/doctor-specialty', () => ({ syncDoctorSpecialty: vi.fn(async () => null) }))

import { getDb } from '../../src/db'
import { recordDiffAudit } from '../../src/lib/audit'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { specialistsApp } from '../../src/routes/specialists'

const app = new Hono<HonoEnv>().route('/api/specialists', specialistsApp)
const SPEC_ID = '11111111-2222-4333-8444-555555555555'

function signIn(grants: string[], roleId = 'admin') {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'user-caller',
    email: 'caller@clinic.test',
    name: 'Caller',
    role: null,
    roleId,
  })
  vi.mocked(checkPermission).mockImplementation(async (_c, _userId, module, action) =>
    grants.includes(`${module}:${action}`)
  )
}
const ADMIN_GRANTS = ['read', 'update', 'create', 'delete'].map((a) => `specialists:${a}`)

/** What the fake database was asked to do. */
let updates: Array<Record<string, unknown>> = []
let selects: string[] = []

/** The specialist row as it is stored before the request. */
function row(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: SPEC_ID,
    name: 'Dr Jemima Adabor',
    specialty: 'Orthodontist',
    contactEmail: null,
    contactPhone: '0244000111',
    tin: null,
    registrationNumber: null,
    specialistType: 'external',
    userId: null,
    defaultCommissionRate: 40,
    withholdingTaxRate: 0,
    isActive: true,
    user: null,
    ...over,
  }
}

/** A fake database: the specialist is `stored`; an update answers it merged with what was set. */
function withDb(stored: Record<string, unknown> = row()) {
  updates = []
  selects = []
  const merged = (values: Record<string, unknown>) => ({
    ...stored,
    ...Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined)),
  })
  const db = {
    query: {
      specialists: {
        findFirst: async () => stored,
        findMany: async () => [stored],
      },
    },
    select() {
      selects.push('select')
      const b = {
        from: () => b,
        where: () => b,
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then: (resolve: (v: unknown[]) => unknown) => Promise.resolve([]).then(resolve),
      }
      return b
    },
    update(t: Parameters<typeof getTableName>[0]) {
      expect(getTableName(t)).toBe('specialists')
      let values: Record<string, unknown> = {}
      const b = {
        set: (v: Record<string, unknown>) => {
          values = v
          updates.push(v)
          return b
        },
        where: () => b,
        returning: () => b,
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then: (resolve: (v: unknown[]) => unknown) =>
          Promise.resolve([merged(values)]).then(resolve),
      }
      return b
    },
  }
  vi.mocked(getDb).mockReturnValue(db as never)
}

const send = (method: string, path: string, body?: unknown) =>
  app.request(`/api/specialists${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
// biome-ignore lint/suspicious/noExplicitAny: a test reads a JSON body of a shape it asserts as it goes
const json = async (res: Response) => (await res.json()) as Record<string, any>

afterEach(() => vi.clearAllMocks())

describe('PATCH /api/specialists/:id with a registration number', () => {
  it('stores the number trimmed', async () => {
    signIn(ADMIN_GRANTS)
    withDb()

    const res = await send('PATCH', `/${SPEC_ID}`, { registrationNumber: '  MDC/12345  ' })

    expect(res.status).toBe(200)
    expect(updates).toHaveLength(1)
    expect(updates[0].registrationNumber).toBe('MDC/12345')
    expect((await json(res)).data.registrationNumber).toBe('MDC/12345')
  })

  it("stores an empty or blank number as null, never as an empty text: 'not entered yet' is NULL", async () => {
    for (const blank of ['', '   ']) {
      signIn(ADMIN_GRANTS)
      withDb(row({ registrationNumber: 'MDC/12345' }))

      const res = await send('PATCH', `/${SPEC_ID}`, { registrationNumber: blank })

      expect(res.status).toBe(200)
      expect(updates[0].registrationNumber).toBeNull()
      expect((await json(res)).data.registrationNumber).toBeNull()
    }
  })

  it('clears the number when it is sent as null', async () => {
    signIn(ADMIN_GRANTS)
    withDb(row({ registrationNumber: 'MDC/12345' }))

    const res = await send('PATCH', `/${SPEC_ID}`, { registrationNumber: null })

    expect(res.status).toBe(200)
    expect(updates[0]).toHaveProperty('registrationNumber', null)
  })

  it('leaves the number alone when the request does not mention it', async () => {
    signIn(ADMIN_GRANTS)
    withDb(row({ registrationNumber: 'MDC/12345' }))

    const res = await send('PATCH', `/${SPEC_ID}`, { contactPhone: '0244999888' })

    expect(res.status).toBe(200)
    expect(updates[0].contactPhone).toBe('0244999888')
    expect(updates[0]).not.toHaveProperty('registrationNumber')
    expect((await json(res)).data.registrationNumber).toBe('MDC/12345')
  })

  it('accepts 60 characters and refuses 61, writing nothing', async () => {
    signIn(ADMIN_GRANTS)
    withDb()
    const sixty = 'A'.repeat(60)
    expect((await send('PATCH', `/${SPEC_ID}`, { registrationNumber: sixty })).status).toBe(200)
    expect(updates[0].registrationNumber).toBe(sixty)

    withDb()
    const res = await send('PATCH', `/${SPEC_ID}`, { registrationNumber: 'A'.repeat(61) })

    expect(res.status).toBe(400)
    expect(updates).toEqual([])
    expect(recordDiffAudit).toHaveBeenCalledTimes(1) // the 200 above; the refusal added none
  })

  it('counts the 60 after trimming, so spaces round a full-length number are not held against it', async () => {
    signIn(ADMIN_GRANTS)
    withDb()

    const res = await send('PATCH', `/${SPEC_ID}`, { registrationNumber: `  ${'B'.repeat(60)}  ` })

    expect(res.status).toBe(200)
    expect(updates[0].registrationNumber).toBe('B'.repeat(60))
  })

  it('refuses a number that is not text, writing nothing', async () => {
    for (const bad of [12345, true, { number: 'MDC/1' }, ['MDC/1']]) {
      signIn(ADMIN_GRANTS)
      withDb()

      const res = await send('PATCH', `/${SPEC_ID}`, { registrationNumber: bad })

      expect(res.status).toBe(400)
      expect(updates).toEqual([])
    }
  })

  it('needs specialists:update, like the rest of the edit', async () => {
    signIn(['specialists:read'], 'receptionist')
    withDb()

    const res = await send('PATCH', `/${SPEC_ID}`, { registrationNumber: 'MDC/12345' })

    expect(res.status).toBe(403)
    expect(updates).toEqual([])
  })

  it('is a profile field, not a login field: someone who may edit the profile but not the login still saves it', async () => {
    // A finance role holds specialists:update and is not an Administrator; this doctor's login is one
    // only an Administrator may manage. The login rules run for a change of status and nothing else.
    signIn(ADMIN_GRANTS, 'finance_manager')
    withDb(
      row({ specialistType: 'internal', userId: 'user-doctor', user: { email: 'd@clinic.test' } })
    )

    const res = await send('PATCH', `/${SPEC_ID}`, { registrationNumber: 'MDC/12345' })

    expect(res.status).toBe(200)
    expect(updates[0].registrationNumber).toBe('MDC/12345')
    // No read of the login's role or bundles was needed.
    expect(selects).toEqual([])
  })

  it('is audited: the change is recorded with the number before and after', async () => {
    signIn(ADMIN_GRANTS)
    withDb()

    await send('PATCH', `/${SPEC_ID}`, { registrationNumber: 'MDC/12345' })

    expect(recordDiffAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        module: 'specialists',
        entityId: SPEC_ID,
        before: expect.objectContaining({ registrationNumber: null }),
        after: expect.objectContaining({ registrationNumber: 'MDC/12345' }),
      })
    )
  })
})

describe('what the specialist screens read', () => {
  it('GET /api/specialists/:id carries the registration number', async () => {
    signIn(ADMIN_GRANTS)
    withDb(row({ registrationNumber: 'MDC/12345' }))

    const res = await send('GET', `/${SPEC_ID}`)

    expect(res.status).toBe(200)
    expect((await json(res)).data.registrationNumber).toBe('MDC/12345')
  })

  it('GET /api/specialists lists it', async () => {
    signIn(ADMIN_GRANTS)
    withDb(row({ registrationNumber: 'MDC/12345' }))

    const res = await send('GET', '')

    expect(res.status).toBe(200)
    expect((await json(res)).data[0].registrationNumber).toBe('MDC/12345')
  })
})
