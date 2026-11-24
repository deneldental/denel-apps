/**
 * Task 8.21-B, B-1 (register P2-165, "OBS-5") — `PATCH /api/treatment-plans/:id` with `items` changes the
 * plan's items IN PLACE and never replaces them with catalogue-priced copies (DB-free).
 *
 * The plan sheet's status select used to send the whole item list to this route, whose `items` branch
 * deleted every item and inserted `resolveCatalogPlanItems` copies: new ids, the catalogue's name and price
 * (a plan made from a discounted estimate fell from GHS 730 to GHS 350), the item's `appointmentId`,
 * `patientCaseId` and `createdAt` gone, and no payment gate on the way. Now an item that carries the id of
 * one of THIS plan's items is updated in place (status, notes, tooth, phase, order and nothing else), an item
 * with no id is inserted from the catalogue as before, an item the body leaves out is deleted (and refused
 * while a live case stage points at it), an id from another plan is a 400, the plan's total is the SUM of the
 * final items read back from the database, a status that CHANGES to a delivery status goes through the
 * treatment payment gate exactly like `PATCH /items/:itemId`, and all of it is ONE transaction.
 *
 * Fix round 1: a stage counts as "live" only when its CASE is not deleted either (as the repo's other live-stage
 * reads do); `phase`, `sortOrder` and `toothNumber` are range-checked (a 400 with a sentence, never the bare 500
 * of a value beyond the column); a failure of the transaction is logged (`logError`) and still answered with
 * the same bare sentence.
 *
 * Fix round 2 (F-1): a NEW item (no id) whose status is a delivery status (`scheduled`, `completed`) is gated
 * exactly like an edit to one, with the plan as the entity (the item has no id yet), before anything is written:
 * it used to be inserted through `resolveCatalogPlanItems`, which keeps the status, so a caller could add an
 * already-completed item to an unfunded plan.
 *
 * Here the database is a stand-in that records every read and write (tests/routes/_archived-recording-db.ts)
 * and answers the reads a test queued; the same rules run against a real Postgres in
 * tests/integration/treatment-plan-items-patch.test.ts, which proves the ROWS.
 */
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'
import type { HonoEnv } from '../../src/lib/types'

const testDb = vi.hoisted(() => ({ current: null as unknown }))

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
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => testDb.current) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(), recordDiffAudit: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/treatment-gate', () => ({ gateByPlan: vi.fn(async () => null) }))

import { createAuditLog } from '../../src/lib/audit'
import { logError } from '../../src/lib/logger'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { gateByPlan } from '../../src/lib/treatment-gate'
import { treatmentPlansApp } from '../../src/routes/treatment-plans'
import { fakeDb, resetSeen, seen, sqlOf } from './_archived-recording-db'

const app = new Hono<HonoEnv>().route('/api/treatment-plans', treatmentPlansApp)

const CSRF = 'f'.repeat(64)
const csrf = {
  cookie: `csrf_token=${CSRF}`,
  'x-csrf-token': CSRF,
  'content-type': 'application/json',
}

const PLAN_ID = '11111111-1111-4111-8111-111111111111'
const ITEM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ITEM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const FOREIGN_ITEM = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

const PLAN = {
  id: PLAN_ID,
  patientId: 'patient-1',
  title: 'Plan from Estimate INV-2026-00020',
  status: 'accepted',
  totalEstimated: 73000,
}

/** An item as `GET /api/treatment-plans/:id` returns it. */
const stored = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  planId: PLAN_ID,
  procedureName: id === ITEM_A ? 'Filling' : 'Extraction',
  serviceId: id === ITEM_A ? 'svc-filling' : 'svc-extraction',
  treatmentTypeId: null,
  toothNumber: null,
  phase: 1,
  estimatedCost: id === ITEM_A ? 18000 : 55000,
  status: 'pending',
  appointmentId: '99999999-9999-4999-8999-999999999999',
  patientCaseId: '88888888-8888-4888-8888-888888888888',
  notes: null,
  sortOrder: id === ITEM_A ? 0 : 1,
  createdAt: '2026-11-20T09:00:00.000Z',
  updatedAt: '2026-11-20T09:00:00.000Z',
  ...over,
})

