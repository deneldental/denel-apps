/**
 * Which number a CRM audience row carries (final review R3a-02).
 *
 * Every text to a patient picks its number with `contactPhoneOf` (lib/patient-contact.ts): the
 * guardian's for a child who has one, else the patient's own. The audience builder
 * (`POST /api/crm/audience`, `resolveAudience`) and the three campaign lists (`/follow-ups`,
 * `/recare-due`, `/birthdays`) still selected only `patients.phone`, so a child whose own number the
 * Edit sheet cleared was a recipient with a blank number, and the Bulk SMS tab counted the child as
 * a patient who would be texted. Now:
 *
 *   - the audience carries the contact number, drops a patient with nobody to text, and says how
 *     many it left out (`leftOutNoPhone`), so `count` is the people who can actually be texted;
 *   - the three campaign lists carry the contact number too (they stay lists of rows a person
 *     works through, so a row with no number is still listed, with an empty number, and the screen
 *     says so when it is sent).
 *
 * The database is a fake that answers one list of patient rows, whatever the query.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  projections: [] as string[][],
  /** The condition of every `where(…)` asked, in order (a subquery's first, the query's own last). */
  wheres: [] as unknown[],
}))

vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => fakeDb()),
}))

function fakeDb() {
  const query = (projection: Record<string, unknown>) => {
    state.projections.push(Object.keys(projection).sort())
    const b: Record<string, unknown> = {
      from: () => b,
      innerJoin: () => b,
      where: (condition: unknown) => {
        state.wheres.push(condition)
        return b
      },
      orderBy: () => b,
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then: (resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve(state.rows).then(resolve, reject),
    }
    return b
  }
  return { select: query } as unknown as DB
}

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { crmApp, resolveAudience } from '../../src/routes/crm'

const app = new Hono<HonoEnv>().route('/api/crm', crmApp)
const USER = { id: 'u-1', email: 'u@x.test', name: 'U', role: null, roleId: 'receptionist' }

const ADULT = {
  id: 'p-1',
  name: 'Ama Mensah',
  phone: '0240000001',
  isChild: false,
  guardianPhone: null,
}
const CHILD_VIA_GUARDIAN = {
  id: 'p-2',
  name: 'Kofi Mensah',
  phone: null,
  isChild: true,
  guardianPhone: ' 0200000002 ',
}
const CHILD_BOTH = {
  id: 'p-3',
  name: 'Esi Mensah',
  phone: '0240000003',
  isChild: true,
  guardianPhone: '0200000003',
}
const NOBODY = { id: 'p-4', name: 'Yaw Boateng', phone: '   ', isChild: false, guardianPhone: null }
const CHILD_NOBODY = {
  id: 'p-5',
  name: 'Efua Boateng',
  phone: null,
  isChild: true,
  guardianPhone: null,
}

beforeEach(() => {
  state.rows = []
  state.projections = []
  state.wheres = []
  vi.mocked(getCurrentUser).mockResolvedValue(USER as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})
afterEach(() => vi.clearAllMocks())

describe('the audience builder carries the number a text is sent to', () => {
  it('a child is reached through the guardian, a child with both numbers too, an adult on their own', async () => {
    state.rows = [ADULT, CHILD_VIA_GUARDIAN, CHILD_BOTH]

    const result = await resolveAudience(fakeDb(), {})

    expect(result.recipients).toEqual([
      { patientId: 'p-1', patientName: 'Ama Mensah', phone: '0240000001' },
      { patientId: 'p-2', patientName: 'Kofi Mensah', phone: '0200000002' },
      { patientId: 'p-3', patientName: 'Esi Mensah', phone: '0200000003' },
    ])
    expect(result.count).toBe(3)
    expect(result.leftOutNoPhone).toBe(0)
  })

  it('a patient with nobody to text is left out, and counted as left out — never a blank recipient', async () => {
    state.rows = [ADULT, NOBODY, CHILD_NOBODY, CHILD_VIA_GUARDIAN]

    const result = await resolveAudience(fakeDb(), {})

    expect(result.recipients.map((r) => r.patientId)).toEqual(['p-1', 'p-2'])
    expect(result.recipients.every((r) => r.phone !== '')).toBe(true)
    expect(result.count).toBe(2)
    expect(result.leftOutNoPhone).toBe(2)
  })

  it('reads the columns the rule needs', async () => {
    await resolveAudience(fakeDb(), {})

    expect(state.projections[0]).toEqual(['guardianPhone', 'id', 'isChild', 'name', 'phone'])
  })

  it('the route answers the same, with the count of the people left out', async () => {
    state.rows = [ADULT, NOBODY]

    const res = await app.request('/api/crm/audience', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })

    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      data: { count: number; leftOutNoPhone: number; recipients: unknown[] }
    }
    expect(body.data).toMatchObject({ count: 1, leftOutNoPhone: 1 })
    expect(body.data.recipients).toHaveLength(1)
  })
})

