/**
 * Task 8.21-B, fix round 1 — `PATCH /api/treatment-plans/items/:itemId` (DB-free).
 *
 * The plan sheet now sends EVERY status change of a procedure to this route, so what it accepts matters: it used
 * to store any text it was sent as an item's status, and never stamped `updatedAt`. Now only the statuses an
 * item can have (`pending`, `scheduled`, `completed`, `cancelled`) are accepted, anything else is a 400 before
 * the gate or the database is touched, and a change stamps `updatedAt`. The treatment payment gate for
 * `scheduled` and `completed` is as it was (the same call, the same 402).
 *
 * Fix round 2 (F-2): the item is resolved through its PLAN with the archived-patient condition of the plan's own
 * routes (`patientVisibleSql(treatmentPlans.patientId, user)`) BEFORE the gate or the update: for anyone but an
 * Administrator an archived patient's item is the 404 of an item that does not exist, with nothing written and
 * the gate not consulted; the update's own WHERE carries the same condition (a row that became hidden between
 * the read and the write is not written); and a real change of status writes ONE audit row naming the plan
 * (ids and the old and new status only).
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { gateByPlan } from '../../src/lib/treatment-gate'
import { treatmentPlansApp } from '../../src/routes/treatment-plans'
import { fakeDb, resetSeen, seen, sqlOf } from './_archived-recording-db'

const app = new Hono<HonoEnv>().route('/api/treatment-plans', treatmentPlansApp)

const CSRF = 'a'.repeat(64)
const csrf = {
  cookie: `csrf_token=${CSRF}`,
  'x-csrf-token': CSRF,
  'content-type': 'application/json',
}

const PLAN_ID = '11111111-1111-4111-8111-111111111111'
const ITEM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PLAN_TITLE = 'Plan from Estimate INV-2026-00020'

/**
 * What the database holds: the item as the route reads it through its plan (the plan's id and title and the
 * item's status as it is now) and the item as the update answers. `item: false` is a row the read does not
 * find: an item that does not exist, or one whose patient is archived and the caller may not see.
 */
function holds(opts: { item?: boolean; status?: string } = {}) {
  const found = opts.item ?? true
  seen.answers['select:treatment_plan_items'] = found
    ? [{ planId: PLAN_ID, status: opts.status ?? 'pending', planTitle: PLAN_TITLE }]
    : []
  seen.answers['update:treatment_plan_items'] = found ? [{ id: ITEM_ID, planId: PLAN_ID }] : []
}

function signInAsAdmin() {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'u-admin',
    email: 'admin@deneldental.com',
    name: 'Admin',
    role: null,
    roleId: 'admin',
  } as never)
}

beforeEach(() => {
  resetSeen()
  testDb.current = fakeDb()
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'u-doctor',
    email: 'doctor@deneldental.com',
    name: 'Doctor',
    role: null,
    roleId: 'doctor',
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})
afterEach(() => vi.clearAllMocks())

const patchItem = (body: unknown) =>
  app.request(`/api/treatment-plans/items/${ITEM_ID}`, {
    method: 'PATCH',
    headers: csrf,
    body: JSON.stringify(body),
  })

const writes = () => seen.reads.filter((r) => /^(insert|update|delete):/.test(r.via))
const updates = () => seen.reads.filter((r) => r.via === 'update:treatment_plan_items')

describe('the statuses an item can have are accepted, and a change stamps updatedAt', () => {
  it.each([
    'pending',
    'scheduled',
    'completed',
    'cancelled',
  ])('%s: one update with the status and the time it changed', async (status) => {
    holds()

    const res = await patchItem({ status })

    expect(res.status).toBe(200)
    expect(updates()).toHaveLength(1)
    expect(updates()[0].values).toEqual({ status, updatedAt: expect.any(Date) })
    expect(await res.json()).toEqual({
      success: true,
      data: { id: ITEM_ID, planId: PLAN_ID },
    })
  })
})

describe('anything else is a 400 before the gate or the database is touched', () => {
  it.each([
    ['bogus'],
    ['in_progress'],
    ['Completed'],
    [''],
    [7],
    [null],
    [{ status: 'completed' }],
  ])('a status of %j', async (status) => {
    holds()

    const res = await patchItem({ status })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Invalid item status' })
    expect(writes()).toEqual([])
    expect(gateByPlan).not.toHaveBeenCalled()
    // Not even the item was looked up.
    expect(seen.reads).toEqual([])
  })

  it('a body with no status is still "No valid fields" (and writes nothing)', async () => {
    holds()

    const res = await patchItem({})

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'No valid fields' })
    expect(writes()).toEqual([])
  })
})