type Role = 'doctor' | 'admin'

function signInAs(role: Role) {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: `u-${role}`,
    email: `${role}@deneldental.com`,
    name: role,
    role: null,
    roleId: role,
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
}

/** What the database holds: the plan, its items, the live stages that point at one of them, and the total read back. */
function holds(opts: {
  items?: Array<ReturnType<typeof stored>>
  usedBy?: string[]
  total?: number
}) {
  const items = opts.items ?? [stored(ITEM_A), stored(ITEM_B)]
  const total = opts.total ?? 73000
  seen.answers['select:treatment_plans'] = [PLAN]
  // The first read of the items is the plan's current list; the second one is the total read back at the end.
  seen.queues['select:treatment_plan_items'] = [items, [{ total }]]
  seen.answers['select:case_stages'] = (opts.usedBy ?? []).map((planItemId) => ({ planItemId }))
  seen.answers['select:services'] = [
    { id: 'svc-scaling', name: 'Scaling', amount: 12000, treatmentTypeId: null },
  ]
  seen.answers['update:treatment_plans'] = [{ ...PLAN, totalEstimated: total }]
}

let transactions = 0
/** [first, last] position in `seen.reads` of what ran inside the transaction (null = no transaction). */
let inTransaction: [number, number] | null = null
/** `table:strength` of every read that asked for a row lock (`.for('update')`), in order. */
let locks: string[] = []

beforeEach(() => {
  resetSeen()
  transactions = 0
  inTransaction = null
  locks = []
  const db = fakeDb()
  // The stand-in's `.for(...)` does nothing; this remembers that a read asked for it.
  const select = db.select.bind(db) as unknown as (...args: unknown[]) => {
    from: (table: unknown) => Record<string, unknown>
  }
  ;(db as unknown as { select: unknown }).select = (...args: unknown[]) => {
    const query = select(...args)
    return {
      from: (table: unknown) => {
        const chain = query.from(table)
        const lock = chain.for as (strength: string) => unknown
        chain.for = (strength: string) => {
          locks.push(`${getTableName(table as never)}:${strength}`)
          return lock(strength)
        }
        return chain
      },
    }
  }
  const original = db.transaction.bind(db)
  ;(db as unknown as { transaction: unknown }).transaction = async (
    fn: (tx: unknown) => unknown
  ) => {
    transactions += 1
    const from = seen.reads.length
    try {
      return await original(fn as never)
    } finally {
      inTransaction = [from, seen.reads.length - 1]
    }
  }
  testDb.current = db as DB
})
afterEach(() => vi.clearAllMocks())

const patch = (body: unknown, id = PLAN_ID) =>
  app.request(`/api/treatment-plans/${id}`, {
    method: 'PATCH',
    headers: csrf,
    body: JSON.stringify(body),
  })

const WRITE = /^(update|delete|insert):/
const writesTo = (op: 'update' | 'delete' | 'insert', table = 'treatment_plan_items') =>
  seen.reads.filter((r) => r.via === `${op}:${table}`)
const anyWrite = () => seen.reads.filter((r) => WRITE.test(r.via))
const paramsOf = (where: unknown) => new PgDialect().sqlToQuery(where as never).params

