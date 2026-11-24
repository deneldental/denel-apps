/**
 * Task 8.21-D1 (P2-175, P2-178): a retail product is counted in single ITEMS.
 *
 * Add Product used to keep stock in packs ("Number of Packs"), the price per item and the cost per pack,
 * so a sale of 3 floss took 3 packs off the stock and stored a profit of (1000 - 7000) * 3. From this task
 * on `stockQuantity` is a number of items and `costPrice` is the cost of ONE item; the pack column is no
 * longer read: it is ignored on input (what the form still sends is dropped, never stored above 1) and is
 * always 1 on output. A change of the stock through PATCH leaves an audit row with the figure it replaced,
 * so a stock edit is no longer anonymous (P2-178: an overwrite of "Number of Packs" left no trace at all).
 *
 * DB-free: lib/rbac, the lock-aware permission check, the audit log and the DB are mocked.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

vi.mock('../../src/lib/rbac')
vi.mock('../../src/routes/settings', () => ({ canPerformAction: vi.fn() }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))

/** What the table holds for the product being read or changed. */
let stored: Record<string, unknown> | undefined
const inserted: Array<Record<string, unknown>> = []
const updated: Array<Record<string, unknown>> = []
const lockedFor: string[] = []

/** `select().from().where()` that answers `rows` however it ends: awaited, or after `.limit()` / `.for()`. */
function answering(rows: unknown[]) {
  const query = Promise.resolve(rows) as Promise<unknown[]> &
    Record<'where' | 'limit', () => unknown> & { for: (strength: string) => unknown }
  query.where = () => query
  query.limit = () => query
  query.for = (strength) => {
    lockedFor.push(strength)
    return query
  }
  return query
}

const fakeDb = {
  select: vi.fn(() => ({ from: () => answering(stored ? [stored] : []) })),
  insert: vi.fn(() => ({
    values: (values: Record<string, unknown>) => {
      inserted.push(values)
      return { returning: async () => [{ id: 'item-new', ...values }] }
    },
  })),
  update: vi.fn(() => ({
    set: (values: Record<string, unknown>) => {
      updated.push(values)
      return {
        where: () => ({ returning: async () => (stored ? [{ ...stored, ...values }] : []) }),
      }
    },
  })),
  transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(fakeDb)),
}
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => fakeDb) }))

import { createAuditLog } from '../../src/lib/audit'
import { getCurrentUser, isAdmin } from '../../src/lib/rbac'
import { productsApp } from '../../src/routes/products'
import { canPerformAction } from '../../src/routes/settings'

type PermissionCheck = Awaited<ReturnType<typeof canPerformAction>>
type Product = Record<string, unknown> & { quantityPerPack: number }
type JsonBody = { success?: boolean; error?: string; data?: Product | Product[] }

