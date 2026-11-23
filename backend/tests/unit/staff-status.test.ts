/**
 * "Deactivated means deactivated" (Task 4.8) — lib/staff-status.ts, the shared suspension rules in
 * lib/login-suspension.ts, and the specialist side's half of them (lib/specialist-status.ts).
 *
 * Deactivating, suspending or deleting a staff record used to end the person's sessions and close
 * the Team app, but nothing stopped a password sign-in to the portal or the HR app: only
 * `user.banned` does, and only the offboard route and a specialist's deactivation set it. Now the
 * record and its login move together, the way a specialist's already did:
 *
 *   - deactivating, suspending or deleting suspends the login with the staff side's own reason —
 *     unless it is already suspended (an administrator's decision, offboarding, the specialist
 *     side), which is left exactly as it is — then ends the trust of the phones of every staff
 *     record of the login and every session, in the record's transaction;
 *   - reactivating lifts only a suspension it recognises as its own, and only when nothing else
 *     still needs it: another staff record of the login that is inactive, suspended or deleted
 *     keeps it; a deactivated specialist record of the same person takes it over;
 *   - the specialist side does the same in the other direction.
 *
 * The database is a fake: it answers each query by its table and the columns it asks for, applies
 * every write to its state, and records the writes and the revocations in order. The SQL behind
 * the "does anything else still hold the login" questions runs against Postgres in
 * tests/integration/staff-deactivation.test.ts.
 */
import { getTableName } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** Every write, revocation and transaction boundary, in order. */
const log: string[] = []
/** The table of every `SELECT … FOR UPDATE`, in the order the locks are taken. */
const locks: string[] = []

vi.mock('../../src/lib/account-sessions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/account-sessions')>()),
  revokeAllSessionsForUser: vi.fn(async (_db: unknown, userId: string) => {
    log.push(`revoke sessions of ${userId}`)
  }),
}))
vi.mock('../../src/lib/staff-trusted-device', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/staff-trusted-device')>()),
  revokeTrustedDevicesOfLogin: vi.fn(async (_db: unknown, userId: string) => {
    log.push(`revoke phones of ${userId}`)
  }),
}))

import {
  LoginMovedError,
  OFFBOARDED_BAN_REASON,
  SPECIALIST_DEACTIVATED_BAN_REASON,
  STAFF_DEACTIVATED_BAN_REASON,
} from '../../src/lib/login-suspension'
import { setSpecialistActive } from '../../src/lib/specialist-status'
import { setStaffStatus, softDeleteStaff } from '../../src/lib/staff-status'

// ── The fake database ─────────────────────────────────────────────────────────

const RECORD = 'aaaaaaaa-0000-4000-8000-000000000001'
const SPECIALIST = 'bbbbbbbb-0000-4000-8000-000000000001'
const LOGIN = 'login-ama'
const ADMIN = 'login-admin'

interface Login {
  banned: boolean
  banReason: string | null
  banExpires: Date | null
}

interface World {
  /** The staff record acted on; `userId` null = no login. Absent = no such record. */
  record?: { userId: string | null; status: string; deletedAt: Date | null }
  /** The login's suspension. */
  login?: Login
  /** Another staff record of the same login is inactive, suspended or deleted. */
  otherStaffRecordHolds?: boolean
  /** The person's specialist record that setSpecialistActive acts on. */
  specialist?: { userId: string | null; isActive: boolean }
  /** Another specialist record of the login was deactivated (and not by the HR clinical switch). */
  otherSpecialistHolds?: boolean
  /**
   * What the unlocked read of the record's `userId` answers, one entry per read (then the real
   * one): a record whose login changed between that read and the lock.
   */
  peeks?: Array<string | null>
}