describe('a status change on one item (the plan sheet’s old call) updates that item in place', () => {
  it('writes ONE update of the item, with the status and nothing else: no delete, no insert', async () => {
    signInAs('doctor')
    holds({})
    const a = stored(ITEM_A)
    const b = stored(ITEM_B)

    const res = await patch({ items: [{ ...a, status: 'cancelled' }, b] })

    expect(res.status).toBe(200)
    const updates = writesTo('update')
    expect(updates).toHaveLength(1)
    expect(updates[0].values).toEqual({ status: 'cancelled', updatedAt: expect.any(Date) })
    expect(sqlOf(updates[0].where)).toContain('"treatment_plan_items"."id" = $')
    expect(paramsOf(updates[0].where)).toEqual(expect.arrayContaining([ITEM_A]))
    expect(writesTo('delete')).toEqual([])
    expect(writesTo('insert')).toEqual([])
  })

  it('never copies a name, a price or a link from the body: the update carries none of them', async () => {
    signInAs('doctor')
    holds({})

    const res = await patch({
      items: [
        {
          id: ITEM_A,
          status: 'cancelled',
          procedureName: 'Renamed in the body',
          estimatedCost: 1,
          serviceId: 'svc-someone-else',
          treatmentTypeId: 'tt-1',
          appointmentId: '77777777-7777-4777-8777-777777777777',
          patientCaseId: '66666666-6666-4666-8666-666666666666',
          createdAt: '2000-01-01T00:00:00.000Z',
          planId: 'another-plan',
        },
        { id: ITEM_B },
      ],
    })

    expect(res.status).toBe(200)
    const [update] = writesTo('update')
    expect(Object.keys(update.values as object).sort()).toEqual(['status', 'updatedAt'])
    expect(writesTo('delete')).toEqual([])
    expect(writesTo('insert')).toEqual([])
  })

  it('an item sent back exactly as stored is no write at all', async () => {
    signInAs('doctor')
    holds({})

    const res = await patch({ items: [stored(ITEM_A), stored(ITEM_B)] })

    expect(res.status).toBe(200)
    expect(writesTo('update')).toEqual([])
    expect(writesTo('delete')).toEqual([])
    expect(writesTo('insert')).toEqual([])
  })

  it('notes, tooth, phase and order are updated in place when the body has them', async () => {
    signInAs('doctor')
    holds({})

    const res = await patch({
      items: [
        { id: ITEM_A, notes: 'crown first', toothNumber: 36, phase: 2, sortOrder: 5 },
        { id: ITEM_B },
      ],
    })

    expect(res.status).toBe(200)
    const [update] = writesTo('update')
    expect(update.values).toEqual({
      notes: 'crown first',
      toothNumber: 36,
      phase: 2,
      sortOrder: 5,
      updatedAt: expect.any(Date),
    })
  })

  it('a null note or tooth in the body clears it; a key the body leaves out is left alone', async () => {
    signInAs('doctor')
    holds({ items: [stored(ITEM_A, { notes: 'old', toothNumber: 11 }), stored(ITEM_B)] })

    await patch({ items: [{ id: ITEM_A, notes: null, toothNumber: null }, { id: ITEM_B }] })

    const [update] = writesTo('update')
    expect(update.values).toEqual({ notes: null, toothNumber: null, updatedAt: expect.any(Date) })
  })

  it('a value that is not a status, a whole tooth, phase or order is a 400 with nothing written', async () => {
    signInAs('doctor')
    for (const bad of [
      { status: 'bogus' },
      { toothNumber: 'abc' },
      { toothNumber: 3.5 },
      { phase: 'one' },
      { phase: null },
      { sortOrder: 'last' },
      { notes: 7 },
    ]) {
      resetSeen()
      holds({})

      const res = await patch({ items: [{ id: ITEM_A, ...bad }, { id: ITEM_B }] })

      expect(res.status, JSON.stringify(bad)).toBe(400)
      expect(anyWrite(), JSON.stringify(bad)).toEqual([])
    }
  })

  it('a phase, an order or a tooth outside a sane range is a 400 with a sentence, not the 500 of a value too big', async () => {
    signInAs('doctor')
    for (const [bad, sentence] of [
      [{ phase: 0 }, /phase/i],
      [{ phase: 101 }, /phase/i],
      [{ phase: 3_000_000_000 }, /phase/i],
      [{ sortOrder: 1_000_001 }, /order/i],
      [{ sortOrder: -1_000_001 }, /order/i],
      [{ sortOrder: 3_000_000_000 }, /order/i],
      [{ toothNumber: 0 }, /tooth/i],
      [{ toothNumber: 100 }, /tooth/i],
      [{ toothNumber: -11 }, /tooth/i],
      [{ toothNumber: 3_000_000_000 }, /tooth/i],
    ] as const) {
      resetSeen()
      holds({})

      const res = await patch({ items: [{ id: ITEM_A, ...bad }, { id: ITEM_B }] })

      expect(res.status, JSON.stringify(bad)).toBe(400)
      expect(((await res.json()) as { error: string }).error, JSON.stringify(bad)).toMatch(sentence)
      expect(anyWrite(), JSON.stringify(bad)).toEqual([])
    }
  })

  it('the edges of the ranges are accepted: phase 1 to 100, order ±1,000,000, tooth 1 to 99', async () => {
    signInAs('doctor')
    holds({})

    const res = await patch({
      items: [
        { id: ITEM_A, phase: 100, sortOrder: 1_000_000, toothNumber: 99 },
        { id: ITEM_B, phase: 2, sortOrder: -1_000_000, toothNumber: 1 },
      ],
    })

    expect(res.status).toBe(200)
    expect(writesTo('update').map((u) => u.values)).toEqual([
      { phase: 100, sortOrder: 1_000_000, toothNumber: 99, updatedAt: expect.any(Date) },
      { phase: 2, sortOrder: -1_000_000, toothNumber: 1, updatedAt: expect.any(Date) },
    ])
  })

  it('a stored value outside the range that the body sends back unchanged is no refusal (old rows stay editable)', async () => {
    signInAs('doctor')
    holds({ items: [stored(ITEM_A, { phase: 0, sortOrder: 5_000_000 }), stored(ITEM_B)] })

    const res = await patch({
      items: [
        { id: ITEM_A, phase: 0, sortOrder: 5_000_000, notes: 'still editable' },
        { id: ITEM_B },
      ],
    })

    expect(res.status).toBe(200)
    expect(writesTo('update').map((u) => u.values)).toEqual([
      { notes: 'still editable', updatedAt: expect.any(Date) },
    ])
  })
})

