/**
 * The one-off clean-up for logins of staff who were deactivated, suspended or deleted BEFORE
 * "deactivated means deactivated" (Task 4.8) shipped (audit 2, L2-2).
 *
 * From Task 4.8 on, deactivating, suspending or deleting a staff record suspends its login in the
 * same transaction (lib/staff-status.ts). It does nothing for records that were already deactivated:
 * the production database was filled from the legacy snapshot, and password sign-in to the portal
 * and the HR app reads only `user.banned`, so such a person can still sign in. The script
 * `suspend-deactivated-staff-logins` (src/scripts) closes that gap once:
 *
 *   - a DRY RUN by default: counts and staff IDs only, never a name, a number or an e-mail;
 *   - a login whose staff records are ALL inactive, suspended or deleted, and that is not suspended
 *     now, is suspended with `--apply` — exactly what a deactivation does (`cutOffLogin`: the
 *     suspension, the trust of every phone, every session), one transaction per login;
 *   - a login that ALSO has an active, undeleted record (a duplicate, a re-hire) is never touched: it
 *     is listed for an Administrator to decide, because suspending it would lock out someone who is
 *     employed;
 *   - running it again changes nothing.
 *
 * The database is faked: one list of rows (a staff record with its login's suspension), read the way
 * the script reads it. `cutOffLogin` is replaced by a recorder that bans the login in that list.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Row {
  userId: string
  staffId: string
  status: string
  deletedAt: Date | null
  banned: boolean | null
  banExpires: Date | null
  role?: string | null
  roleId?: string | null
}

const world = vi.hoisted(() => ({
  rows: [] as Array<{
    userId: string
    staffId: string
    status: string
    deletedAt: Date | null
    banned: boolean | null
    banExpires: Date | null
    role?: string | null
    roleId?: string | null
  }>,
  /** Transactions and cut-offs, in order. */
  log: [] as string[],
  /** Columns each select asked for. */
  projections: [] as string[][],
  /** A login whose cut-off throws. */
  failFor: null as string | null,
  /** Called once, just before the first transaction opens: a change made in between. */
  beforeFirstTransaction: null as null | (() => void),
}))

vi.mock('../../src/lib/staff-status', () => ({
  cutOffLogin: vi.fn(async (_tx: unknown, userId: string) => {
    if (world.failFor === userId) throw new Error('boom: a database message with Ama Owusu in it')
    world.log.push(`cut off ${userId}`)
    for (const r of world.rows) if (r.userId === userId) r.banned = true
    return { state: 'suspended', changed: true, heldBy: 'staff-record' }
  }),
}))

import { suspendDeactivatedLogins } from '../../src/lib/deactivated-login-cleanup'

const dialect = new PgDialect()

function fakeDb() {
  const read = (where?: import('drizzle-orm').SQL) => {
    // The re-check inside a transaction asks for one login: its id is the first parameter.
    const asked = where ? dialect.sqlToQuery(where).params : []
    const one = asked.length === 1 ? String(asked[0]) : null
    return world.rows.filter((r) => (one ? r.userId === one : true)).map((r) => ({ ...r }))
  }
  const db = {
    select(projection: Record<string, unknown>) {
      world.projections.push(Object.keys(projection).sort())
      let where: import('drizzle-orm').SQL | undefined
      const b = {
        from: () => b,
        innerJoin: () => b,
        where(cond: import('drizzle-orm').SQL) {
          where = cond
          return b
        },
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
          return Promise.resolve(read(where)).then(resolve, reject)
        },
      }
      return b
    },
    async transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
      if (world.beforeFirstTransaction) {
        const change = world.beforeFirstTransaction
        world.beforeFirstTransaction = null
        change()
      }
      world.log.push('begin')
      try {
        const result = await work(db)
        world.log.push('commit')
        return result
      } catch (err) {
        world.log.push('rollback')
        throw err
      }
    },
  }
  return db as never
}

const row = (userId: string, staffId: string, over: Partial<Row> = {}): Row => ({
  userId,
  staffId,
  status: 'inactive',
  deletedAt: null,
  banned: false,
  banExpires: null,
  role: null,
  roleId: null,
  ...over,
})

beforeEach(() => {
  world.rows = []
  world.log = []
  world.projections = []
  world.failFor = null
  world.beforeFirstTransaction = null
})
afterEach(() => vi.clearAllMocks())