function fakeDb(world: World) {
  log.length = 0
  locks.length = 0
  const peeks = [...(world.peeks ?? [])]
  const record = world.record ? { ...world.record } : null
  const specialist = world.specialist ? { ...world.specialist } : null
  const login = world.login ? { ...world.login } : null

  const staffHolds = () =>
    (!!record &&
      record.userId === LOGIN &&
      (record.status !== 'active' || record.deletedAt !== null)) ||
    !!world.otherStaffRecordHolds
  const specialistHolds = () =>
    (!!specialist && specialist.userId === LOGIN && !specialist.isActive) ||
    !!world.otherSpecialistHolds

  /** What a select answers, by its table and the columns it asks for. */
  function answer(table: string, columns: string): unknown[] {
    switch (`${table}(${columns})`) {
      case 'staff(deletedAt,id,userId)':
        return record ? [{ id: RECORD, userId: record.userId, deletedAt: record.deletedAt }] : []
      // The read WITHOUT a lock that says whose login to lock first.
      case 'staff(userId)':
        return record ? [{ userId: peeks.length > 0 ? peeks.shift() : record.userId }] : []
      case 'specialists(userId)':
        return specialist ? [{ userId: peeks.length > 0 ? peeks.shift() : specialist.userId }] : []
      case 'user(banExpires,banReason,banned)':
        return login ? [{ ...login }] : []
      case 'staff(id)':
        return staffHolds() ? [{ id: 'a-record-that-holds' }] : []
      case 'specialists(id,userId)':
        return specialist ? [{ id: SPECIALIST, userId: specialist.userId }] : []
      case 'specialists(id)':
        return specialistHolds() ? [{ id: 'a-specialist-that-holds' }] : []
      default:
        throw new Error(`the fake was not told how to answer ${table}(${columns})`)
    }
  }

  function apply(table: string, values: Record<string, unknown>) {
    const target =
      table === 'staff'
        ? record
        : table === 'user'
          ? login
          : table === 'specialists'
            ? specialist
            : null
    if (!target) throw new Error(`the fake has no ${table} row to write to`)
    const { updatedAt: _ignored, ...rest } = values
    Object.assign(target, rest)
    log.push(`update ${table} ${JSON.stringify(rest, replacer)}`)
  }

  const db = {
    select(projection: Record<string, unknown>) {
      const columns = Object.keys(projection).sort().join(',')
      let table = ''
      const b = {
        from(t: Parameters<typeof getTableName>[0]) {
          table = getTableName(t)
          return b
        },
        where: () => b,
        for: () => {
          locks.push(table)
          return b
        },
        limit: () => b,
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
          return Promise.resolve()
            .then(() => answer(table, columns))
            .then(resolve, reject)
        },
      }
      return b
    },
    update(t: Parameters<typeof getTableName>[0]) {
      const table = getTableName(t)
      let values: Record<string, unknown> = {}
      const b = {
        set(v: Record<string, unknown>) {
          values = v
          return b
        },
        where: () => b,
        returning: () => b,
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
          return Promise.resolve()
            .then(() => {
              apply(table, values)
              return []
            })
            .then(resolve, reject)
        },
      }
      return b
    },
    async transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
      log.push('begin')
      try {
        const result = await work(db)
        log.push('commit')
        return result
      } catch (err) {
        log.push('rollback')
        throw err
      }
    },
  }
  return { db: db as never, record, login, specialist }
}

/** Dates as "<date>" in the log, so a row's deletedAt reads as set without its exact time. */
function replacer(_key: string, value: unknown) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? '<date>' : value
}

const OPEN: Login = { banned: false, banReason: null, banExpires: null }
const ours = (): Login => ({
  banned: true,
  banReason: STAFF_DEACTIVATED_BAN_REASON,
  banExpires: null,
})

afterEach(() => {
  vi.clearAllMocks()
})

// ── Deactivating and suspending ───────────────────────────────────────────────

