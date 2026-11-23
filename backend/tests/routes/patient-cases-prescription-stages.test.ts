/**
 * Task 8.16 (P2-18) — the two prescription-stage lists carry what a printed prescription needs.
 *
 *   GET /api/patient-cases/patient/:patientId/prescription-stages   (the patient's own tab)
 *   GET /api/patient-cases/prescription-stages/all                  (the clinic-wide list)
 *
 * The paper names the patient (name, age, printed ID), the doctor who WROTE the stage and that doctor's
 * registration number. The per-patient list had no patient object at all (the screen invented one), and
 * neither list had a prescriber. Both now answer
 *
 *   patient:    { id, name, patientId, dateOfBirth }
 *   prescriber: { name, registrationNumber }
 *
 * from the stage's own row: two scalar subselects on `specialists`, never a join of it (one stage stays
 * one row) and never the specialist row (the TIN, the commission and the payout details stay where
 * they are). DB-free: a fake database answers canned rows and records what it was asked. The same
 * endpoints against real rows are in tests/integration/prescription-stages.test.ts.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
}))
vi.mock('../../src/db', () => ({ getDb: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
// Who is signed in is the READER: a receptionist, who is not the doctor who wrote the stage.
vi.mock('../../src/rbac/middleware/verifySession', () => ({
  verifySession:
    () => async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
      c.set('user', {
        id: 'reader-1',
        email: 'r@clinic.test',
        name: 'Reader',
        roleId: 'receptionist',
      })
      await next()
    },
}))
vi.mock('../../src/rbac/middleware/checkPermission', () => ({
  checkPermission: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))

import { getDb } from '../../src/db'
import { prescriberRegistrationNumber, prescriberSpecialistName } from '../../src/lib/prescriber'
import { patientCasesApp } from '../../src/routes/patient-cases'

const app = new Hono<HonoEnv>().route('/api/patient-cases', patientCasesApp)
const PATIENT_ID = '99999999-2222-4333-8444-555555555555'

/** What a fake select was asked: the field map, the tables joined, the WHERE, the paging. */
interface Asked {
  fields: Record<string, unknown>
  from: string
  joins: string[]
  where: unknown
  limit?: number
  offset?: number
}
let asked: Asked

/** A fake database whose one query answers `rows`. The tables are named as Drizzle names them (aliases by alias). */
function withRows(rows: Array<Record<string, unknown>>) {
  const nameOf = (t: unknown) =>
    ((t as Record<symbol, string>)[Symbol.for('drizzle:Name')] ?? String(t)) as string
  vi.mocked(getDb).mockReturnValue({
    select(fields: Record<string, unknown>) {
      asked = { fields, from: '', joins: [], where: undefined }
      const b = {
        from: (t: unknown) => {
          asked.from = nameOf(t)
          return b
        },
        innerJoin: (t: unknown) => {
          asked.joins.push(`inner:${nameOf(t)}`)
          return b
        },
        leftJoin: (t: unknown) => {
          asked.joins.push(`left:${nameOf(t)}`)
          return b
        },
        where: (cond: unknown) => {
          asked.where = cond
          return b
        },
        orderBy: () => b,
        limit: (n: number) => {
          asked.limit = n
          return b
        },
        offset: (n: number) => {
          asked.offset = n
          return b
        },
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then: (resolve: (v: unknown[]) => unknown) => Promise.resolve(rows).then(resolve),
      }
      return b
    },
  } as never)
}

/** A stage row as the select answers it, WITH columns the endpoint must never pass on. */
function stageRow(over: Record<string, unknown> = {}) {
  return {
    id: 'stage-1',
    data: { medications: [{ medication: 'Amoxicillin 500mg', quantity: 21 }] },
    createdAt: new Date('2026-11-10T09:05:00Z'),
    caseId: 'case-1',
    caseNumber: 'CASE-00001',
    patientId: PATIENT_ID,
    patientName: 'Ama Mensah',
    patientPublicId: 'DD-0001',
    patientDob: new Date('2016-11-10T00:00:00Z'),
    createdByName: 'Efua M.',
    createdByRoleId: 'doctor',
    prescriberName: 'Efua Mensah',
    prescriberRegistrationNumber: 'MDC/12345',
    // Never selected by the endpoint, and never answered even if a row carried them:
    tin: 'C0012345678',
    defaultCommissionRate: 40,
    payoutAccountDetails: { number: '0244000111' },
    ...over,
  }
}

const get = (path: string) => app.request(`/api/patient-cases${path}`)
// biome-ignore lint/suspicious/noExplicitAny: a test reads a JSON body of a shape it asserts as it goes
const json = async (res: Response) => (await res.json()) as Record<string, any>

afterEach(() => vi.clearAllMocks())

const PER_PATIENT = `/patient/${PATIENT_ID}/prescription-stages`
const ALL = '/prescription-stages/all'

/** The keys both endpoints select, the one place the answer's shape starts. */
const SELECTED_KEYS = [
  'id',
  'data',
  'createdAt',
  'caseId',
  'caseNumber',
  'patientId',
  'patientName',
  'patientPublicId',
  'patientDob',
  'createdByName',
  'createdByRoleId',
  'prescriberName',
  'prescriberRegistrationNumber',
]

