/**
 * Task 8.21-B, fix round 1 — `PATCH /api/treatment-plans/items/:itemId` (DB-free).
 *
 * The plan sheet now sends EVERY status change of a procedure to this route, so what it accepts matters: it used
 * to store any text it was sent as an item's status, and never stamped `updatedAt`. Now only the statuses an
 * item can have (`pending`, `scheduled`, `completed`, `cancelled`) are accepted, anything else is a 400 before
 * the gate or the database is touched, and a change stamps `updatedAt`. The treatment payment gate for
 * `scheduled` and `completed` is as it was (the same call, the same 402).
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

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { gateByPlan } from '../../src/lib/treatment-gate'
import { treatmentPlansApp } from '../../src/routes/treatment-plans'
import { fakeDb, resetSeen, seen } from './_archived-recording-db'

const app = new Hono<HonoEnv>().route('/api/treatment-plans', treatmentPlansApp)

const CSRF = 'a'.repeat(64)
const csrf = {
  cookie: `csrf_token=${CSRF}`,
  'x-csrf-token': CSRF,
  'content-type': 'application/json',
}

const PLAN_ID = '11111111-1111-4111-8111-111111111111'
const ITEM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

/** What the database holds: the item's plan (read for the gate) and the item as the update answers. */
function holds(opts: { item?: boolean } = {}) {
  const found = opts.item ?? true
  seen.answers['select:treatment_plan_items'] = found ? [{ planId: PLAN_ID }] : []
  seen.answers['update:treatment_plan_items'] = found ? [{ id: ITEM_ID, planId: PLAN_ID }] : []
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
