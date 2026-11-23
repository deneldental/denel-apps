/**
 * Task 8.16 (P2-18) — what saving a prescription stage does to the stock, now that every drug has a real
 * quantity.
 *
 * The Quantity box used to be disabled for a drug typed by hand, so its quantity was always the default 1
 * and a pharmacy could not read how much to dispense. The box is now enabled for every drug and a free-text
 * drug must be given a quantity. That quantity is the doctor's instruction on the paper; it is NOT stock:
 * only a drug linked to an inventory item (`inventoryItemId`) takes stock, and takes that quantity. This
 * pins the rule in `POST /api/patient-cases/:id/stages` (which this task does not change):
 *
 *   free-text drug, quantity 21      → recorded, quantity kept in the stage, NO stock taken
 *   inventory-linked drug, quantity 21 → recorded, 21 taken from THAT item
 *
 * DB-free: a fake database records the writes.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(), recordDiffAudit: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/doctor-identity', () => ({
  resolveDoctorIdForUser: vi.fn(async () => null),
}))
vi.mock('../../src/lib/pending-medical-record-service', () => ({
  completePendingMedicalRecords: vi.fn(async () => undefined),
}))
vi.mock('../../src/lib/treatment-gate', () => ({ gateByPlan: vi.fn(async () => null) }))
vi.mock('../../src/rbac/middleware/verifySession', () => ({
  verifySession:
    () => async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
      c.set('user', { id: 'doctor-1', email: 'd@clinic.test', name: 'Dr Efua', roleId: 'doctor' })
      await next()
    },
}))
vi.mock('../../src/rbac/middleware/checkPermission', () => ({
  checkPermission: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))

import { getDb } from '../../src/db'
import { patientCasesApp } from '../../src/routes/patient-cases'

const app = new Hono<HonoEnv>().route('/api/patient-cases', patientCasesApp)
const CASE_ID = '11111111-2222-4333-8444-555555555555'
const ITEM_ID = 'aaaaaaaa-2222-4333-8444-555555555555'
const dialect = new PgDialect()

interface Write {
  table: string
  values?: Record<string, unknown>
  set?: Record<string, unknown>
  where?: unknown
}
let writes: Write[] = []

const nameOf = (t: unknown) => (t as Record<symbol, string>)[Symbol.for('drizzle:Name')]

function withDb() {
  writes = []
  const patientCase = {
    id: CASE_ID,
    patientId: 'patient-1',
    caseNumber: 'CASE-00001',
    status: 'open',
    planId: null,
  }
  const db = {
    select() {
      const b = {
        from: () => b,
        where: () => b,
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then: (resolve: (v: unknown[]) => unknown) => Promise.resolve([patientCase]).then(resolve),
      }
      return b
    },
    insert(t: unknown) {
      return {
        values(values: Record<string, unknown>) {
          writes.push({ table: nameOf(t), values })
          const stage = { id: 'stage-1', stageType: 'prescription', ...values }
          const b = {
            returning: async () => [stage],
            // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
            then: (resolve: (v: unknown) => unknown) => Promise.resolve([]).then(resolve),
          }
          return b
        },
      }
    },
    update(t: unknown) {
      return {
        set(set: Record<string, unknown>) {
          return {
            where: async (where: unknown) => {
              writes.push({ table: nameOf(t), set, where })
              return []
            },
          }
        },
      }
    },
  }
  vi.mocked(getDb).mockReturnValue(db as never)
}

const postStage = (data: Record<string, unknown>) =>
  app.request(`/api/patient-cases/${CASE_ID}/stages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stageType: 'prescription', data }),
  })

const stockTaken = () => writes.filter((w) => w.table === 'items')
const recorded = () => writes.filter((w) => w.table === 'prescriptions')

beforeEach(withDb)
afterEach(() => vi.clearAllMocks())

describe('saving a prescription stage', () => {
  it('a free-text drug is recorded with its quantity and takes no stock', async () => {
    const res = await postStage({
      medications: [
        {
          medication: 'Amoxicillin 500mg',
          inventoryItemId: null,
          dosage: '500mg',
          frequency: 'TDS',
          duration: '5',
          quantity: 21,
        },
      ],
    })

    expect(res.status).toBe(201)
    expect(recorded()).toHaveLength(1)
    expect(recorded()[0].values).toMatchObject({ medication: 'Amoxicillin 500mg' })
    expect(stockTaken()).toEqual([])
  })

  it('the quantity of a free-text drug is kept in the stage, which is where the printed prescription reads it', async () => {
    await postStage({
      medications: [{ medication: 'Amoxicillin 500mg', inventoryItemId: null, quantity: 21 }],
    })

    const stage = writes.find((w) => w.table === 'case_stages')
    expect(stage?.values?.data).toEqual({
      medications: [{ medication: 'Amoxicillin 500mg', inventoryItemId: null, quantity: 21 }],
    })
  })

  it('an inventory-linked drug takes its quantity from that item, and from no other', async () => {
    const res = await postStage({
      medications: [{ medication: 'Paracetamol 500mg', inventoryItemId: ITEM_ID, quantity: 21 }],
    })

    expect(res.status).toBe(201)
    expect(stockTaken()).toHaveLength(1)
    const [taken] = stockTaken()
    const set = dialect.sqlToQuery(
      taken.set?.stockQuantity as Parameters<PgDialect['sqlToQuery']>[0]
    )
    expect(set.sql).toBe('"items"."stockQuantity" - $1')
    expect(set.params).toEqual([21])
    const where = dialect.sqlToQuery(taken.where as Parameters<PgDialect['sqlToQuery']>[0])
    expect(where.params).toEqual([ITEM_ID])
  })

  it('a prescription with one of each takes stock once, for the linked drug only, and records both drugs', async () => {
    await postStage({
      medications: [
        { medication: 'Amoxicillin 500mg', inventoryItemId: null, quantity: 21 },
        { medication: 'Paracetamol 500mg', inventoryItemId: ITEM_ID, quantity: 12 },
      ],
    })

    expect(recorded().map((w) => w.values?.medication)).toEqual([
      'Amoxicillin 500mg',
      'Paracetamol 500mg',
    ])
    expect(stockTaken()).toHaveLength(1)
    expect(
      dialect.sqlToQuery(
        stockTaken()[0].set?.stockQuantity as Parameters<PgDialect['sqlToQuery']>[0]
      ).params
    ).toEqual([12])
  })

  it('a linked drug with no quantity, or none that makes sense, takes 1', async () => {
    for (const quantity of [undefined, 0, -3]) {
      withDb()
      await postStage({
        medications: [{ medication: 'Paracetamol 500mg', inventoryItemId: ITEM_ID, quantity }],
      })

      expect(stockTaken()).toHaveLength(1)
      expect(
        dialect.sqlToQuery(
          stockTaken()[0].set?.stockQuantity as Parameters<PgDialect['sqlToQuery']>[0]
        ).params
      ).toEqual([1])
    }
  })

  it('a drug with no name is not a drug: nothing is recorded and no stock is taken', async () => {
    await postStage({
      medications: [{ medication: '   ', inventoryItemId: ITEM_ID, quantity: 5 }],
    })

    expect(recorded()).toEqual([])
    expect(stockTaken()).toEqual([])
  })
})