describe('items the body leaves out, adds, or takes from another plan', () => {
  it('an item with no id is inserted through the catalogue, after the items that stay', async () => {
    signInAs('doctor')
    holds({ total: 85000 })

    const res = await patch({
      items: [
        { id: ITEM_A },
        { id: ITEM_B },
        { serviceId: 'svc-scaling', procedureName: 'typed', estimatedCost: 1 },
      ],
    })

    expect(res.status).toBe(200)
    const [insert] = writesTo('insert')
    expect(insert.values).toEqual([
      expect.objectContaining({
        planId: PLAN_ID,
        serviceId: 'svc-scaling',
        procedureName: 'Scaling',
        estimatedCost: 12000,
        status: 'pending',
        sortOrder: 2,
      }),
    ])
    expect(writesTo('delete')).toEqual([])
    expect(writesTo('update')).toEqual([])
  })

  it('an existing item the body does not mention is deleted, by its id and its plan', async () => {
    signInAs('doctor')
    holds({ total: 18000 })

    const res = await patch({ items: [{ id: ITEM_A }] })

    expect(res.status).toBe(200)
    const [removed] = writesTo('delete')
    expect(paramsOf(removed.where)).toEqual(expect.arrayContaining([ITEM_B, PLAN_ID]))
    expect(paramsOf(removed.where)).not.toContain(ITEM_A)
    expect(writesTo('insert')).toEqual([])
  })

  it('a replace of items that have no id still replaces them all, in the body’s order', async () => {
    signInAs('doctor')
    holds({ total: 17000 })

    const res = await patch({
      items: [
        { procedureName: 'Check-up', estimatedCost: 5000 },
        { procedureName: 'Polish', estimatedCost: 12000 },
      ],
    })

    expect(res.status).toBe(200)
    const [removed] = writesTo('delete')
    expect(paramsOf(removed.where)).toEqual(expect.arrayContaining([ITEM_A, ITEM_B]))
    const [insert] = writesTo('insert')
    expect(insert.values).toEqual([
      expect.objectContaining({ procedureName: 'Check-up', estimatedCost: 5000, sortOrder: 0 }),
      expect.objectContaining({ procedureName: 'Polish', estimatedCost: 12000, sortOrder: 1 }),
    ])
  })

  it('an item id that belongs to another plan is a 400 and nothing is written', async () => {
    signInAs('doctor')
    holds({})

    const res = await patch({
      items: [
        { id: ITEM_A, status: 'cancelled' },
        { id: ITEM_B },
        { id: FOREIGN_ITEM, status: 'completed' },
      ],
    })

    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toMatch(
      /does not belong to this treatment plan/i
    )
    expect(anyWrite()).toEqual([])
  })

  it('an id that is not even a uuid is the same refusal', async () => {
    signInAs('doctor')
    holds({})

    const res = await patch({ items: [{ id: 'not-an-item' }] })

    expect(res.status).toBe(400)
    expect(anyWrite()).toEqual([])
  })

  it('the same item named twice is a 400 and nothing is written', async () => {
    signInAs('doctor')
    holds({})

    const res = await patch({
      items: [{ id: ITEM_A }, { id: ITEM_A, status: 'cancelled' }, { id: ITEM_B }],
    })

    expect(res.status).toBe(400)
    expect(anyWrite()).toEqual([])
  })
})