describe.each([
  ['the patient’s own list', PER_PATIENT],
  ['the clinic-wide list', ALL],
])('%s', (_name, path) => {
  it('answers each stage with the patient and the prescriber, and nothing else of either', async () => {
    withRows([stageRow()])

    const res = await get(path)

    expect(res.status).toBe(200)
    const body = await json(res)
    // `toEqual` on the whole row pins the exact keys: no TIN, no commission, no payout details, no role.
    expect(body.data).toEqual([
      {
        id: 'stage-1',
        data: { medications: [{ medication: 'Amoxicillin 500mg', quantity: 21 }] },
        createdAt: '2026-11-10T09:05:00.000Z',
        caseId: 'case-1',
        caseNumber: 'CASE-00001',
        patient: {
          id: PATIENT_ID,
          name: 'Ama Mensah',
          patientId: 'DD-0001',
          dateOfBirth: '2016-11-10T00:00:00.000Z',
        },
        createdByName: 'Efua M.',
        prescriber: { name: 'Dr. Efua Mensah', registrationNumber: 'MDC/12345' },
      },
    ])
    expect(JSON.stringify(body)).not.toMatch(/C0012345678|payoutAccountDetails|defaultCommission/)
  })

  it('selects named columns and the two prescriber subselects: never the specialist row', async () => {
    withRows([])

    await get(path)

    expect(Object.keys(asked.fields).sort()).toEqual([...SELECTED_KEYS].sort())
    expect(asked.fields.prescriberName).toBe(prescriberSpecialistName)
    expect(asked.fields.prescriberRegistrationNumber).toBe(prescriberRegistrationNumber)
    // No field is a column of specialists or doctors: they enter only through the subselects.
    for (const [key, field] of Object.entries(asked.fields)) {
      const table = (field as { table?: Record<symbol, string> }).table
      const tableName = table?.[Symbol.for('drizzle:Name')]
      expect(['specialists', 'doctors'], key).not.toContain(tableName)
    }
  })

  it('does not join specialists or doctors, so a stage cannot become several rows', async () => {
    withRows([])

    await get(path)

    const joined = asked.joins.map((j) => j.split(':')[1])
    expect(joined).not.toContain('specialists')
    expect(joined).not.toContain('doctors')
    // The author's login is joined once, by alias, for the name and the role.
    expect(asked.joins.filter((j) => j.endsWith('created_by_user'))).toHaveLength(1)
  })

  it('a doctor with no number answers null: not an empty text, not the word null', async () => {
    for (const none of [null, '', '   ']) {
      withRows([stageRow({ prescriberRegistrationNumber: none })])

      const body = await json(await get(path))

      expect(body.data[0].prescriber.registrationNumber).toBeNull()
    }
  })

  it('names the doctor who wrote the stage, not the person reading it', async () => {
    withRows([stageRow({ prescriberName: 'Efua Mensah' })])

    const body = await json(await get(path))

    // The reader is `reader-1`, a receptionist: the prescriber is the stage's author.
    expect(body.data[0].prescriber.name).toBe('Dr. Efua Mensah')
    expect(body.data[0].prescriber.name).not.toMatch(/Reader/)
    // And the subselects take nothing from the request: no bound value of theirs is the reader's.
    const dialect = new PgDialect()
    for (const fragment of [prescriberSpecialistName, prescriberRegistrationNumber]) {
      expect(dialect.sqlToQuery(fragment).params).toEqual([])
    }
    const where = dialect.sqlToQuery(asked.where as Parameters<PgDialect['sqlToQuery']>[0])
    expect(where.params).not.toContain('reader-1')
  })

  it('a stage whose author’s login is gone answers a prescriber with no name and no number', async () => {
    withRows([
      stageRow({
        prescriberName: null,
        prescriberRegistrationNumber: null,
        createdByName: null,
        createdByRoleId: null,
      }),
    ])

    const body = await json(await get(path))

    expect(body.data[0].prescriber).toEqual({ name: null, registrationNumber: null })
    expect(body.data[0].createdByName).toBeNull()
  })

  it('only the prescription stages, not deleted, of cases not deleted', async () => {
    withRows([])

    await get(path)

    const where = new PgDialect().sqlToQuery(asked.where as Parameters<PgDialect['sqlToQuery']>[0])
    expect(where.params).toContain('prescription')
    expect(where.sql).toMatch(/"deletedAt" is null/)
  })
})

describe('the patient’s own list', () => {
  it('is for the patient named in the address', async () => {
    withRows([])

    await get(PER_PATIENT)

    const where = new PgDialect().sqlToQuery(asked.where as Parameters<PgDialect['sqlToQuery']>[0])
    expect(where.params).toContain(PATIENT_ID)
    expect(asked.from).toBe('case_stages')
    // The patient comes from the case's own patient, one row each, so the screen no longer invents one.
    expect(asked.joins).toContain('inner:patients')
  })
})

describe('the clinic-wide list', () => {
  it('keeps its paging and its answer’s page and limit', async () => {
    withRows([stageRow()])

    const body = await json(await get(`${ALL}?page=3&limit=10`))

    expect(asked.limit).toBe(10)
    expect(asked.offset).toBe(20)
    expect(body.page).toBe(3)
    expect(body.limit).toBe(10)
  })

  it('still caps a page at 100', async () => {
    withRows([])

    await get(`${ALL}?limit=500`)

    expect(asked.limit).toBe(100)
  })

  it('reads the patient through the alias it searches by name, once', async () => {
    withRows([])

    await get(`${ALL}?search=ama`)

    expect(asked.joins.filter((j) => j.endsWith(':p'))).toHaveLength(1)
  })
})
