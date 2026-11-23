/**
 * sec-2 + A4-2 (fix batch S1) — the specialist routes are a second door onto a login, and they
 * carried neither the own-account rule nor OQ-5a:
 *
 *   PATCH  /api/specialists/:id { isActive: false | true }   suspends / restores the linked login
 *   DELETE /api/specialists/:id                              deactivates: suspends it, ends every session
 *   POST   /api/specialists { userId }                       links the new specialist to ANY existing login
 *   GET    /api/specialists/:id                              tells the page what the caller may do
 *
 * So the only Administrator could lock themself out from Portal → Specialists → Deactivate on their
 * own row, and a holder of `specialists:create` + `specialists:delete` (a Finance role includes both)
 * could link the Administrator's login to a new specialist and delete it: suspended, signed out.
 *
 * Now the same two rules as the staff routes, from the same helper (lib/login-guard.ts), checked
 * BEFORE anything is written: your own login first (400 `OWN_ACCOUNT`; reactivating your own is not
 * refused), then `canManageLoginOf` (403 `ADMINISTRATOR_ONLY`). Linking a login to a new specialist
 * follows the second rule only — you may make yourself a specialist — and the Administrator's
 * login is the Administrator's alone.
 *
 * (tests/integration/specialist-status-route.test.ts is the real-database counterpart of the status
 * half; this file needs no database.)
 *
 * Sign-in and permissions are mocked, and so is the status helper (it has its own tests): a spy
 * shows whether a route got as far as the write.
 */
import { getTableName } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

// ── Module mocks ──────────────────────────────────────────────────────────────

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
vi.mock('../../src/lib/specialist-status', () => ({
  setSpecialistActive: vi.fn(async (_db: unknown, specialistId: string, active: boolean) => ({
    specialistId,
    isActive: active,
    loginChanged: true,
    login: active
      ? { state: 'open', changed: true, heldBy: null }
      : { state: 'suspended', changed: true, heldBy: 'specialist' },
  })),
}))

// ── Imports ───────────────────────────────────────────────────────────────────

import { LOGIN_ACTION_REFUSALS, OWN_ACCOUNT_REFUSALS } from '@denel/rbac'
import { getDb } from '../../src/db'
import { recordDiffAudit } from '../../src/lib/audit'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { setSpecialistActive } from '../../src/lib/specialist-status'
import { specialistsApp } from '../../src/routes/specialists'

const app = new Hono<HonoEnv>().route('/api/specialists', specialistsApp)

// ── Callers ───────────────────────────────────────────────────────────────────

interface Caller {
  id: string
  roleId: string
  grants: string[]
}
const ALL = ['read', 'create', 'update', 'delete'].map((a) => `specialists:${a}`)
const ADMIN: Caller = { id: 'user-admin', roleId: 'admin', grants: ALL }
// A role the clinic made for its accountant: it holds the specialists module (bundle_financial_full)
// and nothing that makes it an Administrator.
const FINANCE: Caller = { id: 'user-finance', roleId: 'finance_manager', grants: ALL }

function signIn(caller: Caller, grants: string[] = caller.grants) {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: caller.id,
    email: `${caller.id}@clinic.test`,
    name: caller.id,
    role: null,
    roleId: caller.roleId,
  })
  vi.mocked(checkPermission).mockImplementation(async (_c, userId, module, action) =>
    userId === caller.id ? grants.includes(`${module}:${action}`) : false
  )
}

// ── The specialist and the login it is linked to ──────────────────────────────

const SPEC_ID = '11111111-2222-4333-8444-555555555555'

interface Login {
  /** The login's id (default 'user-target', not the caller's). */
  id?: string
  roleId: string | null
  baRole?: string | null
  bundles?: Array<{ bundleId: string; grantSource: string }>
  scopes?: Array<{ interfaceScope: string; granted: boolean }>
}