describe('a dry run', () => {
  it('lists the logins it would suspend and the ones it would leave, by staff ID, and changes nothing', async () => {
    world.rows = [
      row('u-gone', 'FDM-S010'), // deactivated
      row('u-deleted', 'FDM-S011', { status: 'active', deletedAt: new Date('2026-05-01') }), // deleted
      row('u-suspended', 'FDM-S012', { status: 'suspended' }),
      row('u-both', 'FDM-S020', { status: 'inactive' }), // a login with a dead record…
      row('u-both', 'FDM-S021', { status: 'active' }), // …and a live one
      row('u-fine', 'FDM-S030', { status: 'active' }),
      row('u-banned', 'FDM-S040', { banned: true }), // already suspended
    ]

    const report = await suspendDeactivatedLogins(fakeDb(), { apply: false })

    expect(report.toSuspend.map((l) => l.staffIds)).toEqual([
      ['FDM-S010'],
      ['FDM-S011'],
      ['FDM-S012'],
    ])
    expect(report.leftAlone.map((l) => l.staffIds)).toEqual([['FDM-S020', 'FDM-S021']])
    expect(report.suspended).toBe(0)
    expect(world.log).toEqual([])
  })

  it('reads only ids and flags: no name, no number, no e-mail is selected, so none can be printed', async () => {
    world.rows = [row('u-gone', 'FDM-S010')]
    await suspendDeactivatedLogins(fakeDb(), { apply: false })
    expect(world.projections).toEqual([
      ['banExpires', 'banned', 'deletedAt', 'role', 'roleId', 'staffId', 'status', 'userId'],
    ])
    expect(JSON.stringify(world.projections)).not.toMatch(/name|phone|email/i)
  })

  it('a suspension that has lapsed is not in force: that login is still open and is listed', async () => {
    world.rows = [
      row('u-lapsed', 'FDM-S050', { banned: true, banExpires: new Date(Date.now() - 1000) }),
      row('u-running', 'FDM-S051', { banned: true, banExpires: new Date(Date.now() + 60_000) }),
    ]
    const report = await suspendDeactivatedLogins(fakeDb(), { apply: false })
    expect(report.toSuspend.map((l) => l.staffIds)).toEqual([['FDM-S050']])
  })

  it('nothing to do: empty lists', async () => {
    world.rows = [row('u-fine', 'FDM-S030', { status: 'active' })]
    const report = await suspendDeactivatedLogins(fakeDb(), { apply: false })
    expect(report).toMatchObject({ toSuspend: [], leftAlone: [], suspended: 0, failed: [] })
  })
})

// Final review R1-7: nothing looked at the login's role, so a named Administrator whose staff record
// was set inactive was suspended by `--apply` (every session and trusted phone ended), and the dry
// run listed staff IDs only, so whoever ran it could not tell. An Administrator is never suspended
// here: listed for a person to decide, like a login that also has a live record.
describe('an Administrator’s login is never suspended by the clean-up', () => {
  const ADMINS: Array<[string, Partial<Row>]> = [
    ['an RBAC administrator (roleId)', { roleId: 'admin' }],
    ['a login Better Auth makes an administrator (role)', { role: 'admin' }],
  ]

  it.each(
    ADMINS
  )('%s with only dead records is left alone, listed by staff ID', async (_label, over) => {
    world.rows = [row('u-admin', 'FDM-S001', over), row('u-gone', 'FDM-S010')]

    const report = await suspendDeactivatedLogins(fakeDb(), { apply: false })

    expect(report.toSuspend.map((l) => l.staffIds)).toEqual([['FDM-S010']])
    expect(report.leftAlone.map((l) => l.staffIds)).toEqual([['FDM-S001']])
  })

  it.each(
    ADMINS
  )('%s is not cut off by --apply: no transaction, no session ended', async (_label, over) => {
    world.rows = [row('u-admin', 'FDM-S001', over)]

    const report = await suspendDeactivatedLogins(fakeDb(), { apply: true })

    expect(report.suspended).toBe(0)
    expect(world.log).toEqual([])
    expect(world.rows[0].banned).toBe(false)
    expect(report.leftAlone.map((l) => l.staffIds)).toEqual([['FDM-S001']])
  })

  it('a login promoted to Administrator between the look and its turn is skipped, not suspended', async () => {
    world.rows = [row('u-a', 'FDM-S010'), row('u-b', 'FDM-S011')]
    world.beforeFirstTransaction = () => {
      const r = world.rows.find((x) => x.userId === 'u-a')
      if (r) r.roleId = 'admin'
    }

    const report = await suspendDeactivatedLogins(fakeDb(), { apply: true })

    expect(report.suspended).toBe(1)
    expect(report.skipped).toBe(1)
    expect(world.rows.find((r) => r.userId === 'u-a')?.banned).toBe(false)
  })

  it('any other role is suspended as before', async () => {
    world.rows = [row('u-doc', 'FDM-S002', { roleId: 'doctor' }), row('u-none', 'FDM-S003')]

    const report = await suspendDeactivatedLogins(fakeDb(), { apply: true })

    expect(report.suspended).toBe(2)
    expect(report.leftAlone).toEqual([])
  })
})

