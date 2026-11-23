/**
 * `findActiveStaffByPhone` (lib/staff-phone.ts) reads the database for ONE number, not for everyone
 * (audit 2, L2-10).
 *
 * It used to select every active staff record joined to its login — full rows, about 2.6 MB at 4 000
 * staff — and compare the phone in JavaScript, on each request to the two unauthenticated
 * forgot-password routes: 175 to 230 ms of work for anybody who asked, before any throttle (the
 * per-person throttle only applies to a number that matches a person). It now asks the database for
 * the records whose number normalises to the one asked about, reads a few narrow columns of those,
 * and loads the full rows only for the ONE match.
 *
 * What it answers does not change: an inactive, suspended or deleted record, a record with no login,
 * an unknown number and a number two records share are all "nobody" (null). The status, the deletion
 * and the number are checked on what comes back as well as in the query, so a change to the query
 * can never let an inactive record answer. The SQL itself runs against Postgres in
 * tests/integration/staff-deactivation.test.ts and in the fix report's scratch-database comparison.
 */
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/logger', () => ({ logError: vi.fn() }))

import { logError } from '../../src/lib/logger'
import { findActiveStaffByPhone } from '../../src/lib/staff-phone'
import { formatPhoneNumber } from '../../src/lib/utils/phone'

const dialect = new PgDialect()

interface Candidate {
  id: string
  staffId: string
  phone: string | null
  userId: string | null
  status: string
  deletedAt: Date | null
}

/** What the fake sees: each select's columns, and the WHERE of the first one as SQL. */
const seen = {
  projections: [] as string[][],
  where: null as SQL | null,
  limits: [] as number[],
}

/**
 * The fake answers the narrow read with `candidates` (it does not run the WHERE: the SQL is looked
 * at as text, and the checks made on the rows are tested with rows the WHERE would have left out),
 * and the full read with the row of the id it is asked for.
 */
function fakeDb(candidates: Candidate[], full: Record<string, { staff: object; user: object }>) {
  let lastWhere: SQL | null = null
  return {
    select(projection: Record<string, unknown>) {
      const columns = Object.keys(projection).sort()
      seen.projections.push(columns)
      const narrow = !columns.includes('staff')
      const b = {
        from: () => b,
        innerJoin: () => b,
        where(cond: SQL) {
          lastWhere = cond
          if (narrow && seen.where === null) seen.where = cond
          return b
        },
        orderBy: () => b,
        limit(n: number) {
          seen.limits.push(n)
          return b
        },
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
          if (narrow) return Promise.resolve(candidates).then(resolve, reject)
          const { params } = dialect.sqlToQuery(lastWhere as SQL)
          const hit = full[String(params[0])]
          return Promise.resolve(hit ? [hit] : []).then(resolve, reject)
        },
      }
      return b
    },
  } as never
}

const candidate = (over: Partial<Candidate> = {}): Candidate => ({
  id: 'staff-1',
  staffId: 'FDM-S001',
  phone: '024 123 4567',
  userId: 'login-1',
  status: 'active',
  deletedAt: null,
  ...over,
})
const fullRow = (c: Candidate) => ({
  staff: {
    id: c.id,
    staffId: c.staffId,
    phone: c.phone,
    userId: c.userId,
    status: c.status,
    deletedAt: c.deletedAt,
  },
  user: { id: c.userId, name: 'Ama' },
})

const NUMBER = formatPhoneNumber('0241234567') // 233241234567

afterEach(() => {
  vi.clearAllMocks()
  seen.projections = []
  seen.where = null
  seen.limits = []
})