const OFF_LIMITS_TO_HR: Array<[string, Login]> = [
  ['a doctor', { roleId: 'doctor' }],
  ['an administrator', { roleId: 'admin', baRole: 'admin' }],
  ['an HR administrator', { roleId: 'hr_admin' }],
  ['an external trainer', { roleId: 'external_trainer' }],
  ['a role the clinic made', { roleId: 'clinic_manager' }],
  ['a login Better Auth makes an administrator', { roleId: null, baRole: 'admin' }],
  [
    'a login with no role that an Administrator gave a bundle',
    { roleId: null, bundles: [{ bundleId: 'bundle_financial_full', grantSource: 'manual' }] },
  ],
  [
    'a login with no role that an Administrator gave the portal',
    { roleId: null, scopes: [{ interfaceScope: 'portal', granted: true }] },
  ],
]
const THEIRS_TO_MANAGE: Array<[string, Login]> = [
  ['staff', { roleId: 'staff' }],
  ['a receptionist', { roleId: 'receptionist' }],
  ['a lab technician', { roleId: 'lab_technician' }],
  ['someone with no role', { roleId: null }],
]

let writes: string[] = []
let selects: string[] = []
let specialistRow: Record<string, unknown> | null = null

type Answers = Map<string, unknown[] | (() => unknown[])>