describe('the three campaign lists carry the contact number too', () => {
  const listRows = (extra: Record<string, unknown>) => [
    { id: 'row-1', patientId: 'p-1', patientName: 'Ama Mensah', ...ADULT_FIELDS, ...extra },
  ]
  const ADULT_FIELDS = { phone: '0240000001', isChild: false, guardianPhone: null }

  async function listOf(path: string) {
    const res = await app.request(`/api/crm/${path}`)
    expect(res.status).toBe(200)
    return ((await res.json()) as { data: Array<{ patientId: string; phone: string }> }).data
  }

  it.each([
    ['follow-ups', { completedAt: new Date('2026-10-28T10:00:00Z') }],
    ['recare-due', { nextAlertDate: new Date('2026-11-10T10:00:00Z') }],
  ])('/%s: a child shows the guardian’s number, a patient with none an empty one', async (path, extra) => {
    state.rows = [
      ...listRows(extra),
      {
        id: 'row-2',
        patientId: 'p-2',
        patientName: 'Kofi Mensah',
        phone: null,
        isChild: true,
        guardianPhone: ' 0200000002 ',
        ...extra,
      },
      {
        id: 'row-3',
        patientId: 'p-5',
        patientName: 'Efua Boateng',
        phone: null,
        isChild: true,
        guardianPhone: null,
        ...extra,
      },
    ]

    const data = await listOf(path)

    expect(data.map((r) => [r.patientId, r.phone])).toEqual([
      ['p-1', '0240000001'],
      ['p-2', '0200000002'],
      ['p-5', ''],
    ])
    expect(state.projections[0]).toContain('guardianPhone')
    expect(state.projections[0]).toContain('isChild')
  })

  it('/birthdays: a child shows the guardian’s number, a patient with none an empty one', async () => {
    state.rows = [
      {
        id: 'p-1',
        name: 'Ama Mensah',
        phone: '0240000001',
        isChild: false,
        guardianPhone: null,
        dob: null,
      },
      {
        id: 'p-2',
        name: 'Kofi Mensah',
        phone: null,
        isChild: true,
        guardianPhone: '0200000002',
        dob: null,
      },
      {
        id: 'p-5',
        name: 'Efua Boateng',
        phone: null,
        isChild: true,
        guardianPhone: null,
        dob: null,
      },
    ]

    const res = await app.request('/api/crm/birthdays')
    const data = ((await res.json()) as { data: Array<{ patientId: string; phone: string }> }).data

    expect(data.map((r) => [r.patientId, r.phone])).toEqual([
      ['p-1', '0240000001'],
      ['p-2', '0200000002'],
      ['p-5', ''],
    ])
    expect(state.projections[0]).toContain('guardianPhone')
    expect(state.projections[0]).toContain('isChild')
  })
})