describe('deactivating or suspending a staff record', () => {
  it.each([
    'inactive',
    'suspended',
  ] as const)('%s: suspends the login with the staff reason, then ends the trust of every phone of the login and every session, in one transaction', async (status) => {
    const { db, login, record } = fakeDb({
      record: { userId: LOGIN, status: 'active', deletedAt: null },
      login: { ...OPEN },
    })

    const result = await setStaffStatus(db, RECORD, status)

    expect(result).toEqual({
      staffId: RECORD,
      status,
      deleted: false,
      login: { state: 'suspended', changed: true, heldBy: 'staff-record' },
    })
    expect(record?.status).toBe(status)
    expect(login).toEqual({
      banned: true,
      banReason: STAFF_DEACTIVATED_BAN_REASON,
      banExpires: null,
    })
    // The record and the login move together; the phones' trust ends before the sessions (review
    // M1), and every one of them inside the transaction.
    expect(log).toEqual([
      'begin',
      `update staff {"status":"${status}"}`,
      `update user {"banned":true,"banReason":"${STAFF_DEACTIVATED_BAN_REASON}","banExpires":null}`,
      `revoke phones of ${LOGIN}`,
      `revoke sessions of ${LOGIN}`,
      'commit',
    ])
  })

  it.each([
    ['an administrator', 'Access suspended pending investigation', 'other'],
    ['offboarding', OFFBOARDED_BAN_REASON, 'other'],
    ['the specialist side', SPECIALIST_DEACTIVATED_BAN_REASON, 'specialist'],
  ] as const)('a login already suspended by %s is left exactly as it is, and the result says so — its sessions and phones still end', async (_who, reason, heldBy) => {
    const before: Login = { banned: true, banReason: reason, banExpires: null }
    const { db, login } = fakeDb({
      record: { userId: LOGIN, status: 'active', deletedAt: null },
      login: { ...before },
    })

    const result = await setStaffStatus(db, RECORD, 'inactive')

    expect(result?.login).toEqual({ state: 'suspended', changed: false, heldBy })
    expect(login).toEqual(before)
    expect(log).not.toContainEqual(expect.stringMatching(/^update user/))
    // A suspension stops the next sign-in; it does not end sessions that were open before it.
    expect(log).toContain(`revoke phones of ${LOGIN}`)
    expect(log).toContain(`revoke sessions of ${LOGIN}`)
  })

  it('a suspension that has lapsed is not in force: the login is suspended again, with the staff reason', async () => {
    const { db, login } = fakeDb({
      record: { userId: LOGIN, status: 'active', deletedAt: null },
      login: {
        banned: true,
        banReason: 'Two-day suspension',
        banExpires: new Date(Date.now() - 1000),
      },
    })

    const result = await setStaffStatus(db, RECORD, 'inactive')

    expect(result?.login).toEqual({ state: 'suspended', changed: true, heldBy: 'staff-record' })
    expect(login).toEqual(ours())
  })

  it('a record with no login changes nothing but the record', async () => {
    const { db } = fakeDb({ record: { userId: null, status: 'active', deletedAt: null } })

    const result = await setStaffStatus(db, RECORD, 'inactive')

    expect(result).toEqual({
      staffId: RECORD,
      status: 'inactive',
      deleted: false,
      login: { state: 'none', changed: false, heldBy: null },
    })
    expect(log).toEqual(['begin', 'update staff {"status":"inactive"}', 'commit'])
  })

  it('an unknown record answers null and writes nothing', async () => {
    const { db } = fakeDb({})
    expect(await setStaffStatus(db, RECORD, 'inactive')).toBeNull()
    expect(log).toEqual(['begin', 'commit'])
  })
})

// ── Reactivating ──────────────────────────────────────────────────────────────