/** A fake database for the specialist routes: tables answer fixed rows; writes are recorded. */
function withDb(opts: {
  /** The specialist (null = none); its login is `login`, absent = no login. */
  isActive?: boolean
  login?: Login | null
  /** Another specialist already holds the login being linked. */
  loginTaken?: boolean
  /** No such login (POST with a userId that does not exist). */
  loginMissing?: boolean
  specialist?: boolean
}) {
  writes = []
  selects = []
  const login = opts.login ?? null
  const loginId = login?.id ?? 'user-target'
  specialistRow =
    opts.specialist === false
      ? null
      : {
          id: SPEC_ID,
          name: 'Dr Jemima Adabor',
          specialty: null,
          specialistType: login ? 'internal' : 'external',
          userId: login ? loginId : null,
          contactEmail: null,
          contactPhone: null,
          isActive: opts.isActive ?? true,
          defaultCommissionRate: 0,
          withholdingTaxRate: 0,
          user: login ? { email: 'jemima@clinic.test' } : null,
        }
  const answers: Answers = new Map<string, unknown[]>([
    [
      'select:user',
      opts.loginMissing
        ? []
        : [
            {
              id: loginId,
              roleId: login?.roleId ?? null,
              role: login?.baRole ?? null,
              email: 'jemima@clinic.test',
            },
          ],
    ],
    ['select:user_bundles', (login?.bundles ?? []).map((b) => ({ userId: loginId, ...b }))],
    ['select:user_scopes', (login?.scopes ?? []).map((s) => ({ userId: loginId, ...s }))],
    ['select:specialists', opts.loginTaken ? [{ id: 'another-specialist' }] : []],
    ['insert:specialists', [{ id: SPEC_ID, name: 'Dr New', userId: loginId }]],
    ['update:specialists', specialistRow ? [specialistRow] : []],
  ])
  const builder = (key: () => string) => {
    const b = {
      from: () => b,
      innerJoin: () => b,
      where: () => b,
      orderBy: () => b,
      limit: () => b,
      for: () => b,
      set: () => b,
      values: () => b,
      returning: () => b,
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
        const answer = answers.get(key()) ?? []
        return Promise.resolve(typeof answer === 'function' ? answer() : answer).then(
          resolve,
          reject
        )
      },
    }
    return b
  }
  const db = {
    query: {
      specialists: { findFirst: async () => specialistRow ?? undefined },
    },
    select() {
      let table = ''
      const b = builder(() => `select:${table}`)
      b.from = ((t: Parameters<typeof getTableName>[0]) => {
        table = getTableName(t)
        selects.push(table)
        return b
      }) as typeof b.from
      return b
    },
    insert(t: Parameters<typeof getTableName>[0]) {
      writes.push(`insert:${getTableName(t)}`)
      return builder(() => `insert:${getTableName(t)}`)
    },
    update(t: Parameters<typeof getTableName>[0]) {
      writes.push(`update:${getTableName(t)}`)
      return builder(() => `update:${getTableName(t)}`)
    },
    async transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
      return work(db)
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

/** The login was not touched: no helper call, no write, nothing recorded. */
function expectNothingDone() {
  expect(setSpecialistActive).not.toHaveBeenCalled()
  expect(writes).toEqual([])
  expect(recordDiffAudit).not.toHaveBeenCalled()
}

afterEach(() => {
  vi.clearAllMocks()
})

const OWN_REFUSAL = {
  error: 'You cannot deactivate your own account.',
  code: 'OWN_ACCOUNT',
} as const
const STATUS_REFUSAL = {
  error: 'Only an Administrator can deactivate or reactivate this person.',
  code: 'ADMINISTRATOR_ONLY',
} as const
const LINK_REFUSAL = {
  error: "Only an Administrator can link a record to this person's existing login.",
  code: 'ADMINISTRATOR_ONLY',
} as const

describe('the copy', () => {
  it('speaks the staff routes’ own sentences', () => {
    expect(OWN_ACCOUNT_REFUSALS.changeStatus).toBe(OWN_REFUSAL.error)
    expect(LOGIN_ACTION_REFUSALS.changeStatus).toBe(STATUS_REFUSAL.error)
    expect(LOGIN_ACTION_REFUSALS.linkLogin).toBe(LINK_REFUSAL.error)
  })
})

// ── Deactivating: PATCH { isActive: false } and DELETE ───────────────────────

const DEACTIVATE = {
  'PATCH { isActive: false }': () => send('PATCH', `/${SPEC_ID}`, { isActive: false }),
  DELETE: () => send('DELETE', `/${SPEC_ID}`),
}

describe.each(Object.entries(DEACTIVATE))('deactivating with %s', (_way, run) => {
  it.each([
    ADMIN,
    FINANCE,
  ])('on your own login ($roleId) is refused 400 OWN_ACCOUNT, before the role is even read, and nothing happens', async (caller) => {
    signIn(caller)
    withDb({ login: { id: caller.id, roleId: caller.roleId, baRole: caller.roleId } })
    const res = await run()

    expect(res.status).toBe(400)
    expect(await json(res)).toEqual(OWN_REFUSAL)
    expectNothingDone()
    expect(selects).not.toContain('user')
  })

  it.each(
    OFF_LIMITS_TO_HR
  )('for a caller who is not an Administrator, on %s is refused 403 ADMINISTRATOR_ONLY, and nothing happens', async (_who, login) => {
    signIn(FINANCE)
    withDb({ login })
    const res = await run()

    expect(res.status).toBe(403)
    expect(await json(res)).toEqual(STATUS_REFUSAL)
    expectNothingDone()
  })

  it.each(
    THEIRS_TO_MANAGE
  )('for a caller who is not an Administrator, on %s goes through, as for HR', async (_who, login) => {
    signIn(FINANCE)
    withDb({ login })
    const res = await run()

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(setSpecialistActive).toHaveBeenCalledTimes(1)
    expect(setSpecialistActive).toHaveBeenCalledWith(expect.anything(), SPEC_ID, false)
  })

  it.each([
    ...OFF_LIMITS_TO_HR,
    ...THEIRS_TO_MANAGE,
  ])('an Administrator may deactivate the specialist whose login is %s', async (_who, login) => {
    signIn(ADMIN)
    withDb({ login })
    const res = await run()

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(setSpecialistActive).toHaveBeenCalledWith(expect.anything(), SPEC_ID, false)
  })

  it('a specialist with no login has nothing to lock: anyone with the permission may', async () => {
    signIn(FINANCE)
    withDb({ login: null })
    const res = await run()

    expect(res.status).toBe(200)
    expect(setSpecialistActive).toHaveBeenCalledWith(expect.anything(), SPEC_ID, false)
    expect(selects).not.toContain('user')
  })

  it('the permission check still comes first: without specialists:delete the answer is plain 403, not a role sentence', async () => {
    signIn(FINANCE, ['specialists:read', 'specialists:create', 'specialists:update'])
    withDb({ login: { roleId: 'doctor' } })
    const res = await run()

    expect(res.status).toBe(403)
    expect(await json(res)).toEqual({ error: 'Unauthorized' })
    expectNothingDone()
  })
})

describe('deactivating a specialist that does not exist', () => {
  it('DELETE answers 404, as before, and the guard is never asked', async () => {
    signIn(FINANCE)
    withDb({ specialist: false })
    const res = await send('DELETE', `/${SPEC_ID}`)

    expect(res.status).toBe(404)
    expectNothingDone()
  })

  it('DELETE answers 404 for an id that is not a uuid', async () => {
    signIn(FINANCE)
    withDb({ login: { roleId: 'doctor' } })
    expect((await send('DELETE', '/not-a-uuid')).status).toBe(404)
    expectNothingDone()
  })
})

// ── Reactivating: PATCH { isActive: true } ────────────────────────────────────

describe('reactivating with PATCH { isActive: true } — letting a login back in', () => {
  const run = () => send('PATCH', `/${SPEC_ID}`, { isActive: true })

  it.each(
    OFF_LIMITS_TO_HR
  )('for a caller who is not an Administrator, on %s is refused 403 ADMINISTRATOR_ONLY', async (_who, login) => {
    signIn(FINANCE)
    withDb({ login, isActive: false })
    const res = await run()

    expect(res.status).toBe(403)
    expect(await json(res)).toEqual(STATUS_REFUSAL)
    expectNothingDone()
  })

  it.each(
    THEIRS_TO_MANAGE
  )('for a caller who is not an Administrator, on %s goes through', async (_who, login) => {
    signIn(FINANCE)
    withDb({ login, isActive: false })
    const res = await run()

    expect(res.status).toBe(200)
    expect(setSpecialistActive).toHaveBeenCalledWith(expect.anything(), SPEC_ID, true)
  })

  it('an Administrator may reactivate anyone, including their own record', async () => {
    signIn(ADMIN)
    withDb({ login: { id: ADMIN.id, roleId: 'admin' }, isActive: false })
    expect((await run()).status).toBe(200)
    expect(setSpecialistActive).toHaveBeenCalledWith(expect.anything(), SPEC_ID, true)

    vi.clearAllMocks()
    signIn(ADMIN)
    withDb({ login: { roleId: 'doctor' }, isActive: false })
    expect((await run()).status).toBe(200)
  })
})

// ── What a change of status says about the login (batch B2, phase 2, UX-21) ──────────────────────
//
// The portal's Reactivate button used to say "reactivated" for a person who still could not sign in
// (their staff record is inactive, or the login was closed by offboarding). The staff routes already
// answer `login` beside `data`; the specialist routes now do too, from the outcome lib/specialist-
// status.ts computes. The portal reads it (specialist-status-button.tsx) and says why.

describe('a change of status answers what became of the login', () => {
  const CLOSED = { state: 'suspended', changed: false, heldBy: 'staff-record' } as const
  const OPENED = { state: 'open', changed: true, heldBy: null } as const
  const NONE = { state: 'none', changed: false, heldBy: null } as const

  it('a reactivation whose login stays closed answers login.state "suspended" and whose it is, beside data', async () => {
    signIn(FINANCE)
    withDb({ login: { roleId: 'receptionist' }, isActive: false })
    vi.mocked(setSpecialistActive).mockResolvedValueOnce({
      specialistId: SPEC_ID,
      isActive: true,
      loginChanged: false,
      login: CLOSED,
    })

    const res = await send('PATCH', `/${SPEC_ID}`, { isActive: true })
    const body = await json(res)

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.id).toBe(SPEC_ID)
    expect(body.login).toEqual(CLOSED)
  })

  it('a reactivation that opens the login says "open" and that it changed', async () => {
    signIn(FINANCE)
    withDb({ login: { roleId: 'receptionist' }, isActive: false })

    const body = await json(await send('PATCH', `/${SPEC_ID}`, { isActive: true }))

    expect(body.login).toEqual(OPENED)
  })

  it('a specialist with no login says "none"', async () => {
    signIn(FINANCE)
    withDb({ login: null, isActive: false })
    vi.mocked(setSpecialistActive).mockResolvedValueOnce({
      specialistId: SPEC_ID,
      isActive: true,
      loginChanged: false,
      login: NONE,
    })

    const body = await json(await send('PATCH', `/${SPEC_ID}`, { isActive: true }))

    expect(body.login).toEqual(NONE)
  })

  it('a deactivation through PATCH answers the outcome too', async () => {
    signIn(FINANCE)
    withDb({ login: { roleId: 'receptionist' } })

    const body = await json(await send('PATCH', `/${SPEC_ID}`, { isActive: false }))

    expect(body.login).toEqual({ state: 'suspended', changed: true, heldBy: 'specialist' })
  })

  it('DELETE answers the outcome beside data', async () => {
    signIn(FINANCE)
    withDb({ login: { roleId: 'receptionist' } })

    const res = await send('DELETE', `/${SPEC_ID}`)
    const body = await json(res)

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.id).toBe(SPEC_ID)
    expect(body.login).toEqual({ state: 'suspended', changed: true, heldBy: 'specialist' })
  })

  it('a DELETE of a login that was already closed says whose it is', async () => {
    signIn(FINANCE)
    withDb({ login: { roleId: 'receptionist' } })
    vi.mocked(setSpecialistActive).mockResolvedValueOnce({
      specialistId: SPEC_ID,
      isActive: false,
      loginChanged: false,
      login: { state: 'suspended', changed: false, heldBy: 'other' },
    })

    const body = await json(await send('DELETE', `/${SPEC_ID}`))

    expect(body.login).toEqual({ state: 'suspended', changed: false, heldBy: 'other' })
  })

  it('an edit that is not a change of status carries no login', async () => {
    signIn(FINANCE)
    withDb({ login: { roleId: 'doctor' } })

    const body = await json(await send('PATCH', `/${SPEC_ID}`, { contactPhone: '0240000000' }))

    expect(body.success).toBe(true)
    expect('login' in body).toBe(false)
    expect(setSpecialistActive).not.toHaveBeenCalled()
  })

  it('a status sent unchanged carries no login either', async () => {
    signIn(FINANCE)
    withDb({ login: { roleId: 'doctor' }, isActive: true })

    const body = await json(await send('PATCH', `/${SPEC_ID}`, { isActive: true }))

    expect('login' in body).toBe(false)
  })

  it('a refusal carries no login: the person is told why, nothing is reported as done', async () => {
    signIn(FINANCE)
    withDb({ login: { roleId: 'doctor' }, isActive: false })

    const res = await send('PATCH', `/${SPEC_ID}`, { isActive: true })
    const body = await json(res)

    expect(res.status).toBe(403)
    expect('login' in body).toBe(false)
  })
})