describe('the treatment payment gate is as it was', () => {
  it.each([
    'scheduled',
    'completed',
  ])('%s is gated with the plan of the item and the call it always made', async (status) => {
    holds()

    const res = await patchItem({ status, override: true, overrideReason: 'Emergency' })

    expect(res.status).toBe(200)
    expect(gateByPlan).toHaveBeenCalledTimes(1)
    expect(gateByPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-doctor',
        isAdmin: false,
        override: true,
        overrideReason: 'Emergency',
        action: `plan_item:${status}`,
        entityId: ITEM_ID,
      }),
      PLAN_ID
    )
  })

  it('a refusal of the gate is its 402, and nothing is written', async () => {
    holds()
    const block = {
      error: 'Estimate INV-2026-00020 is unpaid (GH₵730.00 outstanding).',
      reason: 'unfunded' as const,
      invoiceNumber: 'INV-2026-00020',
      balance: 73000,
      overridable: true as const,
    }
    vi.mocked(gateByPlan).mockResolvedValueOnce({ blocked: true, status: 402, body: block })

    const res = await patchItem({ status: 'completed' })

    expect(res.status).toBe(402)
    expect(await res.json()).toEqual(block)
    expect(writes()).toEqual([])
  })

  it.each(['pending', 'cancelled'])('%s is never gated', async (status) => {
    holds()

    const res = await patchItem({ status })

    expect(res.status).toBe(200)
    expect(gateByPlan).not.toHaveBeenCalled()
  })

  it('an item that does not exist is a 404, gated status or not', async () => {
    holds({ item: false })

    const gated = await patchItem({ status: 'completed' })
    expect(gated.status).toBe(404)

    resetSeen()
    holds({ item: false })
    const plain = await patchItem({ status: 'pending' })
    expect(plain.status).toBe(404)
    expect(((await plain.json()) as { error: string }).error).toBe('Item not found')
  })
})

const itemReads = () => seen.reads.filter((r) => r.via === 'select:treatment_plan_items')
const ARCHIVED_CONDITION = 'archived_patient'

describe('the item is resolved through its plan, with the archived-patient condition (fix round 2, F-2)', () => {
  it('a non-administrator reads the item joined to its plan, and the read carries the condition', async () => {
    holds()

    const res = await patchItem({ status: 'completed' })

    expect(res.status).toBe(200)
    expect(itemReads()).toHaveLength(1)
    const text = sqlOf(itemReads()[0].where)
    expect(text).toContain('"treatment_plan_items"."id" = $')
    expect(text).toContain(ARCHIVED_CONDITION)
    expect(text).toContain('"treatment_plans"."patientId"')
  })

  it('the Administrator’s read carries no such condition, and the Administrator still changes the item', async () => {
    signInAsAdmin()
    holds()

    const res = await patchItem({ status: 'completed' })

    expect(res.status).toBe(200)
    expect(sqlOf(itemReads()[0].where)).not.toContain(ARCHIVED_CONDITION)
    expect(updates()).toHaveLength(1)
    expect(updates()[0].values).toEqual({ status: 'completed', updatedAt: expect.any(Date) })
  })

  it.each([
    'pending',
    'scheduled',
    'completed',
    'cancelled',
  ])('an archived patient’s item (%s) is the 404 of a missing item: nothing is written and the gate is not asked', async (status) => {
    holds({ item: false })

    const res = await patchItem({ status })

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Item not found' })
    expect(writes()).toEqual([])
    expect(gateByPlan).not.toHaveBeenCalled()
    expect(createAuditLog).not.toHaveBeenCalled()
  })

  it('a missing item and a hidden one answer identically (the stand-in cannot tell them apart, and neither can the route)', async () => {
    holds({ item: false })
    const hidden = await patchItem({ status: 'completed' })
    const hiddenBody = await hidden.json()

    resetSeen()
    holds({ item: false })
    const missing = await patchItem({ status: 'completed' })

    expect(missing.status).toBe(hidden.status)
    expect(await missing.json()).toEqual(hiddenBody)
  })

  it('the item is looked up BEFORE the gate: the gate is asked after the read and before the update', async () => {
    holds()
    let readsWhenAsked = -1
    let writesWhenAsked = -1
    vi.mocked(gateByPlan).mockImplementationOnce(async () => {
      readsWhenAsked = itemReads().length
      writesWhenAsked = writes().length
      return null
    })

    await patchItem({ status: 'completed' })

    expect(readsWhenAsked).toBe(1)
    expect(writesWhenAsked).toBe(0)
  })

  it('a body with no valid field is still “No valid fields”, answered before the item is looked up', async () => {
    holds()

    const res = await patchItem({ notes: 'x' })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'No valid fields' })
    expect(seen.reads).toEqual([])
  })
})

