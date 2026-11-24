/**
 * Task 8.20-B2b — the kiosk never offers or accepts an ARCHIVED patient (DB-free).
 *
 * The owner's rule (2026-11-23): an archived patient is visible only to an Administrator. The kiosk's session
 * belongs to a station and its operator (a device with a PIN), never to an Administrator, so for the kiosk the
 * rule is the one for everyone but one: the two patient lookups the operator searches (`GET /xrays/patients`,
 * `GET /consents/patients`) leave archived patients out, and the two writes that take a patient id in the body
 * (`POST /xrays`, `POST /consents/sign`) refuse a patient who is archived (or missing) before they write.
 *
 * The database is a fake keyed by table (the style of tests/routes/kiosk.test.ts): it answers from
 * `state.tables`, records the condition of every read of `patients` and every write.
 */
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

type Row = Record<string, unknown>

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  /** The condition of every read of `patients`. */
  patientReads: [] as unknown[],
  /** Every insert, by table. */
  inserts: [] as Array<{ table: string; values: Record<string, unknown> | undefined }>,
}))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://unit:unit@127.0.0.1:9/unit',
    BETTER_AUTH_SECRET: 'unit-test-secret-that-is-at-least-32-characters',
  },
  isDevEnvironment: () => false,
}))
vi.mock('../../src/db', () => ({ getDb: () => fakeDb() }))
vi.mock('../../src/auth', () => ({
  getAuth: () => ({ api: { signOut: async () => ({ headers: new Headers() }) } }),
}))
vi.mock('../../src/lib/issue-session', () => ({ issueUserSession: vi.fn(async () => {}) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(async () => null) }))
vi.mock('../../src/lib/rbac', () => ({
  getCurrentUser: vi.fn(async () => null),
  checkPermission: vi.fn(async () => true),
}))
vi.mock('../../src/rbac/engine/PermissionEngine', () => ({
  PermissionEngine: class {
    checkScope = async () => false
  },
}))
vi.mock('../../src/lib/staff-session', () => ({ clearStaffSession: vi.fn(async () => {}) }))
vi.mock('../../src/lib/storage-router', () => ({ uploadToCategory: vi.fn() }))
vi.mock('../../src/lib/upload-validation', () => ({
  uploadProfiles: { image: {} },
  validateUpload: vi.fn(),
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logWarn: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

/** The drizzle surface the kiosk uses for these routes, answering from `state.tables`. */
function fakeDb() {
  const select = () => {
    let table = ''
    let where: unknown
    const b = {
      from: (t: Parameters<typeof getTableName>[0]) => {
        table = getTableName(t)
        return b
      },
      leftJoin: () => b,
      innerJoin: () => b,
      where: (condition: unknown) => {
        where = condition
        return b
      },
      orderBy: () => b,
      limit: () => b,
      for: () => b,
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
        if (table === 'patients') state.patientReads.push(where)
        return Promise.resolve(state.tables[table] ?? []).then(resolve, reject)
      },
    }
    return b
  }
  const insert = (t: Parameters<typeof getTableName>[0]) => {
    const table = getTableName(t)
    let values: Record<string, unknown> | undefined
    const b = {
      values: (v: Record<string, unknown>) => {
        values = v
        return b
      },
      returning: () => {
        state.inserts.push({ table, values })
        return Promise.resolve([{ id: `${table}-new` }])
      },
    }
    return b
  }
  return {
    select,
    insert,
    query: {
      documentTemplates: {
        findFirst: async () => ({ id: 'tpl-1', name: 'General consent', isActive: true }),
      },
    },
  }
}

import { signSession } from '../../src/lib/kiosk-crypto'
import { kioskApp } from '../../src/routes/kiosk'

const app = new Hono<HonoEnv>().route('/api/kiosk', kioskApp)

const HOUR = 60 * 60 * 1000
const PATIENT = '33333333-3333-4333-8333-333333333333'

const sqlOf = (where: unknown) => new PgDialect().sqlToQuery(where as never).sql
const ACTIVE_PATIENT = /"patients"\."archived" = \$\d+/

let n = 0
/** A live kiosk session for a fresh device and operator on `surface`. */
function session(surface: 'xrays' | 'consents') {
  n++
  const deviceId = `device-${n}`
  const operatorId = `operator-${n}`
  const staffId = `staff-${n}`
  state.tables = {
    kiosk_devices: [{ id: deviceId, surface, isActive: true, pairedById: 'admin-1' }],
    kiosk_operators: [
      {
        id: operatorId,
        staffId,
        capabilities: { [surface]: ['can_capture'] },
        isActive: true,
        sessionEpoch: 3,
      },
    ],
    staff: [{ id: staffId, status: 'active', deletedAt: null, banned: null, banExpires: null }],
  }
  const token = signSession({ deviceId, operatorId, surface, epoch: 3, exp: Date.now() + HOUR })
  return { Cookie: `kiosk_session=${token}`, 'content-type': 'application/json' }
}

beforeEach(() => {
  state.patientReads = []
  state.inserts = []
})
afterEach(() => vi.clearAllMocks())

describe('the patient lookups of the kiosk leave archived patients out', () => {
  it.each([
    ['/api/kiosk/xrays/patients?q=ama', 'xrays'],
    ['/api/kiosk/consents/patients?q=ama', 'consents'],
  ] as const)('GET %s asks for active patients only, beside the name and phone search', async (path, surface) => {
    const headers = session(surface)
    state.tables.patients = [{ id: 'p-1', name: 'Ama Mensah', phone: '0244000001' }]

    const res = await app.request(path, { headers })

    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown }).data).toEqual([
      { id: 'p-1', name: 'Ama Mensah', phone: '0244000001' },
    ])
    // Exactly one read of `patients`, and its condition holds the search AND the rule.
    expect(state.patientReads).toHaveLength(1)
    const where = sqlOf(state.patientReads[0])
    expect(where).toMatch(ACTIVE_PATIENT)
    expect(where).toContain('"patients"."name" ilike $')
    expect(where).toContain('"patients"."phone" ilike $')
  })

  it('a search shorter than two characters reads nothing at all, as before', async () => {
    const headers = session('xrays')

    const res = await app.request('/api/kiosk/xrays/patients?q=a', { headers })

    expect(((await res.json()) as { data: unknown }).data).toEqual([])
    expect(state.patientReads).toHaveLength(0)
  })
})

