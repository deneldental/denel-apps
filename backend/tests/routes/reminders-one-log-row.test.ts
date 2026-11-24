/**
 * Task 8.21-C (P2-173): ONE payment reminder is ONE row in the SMS log.
 *
 * `POST /api/reminders/payment` writes the cooldown reservation (type `payment_reminder`, with the patient)
 * under its lock, commits it, and then sends. `sendSMS` used to write a second row for the same text (type
 * `bulk`, no patient), so the log read as two texts. The route now asks `sendSMS` for no row of its own
 * (`skipLog`). tests/routes/reminders.test.ts pins what the route hands `sendSMS`; here the route runs over
 * the REAL `sendSMS` (Hubtel is a `fetch` stub, the database a recording fake) and what lands in
 * `sms_messages` is counted, for each of the four ways a text ends: sent, refused by Hubtel, held back
 * for a detail nobody filled, and a throw (the real `sendSMS` throws in production with no Hubtel keys).
 * The reservation row also learns the provider's message id (fix round 1): the SMS history's Check button
 * needs it.
 */
import { getTableName } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  patient: null as Record<string, unknown> | null,
  rows: [] as Array<Record<string, unknown>>,
  counter: 0,
}))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/integrations', () => ({
  getHubtelConfig: vi.fn(async () => ({
    clientId: 'card-id',
    clientSecret: 'card-secret',
    senderId: 'CardSender',
  })),
}))
vi.mock('../../src/lib/plan-overdue', () => ({
  overdueAmountForPatient: vi.fn(async () => 45_000),
}))
vi.mock('../../src/lib/branding', () => ({
  getBranding: vi.fn(async () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' })),
}))

import { getDb } from '../../src/db'
import { getHubtelConfig } from '../../src/lib/integrations'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { remindersApp } from '../../src/routes/reminders'

const PATIENT = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Ama Mensah',
  phone: '0240000001',
  isChild: false,
  guardianPhone: null,
}

/**
 * A database that records every `sms_messages` insert, whoever makes it: the route's (which reads the id
 * back with `.returning`) and `sendSMS`'s (which awaits `.values(...)` itself). Reads answer "no earlier
 * reminder", so the cooldown is open.
 */
function fakeDb() {
  const db: Record<string, unknown> = {
    query: { patients: { findFirst: vi.fn(async () => state.patient) } },
    execute: vi.fn(async () => undefined),
    select: () => ({
      from: (table: unknown) => ({
        where: () => {
          const rows =
            getTableName(table as never) === 'sms_messages'
              ? state.rows.filter((r) => r.type === 'payment_reminder' && r.status === 'sent')
              : []
          return { limit: async () => rows, orderBy: async () => rows }
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: (value: Record<string, unknown> | Array<Record<string, unknown>>) => {
        if (getTableName(table as never) !== 'sms_messages') return Promise.resolve()
        const written = (Array.isArray(value) ? value : [value]).map((row) => ({
          id: `row-${++state.counter}`,
          sentAt: new Date(),
          ...row,
        }))
        state.rows.push(...written)
        const done = Promise.resolve(undefined)
        return Object.assign(done, { returning: async () => [{ id: written[0].id }] })
      },
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          Object.assign(state.rows[0], values)
        },
      }),
    }),
  }
  db.transaction = async (fn: (tx: unknown) => unknown) => fn(db)
  return db as unknown as ReturnType<typeof getDb>
}

/** What Hubtel answers: like its single-send API, or a refusal. */
function stubHubtel(ok = true) {
  const requests: Array<Record<string, unknown>> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body ?? '{}')))
      return ok
        ? new Response(JSON.stringify({ messageId: 'hubtel-msg-1', status: 0 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        : new Response('bad request', { status: 400 })
    })
  )
  return requests
}

async function remind() {
  const app = new Hono<HonoEnv>()
  app.route('/api/reminders', remindersApp)
  const res = await app.request('/api/reminders/payment', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ patientId: PATIENT.id }),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

beforeEach(() => {
  state.patient = PATIENT
  state.rows = []
  state.counter = 0
  vi.mocked(getDb).mockReturnValue(fakeDb())
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'u-1',
    email: 'staff@deneldental.com',
    name: 'Staff',
    role: 'user',
    roleId: 'staff',
  })
  vi.mocked(checkPermission).mockResolvedValue(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('one payment reminder, one row in the SMS log (P2-173)', () => {
  it('a reminder that went out leaves exactly one row: the reservation, with the patient and the sender', async () => {
    const hubtel = stubHubtel()

    const { status } = await remind()

    expect(status).toBe(200)
    expect(hubtel).toHaveLength(1)
    expect(state.rows).toHaveLength(1)
    expect(state.rows[0]).toMatchObject({
      type: 'payment_reminder',
      status: 'sent',
      patientId: PATIENT.id,
      recipient: '0240000001',
      from: 'CardSender',
      sentById: 'u-1',
      // The provider's id for the text, kept on this one row: the SMS history's Check button reads it.
      messageId: 'hubtel-msg-1',
    })
    // No second row of type `bulk` for the same text.
    expect(state.rows.filter((r) => r.type === 'bulk')).toEqual([])
    expect(state.rows[0].content).toBe(hubtel[0].Content)
  })

  it('a reminder Hubtel refused is still one row, marked failed, and the cooldown is released', async () => {
    stubHubtel(false)

    const { status, body } = await remind()

    expect(status).toBe(500)
    expect(body.code).toBe('SMS_SEND_FAILED')
    expect(state.rows).toHaveLength(1)
    expect(state.rows[0]).toMatchObject({ type: 'payment_reminder', status: 'failed' })
    // Nothing in the log can start the cooldown now.
    expect(state.rows.filter((r) => r.status === 'sent')).toEqual([])
  })

  it('a text held back for a detail nobody filled is still one row, marked failed, and nothing is sent', async () => {
    // A name that looks like a detail: the text keeps its braces, so `sendSMS` holds it back.
    state.patient = { ...PATIENT, name: 'Ama {url}' }
    const hubtel = stubHubtel()

    const { status, body } = await remind()

    expect(status).toBe(500)
    expect(body.code).toBe('SMS_SEND_FAILED')
    expect(hubtel).toHaveLength(0)
    expect(state.rows).toHaveLength(1)
    // The status stays the bare word the patient app compares exactly; the reason is in the log.
    expect(state.rows[0]).toMatchObject({ type: 'payment_reminder', status: 'failed' })
    expect(state.rows.filter((r) => r.type === 'bulk')).toEqual([])
    expect(state.rows.filter((r) => r.status === 'sent')).toEqual([])
  })

  it('a send that throws is still one row, marked failed, and the cooldown is released', async () => {
    // Production with no Hubtel keys: the real `sendSMS` throws before it sends or writes anything.
    vi.mocked(getHubtelConfig).mockResolvedValueOnce(null)
    const hubtel = stubHubtel()

    const { status, body } = await remind()

    expect(status).toBe(500)
    expect(body.code).toBe('SMS_SEND_FAILED')
    expect(hubtel).toHaveLength(0)
    expect(state.rows).toHaveLength(1)
    expect(state.rows[0]).toMatchObject({ type: 'payment_reminder', status: 'failed' })
    expect(state.rows.filter((r) => r.status === 'sent')).toEqual([])
  })

  it('a refused text keeps a bare failed status and no message id', async () => {
    stubHubtel(false)

    await remind()

    expect(state.rows[0].status).toBe('failed')
    expect(state.rows[0]).not.toHaveProperty('messageId')
  })
})