describe('edits that are not a change of status are not touched', () => {
  it('a caller who is not an Administrator may still edit a doctor’s specialist record', async () => {
    signIn(FINANCE)
    withDb({ login: { roleId: 'doctor' } })
    const res = await send('PATCH', `/${SPEC_ID}`, { contactPhone: '0240000000', tin: 'P0012345' })

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(setSpecialistActive).not.toHaveBeenCalled()
    expect(selects).not.toContain('user')
  })

  it('a status sent unchanged (an editor echoing it) is not a status change', async () => {
    signIn(FINANCE)
    withDb({ login: { roleId: 'doctor' }, isActive: true })
    const res = await send('PATCH', `/${SPEC_ID}`, { isActive: true, contactPhone: '0240000000' })

    expect(res.status).toBe(200)
    expect(setSpecialistActive).not.toHaveBeenCalled()
  })

  it('a refused deactivation writes none of the other fields in the same request', async () => {
    signIn(FINANCE)
    withDb({ login: { roleId: 'doctor' } })
    const res = await send('PATCH', `/${SPEC_ID}`, { isActive: false, contactPhone: '0240000000' })

    expect(res.status).toBe(403)
    expectNothingDone()
  })
})

// ── POST /api/specialists { userId } — linking an existing login ─────────────

describe('creating a specialist linked to an existing login (body.userId)', () => {
  const link = (userId = 'user-target') =>
    send('POST', '', { name: 'Dr New', specialistType: 'internal', userId })

  it.each(
    OFF_LIMITS_TO_HR
  )('for a caller who is not an Administrator, linking %s is refused 403 ADMINISTRATOR_ONLY, and nothing is created', async (_who, login) => {
    signIn(FINANCE)
    withDb({ login })
    const res = await link()

    expect(res.status).toBe(403)
    expect(await json(res)).toEqual(LINK_REFUSAL)
    expect(writes).toEqual([])
    expect(recordDiffAudit).not.toHaveBeenCalled()
  })

  it('the scenario this closes: an accountant links the Administrator’s login to a new specialist, so as to delete it', async () => {
    signIn(FINANCE)
    withDb({ login: { id: ADMIN.id, roleId: 'admin', baRole: 'admin' } })
    const res = await link(ADMIN.id)

    expect(res.status).toBe(403)
    expect(writes).toEqual([])
    // ... and even a specialist that exists cannot be deleted into the Administrator's lock-out.
    vi.clearAllMocks()
    signIn(FINANCE)
    withDb({ login: { id: ADMIN.id, roleId: 'admin', baRole: 'admin' } })
    expect((await send('DELETE', `/${SPEC_ID}`)).status).toBe(403)
    expect(setSpecialistActive).not.toHaveBeenCalled()
  })

  it.each(
    THEIRS_TO_MANAGE
  )('for a caller who is not an Administrator, linking %s still works', async (_who, login) => {
    signIn(FINANCE)
    withDb({ login })
    const res = await link()

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(writes).toEqual(['insert:specialists'])
  })

  it.each([
    ...OFF_LIMITS_TO_HR,
    ...THEIRS_TO_MANAGE,
  ])('an Administrator may link %s', async (_who, login) => {
    signIn(ADMIN)
    withDb({ login })
    const res = await link()

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(writes).toEqual(['insert:specialists'])
  })

  it('an Administrator may make themself a specialist (their own login is not refused here)', async () => {
    signIn(ADMIN)
    withDb({ login: { id: ADMIN.id, roleId: 'admin', baRole: 'admin' } })
    const res = await link(ADMIN.id)

    expect(res.status).toBe(200)
    expect(writes).toEqual(['insert:specialists'])
  })

  it('keeps its older refusals: a login that does not exist is 400, one already linked is 409', async () => {
    signIn(ADMIN)
    withDb({ login: { roleId: 'doctor' }, loginMissing: true })
    expect((await link()).status).toBe(400)

    withDb({ login: { roleId: 'doctor' }, loginTaken: true })
    expect((await link()).status).toBe(409)
    expect(writes).toEqual([])
  })

  it('a refusal for the role does not tell a caller who is not an Administrator whether the login is taken', async () => {
    signIn(FINANCE)
    withDb({ login: { roleId: 'admin', baRole: 'admin' }, loginTaken: true })
    const res = await link()

    expect(res.status).toBe(403)
    expect(await json(res)).toEqual(LINK_REFUSAL)
  })

  it('a specialist created with no userId (an external one) is untouched by the rule', async () => {
    signIn(FINANCE)
    withDb({ login: null })
    const res = await send('POST', '', { name: 'Dr Visiting', specialistType: 'external' })

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(selects).not.toContain('user')
  })
})

