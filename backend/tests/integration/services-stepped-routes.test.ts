/**
 * G01 — the first-unit / additional-unit tariff, on the admin routes that set it.
 * See project-docs/DENEL_FRAMADA_AUDIT_2026-10-25.md (G01) and step-10-handover.md.
 *
 * An application type carries the toggle (`additionalUnitPriceEnabled`, only meaningful for a type
 * billed per unit) and a service carries the price of each further unit (`additionalUnitPrice`, in
 * pesewas). Both are set on the routes the Services admin screens already use; a price from a
 * non-admin goes through the change-request review like every other price edit.
 *
 * Real routes, real database.
 *
 * ── Safety ── commits fixtures; local Postgres only. Every fixture is named `IT G01 route …` (services),
 * `it_g01_route_…` (application types) or `it_84_route_…` (X-ray types) and is deleted afterwards.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/services-stepped-routes.test.ts
 */
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'
import { isLocalDatabaseUrl } from '../_local-db'

const RAW_DB_URL = process.env.DATABASE_URL ?? ''
const IS_LOCAL = isLocalDatabaseUrl(RAW_DB_URL)
const skip = !IS_LOCAL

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

import { eq, like, sql } from 'drizzle-orm'
import { type DB, getDb } from '../../src/db'
import { applicationScopes, services, xrayTypes } from '../../src/db/schema'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { servicesApp } from '../../src/routes/services'

const TAG = `${Date.now()}`
const SERVICE_PREFIX = 'IT G01 route'
const SCOPE_PREFIX = 'it_g01_route_'
const XRAY_TYPE_PREFIX = 'it_84_route_'

let db: DB
let app: Hono<HonoEnv>
let adminUserId: string