describe('findActiveStaffByPhone — what it asks the database', () => {
  it('reads narrow columns first, filtered in SQL on the normalised number, and the full row only for the match', async () => {
    const c = candidate()
    const db = fakeDb([c], { [c.id]: fullRow(c) })

    const found = await findActiveStaffByPhone(db, NUMBER)

    expect(found?.staff).toMatchObject({ id: 'staff-1' })
    expect(found?.user).toMatchObject({ id: 'login-1' })
    // The first read: a handful of small columns, no full rows and no login.
    expect(seen.projections[0]).toEqual(['deletedAt', 'id', 'phone', 'staffId', 'status', 'userId'])
    // The second: the full staff row and its login, for one id.
    expect(seen.projections[1]).toEqual(['staff', 'user'])
    expect(seen.projections).toHaveLength(2)
  })

  it('the WHERE filters on status, deletion, a login and the number written the way formatPhoneNumber writes it', async () => {
    const c = candidate()
    await findActiveStaffByPhone(fakeDb([c], { [c.id]: fullRow(c) }), NUMBER)

    const { sql, params } = dialect.sqlToQuery(seen.where as SQL)
    expect(sql).toContain('"staff"."status" = $')
    expect(sql).toContain('"staff"."deletedAt" is null')
    expect(sql).toContain('"staff"."userId" is not null')
    // The same steps as formatPhoneNumber: keep the digits; a country-code prefix stays; a leading
    // 0 becomes the code; anything else gets it in front.
    expect(sql).toContain(`regexp_replace("staff"."phone", '[^0-9]', '', 'g')`)
    expect(sql).toMatch(
      /CASE WHEN .* LIKE \$\d+ THEN .* WHEN .* LIKE '0%' THEN \$\d+ \|\| substr\(.*, 2\) ELSE \$\d+ \|\| .* END = \$\d+/
    )
    expect(params).toContain('active')
    expect(params).toContain('233%')
    expect(params).toContain(NUMBER)
  })

  it('no record with that number: null, after the one narrow read', async () => {
    const db = fakeDb([], {})
    expect(await findActiveStaffByPhone(db, NUMBER)).toBeNull()
    expect(seen.projections).toHaveLength(1)
  })

  it('an empty number is nobody and asks nothing', async () => {
    const db = fakeDb([candidate()], {})
    expect(await findActiveStaffByPhone(db, '')).toBeNull()
    expect(seen.projections).toEqual([])
  })
})

describe('findActiveStaffByPhone — who answers', () => {
  const answers = async (c: Candidate, number = NUMBER) =>
    findActiveStaffByPhone(fakeDb([c], { [c.id]: fullRow(c) }), number)

  it('an active record with a login, whatever way its number is written', async () => {
    for (const phone of [
      '0241234567',
      '024 123 4567',
      '+233 24 123 4567',
      '233241234567',
      '(024) 123-4567',
      '241234567',
    ]) {
      expect((await answers(candidate({ phone })))?.staff, phone).toMatchObject({ id: 'staff-1' })
    }
  })

  it.each([
    ['inactive', { status: 'inactive' }],
    ['suspended', { status: 'suspended' }],
    ['deleted', { deletedAt: new Date('2026-10-01T09:00:00Z') }],
    ['with no login', { userId: null }],
    ['with another number', { phone: '0551234567' }],
    ['with no number', { phone: null }],
  ])('a record %s is nobody, even if the database handed it back', async (_label, over) => {
    expect(await answers(candidate(over as Partial<Candidate>))).toBeNull()
  })

  it('a number two records share is nobody; the staff ids go to the log, not the answer', async () => {
    const a = candidate({ id: 'a', staffId: 'FDM-S001', userId: 'login-a' })
    const b = candidate({ id: 'b', staffId: 'FDM-S002', userId: 'login-b' })
    const db = fakeDb([a, b], { a: fullRow(a), b: fullRow(b) })

    expect(await findActiveStaffByPhone(db, NUMBER)).toBeNull()

    expect(logError).toHaveBeenCalledTimes(1)
    expect(vi.mocked(logError).mock.calls[0][1]).toMatchObject({
      phoneSuffix: '4567',
      staffIds: ['FDM-S001', 'FDM-S002'],
    })
    // No full row was loaded for anyone.
    expect(seen.projections).toHaveLength(1)
  })

  it('a record the database handed back with another number does not make this number ambiguous', async () => {
    // The WHERE keeps such a record out; if it ever let one in, the number must still answer for the
    // one record that has it rather than be refused as shared.
    const mine = candidate({ id: 'a', staffId: 'FDM-S001', userId: 'login-a' })
    const other = candidate({
      id: 'b',
      staffId: 'FDM-S002',
      userId: 'login-b',
      phone: '0551234567',
    })
    const db = fakeDb([mine, other], { a: fullRow(mine), b: fullRow(other) })

    expect((await findActiveStaffByPhone(db, NUMBER))?.staff).toMatchObject({ id: 'a' })
    expect(logError).not.toHaveBeenCalled()
  })

  it('a record that changed between the two reads is nobody (the full row no longer answers)', async () => {
    const c = candidate()
    const changed = fullRow({ ...c, status: 'inactive' })
    const db = fakeDb([c], { [c.id]: changed })
    expect(await findActiveStaffByPhone(db, NUMBER)).toBeNull()

    const gone = fakeDb([c], {})
    expect(await findActiveStaffByPhone(gone, NUMBER)).toBeNull()
  })
})