describe('reactivating a staff record', () => {
  it('lifts the staff side’s own suspension when nothing else holds it, and ends nothing', async () => {
    const { db, login } = fakeDb({
      record: { userId: LOGIN, status: 'inactive', deletedAt: null },
      login: ours(),
    })

    const result = await setStaffStatus(db, RECORD, 'active')

    expect(result?.login).toEqual({ state: 'open', changed: true, heldBy: null })
    expect(login).toEqual(OPEN)
    expect(log).toEqual([
      'begin',
      'update staff {"status":"active"}',
      'update user {"banned":false,"banReason":null,"banExpires":null}',
      'commit',
    ])
  })

  it.each([
    ['an administrator', 'Access suspended pending investigation', 'other'],
    ['offboarding', OFFBOARDED_BAN_REASON, 'other'],
    ['the specialist side', SPECIALIST_DEACTIVATED_BAN_REASON, 'specialist'],
    ['nobody said why', null, 'other'],
  ] as const)('never lifts a suspension made by %s', async (_who, reason, heldBy) => {
    const before: Login = { banned: true, banReason: reason, banExpires: null }
    const { db, login } = fakeDb({
      record: { userId: LOGIN, status: 'inactive', deletedAt: null },
      login: { ...before },
    })

    const result = await setStaffStatus(db, RECORD, 'active')

    expect(result?.login).toEqual({ state: 'suspended', changed: false, heldBy })
    expect(login).toEqual(before)
  })

  it('keeps the suspension while another staff record of the same login is inactive, suspended or deleted', async () => {
    const { db, login } = fakeDb({
      record: { userId: LOGIN, status: 'inactive', deletedAt: null },
      login: ours(),
      otherStaffRecordHolds: true,
    })

    const result = await setStaffStatus(db, RECORD, 'active')

    expect(result?.login).toEqual({ state: 'suspended', changed: false, heldBy: 'staff-record' })
    expect(login).toEqual(ours())
  })

  it('keeps the suspension of a deleted record, even when its status is set back to active', async () => {
    const { db, login } = fakeDb({
      record: { userId: LOGIN, status: 'inactive', deletedAt: new Date('2026-10-01T09:00:00Z') },
      login: ours(),
    })

    const result = await setStaffStatus(db, RECORD, 'active')

    expect(result).toMatchObject({ deleted: true })
    expect(result?.login).toEqual({ state: 'suspended', changed: false, heldBy: 'staff-record' })
    expect(login).toEqual(ours())
  })

  it('while the person’s specialist record is still deactivated, the login stays suspended — handed to the specialist side, whose reactivation will lift it', async () => {
    const { db, login } = fakeDb({
      record: { userId: LOGIN, status: 'inactive', deletedAt: null },
      login: ours(),
      otherSpecialistHolds: true,
    })

    const result = await setStaffStatus(db, RECORD, 'active')

    expect(result?.login).toEqual({ state: 'suspended', changed: false, heldBy: 'specialist' })
    expect(login).toEqual({
      banned: true,
      banReason: SPECIALIST_DEACTIVATED_BAN_REASON,
      banExpires: null,
    })
  })

  it('a login that is not suspended stays open, and nothing is written to it', async () => {
    const { db, login } = fakeDb({
      record: { userId: LOGIN, status: 'inactive', deletedAt: null },
      login: { ...OPEN },
    })

    const result = await setStaffStatus(db, RECORD, 'active')

    expect(result?.login).toEqual({ state: 'open', changed: false, heldBy: null })
    expect(login).toEqual(OPEN)
    expect(log).toEqual(['begin', 'update staff {"status":"active"}', 'commit'])
  })

  it('a record with no login changes nothing but the record', async () => {
    const { db } = fakeDb({ record: { userId: null, status: 'inactive', deletedAt: null } })
    const result = await setStaffStatus(db, RECORD, 'active')
    expect(result?.login).toEqual({ state: 'none', changed: false, heldBy: null })
    expect(log).toEqual(['begin', 'update staff {"status":"active"}', 'commit'])
  })
})

describe('idempotent, both ways', () => {
  it('a second deactivation changes nothing more; a second reactivation neither', async () => {
    const { db, login } = fakeDb({
      record: { userId: LOGIN, status: 'active', deletedAt: null },
      login: { ...OPEN },
    })

    await setStaffStatus(db, RECORD, 'inactive')
    const again = await setStaffStatus(db, RECORD, 'suspended')
    expect(again?.login).toEqual({ state: 'suspended', changed: false, heldBy: 'staff-record' })
    expect(login).toEqual(ours())

    await setStaffStatus(db, RECORD, 'active')
    const noop = await setStaffStatus(db, RECORD, 'active')
    expect(noop?.login).toEqual({ state: 'open', changed: false, heldBy: null })
    expect(login).toEqual(OPEN)
  })
})

// ── Deleting ──────────────────────────────────────────────────────────────────

