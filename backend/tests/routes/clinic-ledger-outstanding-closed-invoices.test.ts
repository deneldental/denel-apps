/**
 * Task 8.22-D, D-2 (P2-213) and its fix round (I-2) — "Outstanding Invoices" lists only invoices that are owed
 * (DB-free).
 *
 * Finance -> Payments & Ledger -> Outstanding Invoices listed a VOID invoice (INV-2026-00006, its balance in
 * red): `GET /api/clinic-ledger/outstanding` asked for every invoice whose status was not `paid` or `waived`
 * and whose balance was above zero, and a void or a written-off invoice keeps its amount. The first fix added
 * `void` and `written_off` to that deny-list; the review found a DRAFT estimate (a doctor's unconfirmed
 * estimate, nothing posted to receivables) still passed it.
 *
 * The rule is now the ALLOW-LIST the rest of the codebase already uses for "outstanding" (the patient ledger,
 * the statements, the payment-confirmation text): `lib/outstanding-invoice-statuses.ts`, one list for every
 * reader. The list, the count the answer carries (`total`) AND `/summary` (the figure and the aging buckets)
 * all use it, so the routes cannot drift apart.
 *
 * The database is a stand-in (tests/routes/_archived-recording-db.ts): it answers every read with nothing (or
 * what a test put in `seen`) and REMEMBERS THE CONDITION of each, so the SQL the route asked and the values it
 * bound are read exactly. The stand-in's `select(fields)` is wrapped here to keep the SELECT list too, where
 * `/summary` keeps its `totalOutstanding` filter.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'
import type { HonoEnv } from '../../src/lib/types'

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
  isSelfHealEnabled: () => false,
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => withSelectFields(fakeDb())) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(), recordDiffAudit: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { clinicLedgerApp } from '../../src/routes/clinic-ledger'
import { fakeDb, resetSeen, seen } from './_archived-recording-db'

const app = new Hono<HonoEnv>().route('/api/clinic-ledger', clinicLedgerApp)

/** The `select({ ... })` field lists the routes asked for, in order (the stand-in keeps only the conditions). */
const selectedFields: Array<Record<string, unknown> | undefined> = []
function withSelectFields(db: DB): DB {
  const target = db as unknown as { select: (fields?: unknown) => unknown }
  const original = target.select.bind(target)
  target.select = (fields) => {
    selectedFields.push(fields as Record<string, unknown> | undefined)
    return original(fields)
  }
  return db
}

beforeEach(() => {
  resetSeen()
  selectedFields.length = 0
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'u-receptionist',
    email: 'reception@deneldental.com',
    name: 'Reception',
    role: null,
    roleId: 'receptionist',
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})
afterEach(() => vi.clearAllMocks())

const dialect = new PgDialect()

/** The SQL of a statement or condition with the values it binds: `$1` is `params[0]`. */
function compiled(statement: unknown): { sql: string; params: unknown[] } {
  return dialect.sqlToQuery(statement as never) as { sql: string; params: unknown[] }
}

/** The condition of the first read made `via` the stand-in's name for it (`query:invoices.findMany`...). */
function conditionOf(via: string) {
  const read = seen.reads.find((r) => r.via === via)
  expect(read, `no read made via ${via}`).toBeDefined()
  return compiled((read as { where: unknown }).where)
}

/** The conditions of EVERY read made `via` it, in order (the two reads of `select:invoices` on /summary). */
function conditionsOf(via: string) {
  return seen.reads.filter((r) => r.via === via).map((r) => compiled(r.where))
}

/** The statuses a `status IN ($1, $2, ...)` in this SQL allows: each placeholder read back to its bound value. */
function allowedStatuses(query: { sql: string; params: unknown[] }): string[] {
  const placeholders = /status IN \(([^)]*)\)/.exec(query.sql)?.[1]
  expect(placeholders, `no "status IN (...)" in: ${query.sql}`).toBeDefined()
  return (placeholders as string).split(',').map((placeholder) => {
    const index = Number(placeholder.trim().replace(/^\$/, ''))
    return query.params[index - 1] as string
  })
}

/** What every reader of "outstanding" allows: issued and part-paid, plus the older spellings still on old rows. */
const OWED = ['issued', 'partially_paid', 'pending', 'partial', 'overdue']

async function askForTheList() {
  const res = await app.request('/api/clinic-ledger/outstanding')
  expect(res.status).toBe(200)
  return res
}