// Task 8.12 (P2-32): an archived patient is left out of every outreach audience, exactly as one who
// asked not to be contacted is. The fake database cannot evaluate a condition, so the test reads the
// SQL each `where(…)` was handed, the way `sms-do-not-contact.test.ts` does, and what the two flags
// are asked to be. The same condition is run against a real Postgres in
// tests/integration/admin-v1-crm-audience.test.ts.
describe('who may be texted: the audience and the three lists leave out archived patients too', () => {
  /** What a condition asks the two flags of the patients table to be (undefined = not asked). */
  function flagsAsked(condition: unknown) {
    const { sql, params } = new PgDialect().sqlToQuery(condition as never)
    const flagOf = (column: string) => {
      const marker = `"patients"."${column}" = $`
      const at = sql.indexOf(marker)
      return at < 0 ? undefined : params[Number.parseInt(sql.slice(at + marker.length), 10) - 1]
    }
    return { archived: flagOf('archived'), doNotContact: flagOf('doNotContact') }
  }
  const ASKED = { archived: false, doNotContact: false }

  it('resolveAudience and the three lists ask archived = false', async () => {
    await resolveAudience(fakeDb(), {})
    expect(state.wheres.map(flagsAsked)).toEqual([ASKED])

    for (const path of ['follow-ups', 'recare-due', 'birthdays']) {
      state.wheres = []
      const res = await app.request(`/api/crm/${path}`)
      expect(res.status, path).toBe(200)
      expect(state.wheres.map(flagsAsked), `/${path}`).toEqual([ASKED])
    }
  })

  it('the audience asks it whatever filters are given', async () => {
    const uuid = '11111111-1111-4111-8111-111111111111'
    for (const filters of [
      { segment: 'all' as const },
      { tagIds: [uuid] },
      { treatmentTypeId: uuid },
      { segment: 'follow_up' as const },
      { segment: 'recare' as const },
      { segment: 'birthday' as const },
      { segment: 'recare' as const, tagIds: [uuid], treatmentTypeId: uuid },
    ]) {
      state.wheres = []
      await resolveAudience(fakeDb(), filters)
      // The query's own condition is the last one asked (a subquery's comes first).
      expect(flagsAsked(state.wheres[state.wheres.length - 1]), JSON.stringify(filters)).toEqual(
        ASKED
      )
    }
  })
})

// Final-fix V-11 (V-10's follow-up): an online booking's one-time patient has a phone and the placeholder
// date of birth 1900-01-01, so on the day the Birthdays window starts at 1 January the CRM list and the
// Bulk SMS audience (which a person sends from) offered every one of them. Both ask for a real date of
// birth too now (`hasRealBirthdayWhere`, `lib/patient-birthday.ts`: the year after 1900). The fake cannot
// evaluate a condition, so the SQL is read; the same rule runs against a real Postgres in
// tests/integration/birthday-placeholder-dob.test.ts.
describe('the Birthdays list and the birthday segment skip a placeholder date of birth (V-11)', () => {
  const render = (condition: unknown) => new PgDialect().sqlToQuery(condition as never)

  it('GET /api/crm/birthdays asks for a real date of birth, inside the same window and for the same patients', async () => {
    const res = await app.request('/api/crm/birthdays')

    expect(res.status).toBe(200)
    const { sql, params } = render(state.wheres[0])
    expect(sql).toContain('EXTRACT(YEAR FROM "patients"."dob") > $')
    expect(params).toContain(1900)
    // Unchanged: the seven-day window and the two flags.
    expect(sql).toContain(`TO_CHAR("patients"."dob", 'MMDD') BETWEEN`)
    expect(sql).toContain('"patients"."doNotContact" = $')
    expect(sql).toContain('"patients"."archived" = $')
  })

  it('the audience asks it for the birthday segment, with the window and the flags, and for no other segment', async () => {
    for (const [segment, isBirthday] of [
      ['birthday', true],
      ['follow_up', false],
      ['recare', false],
      ['all', false],
    ] as const) {
      state.wheres = []

      await resolveAudience(fakeDb(), { segment })

      // The query's own condition is the last one asked (a subquery's comes first).
      const { sql, params } = render(state.wheres[state.wheres.length - 1])
      expect(sql.includes('EXTRACT(YEAR FROM "patients"."dob") > $'), segment).toBe(isBirthday)
      expect(params.includes(1900), segment).toBe(isBirthday)
      expect(sql.includes(`TO_CHAR("patients"."dob", 'MMDD') BETWEEN`), segment).toBe(isBirthday)
      // The flags are asked whatever the segment.
      expect(sql, segment).toContain('"patients"."archived" = $')
    }
  })
})