describe('the plan total is read back from the items, never summed from the request', () => {
  it('totalEstimated is the sum the database answers, whatever the body and the catalogue say', async () => {
    signInAs('doctor')
    holds({ total: 73000 })

    const res = await patch({
      items: [
        { id: ITEM_A, estimatedCost: 1 },
        { id: ITEM_B, estimatedCost: 2 },
      ],
    })

    expect(res.status).toBe(200)
    const [planUpdate] = writesTo('update', 'treatment_plans')
    expect(planUpdate.values).toEqual(expect.objectContaining({ totalEstimated: 73000 }))
    // The sum is read AFTER the item writes: it is the second read of the items.
    expect(seen.reads.filter((r) => r.via === 'select:treatment_plan_items')).toHaveLength(2)
    expect(((await res.json()) as { data: { totalEstimated: number } }).data.totalEstimated).toBe(
      73000
    )
  })

  it('a PATCH with no items leaves the items and the total alone', async () => {
    signInAs('doctor')
    holds({})

    const res = await patch({ title: 'A new title' })

    expect(res.status).toBe(200)
    expect(seen.reads.filter((r) => r.via === 'select:treatment_plan_items')).toEqual([])
    expect(writesTo('update')).toEqual([])
    const [planUpdate] = writesTo('update', 'treatment_plans')
    expect(planUpdate.values).toEqual({ title: 'A new title', updatedAt: expect.any(Date) })
  })
})

describe('the treatment payment gate guards a status that CHANGES to a delivery status', () => {
  it.each([
    'scheduled',
    'completed',
  ])('%s goes through gateByPlan with the item route’s arguments', async (status) => {
    signInAs('doctor')
    holds({})

    const res = await patch({ items: [{ id: ITEM_A, status }, { id: ITEM_B }] })

    expect(res.status).toBe(200)
    expect(gateByPlan).toHaveBeenCalledTimes(1)
    expect(gateByPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-doctor',
        isAdmin: false,
        override: false,
        overrideReason: null,
        action: `plan_item:${status}`,
        entityId: ITEM_A,
      }),
      PLAN_ID
    )
  })

  it('an administrator’s override and its reason are read from the body, as the item route does', async () => {
    signInAs('admin')
    holds({})

    const res = await patch({
      items: [{ id: ITEM_A, status: 'completed' }, { id: ITEM_B }],
      override: true,
      overrideReason: 'Emergency: the patient is in pain',
    })

    expect(res.status).toBe(200)
    expect(gateByPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        isAdmin: true,
        override: true,
        overrideReason: 'Emergency: the patient is in pain',
      }),
      PLAN_ID
    )
  })

  it('a blocked item answers the gate’s 402 and nothing is written', async () => {
    signInAs('doctor')
    holds({})
    const block = {
      error: 'Estimate INV-2026-00020 is unpaid (GH₵730.00 outstanding).',
      reason: 'unfunded' as const,
      invoiceNumber: 'INV-2026-00020',
      balance: 73000,
      overridable: true as const,
    }
    vi.mocked(gateByPlan).mockResolvedValueOnce({ blocked: true, status: 402, body: block })

    const res = await patch({ items: [{ id: ITEM_A, status: 'completed' }, { id: ITEM_B }] })

    expect(res.status).toBe(402)
    expect(await res.json()).toEqual(block)
    expect(anyWrite()).toEqual([])
  })

  it('the gate is asked before the first write', async () => {
    signInAs('doctor')
    holds({})
    let writesWhenAsked = -1
    vi.mocked(gateByPlan).mockImplementationOnce(async () => {
      writesWhenAsked = anyWrite().length
      return null
    })

    await patch({ items: [{ id: ITEM_A, status: 'completed' }, { id: ITEM_B }] })

    expect(writesWhenAsked).toBe(0)
  })

  it('pending and cancelled are never gated, and neither is a delivery status the item already has', async () => {
    signInAs('doctor')
    holds({ items: [stored(ITEM_A, { status: 'completed' }), stored(ITEM_B)] })

    const res = await patch({
      items: [
        { id: ITEM_A, status: 'completed' },
        { id: ITEM_B, status: 'cancelled' },
      ],
    })
    expect(res.status).toBe(200)

    resetSeen()
    holds({ items: [stored(ITEM_A, { status: 'completed' }), stored(ITEM_B)] })
    const back = await patch({ items: [{ id: ITEM_A, status: 'pending' }, { id: ITEM_B }] })
    expect(back.status).toBe(200)

    expect(gateByPlan).not.toHaveBeenCalled()
  })
})