describe('deleting a staff record (soft delete)', () => {
  it('archives the record and cuts the login off like a deactivation, in one transaction', async () => {
    const { db, login, record } = fakeDb({
      record: { userId: LOGIN, status: 'active', deletedAt: null },
      login: { ...OPEN },
    })

    const result = await softDeleteStaff(db, RECORD, ADMIN)

    expect(result).toEqual({
      staffId: RECORD,
      status: 'inactive',
      deleted: true,
      login: { state: 'suspended', changed: true, heldBy: 'staff-record' },
    })
    expect(record?.deletedAt).toBeInstanceOf(Date)
    expect(login).toEqual(ours())
    expect(log).toEqual([
      'begin',
      `update staff {"deletedAt":"<date>","deletedById":"${ADMIN}","status":"inactive"}`,
      `update user {"banned":true,"banReason":"${STAFF_DEACTIVATED_BAN_REASON}","banExpires":null}`,
      `revoke phones of ${LOGIN}`,
      `revoke sessions of ${LOGIN}`,
      'commit',
    ])
  })

  it('leaves another reason’s suspension alone, and a record with no login changes nothing else', async () => {
    const foreign: Login = {
      banned: true,
      banReason: 'Access suspended pending investigation',
      banExpires: null,
    }
    const first = fakeDb({
      record: { userId: LOGIN, status: 'active', deletedAt: null },
      login: { ...foreign },
    })
    expect((await softDeleteStaff(first.db, RECORD, ADMIN))?.login).toEqual({
      state: 'suspended',
      changed: false,
      heldBy: 'other',
    })
    expect(first.login).toEqual(foreign)

    const second = fakeDb({ record: { userId: null, status: 'active', deletedAt: null } })
    expect((await softDeleteStaff(second.db, RECORD, ADMIN))?.login).toEqual({
      state: 'none',
      changed: false,
      heldBy: null,
    })
    expect(log.filter((l) => l.startsWith('revoke'))).toEqual([])
  })

  it('an unknown record answers null and writes nothing', async () => {
    const { db } = fakeDb({})
    expect(await softDeleteStaff(db, RECORD, ADMIN)).toBeNull()
    expect(log).toEqual(['begin', 'commit'])
  })
})

// ── The specialist side, for the person who is both ───────────────────────────