describe('the update’s own WHERE carries the same condition (fix round 2, F-2)', () => {
  it('for a non-administrator: the item AND its plan’s patient not archived, in one statement', async () => {
    holds()

    await patchItem({ status: 'cancelled' })

    const text = sqlOf(updates()[0].where)
    expect(text).toContain('"treatment_plan_items"."id" = $')
    expect(text).toContain('exists (select 1 from "treatment_plans"')
    expect(text).toContain('"treatment_plans"."id" = "treatment_plan_items"."planId"')
    expect(text).toContain(ARCHIVED_CONDITION)
  })

  it('for the Administrator: the item alone', async () => {
    signInAsAdmin()
    holds()

    await patchItem({ status: 'cancelled' })

    const text = sqlOf(updates()[0].where)
    expect(text).toContain('"treatment_plan_items"."id" = $')
    expect(text).not.toContain(ARCHIVED_CONDITION)
    expect(text).not.toContain('exists')
  })

  it('a row that became hidden between the read and the write matches no row: 404, and no audit row', async () => {
    holds()
    seen.answers['update:treatment_plan_items'] = []

    const res = await patchItem({ status: 'cancelled' })

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Item not found' })
    expect(createAuditLog).not.toHaveBeenCalled()
  })
})

describe('a real change of status writes ONE audit row naming the plan (fix round 2, F-2)', () => {
  it('module medical_records, action update, the plan as the entity; ids and the old and new status only', async () => {
    holds({ status: 'pending' })

    const res = await patchItem({ status: 'completed' })

    expect(res.status).toBe(200)
    expect(createAuditLog).toHaveBeenCalledTimes(1)
    expect(vi.mocked(createAuditLog).mock.calls[0][1]).toEqual({
      userId: 'u-doctor',
      action: 'update',
      module: 'medical_records',
      entityId: PLAN_ID,
      entityName: `Treatment Plan: ${PLAN_TITLE}`,
      changes: { itemId: ITEM_ID, status: { from: 'pending', to: 'completed' } },
    })
  })

  it('is written after the update, never before it', async () => {
    holds({ status: 'scheduled' })
    let writesWhenWritten = -1
    vi.mocked(createAuditLog).mockImplementationOnce(async () => {
      writesWhenWritten = updates().length
      return null as never
    })

    await patchItem({ status: 'cancelled' })

    expect(writesWhenWritten).toBe(1)
  })

  it('names the Administrator when an Administrator made the change', async () => {
    signInAsAdmin()
    holds({ status: 'pending' })

    await patchItem({ status: 'scheduled' })

    expect(vi.mocked(createAuditLog).mock.calls[0][1]).toEqual(
      expect.objectContaining({ userId: 'u-admin' })
    )
  })

  it('a status the item already has is not a change: the update is made, no audit row is written', async () => {
    holds({ status: 'pending' })

    const res = await patchItem({ status: 'pending' })

    expect(res.status).toBe(200)
    expect(createAuditLog).not.toHaveBeenCalled()
  })

  it('a refused change (the gate’s 402) writes no audit row', async () => {
    holds()
    vi.mocked(gateByPlan).mockResolvedValueOnce({
      blocked: true,
      status: 402,
      body: {
        error: 'Estimate INV-2026-00020 is unpaid (GH₵730.00 outstanding).',
        reason: 'unfunded',
        invoiceNumber: 'INV-2026-00020',
        balance: 73000,
        overridable: true,
      },
    })

    const res = await patchItem({ status: 'completed' })

    expect(res.status).toBe(402)
    expect(createAuditLog).not.toHaveBeenCalled()
  })

  it('carries no patient and no procedure name: the row holds the item id and two statuses', async () => {
    holds({ status: 'pending' })

    await patchItem({ status: 'completed' })

    const row = vi.mocked(createAuditLog).mock.calls[0][1] as { changes: Record<string, unknown> }
    expect(Object.keys(row.changes).sort()).toEqual(['itemId', 'status'])
  })
})