describe('a NEW item with a delivery status is gated like an edit to one (fix round 2, F-1)', () => {
  const BLOCK = {
    error: 'Estimate INV-2026-00020 is unpaid (GH₵730.00 outstanding).',
    reason: 'unfunded' as const,
    invoiceNumber: 'INV-2026-00020',
    balance: 73000,
    overridable: true as const,
  }
  const fresh = (status?: string) => ({
    serviceId: 'svc-scaling',
    procedureName: 'typed',
    estimatedCost: 1,
    ...(status === undefined ? {} : { status }),
  })

  it.each([
    'scheduled',
    'completed',
  ])('a new %s item goes through gateByPlan with the edit’s arguments, the PLAN as the entity', async (status) => {
    signInAs('doctor')
    holds({ total: 85000 })

    const res = await patch({ items: [{ id: ITEM_A }, { id: ITEM_B }, fresh(status)] })

    expect(res.status).toBe(200)
    expect(gateByPlan).toHaveBeenCalledTimes(1)
    expect(gateByPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-doctor',
        isAdmin: false,
        override: false,
        overrideReason: null,
        action: `plan_item:${status}`,
        entityId: PLAN_ID,
      }),
      PLAN_ID
    )
    // A funded plan lets it through, with the status it asked for.
    expect(writesTo('insert')[0].values).toEqual([expect.objectContaining({ status })])
  })

  it('an unfunded plan refuses a new completed item with the gate’s 402 and NOTHING is written', async () => {
    signInAs('doctor')
    holds({ total: 85000 })
    vi.mocked(gateByPlan).mockResolvedValueOnce({ blocked: true, status: 402, body: BLOCK })

    // The body also edits one item and leaves the other out (which would delete it): none of it may be written.
    const res = await patch({
      items: [{ id: ITEM_A, notes: 'upper left' }, fresh('completed')],
    })

    expect(res.status).toBe(402)
    expect(await res.json()).toEqual(BLOCK)
    expect(anyWrite()).toEqual([])
    expect(writesTo('insert')).toEqual([])
    expect(writesTo('update')).toEqual([])
    expect(writesTo('delete')).toEqual([])
    expect(writesTo('update', 'treatment_plans')).toEqual([])
    expect(createAuditLog).not.toHaveBeenCalled()
  })

  it('the gate is asked before the first write', async () => {
    signInAs('doctor')
    holds({ total: 85000 })
    let writesWhenAsked = -1
    vi.mocked(gateByPlan).mockImplementationOnce(async () => {
      writesWhenAsked = anyWrite().length
      return null
    })

    await patch({ items: [{ id: ITEM_A, notes: 'upper left' }, fresh('scheduled')] })

    expect(writesWhenAsked).toBe(0)
  })

  it.each([
    ['pending'],
    ['cancelled'],
    [undefined],
    ['bogus'],
    [7],
    [null],
  ])('a new item whose status is %j is never gated (it is stored as pending or cancelled)', async (status) => {
    signInAs('doctor')
    holds({ total: 85000 })

    const res = await patch({
      items: [{ id: ITEM_A }, { id: ITEM_B }, { ...fresh(), status }],
    })

    expect(res.status).toBe(200)
    expect(gateByPlan).not.toHaveBeenCalled()
    expect(writesTo('insert')).toHaveLength(1)
  })

  it('an administrator’s override and its reason are read from the body, as for an edit', async () => {
    signInAs('admin')
    holds({ total: 85000 })

    const res = await patch({
      items: [{ id: ITEM_A }, { id: ITEM_B }, fresh('completed')],
      override: true,
      overrideReason: 'Emergency: the patient is in pain',
    })

    expect(res.status).toBe(200)
    expect(gateByPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        isAdmin: true,
        override: true,
        overrideReason: 'Emergency: the patient is in pain',
        action: 'plan_item:completed',
        entityId: PLAN_ID,
      }),
      PLAN_ID
    )
    expect(writesTo('insert')).toHaveLength(1)
  })

  it('a doctor’s override is not an override: the gate is told they are not an administrator', async () => {
    signInAs('doctor')
    holds({ total: 85000 })

    await patch({
      items: [{ id: ITEM_A }, { id: ITEM_B }, fresh('completed')],
      override: true,
      overrideReason: 'Emergency',
    })

    expect(gateByPlan).toHaveBeenCalledWith(
      expect.objectContaining({ isAdmin: false, override: true }),
      PLAN_ID
    )
  })

  it('each new delivery item is gated on its own; a refusal of the second leaves nothing written', async () => {
    signInAs('doctor')
    holds({ total: 97000 })
    vi.mocked(gateByPlan)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ blocked: true, status: 402, body: BLOCK })

    const res = await patch({
      items: [
        { id: ITEM_A },
        { id: ITEM_B },
        fresh('scheduled'),
        fresh('pending'),
        fresh('completed'),
      ],
    })

    expect(res.status).toBe(402)
    expect(gateByPlan).toHaveBeenCalledTimes(2)
    expect(anyWrite()).toEqual([])
  })

  it('is asked after the in-use refusal, so a refused replace leaves no override record', async () => {
    signInAs('admin')
    holds({ usedBy: [ITEM_B], total: 85000 })

    const res = await patch({
      items: [{ id: ITEM_A }, fresh('completed')],
      override: true,
      overrideReason: 'Emergency',
    })

    expect(res.status).toBe(409)
    expect(gateByPlan).not.toHaveBeenCalled()
    expect(anyWrite()).toEqual([])
  })

  it('an edit to a delivery status AND a new delivery item are both gated, the edit first', async () => {
    signInAs('doctor')
    holds({ total: 85000 })

    const res = await patch({
      items: [{ id: ITEM_A, status: 'completed' }, { id: ITEM_B }, fresh('scheduled')],
    })

    expect(res.status).toBe(200)
    const calls = vi.mocked(gateByPlan).mock.calls
    expect(calls.map(([ctx]) => [ctx.action, ctx.entityId])).toEqual([
      ['plan_item:completed', ITEM_A],
      ['plan_item:scheduled', PLAN_ID],
    ])
  })
})

