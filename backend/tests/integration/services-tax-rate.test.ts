/**
 * Task 8.1 — `GET /api/services` carries each service's effective tax rate (`taxRatePct`).
 *
 * The server's invoice total includes the line's tax (`computeLine`: the tax is added to the line), and
 * a payment for services must equal it exactly. The pickers that build the lines (the one-time payment
 * sheet, Create invoice) preview the total on the screen, so they need the same rate the server will
 * use — worked out on the server by `serviceTaxRatePct`, so the portal needs no tax configuration:
 * the sum of the service's stacked taxes when it has any, else the blended standard rate for
 * `taxStatus = 'standard'`, else 0.
 *
 * Real route, real database.
 *
 * ── Safety ── commits fixtures; local Postgres only. The services are named `IT Service …` and the tax
 * configurations carry a note that says so; every one is deleted afterwards.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/services-tax-rate.test.ts
 */
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'
import { isLocalDatabaseUrl } from '../_local-db'

const RAW_DB_URL = process.env.DATABASE_URL ?? ''
const skip = !isLocalDatabaseUrl(RAW_DB_URL)

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://localhost:5433/framada',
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
vi.mock('../../src/lib/audit', () => ({
  createAuditLog: vi.fn(),
  recordDiffAudit: vi.fn(),
  computeChangedFields: vi.fn(() => ({})),
  redactForAudit: vi.fn((row: unknown) => row),
  auditMiddleware: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { computeGhanaTax } from '@denel/utils'
import { inArray, sql } from 'drizzle-orm'
import { type DB, getDb } from '../../src/db'
import { taxConfigurations } from '../../src/db/schema'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { getTaxRates } from '../../src/lib/tax-config'
import { servicesApp } from '../../src/routes/services'
import {
  type CatalogService,
  deleteCatalogServices,
  makeCatalogService,
  sweepLeakedCatalogServices,
} from './_fixtures'

const TAX_NOTE = 'IT taxRatePct fixture'

let db: DB
let app: Hono<HonoEnv>
let userId: string
const made: CatalogService[] = []
const taxIds: string[] = []

async function cleanUp() {
  await deleteCatalogServices(db, made.splice(0))
  if (taxIds.length) {
    await db.delete(taxConfigurations).where(inArray(taxConfigurations.id, taxIds.splice(0)))
  }
  // …and anything a killed run left behind.
  await sweepLeakedCatalogServices(db)
  await db.execute(sql`DELETE FROM tax_configurations WHERE notes = ${TAX_NOTE}`)
}

async function makeTax(taxType: string, rate: number): Promise<string> {
  const [row] = await db
    .insert(taxConfigurations)
    .values({ taxType, rate, applicableTo: 'income', isActive: true, notes: TAX_NOTE })
    .returning({ id: taxConfigurations.id })
  taxIds.push(row.id)
  return row.id
}

async function listServices() {
  const res = await app.request('/api/services?q=IT%20Service')
  const body = (await res.json()) as {
    success?: boolean
    data?: Array<{ id: string; amount: number; taxStatus: string; taxRatePct?: number }>
  }
  return { status: res.status, rows: body.data ?? [] }
}

describe.skipIf(skip)(
  'GET /api/services — the tax rate each service will be billed at (local Postgres)',
  () => {
    beforeAll(async () => {
      db = getDb(RAW_DB_URL)
      const users = await db.execute<{ id: string }>(
        sql`SELECT id FROM "user" ORDER BY "createdAt" LIMIT 1`
      )
      userId = users.rows[0]?.id
      if (!userId) throw new Error('No rows in "user" — run `pnpm --filter backend seed:admin`')
      await cleanUp()
      app = new Hono<HonoEnv>()
      app.route('/api/services', servicesApp)
    })

    afterAll(async () => {
      if (!skip && db) await cleanUp()
    })

    beforeEach(() => {
      vi.clearAllMocks()
      vi.mocked(getCurrentUser).mockResolvedValue({
        id: userId,
        email: 'admin@deneldental.com',
        name: 'Admin',
        role: 'admin',
        roleId: 'admin',
      } as never)
      vi.mocked(checkPermission).mockResolvedValue(true)
    })

    it("GET /api/services returns taxRatePct: stacked taxes summed, the blended rate for 'standard', 0 for exempt", async () => {
      // Two stacked taxes of 7% and 5.5% (their rates add up: 12.5%).
      const a = await makeTax('VAT', 0.07)
      const b = await makeTax('NHIL', 0.055)
      const exempt = await makeCatalogService(db, { userId, amount: 10000, taxStatus: 'exempt' })
      const standard = await makeCatalogService(db, {
        userId,
        amount: 10000,
        taxStatus: 'standard',
      })
      const stacked = await makeCatalogService(db, { userId, amount: 10000, taxIds: [a, b] })
      // A service with stacked taxes is taxed by them, whatever its legacy status says.
      const both = await makeCatalogService(db, {
        userId,
        amount: 10000,
        taxStatus: 'standard',
        taxIds: [a],
      })
      made.push(exempt, standard, stacked, both)

      const { status, rows } = await listServices()
      expect(status).toBe(200)
      const rate = (s: CatalogService) => rows.find((r) => r.id === s.serviceId)?.taxRatePct

      // The same blended rate the estimate takes: computed here from the clinic's own levy rates.
      const blended = computeGhanaTax(100, { rates: await getTaxRates(db) }).effectiveRate * 100

      expect(rate(exempt)).toBe(0)
      expect(rate(standard)).toBe(blended)
      expect(blended).toBeGreaterThan(0)
      expect(rate(stacked)).toBeCloseTo(12.5, 9)
      expect(rate(both)).toBeCloseTo(7, 9)

      // Additive: the row is still the service, with every column it had.
      const row = rows.find((r) => r.id === standard.serviceId)
      expect(row).toMatchObject({ amount: 10000, taxStatus: 'standard' })
    })
  }
)