describe('GET /api/clinic-ledger/outstanding', () => {
  it('lists only the statuses that owe money, an allow-list, and nothing else', async () => {
    await askForTheList()

    const condition = conditionOf('query:invoices.findMany')
    expect(allowedStatuses(condition).sort()).toEqual([...OWED].sort())
    // The old condition named what to leave OUT, so every new status leaked in until somebody added it.
    expect(condition.sql).not.toMatch(/NOT IN/i)
  })

  it('leaves out a draft estimate: nothing is posted to receivables, nobody owes it yet', async () => {
    await askForTheList()

    expect(allowedStatuses(conditionOf('query:invoices.findMany'))).not.toContain('draft')
  })

  it('leaves out a void invoice and a written-off one', async () => {
    await askForTheList()

    const statuses = allowedStatuses(conditionOf('query:invoices.findMany'))
    expect(statuses).not.toContain('void')
    expect(statuses).not.toContain('written_off')
  })

  it('still leaves out what it always did: a paid invoice and a legacy waived one', async () => {
    await askForTheList()

    const statuses = allowedStatuses(conditionOf('query:invoices.findMany'))
    expect(statuses).not.toContain('paid')
    expect(statuses).not.toContain('waived')
  })

  it('does list an issued invoice and a part-paid one, and the older spellings still on old rows', async () => {
    await askForTheList()

    const statuses = allowedStatuses(conditionOf('query:invoices.findMany'))
    expect(statuses).toContain('issued')
    expect(statuses).toContain('partially_paid')
    for (const legacy of ['pending', 'partial', 'overdue']) expect(statuses).toContain(legacy)
  })

  it('still asks for a balance above zero', async () => {
    await askForTheList()

    expect(conditionOf('query:invoices.findMany').sql).toContain('(amount - "paidAmount") > 0')
  })

  it('counts with the same condition as it lists with, values included, so the total leaves a draft out too', async () => {
    await askForTheList()

    const counted = conditionsOf('select:invoices')
    expect(counted).toHaveLength(1)
    expect(counted[0]).toEqual(conditionOf('query:invoices.findMany'))
    expect(allowedStatuses(counted[0]).sort()).toEqual([...OWED].sort())
  })

  it('answers the rows the query returned, with the count, as before', async () => {
    seen.answers['query:invoices.findMany'] = [
      {
        id: 'inv-1',
        invoiceNumber: 'INV-2026-00007',
        status: 'partially_paid',
        amount: 20000,
        paidAmount: 5000,
        patient: {
          id: 'p-1',
          name: 'Ama Mensah',
          patientId: '#FDM1',
          phone: null,
          archived: false,
        },
        plan: null,
      },
    ]
    seen.answers['select:invoices'] = [{ total: 1 }]

    const body = (await (await askForTheList()).json()) as {
      success: boolean
      data: Array<{ id: string; status: string }>
      total: number
      page: number
      limit: number
    }

    expect(body.success).toBe(true)
    expect(body.data.map((row) => [row.id, row.status])).toEqual([['inv-1', 'partially_paid']])
    expect(body).toMatchObject({ total: 1, page: 1, limit: 100 })
  })
})

describe('GET /api/clinic-ledger/summary', () => {
  /** What the summary's reads answer, so the route can build its figures from them. */
  function answerTheSummary() {
    seen.queues['select:invoices'] = [
      {
        totalInvoiced: 0,
        totalPaid: 0,
        totalOutstanding: 0,
        countPending: 0,
        countPartial: 0,
        countOverdue: 0,
        countPaid: 0,
        countWaived: 0,
      },
      { current: 0, overdue030: 0, overdue3160: 0, overdue6190: 0, overdue90plus: 0 },
    ].map((row) => [row])
    seen.answers['select:payments'] = [{ totalReceived: 0, countPayments: 0 }]
    seen.answers['select:patient_wallets'] = [{ totalUnallocated: 0, patientsWithCredit: 0 }]
    seen.answers['select:payment_plans'] = [
      { activeFixed: 0, activeFlexible: 0, completed: 0, overdue: 0 },
    ]
  }

  async function askForTheSummary() {
    answerTheSummary()
    const res = await app.request('/api/clinic-ledger/summary')
    expect(res.status).toBe(200)
    return res
  }

  it('totals what is outstanding over the same statuses as the list: a draft, a void and a written-off invoice are not in it', async () => {
    await askForTheSummary()

    const totalOutstanding = selectedFields
      .map((fields) => fields?.totalOutstanding)
      .find((field) => field !== undefined)
    expect(totalOutstanding, 'the summary asks for a totalOutstanding').toBeDefined()
    const query = compiled(totalOutstanding)
    expect(allowedStatuses(query).sort()).toEqual([...OWED].sort())
    expect(query.sql).not.toMatch(/NOT IN/i)
  })

  it('builds its aging buckets from the same condition the list uses, values included', async () => {
    await askForTheSummary()
    // (the list's own condition, asked for separately)
    await askForTheList()

    const [, aging] = conditionsOf('select:invoices')
    expect(aging, 'the summary reads the aging buckets').toBeDefined()
    expect(aging).toEqual(conditionOf('query:invoices.findMany'))
    expect(allowedStatuses(aging)).not.toContain('draft')
  })
})