describe('the kiosk’s writes refuse an archived patient before they write', () => {
  const capture = (headers: Record<string, string>) =>
    app.request('/api/kiosk/xrays', {
      method: 'POST',
      headers,
      body: JSON.stringify({ patientId: PATIENT, imageUrl: 'https://example.test/x.png' }),
    })
  const sign = (headers: Record<string, string>) =>
    app.request('/api/kiosk/consents/sign', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        templateId: 'tpl-1',
        patientId: PATIENT,
        signatureDataUrl: 'data:image/png;base64,AAAA',
      }),
    })

  it('POST /xrays: a patient who is archived (or missing) is the 404 "Patient not found", and nothing is stored', async () => {
    const headers = session('xrays')
    state.tables.patients = []

    const res = await capture(headers)

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Patient not found' })
    expect(state.inserts).toEqual([])
    // It asked for THIS patient, active only.
    expect(state.patientReads).toHaveLength(1)
    const where = sqlOf(state.patientReads[0])
    expect(where).toContain('"patients"."id" = $')
    expect(where).toMatch(ACTIVE_PATIENT)
  })

  it('POST /xrays: an active patient is captured as before', async () => {
    const headers = session('xrays')
    state.tables.patients = [{ id: PATIENT }]

    const res = await capture(headers)

    expect(res.status).toBe(200)
    expect(state.inserts.map((i) => i.table)).toEqual(['xray_records'])
    expect(state.inserts[0].values).toMatchObject({ patientId: PATIENT })
  })

  it('POST /consents/sign: a patient who is archived (or missing) is the 404 "Patient not found", and nothing is stored', async () => {
    const headers = session('consents')
    state.tables.patients = []

    const res = await sign(headers)

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Patient not found' })
    expect(state.inserts).toEqual([])
    expect(state.patientReads).toHaveLength(1)
    const where = sqlOf(state.patientReads[0])
    expect(where).toContain('"patients"."id" = $')
    expect(where).toMatch(ACTIVE_PATIENT)
  })

  it('POST /consents/sign: an active patient signs as before', async () => {
    const headers = session('consents')
    state.tables.patients = [{ id: PATIENT }]

    const res = await sign(headers)

    expect(res.status).toBe(200)
    expect(state.inserts.map((i) => i.table)).toEqual(['document_instances'])
    expect(state.inserts[0].values).toMatchObject({ subjectType: 'patient', subjectId: PATIENT })
  })
})