// ── GET /api/specialists/:id — what the page is told ─────────────────────────

describe('the specialist page is told, for this caller, why Deactivate / Reactivate is not available', () => {
  const read = async () => (await json(await send('GET', `/${SPEC_ID}`))).data

  it('your own login: the own-account sentence', async () => {
    signIn(ADMIN)
    withDb({ login: { id: ADMIN.id, roleId: 'admin' } })
    expect((await read()).statusRefusal).toBe(OWN_REFUSAL.error)
  })

  it('a login only an Administrator may manage, for someone who is not one: the role sentence', async () => {
    signIn(FINANCE)
    withDb({ login: { roleId: 'doctor' } })
    expect((await read()).statusRefusal).toBe(STATUS_REFUSAL.error)
  })

  it('nothing for an Administrator on someone else, for a login the caller may manage, or for no login', async () => {
    signIn(ADMIN)
    withDb({ login: { roleId: 'doctor' } })
    expect((await read()).statusRefusal).toBeNull()

    signIn(FINANCE)
    withDb({ login: { roleId: 'receptionist' } })
    expect((await read()).statusRefusal).toBeNull()

    withDb({ login: null })
    expect((await read()).statusRefusal).toBeNull()
  })

  it('a deactivated specialist whose login is the caller’s own may be reactivated: nothing is said', async () => {
    signIn(ADMIN)
    withDb({ login: { id: ADMIN.id, roleId: 'admin' }, isActive: false })
    expect((await read()).statusRefusal).toBeNull()
  })

  it('still carries the sign-in address, and never the login row', async () => {
    signIn(ADMIN)
    withDb({ login: { roleId: 'doctor' } })
    const data = await read()
    expect(data.signInEmail).toBe('jemima@clinic.test')
    expect(data.user).toBeUndefined()
  })
})