type Json = Record<string, unknown>

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(`/api/services${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = (await res.json().catch(() => ({}))) as Json & { data?: Json }
  return { status: res.status, body: json, data: json.data as Json }
}

let seq = 0
/** A type through the real route. */
async function scope(over: Json = {}) {
  seq += 1
  const r = await call('POST', '/scopes', {
    name: `${SCOPE_PREFIX}${TAG}_${seq}`,
    displayName: `IT G01 route type ${seq}`,
    quantityMode: 'multi',
    ...over,
  })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.data
}

/** A service through the real route. */
async function service(over: Json = {}) {
  seq += 1
  const r = await call('POST', '', {
    category: 'clinic',
    name: `${SERVICE_PREFIX} ${TAG} ${seq}`,
    amount: 10000,
    ...over,
  })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.data
}

async function storedService(id: string) {
  const [row] = await db.select().from(services).where(eq(services.id, id))
  return row
}
async function storedScope(id: string) {
  const [row] = await db.select().from(applicationScopes).where(eq(applicationScopes.id, id))
  return row
}

/** An X-ray type (Task 8.4): one row, named so the clean-up finds it. */
async function xrayType() {
  seq += 1
  const [row] = await db
    .insert(xrayTypes)
    .values({
      name: `${XRAY_TYPE_PREFIX}${TAG}_${seq}`,
      displayName: `IT 8.4 route type ${seq}`,
    })
    .returning()
  return row
}

async function cleanUp() {
  await db.delete(services).where(like(services.name, `${SERVICE_PREFIX}%`))
  await db.delete(applicationScopes).where(like(applicationScopes.name, `${SCOPE_PREFIX}%`))
  await db.delete(xrayTypes).where(like(xrayTypes.name, `${XRAY_TYPE_PREFIX}%`))
}

const asAdmin = () =>
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: adminUserId,
    email: 'admin@deneldental.com',
    name: 'Admin',
    role: 'admin',
    roleId: 'admin',
  } as never)
const asReceptionist = () =>
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: adminUserId,
    email: 'admin@deneldental.com',
    name: 'Reception',
    role: 'receptionist',
    roleId: 'receptionist',
  } as never)

describe.skipIf(skip)(
  'G01 — the routes that set the additional-unit tariff (local Postgres)',
  () => {
    beforeAll(async () => {
      db = getDb(RAW_DB_URL)
      await cleanUp()
      const users = await db.execute<{ id: string }>(
        sql`SELECT id FROM "user" ORDER BY "createdAt" LIMIT 1`
      )
      adminUserId = users.rows[0]?.id
      if (!adminUserId)
        throw new Error('No rows in "user" — run `pnpm --filter backend seed:admin`')
      app = new Hono<HonoEnv>()
      app.route('/api/services', servicesApp)
    })

    afterAll(async () => {
      if (!skip && db) await cleanUp()
    })

    beforeEach(() => {
      vi.clearAllMocks()
      asAdmin()
      vi.mocked(checkPermission).mockResolvedValue(true)
    })

    describe('the application type’s toggle', () => {
      it('is off unless asked for', async () => {
        const row = await scope()

        expect(row.additionalUnitPriceEnabled).toBe(false)
      })

      it('can be on from the start, for a type billed per unit', async () => {
        const row = await scope({ additionalUnitPriceEnabled: true })

        expect(row.additionalUnitPriceEnabled).toBe(true)
        expect((await storedScope(row.id as string)).additionalUnitPriceEnabled).toBe(true)
      })

      it('is kept off for a type billed once (it has no further units)', async () => {
        const row = await scope({ quantityMode: 'single', additionalUnitPriceEnabled: true })

        expect(row.additionalUnitPriceEnabled).toBe(false)
      })

      it('is part of the list of types', async () => {
        const row = await scope({ additionalUnitPriceEnabled: true })

        const list = await call('GET', '/scopes?all=1')

        const found = (list.body.data as unknown as Json[]).find((s) => s.id === row.id)
        expect(found?.additionalUnitPriceEnabled).toBe(true)
      })

      it('can be switched on and off again', async () => {
        const row = await scope()

        const on = await call('PATCH', `/scopes/${row.id}`, { additionalUnitPriceEnabled: true })
        expect(on.status).toBe(200)
        expect(on.data.additionalUnitPriceEnabled).toBe(true)

        const off = await call('PATCH', `/scopes/${row.id}`, { additionalUnitPriceEnabled: false })
        expect(off.data.additionalUnitPriceEnabled).toBe(false)
        expect((await storedScope(row.id as string)).additionalUnitPriceEnabled).toBe(false)
      })

      it('is left as it was by an edit that does not mention it', async () => {
        const row = await scope({ additionalUnitPriceEnabled: true })

        const r = await call('PATCH', `/scopes/${row.id}`, { displayName: 'IT G01 route renamed' })

        expect(r.data.additionalUnitPriceEnabled).toBe(true)
      })

      it('cannot be switched on for a type billed once, and says why', async () => {
        const row = await scope({ quantityMode: 'single' })

        const r = await call('PATCH', `/scopes/${row.id}`, { additionalUnitPriceEnabled: true })

        expect(r.status).toBe(400)
        expect(String(r.body.error)).toMatch(/per unit/i)
        expect((await storedScope(row.id as string)).additionalUnitPriceEnabled).toBe(false)
      })

      it('cannot be switched on in the same edit that makes the type billed once', async () => {
        const row = await scope()

        const r = await call('PATCH', `/scopes/${row.id}`, {
          quantityMode: 'single',
          additionalUnitPriceEnabled: true,
        })

        expect(r.status).toBe(400)
        const stored = await storedScope(row.id as string)
        expect(stored.quantityMode).toBe('multi')
        expect(stored.additionalUnitPriceEnabled).toBe(false)
      })

      it('goes off when a stepped type is made billed once', async () => {
        const row = await scope({ additionalUnitPriceEnabled: true })

        const r = await call('PATCH', `/scopes/${row.id}`, { quantityMode: 'single' })

        expect(r.status).toBe(200)
        expect(r.data.additionalUnitPriceEnabled).toBe(false)
        expect((await storedScope(row.id as string)).additionalUnitPriceEnabled).toBe(false)
      })

      it('answers 404 for a type that does not exist', async () => {
        const r = await call('PATCH', '/scopes/00000000-0000-4000-8000-000000000000', {
          additionalUnitPriceEnabled: true,
        })

        expect(r.status).toBe(404)
      })

      it('is for admins only', async () => {
        const row = await scope()
        asReceptionist()

        const r = await call('PATCH', `/scopes/${row.id}`, { additionalUnitPriceEnabled: true })

        expect(r.status).toBe(403)
        expect((await storedScope(row.id as string)).additionalUnitPriceEnabled).toBe(false)
      })
    })

    describe('the service’s additional-unit price', () => {
      it('is none unless given', async () => {
        const row = await service()

        expect(row.additionalUnitPrice).toBeNull()
      })

      it('is stored as given, in pesewas', async () => {
        const row = await service({ additionalUnitPrice: 6000 })

        expect(row.additionalUnitPrice).toBe(6000)
        expect((await storedService(row.id as string)).additionalUnitPrice).toBe(6000)
      })

      it('can be free (0)', async () => {
        const row = await service({ additionalUnitPrice: 0 })

        expect((await storedService(row.id as string)).additionalUnitPrice).toBe(0)
      })

      it.each([
        ['a negative price', -1],
        ['a fraction of a pesewa', 1.5],
        ['text', 'six'],
      ])('is refused on creation as %s, with a sentence', async (_label, bad) => {
        seq += 1
        const r = await call('POST', '', {
          category: 'clinic',
          name: `${SERVICE_PREFIX} ${TAG} ${seq}`,
          amount: 10000,
          additionalUnitPrice: bad,
        })

        expect(r.status).toBe(400)
        expect(String(r.body.error)).toMatch(/additional/i)
        const rows = await db
          .select()
          .from(services)
          .where(eq(services.name, `${SERVICE_PREFIX} ${TAG} ${seq}`))
        expect(rows).toHaveLength(0)
      })

      it('can be set, changed and cleared by an admin', async () => {
        const row = await service()

        const set = await call('PATCH', `/${row.id}`, { additionalUnitPrice: 6000 })
        expect(set.status).toBe(200)
        expect(set.data.additionalUnitPrice).toBe(6000)

        const cleared = await call('PATCH', `/${row.id}`, { additionalUnitPrice: null })
        expect(cleared.status).toBe(200)
        expect((await storedService(row.id as string)).additionalUnitPrice).toBeNull()
      })

      it('is left as it was by an edit that does not mention it', async () => {
        const row = await service({ additionalUnitPrice: 6000 })

        await call('PATCH', `/${row.id}`, { amount: 12000 })

        expect((await storedService(row.id as string)).additionalUnitPrice).toBe(6000)
      })

      it.each([
        ['a negative price', -1],
        ['a fraction of a pesewa', 1.5],
      ])('is refused on edit as %s', async (_label, bad) => {
        const row = await service({ additionalUnitPrice: 6000 })

        const r = await call('PATCH', `/${row.id}`, { additionalUnitPrice: bad })

        expect(r.status).toBe(400)
        expect((await storedService(row.id as string)).additionalUnitPrice).toBe(6000)
      })

      it('goes to review when a non-admin proposes it, and applies only when an admin approves', async () => {
        const row = await service()
        asReceptionist()

        const proposed = await call('PATCH', `/${row.id}`, { additionalUnitPrice: 5000 })

        expect(proposed.status).toBe(202)
        expect((proposed.data.requestedValue as Json).additionalUnitPrice).toBe(5000)
        expect((proposed.data.currentValue as Json).additionalUnitPrice).toBeNull()
        expect((await storedService(row.id as string)).additionalUnitPrice).toBeNull()

        asAdmin()
        const approved = await call('PATCH', `/requests/${proposed.data.id}/approve`)
        expect(approved.status).toBe(200)
        expect((await storedService(row.id as string)).additionalUnitPrice).toBe(5000)
      })

      it('is part of the list of services and of the service’s price matrix', async () => {
        const typeRow = await scope({ additionalUnitPriceEnabled: true })
        const row = await service({ scopeId: typeRow.id, additionalUnitPrice: 6000 })

        const list = await call('GET', `?category=clinic&q=${encodeURIComponent(String(row.name))}`)
        const listed = (list.body.data as unknown as Json[]).find((s) => s.id === row.id)
        expect(listed?.additionalUnitPrice).toBe(6000)

        const matrix = await call('GET', `/${row.id}/prices`)
        expect(matrix.status).toBe(200)
        expect((matrix.data.service as Json).additionalUnitPrice).toBe(6000)
        expect((matrix.data.scope as Json).additionalUnitPriceEnabled).toBe(true)
      })
    })

    describe('resolve-price', () => {
      it('reports the further-unit price of a stepped service, and none for a flat one', async () => {
        const stepped = await scope({ additionalUnitPriceEnabled: true })
        const flat = await scope()
        const a = await service({ scopeId: stepped.id, additionalUnitPrice: 6000 })
        const b = await service({ scopeId: flat.id, additionalUnitPrice: 6000 })

        const ra = await call('POST', '/resolve-price', { serviceId: a.id, quantity: 3 })
        const rb = await call('POST', '/resolve-price', { serviceId: b.id, quantity: 3 })

        expect(ra.status).toBe(200)
        expect(ra.data.unitPrice).toBe(10000)
        expect(ra.data.quantity).toBe(3)
        expect(ra.data.additionalUnitPrice).toBe(6000)
        expect(rb.data.additionalUnitPrice).toBeNull()
      })
    })

    // Task 8.3 (P2-16): "Pays doctor commission". A service that does not pay (the Consultation, X-ray and
    // lab services) keeps the doctor on its invoice lines at rate 0. Set on the routes the Services screen
    // already uses; from a non-admin it is reviewed like every other edit of a service.
    describe('the service’s commission switch', () => {
      it('is on unless asked for, and off for an X-ray or lab service unless asked for', async () => {
        const clinic = await service()
        const xray = await service({ category: 'xray' })
        const lab = await service({ category: 'lab' })
        const asked = await service({ category: 'lab', earnsCommission: true })

        expect(clinic.earnsCommission).toBe(true)
        expect(xray.earnsCommission).toBe(false)
        expect(lab.earnsCommission).toBe(false)
        // What was asked for is what is stored (the rule in the code treats X-ray and lab as paying nothing
        // whichever way the switch is set).
        expect(asked.earnsCommission).toBe(true)
        expect((await storedService(xray.id as string)).earnsCommission).toBe(false)
      })

      it('admin POST / PATCH stores earnsCommission; a non-admin edit becomes a change request and approval applies it', async () => {
        const created = await service({ earnsCommission: false })
        expect(created.earnsCommission).toBe(false)
        expect((await storedService(created.id as string)).earnsCommission).toBe(false)

        const on = await call('PATCH', `/${created.id}`, { earnsCommission: true })
        expect(on.status).toBe(200)
        expect(on.data.earnsCommission).toBe(true)
        expect((await storedService(created.id as string)).earnsCommission).toBe(true)

        // An edit that does not mention it leaves it as it was.
        await call('PATCH', `/${created.id}`, { amount: 12000 })
        expect((await storedService(created.id as string)).earnsCommission).toBe(true)

        // A non-admin's edit waits for review and applies only when an admin approves it.
        asReceptionist()
        const proposed = await call('PATCH', `/${created.id}`, { earnsCommission: false })
        expect(proposed.status).toBe(202)
        expect((proposed.data.requestedValue as Json).earnsCommission).toBe(false)
        expect((proposed.data.currentValue as Json).earnsCommission).toBe(true)
        expect((await storedService(created.id as string)).earnsCommission).toBe(true)

        asAdmin()
        const approved = await call('PATCH', `/requests/${proposed.data.id}/approve`)
        expect(approved.status).toBe(200)
        expect((await storedService(created.id as string)).earnsCommission).toBe(false)
      })

      it('is part of the list of services', async () => {
        const row = await service({ earnsCommission: false })

        const list = await call('GET', `?category=clinic&q=${encodeURIComponent(String(row.name))}`)

        const listed = (list.body.data as unknown as Json[]).find((s) => s.id === row.id)
        expect(listed?.earnsCommission).toBe(false)
      })

      it.each([
        ['text', 'yes'],
        ['a number', 1],
        ['nothing but null', null],
      ])('is refused as %s, on creation and on edit, with a sentence', async (_label, bad) => {
        seq += 1
        const name = `${SERVICE_PREFIX} ${TAG} ${seq}`
        const created = await call('POST', '', {
          category: 'clinic',
          name,
          amount: 10000,
          earnsCommission: bad,
        })
        expect(created.status).toBe(400)
        expect(String(created.body.error)).toMatch(/commission/i)
        const rows = await db.select().from(services).where(eq(services.name, name))
        expect(rows).toHaveLength(0)

        const row = await service()
        const edited = await call('PATCH', `/${row.id}`, { earnsCommission: bad })
        expect(edited.status).toBe(400)
        expect((await storedService(row.id as string)).earnsCommission).toBe(true)
      })
    })

    // Task 8.4 (P2-13): an X-ray is charged from the active X-ray service linked to its type, so a type has
    // ONE price. The Services form now sets the link; the routes refuse a second active service for a type
    // with a sentence (the database has no constraint to do it), on create, edit, approve and restore. A
    // pending change request does not count; "active" means switched on and approved.
    describe('the service’s X-ray type', () => {
      const xray = (typeId: unknown, over: Json = {}) =>
        service({ category: 'xray', xrayTypeId: typeId, ...over })

      it('POST / PATCH store xrayTypeId', async () => {
        const a = await xrayType()
        const b = await xrayType()

        const created = await xray(a.id)
        expect(created.xrayTypeId).toBe(a.id)
        expect((await storedService(created.id as string)).xrayTypeId).toBe(a.id)

        const moved = await call('PATCH', `/${created.id}`, { xrayTypeId: b.id })
        expect(moved.status).toBe(200)
        expect(moved.data.xrayTypeId).toBe(b.id)

        // An edit that does not mention it leaves it as it was.
        await call('PATCH', `/${created.id}`, { amount: 12000 })
        expect((await storedService(created.id as string)).xrayTypeId).toBe(b.id)

        const cleared = await call('PATCH', `/${created.id}`, { xrayTypeId: null })
        expect(cleared.status).toBe(200)
        expect((await storedService(created.id as string)).xrayTypeId).toBeNull()
      })

      it('linking a type already used by another active xray service answers 409', async () => {
        const a = await xrayType()
        const b = await xrayType()
        const first = await xray(a.id)

        // Create: refused with a sentence that names the type and the service, and nothing is stored.
        seq += 1
        const name = `${SERVICE_PREFIX} ${TAG} ${seq}`
        const second = await call('POST', '', {
          category: 'xray',
          name,
          amount: 10000,
          xrayTypeId: a.id,
        })
        expect(second.status).toBe(409)
        expect(String(second.body.error)).toContain(a.displayName)
        expect(String(second.body.error)).toContain(first.name as string)
        expect(String(second.body.error)).toMatch(/already priced/i)
        expect(await db.select().from(services).where(eq(services.name, name))).toHaveLength(0)

        // Edit: moving another xray service onto the type, or turning a clinic service into an X-ray
        // service of that type, is refused too, and the row keeps what it had.
        const other = await xray(b.id)
        const moved = await call('PATCH', `/${other.id}`, { xrayTypeId: a.id })
        expect(moved.status).toBe(409)
        expect(String(moved.body.error)).toContain(first.name as string)
        expect((await storedService(other.id as string)).xrayTypeId).toBe(b.id)

        const clinic = await service()
        const recategorised = await call('PATCH', `/${clinic.id}`, {
          category: 'xray',
          xrayTypeId: a.id,
        })
        expect(recategorised.status).toBe(409)
        expect((await storedService(clinic.id as string)).category).toBe('clinic')

        // A second service for the type may exist while it is switched off, but cannot be switched on.
        const spare = await xray(a.id, { isActive: false })
        expect((await storedService(spare.id as string)).isActive).toBe(false)
        const switchedOn = await call('PATCH', `/${spare.id}`, { isActive: true })
        expect(switchedOn.status).toBe(409)
        expect((await storedService(spare.id as string)).isActive).toBe(false)

        // The service that holds the type may be saved again with it (the form sends every field).
        const resaved = await call('PATCH', `/${first.id}`, {
          category: 'xray',
          xrayTypeId: a.id,
          isActive: true,
          amount: 11000,
        })
        expect(resaved.status).toBe(200)
        expect((await storedService(first.id as string)).amount).toBe(11000)
      })

      it('lets a type go to another service once the first is switched off, retired, or not yet approved', async () => {
        const a = await xrayType()
        const first = await xray(a.id)
        await call('PATCH', `/${first.id}`, { isActive: false })
        const second = await xray(a.id)
        expect((await storedService(second.id as string)).xrayTypeId).toBe(a.id)

        // Retired: the delete switches the service off.
        const b = await xrayType()
        const old = await xray(b.id)
        expect((await call('DELETE', `/${old.id}`)).status).toBe(200)
        const replacement = await xray(b.id)
        expect((await storedService(replacement.id as string)).xrayTypeId).toBe(b.id)

        // Not approved: a service waiting for review does not price the type.
        const c = await xrayType()
        const waiting = await xray(c.id)
        await call('PATCH', `/${waiting.id}`, { status: 'pending' })
        const live = await xray(c.id)
        expect((await storedService(live.id as string)).xrayTypeId).toBe(c.id)
      })

      it('a new service waiting for review does not count, and is checked when an administrator approves it', async () => {
        const a = await xrayType()
        const first = await xray(a.id)
        asReceptionist()
        seq += 1
        const proposed = await call('POST', '', {
          category: 'xray',
          name: `${SERVICE_PREFIX} ${TAG} ${seq}`,
          amount: 10000,
          xrayTypeId: a.id,
        })
        // Waiting for review it prices nothing, so it is not refused.
        expect(proposed.status).toBe(201)
        expect(proposed.data.status).toBe('pending')

        asAdmin()
        const approved = await call('PATCH', `/${proposed.data.id}`, { status: 'active' })
        expect(approved.status).toBe(409)
        expect(String(approved.body.error)).toContain(first.name as string)
        expect((await storedService(proposed.data.id as string)).status).toBe('pending')

        // With the first one switched off, the same approval goes through.
        await call('PATCH', `/${first.id}`, { isActive: false })
        const live = await call('PATCH', `/${proposed.data.id}`, { status: 'active' })
        expect(live.status).toBe(200)
        expect((await storedService(proposed.data.id as string)).status).toBe('active')
      })

      it('does not stop a save of a service that already shares its type with another (older data)', async () => {
        const a = await xrayType()
        const first = await xray(a.id)
        // Two active services for one type, as the database could hold before the rule.
        seq += 1
        const [dup] = await db
          .insert(services)
          .values({
            category: 'xray',
            name: `${SERVICE_PREFIX} ${TAG} ${seq}`,
            amount: 10000,
            xrayTypeId: a.id,
            status: 'active',
            createdById: adminUserId,
          })
          .returning()

        const saved = await call('PATCH', `/${dup.id}`, {
          category: 'xray',
          xrayTypeId: a.id,
          isActive: true,
          amount: 13000,
        })

        expect(saved.status).toBe(200)
        expect((await storedService(dup.id)).amount).toBe(13000)
        expect((await storedService(first.id as string)).xrayTypeId).toBe(a.id)
      })

      it('approve applies xrayTypeId', async () => {
        const a = await xrayType()
        const row = await xray(null)
        asReceptionist()

        const proposed = await call('PATCH', `/${row.id}`, { xrayTypeId: a.id })

        expect(proposed.status).toBe(202)
        expect((proposed.data.requestedValue as Json).xrayTypeId).toBe(a.id)
        expect((await storedService(row.id as string)).xrayTypeId).toBeNull()

        asAdmin()
        const approved = await call('PATCH', `/requests/${proposed.data.id}/approve`)
        expect(approved.status).toBe(200)
        expect((await storedService(row.id as string)).xrayTypeId).toBe(a.id)
      })

      it('approve answers 409 when another service has taken the type meanwhile, and the request stays pending', async () => {
        const a = await xrayType()
        const row = await xray(null)
        asReceptionist()
        const proposed = await call('PATCH', `/${row.id}`, { xrayTypeId: a.id })
        expect(proposed.status).toBe(202)

        // The pending request does not count: an administrator can still give the type to another service.
        asAdmin()
        const taker = await xray(a.id)
        expect((await storedService(taker.id as string)).xrayTypeId).toBe(a.id)

        const approved = await call('PATCH', `/requests/${proposed.data.id}/approve`)

        expect(approved.status).toBe(409)
        expect(String(approved.body.error)).toContain(taker.name as string)
        expect((await storedService(row.id as string)).xrayTypeId).toBeNull()
        const queue = await call('GET', '/pending')
        const still = (queue.body.data as unknown as Json[]).find((r) => r.id === proposed.data.id)
        expect(still?.status).toBe('pending')
      })

      it('never refuses a restore on account of the very service being restored', async () => {
        const a = await xrayType()
        const row = await xray(a.id)
        expect((await call('DELETE', `/${row.id}`)).status).toBe(200)
        // A retired service switched on again through the API prices the type while it is retired
        // (the price lookup does not look at the retired flag) ...
        expect((await call('PATCH', `/${row.id}`, { isActive: true })).status).toBe(200)

        // ... and bringing it back is not refused because of itself.
        const restored = await call('POST', `/${row.id}/restore`)

        expect(restored.status).toBe(200)
        expect((await storedService(row.id as string)).deletedAt).toBeNull()
      })

      it('restoring a second service for a used type answers 409', async () => {
        const a = await xrayType()
        const first = await xray(a.id)
        expect((await call('DELETE', `/${first.id}`)).status).toBe(200)
        // The type is free while the first service is retired, so another service takes it.
        const second = await xray(a.id)

        const refused = await call('POST', `/${first.id}/restore`)

        expect(refused.status).toBe(409)
        expect(String(refused.body.error)).toContain(second.name as string)
        expect(String(refused.body.error)).toContain(a.displayName)
        expect((await storedService(first.id as string)).deletedAt).not.toBeNull()

        // Once the other one is retired the first comes back (switched off, as every restore does).
        expect((await call('DELETE', `/${second.id}`)).status).toBe(200)
        const restored = await call('POST', `/${first.id}/restore`)
        expect(restored.status).toBe(200)
        expect((await storedService(first.id as string)).deletedAt).toBeNull()
      })
    })
  }
)