describe('--apply', () => {
  it('suspends each login in its own transaction, exactly as a deactivation does, and leaves the others alone', async () => {
    world.rows = [
      row('u-gone', 'FDM-S010'),
      row('u-deleted', 'FDM-S011', { status: 'active', deletedAt: new Date('2026-05-01') }),
      row('u-both', 'FDM-S020', { status: 'inactive' }),
      row('u-both', 'FDM-S021', { status: 'active' }),
    ]

    const report = await suspendDeactivatedLogins(fakeDb(), { apply: true })

    expect(report.suspended).toBe(2)
    expect(world.log).toEqual([
      'begin',
      'cut off u-gone',
      'commit',
      'begin',
      'cut off u-deleted',
      'commit',
    ])
    // The login that also has a live record is untouched, and still listed for a decision.
    expect(world.rows.find((r) => r.userId === 'u-both')?.banned).toBe(false)
    expect(report.leftAlone.map((l) => l.staffIds)).toEqual([['FDM-S020', 'FDM-S021']])
  })

  it('running it again changes nothing', async () => {
    world.rows = [row('u-gone', 'FDM-S010'), row('u-gone2', 'FDM-S011', { status: 'suspended' })]
    await suspendDeactivatedLogins(fakeDb(), { apply: true })
    world.log = []

    const again = await suspendDeactivatedLogins(fakeDb(), { apply: true })

    expect(again).toMatchObject({ toSuspend: [], suspended: 0, failed: [] })
    expect(world.log).toEqual([])
  })

  it('a record reactivated between the look and the login’s turn is not suspended', async () => {
    world.rows = [row('u-a', 'FDM-S010'), row('u-b', 'FDM-S011')]
    // Just before the first login's transaction opens, an Administrator reactivates its record.
    world.beforeFirstTransaction = () => {
      const r = world.rows.find((x) => x.userId === 'u-a')
      if (r) r.status = 'active'
    }

    const report = await suspendDeactivatedLogins(fakeDb(), { apply: true })

    expect(report.suspended).toBe(1)
    expect(report.skipped).toBe(1)
    expect(world.rows.find((r) => r.userId === 'u-a')?.banned).toBe(false)
    expect(world.rows.find((r) => r.userId === 'u-b')?.banned).toBe(true)
  })

  it('one login failing does not stop the others, and the report names it by staff ID only', async () => {
    world.rows = [row('u-a', 'FDM-S010'), row('u-b', 'FDM-S011'), row('u-c', 'FDM-S012')]
    world.failFor = 'u-b'

    const report = await suspendDeactivatedLogins(fakeDb(), { apply: true })

    expect(report.suspended).toBe(2)
    expect(report.failed).toEqual([{ staffIds: ['FDM-S011'], reason: 'Error' }])
    expect(world.log).toEqual([
      'begin',
      'cut off u-a',
      'commit',
      'begin',
      'rollback',
      'begin',
      'cut off u-c',
      'commit',
    ])
    // The database's own message, which may carry a person's name, is not in the report.
    expect(JSON.stringify(report)).not.toContain('Ama Owusu')
    expect(JSON.stringify(report)).not.toContain('boom')
  })

  it('the report holds staff IDs and counts, never an internal login id', async () => {
    world.rows = [row('login-secret-1', 'FDM-S010')]
    const report = await suspendDeactivatedLogins(fakeDb(), { apply: true })
    expect(JSON.stringify(report)).not.toContain('login-secret-1')
  })
})