describe('an item a live case stage points at cannot be deleted by a replace', () => {
  it('answers 409 PLAN_ITEM_IN_USE naming the procedure, and nothing is written', async () => {
    signInAs('doctor')
    holds({ usedBy: [ITEM_B] })

    const res = await patch({ items: [{ id: ITEM_A }] })

    expect(res.status).toBe(409)
    const body = (await res.json()) as { error: string; code: string }
    expect(body.code).toBe('PLAN_ITEM_IN_USE')
    expect(body.error).toContain('Extraction')
    expect(anyWrite()).toEqual([])
  })

  it('looks only at live stages (not removed) that name one of the items to be deleted', async () => {
    signInAs('doctor')
    holds({})

    await patch({ items: [{ id: ITEM_A }] })

    const [read] = seen.reads.filter((r) => r.via === 'select:case_stages')
    const where = sqlOf(read.where)
    expect(where).toContain('"case_stages"."planItemId" in (')
    expect(where).toContain('"case_stages"."deletedAt" is null')
    expect(paramsOf(read.where)).toEqual([ITEM_B])
  })

  it('and only those of a case that is not deleted either, as the repo’s other live-stage reads (fix round 1)', async () => {
    signInAs('doctor')
    holds({})

    await patch({ items: [{ id: ITEM_A }] })

    const [read] = seen.reads.filter((r) => r.via === 'select:case_stages')
    expect(sqlOf(read.where)).toContain('"patient_cases"."deletedAt" is null')
  })

  it('is not asked at all when the body keeps every item', async () => {
    signInAs('doctor')
    holds({})

    await patch({ items: [{ id: ITEM_A, status: 'cancelled' }, { id: ITEM_B }] })

    expect(seen.reads.filter((r) => r.via === 'select:case_stages')).toEqual([])
  })

  it('is asked before the gate, so a refused replace leaves no override record', async () => {
    signInAs('admin')
    holds({ usedBy: [ITEM_B] })

    const res = await patch({
      items: [{ id: ITEM_A, status: 'completed' }],
      override: true,
      overrideReason: 'Emergency',
    })

    expect(res.status).toBe(409)
    expect(gateByPlan).not.toHaveBeenCalled()
  })
})