describe('the specialist side lifts only its own suspension too', () => {
  it('reactivating a specialist while a staff record of the same login is deactivated keeps the login suspended, handed to the staff side', async () => {
    const { db, login } = fakeDb({
      specialist: { userId: LOGIN, isActive: false },
      login: { banned: true, banReason: SPECIALIST_DEACTIVATED_BAN_REASON, banExpires: null },
      otherStaffRecordHolds: true,
    })

    const result = await setSpecialistActive(db, SPECIALIST, true)

    // The login stays closed, now the staff side's: the screen is told so, and by whom.
    expect(result).toEqual({
      specialistId: SPECIALIST,
      isActive: true,
      loginChanged: false,
      login: { state: 'suspended', changed: false, heldBy: 'staff-record' },
    })
    expect(login).toEqual(ours())
  })

  it('reactivating a specialist lifts its own suspension when no staff record holds it', async () => {
    const { db, login } = fakeDb({
      specialist: { userId: LOGIN, isActive: false },
      login: { banned: true, banReason: SPECIALIST_DEACTIVATED_BAN_REASON, banExpires: null },
    })

    const result = await setSpecialistActive(db, SPECIALIST, true)

    expect(result).toEqual({
      specialistId: SPECIALIST,
      isActive: true,
      loginChanged: true,
      login: { state: 'open', changed: true, heldBy: null },
    })
    expect(login).toEqual(OPEN)
  })

  it('reactivating a specialist never lifts the staff side’s suspension', async () => {
    const { db, login } = fakeDb({
      specialist: { userId: LOGIN, isActive: false },
      login: ours(),
    })

    const result = await setSpecialistActive(db, SPECIALIST, true)

    expect(result?.loginChanged).toBe(false)
    expect(result?.login).toEqual({ state: 'suspended', changed: false, heldBy: 'staff-record' })
    expect(login).toEqual(ours())
  })

  it('deactivating a specialist suspends with its own reason, and leaves a staff suspension as it is', async () => {
    const fresh = fakeDb({ specialist: { userId: LOGIN, isActive: true }, login: { ...OPEN } })
    expect(await setSpecialistActive(fresh.db, SPECIALIST, false)).toEqual({
      specialistId: SPECIALIST,
      isActive: false,
      loginChanged: true,
      login: { state: 'suspended', changed: true, heldBy: 'specialist' },
    })
    expect(fresh.login).toEqual({
      banned: true,
      banReason: SPECIALIST_DEACTIVATED_BAN_REASON,
      banExpires: null,
    })
    expect(log).toContain(`revoke sessions of ${LOGIN}`)

    const held = fakeDb({ specialist: { userId: LOGIN, isActive: true }, login: ours() })
    const again = await setSpecialistActive(held.db, SPECIALIST, false)
    expect(again?.loginChanged).toBe(false)
    expect(again?.login).toEqual({ state: 'suspended', changed: false, heldBy: 'staff-record' })
    expect(held.login).toEqual(ours())
  })

  // Batch B2, phase 2 (UX-21): the portal's Reactivate button says "still cannot sign in, and why"
  // from `login`, as the HR app does for a staff record. `heldBy` tells whose the closing is.
  describe('what the outcome says about the login (the `login` answer)', () => {
    it('a person who signs in under a login an administrator closed is held by "other"', async () => {
      const { db, login } = fakeDb({
        specialist: { userId: LOGIN, isActive: false },
        login: {
          banned: true,
          banReason: 'Access suspended pending investigation',
          banExpires: null,
        },
      })

      const result = await setSpecialistActive(db, SPECIALIST, true)

      expect(result?.login).toEqual({ state: 'suspended', changed: false, heldBy: 'other' })
      expect(login?.banReason).toBe('Access suspended pending investigation')
    })

    it('an offboarded login stays closed, held by "other", whoever reactivates', async () => {
      const { db, login } = fakeDb({
        specialist: { userId: LOGIN, isActive: false },
        login: { banned: true, banReason: OFFBOARDED_BAN_REASON, banExpires: null },
      })

      const result = await setSpecialistActive(db, SPECIALIST, true)

      expect(result?.isActive).toBe(true)
      expect(result?.loginChanged).toBe(false)
      expect(result?.login).toEqual({ state: 'suspended', changed: false, heldBy: 'other' })
      expect(login?.banReason).toBe(OFFBOARDED_BAN_REASON)
    })

    it('a login that is open stays open: state "open", nothing changed', async () => {
      const { db } = fakeDb({
        specialist: { userId: LOGIN, isActive: false },
        login: { ...OPEN },
      })

      const result = await setSpecialistActive(db, SPECIALIST, true)

      expect(result?.login).toEqual({ state: 'open', changed: false, heldBy: null })
    })

    it('a specialist with no login says "none", in both directions', async () => {
      const down = fakeDb({ specialist: { userId: null, isActive: true } })
      expect((await setSpecialistActive(down.db, SPECIALIST, false))?.login).toEqual({
        state: 'none',
        changed: false,
        heldBy: null,
      })

      const up = fakeDb({ specialist: { userId: null, isActive: false } })
      const result = await setSpecialistActive(up.db, SPECIALIST, true)
      expect(result?.login).toEqual({ state: 'none', changed: false, heldBy: null })
      expect(result?.loginChanged).toBe(false)
    })

    it('the outcome always agrees with the old flag: loginChanged is login.changed', async () => {
      for (const [isActive, login] of [
        [false, { ...OPEN }],
        [false, ours()],
        [true, { banned: true, banReason: SPECIALIST_DEACTIVATED_BAN_REASON, banExpires: null }],
        [true, ours()],
      ] as const) {
        const { db } = fakeDb({ specialist: { userId: LOGIN, isActive: !isActive }, login })
        const result = await setSpecialistActive(db, SPECIALIST, isActive)
        expect(result?.loginChanged, `${isActive} ${login.banReason}`).toBe(result?.login.changed)
      }
    })
  })
})

// ── Lock order (audit 2, L2-6) ────────────────────────────────────────────────

