/**
 * Task 8.5, fix round 1 (review Minor 3) — a failure inside `POST /api/reports` is logged.
 *
 * The route's catch-all used to swallow the error: `catch { return 'Failed' }`. Since the task it also
 * covers the new reads (the day's payments and expenses for the till check), so a failure there was
 * an opaque 500 with nothing in the log. The answer is still a bare sentence (never the database's
 * text, never a stack); the error goes to `logError` with the route's context.
 *
 * DB-free: lib/rbac, the logger, the DB and the payments loader are mocked.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

/**
 * A `select().from().where()` that answers `rows` whether it is awaited there or after `.limit(1)`, so
 * the read that comes before the till check (the duplicate-day guard) finds nothing in the way.
 */
function answering(rows: unknown[]) {
  const done = Promise.resolve(rows) as Promise<unknown[]> & { limit: () => Promise<unknown[]> }
  done.limit = () => Promise.resolve(rows)
  return { from: () => ({ where: () => done }) }
}
const fakeDb = { select: vi.fn(() => answering([])) }

vi.mock('../../src/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/db')>()
  return { ...actual, getDb: vi.fn(() => fakeDb) }
})
vi.mock('../../src/lib/received-payments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/received-payments')>()
  return { ...actual, loadDailyPayments: vi.fn() }
})

import { logError } from '../../src/lib/logger'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { loadDailyPayments } from '../../src/lib/received-payments'
import { reportsApp } from '../../src/routes/reports'

const mockLoad = vi.mocked(loadDailyPayments)

/** What the form sends for a day with nothing in it. */
const BODY = {
  reportDate: '2098-08-04T00:00:00.000Z',
  checkedInCount: 0,
  newPatientsCount: 0,
  totalPayments: 0,
  totalExpenses: 0,
  balances: [],
  inventoryUsed: [],
}

async function post() {
  const app = new Hono<HonoEnv>()
  app.route('/api/reports', reportsApp)
  const res = await app.request('/api/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(BODY),
  })
  return { status: res.status, text: await res.text() }
}

describe('POST /api/reports when something fails inside it', () => {
  beforeEach(() => {
    vi.mocked(getCurrentUser).mockResolvedValue({
      id: 'user-reception-001',
      email: 'reception@deneldental.com',
      name: 'Reception',
      role: 'user',
      roleId: 'receptionist',
    })
    vi.mocked(checkPermission).mockResolvedValue(true)
    fakeDb.select.mockImplementation(() => answering([]))
  })
  afterEach(() => vi.clearAllMocks())

  it('logs a failed till check, and answers a bare sentence with none of its text', async () => {
    const failure = new Error('relation "payments" does not exist')
    mockLoad.mockRejectedValue(failure)

    const { status, text } = await post()

    expect(status).toBe(500)
    expect(JSON.parse(text)).toEqual({ error: 'Failed' })
    expect(text).not.toMatch(/relation|payments|stack|at /i)
    expect(logError).toHaveBeenCalledWith(failure, { context: '[reports/create]' })
  })

  it('logs a failure of the first read just the same', async () => {
    const failure = new Error('connection terminated unexpectedly')
    fakeDb.select.mockImplementation(() => {
      throw failure
    })

    const { status, text } = await post()

    expect(status).toBe(500)
    expect(JSON.parse(text)).toEqual({ error: 'Failed' })
    expect(logError).toHaveBeenCalledWith(failure, { context: '[reports/create]' })
  })
})