describe('the whole replace is one transaction', () => {
  it('opens exactly one, and every write happens inside it', async () => {
    signInAs('doctor')
    holds({ total: 18000 + 12000 })

    const res = await patch({
      items: [{ id: ITEM_A, status: 'cancelled' }, { serviceId: 'svc-scaling' }],
    })

    expect(res.status).toBe(200)
    expect(transactions).toBe(1)
    const writes = seen.reads
      .map((r, i) => [r, i] as const)
      .filter(([r]) => WRITE.test(r.via))
      .map(([, i]) => i)
    // An update of the item, the delete of the item left out, the insert of the new one, and the plan's own update.
    expect(writes).toHaveLength(4)
    expect(inTransaction).not.toBeNull()
    const [from, to] = inTransaction as [number, number]
    for (const i of writes) expect(i >= from && i <= to).toBe(true)
  })

  it('reads the plan inside the transaction, with its row locked', async () => {
    signInAs('doctor')
    holds({})

    await patch({ items: [{ id: ITEM_A }, { id: ITEM_B }] })

    const planRead = seen.reads.findIndex((r) => r.via === 'select:treatment_plans')
    expect(inTransaction).not.toBeNull()
    const [from, to] = inTransaction as [number, number]
    expect(planRead >= from && planRead <= to).toBe(true)
    // The plan's row is locked: two edits of one plan take turns.
    expect(locks).toEqual(['treatment_plans:update'])
  })

  it('an audit row names what changed, after the transaction', async () => {
    signInAs('doctor')
    holds({ total: 18000 })

    await patch({ items: [{ id: ITEM_A, status: 'cancelled' }] })

    expect(createAuditLog).toHaveBeenCalledTimes(1)
    expect(vi.mocked(createAuditLog).mock.calls[0][1]).toEqual(
      expect.objectContaining({
        action: 'update',
        module: 'medical_records',
        entityId: PLAN_ID,
        changes: expect.objectContaining({
          totalEstimated: 18000,
          itemsUpdated: 1,
          itemsRemoved: 1,
          itemsAdded: 0,
        }),
      })
    )
  })
})

describe('a failure is logged and answered with the same bare sentence (fix round 1)', () => {
  it('logs the error with its context, and still answers `Failed`', async () => {
    signInAs('doctor')
    holds({})
    const boom = new Error('deadlock detected')
    ;(testDb.current as unknown as { transaction: unknown }).transaction = async () => {
      throw boom
    }

    const res = await patch({ items: [{ id: ITEM_A }, { id: ITEM_B }] })

    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Failed' })
    expect(logError).toHaveBeenCalledWith(boom, { context: 'Treatment plan update' })
  })

  it('a refusal is an answer, not a failure: it is not logged', async () => {
    signInAs('doctor')
    holds({ usedBy: [ITEM_B] })

    const res = await patch({ items: [{ id: ITEM_A }] })

    expect(res.status).toBe(409)
    expect(logError).not.toHaveBeenCalled()
  })
})