// Offboarding (routes/access-management.ts) writes the login first and the staff record second, and
// every function of lib/login-suspension.ts locks the login's row first. These functions used to lock
// the RECORD first and the login second: two administrators acting on the same person within a second
// — one offboarding, one deactivating — took each other's second lock and Postgres killed one of them
// with 40P01 (a 500 and a rolled-back change; reproduced on a scratch database with these very
// functions, see the fix report). Everyone now takes the login's row before the record's.
describe('the login is locked before the record', () => {
  const lockOrder = () => locks.filter((t) => t === 'user' || t === 'staff' || t === 'specialists')

  it('setStaffStatus: the login, then the staff record', async () => {
    const { db } = fakeDb({
      record: { userId: LOGIN, status: 'active', deletedAt: null },
      login: { ...OPEN },
    })
    await setStaffStatus(db, RECORD, 'inactive')
    expect(lockOrder().slice(0, 2)).toEqual(['user', 'staff'])
  })

  it('setStaffStatus (reactivating): the same order', async () => {
    const { db } = fakeDb({
      record: { userId: LOGIN, status: 'inactive', deletedAt: null },
      login: ours(),
    })
    await setStaffStatus(db, RECORD, 'active')
    expect(lockOrder().slice(0, 2)).toEqual(['user', 'staff'])
  })

  it('softDeleteStaff: the login, then the staff record', async () => {
    const { db } = fakeDb({
      record: { userId: LOGIN, status: 'active', deletedAt: null },
      login: { ...OPEN },
    })
    await softDeleteStaff(db, RECORD, ADMIN)
    expect(lockOrder().slice(0, 2)).toEqual(['user', 'staff'])
  })

  it('setSpecialistActive: the login, then the specialist record', async () => {
    const { db } = fakeDb({
      specialist: { userId: LOGIN, isActive: true },
      login: { ...OPEN },
    })
    await setSpecialistActive(db, SPECIALIST, false)
    expect(lockOrder().slice(0, 2)).toEqual(['user', 'specialists'])
  })

  it('a record with no login locks only itself', async () => {
    const { db } = fakeDb({ record: { userId: null, status: 'active', deletedAt: null } })
    await setStaffStatus(db, RECORD, 'inactive')
    expect(lockOrder()).toEqual(['staff'])

    const alone = fakeDb({ specialist: { userId: null, isActive: true } })
    await setSpecialistActive(alone.db, SPECIALIST, false)
    expect(lockOrder()).toEqual(['specialists'])
  })

  it('an unknown record locks nothing and writes nothing', async () => {
    const { db } = fakeDb({})
    expect(await setStaffStatus(db, RECORD, 'inactive')).toBeNull()
    expect(await softDeleteStaff(db, RECORD, ADMIN)).toBeNull()
    expect(locks).toEqual([])
  })

  it('a record whose login changed between the read and the lock: that attempt ends, the new login is locked first, and it succeeds', async () => {
    // The unlocked read said 'login-old'; by the time the record was locked it belonged to LOGIN.
    const { db, login } = fakeDb({
      record: { userId: LOGIN, status: 'active', deletedAt: null },
      login: { ...OPEN },
      peeks: ['login-old'],
    })

    const result = await setStaffStatus(db, RECORD, 'inactive')

    expect(result?.login).toEqual({ state: 'suspended', changed: true, heldBy: 'staff-record' })
    expect(login).toEqual(ours())
    expect(log).toEqual([
      'begin',
      'rollback',
      'begin',
      `update staff {"status":"inactive"}`,
      `update user {"banned":true,"banReason":"${STAFF_DEACTIVATED_BAN_REASON}","banExpires":null}`,
      `revoke phones of ${LOGIN}`,
      `revoke sessions of ${LOGIN}`,
      'commit',
    ])
    // Both attempts took the login before the record.
    expect(lockOrder().slice(0, 4)).toEqual(['user', 'staff', 'user', 'staff'])
  })

  it('a record that moves twice is not chased for ever: it gives up with a sentence and writes nothing', async () => {
    const { db, record } = fakeDb({
      record: { userId: LOGIN, status: 'active', deletedAt: null },
      login: { ...OPEN },
      peeks: ['login-old', 'login-older'],
    })

    await expect(setStaffStatus(db, RECORD, 'inactive')).rejects.toBeInstanceOf(LoginMovedError)

    expect(record?.status).toBe('active')
    expect(log).toEqual(['begin', 'rollback', 'begin', 'rollback'])
  })

  it('the same for a specialist whose login moved', async () => {
    const { db } = fakeDb({
      specialist: { userId: LOGIN, isActive: true },
      login: { ...OPEN },
      peeks: ['login-old'],
    })
    const result = await setSpecialistActive(db, SPECIALIST, false)
    expect(result).toEqual({
      specialistId: SPECIALIST,
      isActive: false,
      loginChanged: true,
      login: { state: 'suspended', changed: true, heldBy: 'specialist' },
    })
    expect(log.slice(0, 3)).toEqual(['begin', 'rollback', 'begin'])
  })
})