/** The floss of the walk: 60 items (it was 5 packs of 12), GHS 10 an item, GHS 5.83 of cost an item. */
const FLOSS = {
  id: 'item-floss',
  name: 'W10 Floss',
  sellable: true,
  price: 1000,
  costPrice: 583,
  stockQuantity: 60,
  quantityPerPack: 1,
}

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/products', productsApp)
  return app
}
const send = (method: string, path: string, body?: unknown) =>
  makeApp().request(`/api/products${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const read = async (res: Response) => (await res.json()) as JsonBody

describe('retail products are counted in single items', () => {
  beforeEach(() => {
    stored = undefined
    inserted.length = 0
    updated.length = 0
    lockedFor.length = 0
    vi.mocked(getCurrentUser).mockResolvedValue({
      id: 'user-reception-001',
      email: 'reception@deneldental.com',
      name: 'Reception',
      role: 'user',
      roleId: 'receptionist',
    })
    vi.mocked(isAdmin).mockResolvedValue(false)
    vi.mocked(canPerformAction).mockResolvedValue({ allowed: true } as PermissionCheck)
  })
  afterEach(() => vi.clearAllMocks())

  describe('POST /api/products', () => {
    it('stores the stock as the items it was given and the cost as the cost of one item', async () => {
      const res = await send('POST', '', {
        name: 'W10 Floss',
        price: 1000,
        costPrice: 583,
        stockQuantity: 60,
      })

      expect(res.status).toBe(200)
      expect(inserted).toHaveLength(1)
      expect(inserted[0]).toMatchObject({
        name: 'W10 Floss',
        price: 1000,
        costPrice: 583,
        stockQuantity: 60,
        sellable: true,
        source: 'product',
      })
    })

    it('ignores a pack: what an older form still sends is dropped and the pack is stored as 1', async () => {
      const res = await send('POST', '', {
        name: 'W10 Floss',
        price: 1000,
        costPrice: 7000,
        stockQuantity: 5,
        quantityPerPack: 12,
      })

      expect(res.status).toBe(200)
      expect(inserted[0].quantityPerPack).toBe(1)
      // Nothing is multiplied or divided by the pack: the numbers are stored as they were typed.
      expect(inserted[0]).toMatchObject({ stockQuantity: 5, costPrice: 7000 })
      expect(((await read(res)).data as Product).quantityPerPack).toBe(1)
    })

    it('answers a pack of 1 when none is sent', async () => {
      await send('POST', '', { name: 'Brush', price: 1500 })

      expect(inserted[0].quantityPerPack).toBe(1)
    })
  })

  describe('GET /api/products', () => {
    it('answers a pack of 1 for every product, whatever an unconverted row still holds, and the stock as it is', async () => {
      stored = { ...FLOSS, stockQuantity: 5, quantityPerPack: 12 }

      const res = await send('GET', '')

      const rows = (await read(res)).data as Product[]
      expect(rows).toHaveLength(1)
      expect(rows[0].quantityPerPack).toBe(1)
      expect(rows[0]).toMatchObject({ stockQuantity: 5, costPrice: 583, price: 1000 })
    })

    it('answers a pack of 1 for one product by its id', async () => {
      stored = { ...FLOSS, quantityPerPack: 12 }

      const res = await send('GET', '/item-floss')

      expect(((await read(res)).data as Product).quantityPerPack).toBe(1)
    })
  })

  describe('PATCH /api/products/:id', () => {
    beforeEach(() => {
      stored = { ...FLOSS, stockQuantity: 5 }
    })

    it('does not write a pack and answers a pack of 1', async () => {
      const res = await send('PATCH', '/item-floss', { name: 'W10 Floss 50 m', quantityPerPack: 6 })

      expect(res.status).toBe(200)
      expect(updated).toHaveLength(1)
      expect(updated[0]).not.toHaveProperty('quantityPerPack')
      expect(updated[0].name).toBe('W10 Floss 50 m')
      expect(((await read(res)).data as Product).quantityPerPack).toBe(1)
    })

    it('leaves an audit row for a stock edit that names the figure it replaced and the one it wrote', async () => {
      const res = await send('PATCH', '/item-floss', { stockQuantity: 60 })

      expect(res.status).toBe(200)
      expect(createAuditLog).toHaveBeenCalledTimes(1)
      expect(createAuditLog).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({
          userId: 'user-reception-001',
          action: 'update',
          module: 'products',
          entityId: 'item-floss',
          entityName: 'W10 Floss',
          changes: { stockQuantity: { from: 5, to: 60 } },
        })
      )
    })

    it('keeps the other edited fields in the audit row beside the stock', async () => {
      await send('PATCH', '/item-floss', { name: 'W10 Floss 50 m', stockQuantity: 12, price: 1100 })

      expect(createAuditLog).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({
          changes: {
            name: 'W10 Floss 50 m',
            price: 1100,
            stockQuantity: { from: 5, to: 12 },
          },
        })
      )
    })

    it('reads the stock under a row lock, so the figure it records is the one it overwrote', async () => {
      await send('PATCH', '/item-floss', { stockQuantity: 60 })

      expect(fakeDb.transaction).toHaveBeenCalledTimes(1)
      expect(lockedFor).toEqual(['update'])
    })

    it('does not call it a stock change when the form sends the stock back unchanged', async () => {
      // The edit sheet sends every field on every save.
      await send('PATCH', '/item-floss', { name: 'W10 Floss 50 m', stockQuantity: 5 })

      const [, entry] = vi.mocked(createAuditLog).mock.calls[0]
      expect(entry.changes).toEqual({ name: 'W10 Floss 50 m' })
    })

    it('has no stock entry in the audit row when the stock was not sent', async () => {
      await send('PATCH', '/item-floss', { price: 1100 })

      const [, entry] = vi.mocked(createAuditLog).mock.calls[0]
      expect(entry.changes).toEqual({ price: 1100 })
    })

    it('answers 404 for a product that is not there and writes nothing', async () => {
      stored = undefined

      const res = await send('PATCH', '/item-gone', { stockQuantity: 60 })

      expect(res.status).toBe(404)
      expect((await read(res)).error).toBe('Not found')
      expect(updated).toEqual([])
      expect(createAuditLog).not.toHaveBeenCalled()
    })
  })
})
