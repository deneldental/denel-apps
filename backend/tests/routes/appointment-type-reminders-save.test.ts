/**
 * PUT /api/appointment-type-reminders/:typeId — what a save refuses and how it writes (audit 2,
 * L2-7 and L2-12(b); the controller's add-on for audit items 3-20 and sec-15).
 *
 * Refused as a plain sentence BEFORE anything is written (a 400, never a list of validation
 * issues):
 *   - a "before the appointment" stage needs a whole number of hours, 1 to 720; any other stage
 *     has none;
 *   - at most 24 stages in one save;
 *   - no two stages with the same trigger, hours and template.
 *
 * Written under one lock per appointment type, by difference (L2-7): a stage that is unchanged
 * keeps its id, so the "already reminded" ledger (`appointment_type_reminder_sends`, which goes
 * with a stage when the stage is deleted) is not emptied by a save; a changed one is updated, a
 * removed one deleted, a new one inserted. The templates the stages use are locked before their
 * text is checked (L2-12(b)). `isActive` stays as it was sent.
 *
 * The database is a fake that records what the transaction does, in order; the same save against
 * a real database — two overlapping saves leaving ONE stage, the ledger surviving a save that
 * changes nothing — is in the fix report's scratch-database evidence.
 */
import { getTableName, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

type Stored = {
  id: string
  triggerType: string
  offsetHours: number | null
  templateId: string
  isActive: boolean
}

const state = vi.hoisted(() => ({
  templates: [] as Array<{ id: string; name: string; messageTemplate: string }>,
  stored: [] as Array<{
    id: string
    triggerType: string
    offsetHours: number | null
    templateId: string
    isActive: boolean
  }>,
  /** Everything the transaction did, in order. */
  events: [] as string[],
  inserted: [] as Array<Record<string, unknown>>,
  updated: [] as Array<{ id: string; values: Record<string, unknown> }>,
  deleted: [] as string[][],
  transactions: 0,
  /** What the INSERT throws, if anything. */
  insertFails: null as unknown,
}))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/logger', () => ({ logError: vi.fn(), logger: { error: vi.fn() } }))
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => fakeDb()) }))

import { reminderTemplates } from '../../src/db/schema'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { appointmentTypeRemindersApp } from '../../src/routes/appointment-type-reminders'

const dialect = new PgDialect()
const render = (query: SQL) => dialect.sqlToQuery(query)

function fakeTx() {
  return {
    execute: async (query: SQL) => {
      const { sql, params } = render(query)
      state.events.push(`execute ${sql} ${JSON.stringify(params)}`)
    },
    select: () => {
      let table: unknown
      const b = {
        from(t: unknown) {
          table = t
          return b
        },
        where: () => b,
        orderBy: (...order: SQL[]) => {
          state.events.push(`order ${order.map((o) => render(o).sql).join(', ')}`)
          return b
        },
        for(mode: string) {
          state.events.push(`lock ${getTableName(table as never)} ${mode}`)
          return b
        },
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
          const name = getTableName(table as never)
          state.events.push(`read ${name}`)
          const rows = table === reminderTemplates ? state.templates : state.stored
          return Promise.resolve(rows).then(resolve, reject)
        },
      }
      return b
    },
    delete: (_t: unknown) => ({
      where: async (cond: SQL) => {
        state.events.push('delete')
        state.deleted.push(render(cond).params.map(String))
      },
    }),
    update: (_t: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: async (cond: SQL) => {
          state.events.push('update')
          state.updated.push({ id: String(render(cond).params[0]), values })
        },
      }),
    }),
    insert: (_t: unknown) => ({
      values: async (rows: Array<Record<string, unknown>>) => {
        if (state.insertFails) throw state.insertFails
        state.events.push('insert')
        state.inserted.push(...rows)
      },
    }),
  }
}

function fakeDb() {
  return {
    // Everything happens inside the transaction, under the lock: a read outside it would be the
    // unlocked check this change removes.
    select: () => {
      throw new Error('read outside the transaction')
    },
    transaction: async (work: (tx: ReturnType<typeof fakeTx>) => Promise<unknown>) => {
      state.transactions += 1
      state.events.push('begin')
      try {
        const result = await work(fakeTx())
        state.events.push('commit')
        return result
      } catch (err) {
        state.events.push('rollback')
        throw err
      }
    },
  }
}

const app = new Hono<HonoEnv>()
app.route('/api/appointment-type-reminders', appointmentTypeRemindersApp)

const TYPE_ID = '3f1b2c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d'

type Sent = {
  triggerType?: unknown
  offsetHours?: unknown
  templateId?: unknown
  isActive?: unknown
}
const put = (reminders: unknown, typeId = 'default') =>
  app.request(`/api/appointment-type-reminders/${typeId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: typeof reminders === 'string' ? reminders : JSON.stringify({ reminders }),
  })

const REMINDER = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Appointment — Reminder',
  messageTemplate:
    'Hello {patientName}, this is a reminder of your appointment on {date} at {time}.',
}
const SHORT = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Short reminder',
  messageTemplate: 'Hi {firstName}, see you on {date}.',
}
const CONFIRM_LINK = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Appointment — Confirmation link',
  messageTemplate:
    'Hi {name}, reminder: appointment at {ClinicName} on {date} at {time} with {doctor}. Confirm or cancel: {url}',
}

const hoursBefore = (hours: number | null, templateId = REMINDER.id, extra: Sent = {}): Sent => ({
  triggerType: 'before_appointment',
  offsetHours: hours,
  templateId,
  ...extra,
})
const onBooking = (templateId = REMINDER.id, extra: Sent = {}): Sent => ({
  triggerType: 'on_booking',
  offsetHours: null,
  templateId,
  ...extra,
})
const stored = (
  id: string,
  triggerType: string,
  offsetHours: number | null,
  templateId = REMINDER.id,
  isActive = true
): Stored => ({ id, triggerType, offsetHours, templateId, isActive })

const answerOf = async (res: Response) => ({ status: res.status, body: await res.json() })

beforeEach(() => {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'u-1',
    email: 'admin@deneldental.com',
    name: 'Admin',
    role: 'user',
    roleId: 'admin',
  })
  vi.mocked(checkPermission).mockResolvedValue(true)
  state.templates = [REMINDER, SHORT, CONFIRM_LINK]
  state.stored = []
  state.events = []
  state.inserted = []
  state.updated = []
  state.deleted = []
  state.transactions = 0
  state.insertFails = null
})
afterEach(() => vi.clearAllMocks())

// ── What is refused, before anything is written ───────────────────────────────

describe('PUT — hours', () => {
  const HOURS_MISSING = 'Enter how many hours before the appointment to send it (1 or more).'

  it.each([
    ['-5', -5],
    ['0', 0],
    ['nothing sent', undefined],
    ['null (what NaN becomes in JSON)', null],
  ])('a stage before the appointment with %s hours is refused with a sentence', async (_label, hours) => {
    const res = await put([hoursBefore(hours as number | null)])
    expect(await answerOf(res)).toEqual({ status: 400, body: { error: HOURS_MISSING } })
    expect(state.transactions).toBe(0)
    expect(state.events).toEqual([])
  })

  it('NaN really does arrive as null: JSON has no NaN', async () => {
    const body = JSON.stringify({
      reminders: [
        { triggerType: 'before_appointment', offsetHours: Number.NaN, templateId: REMINDER.id },
      ],
    })
    expect(body).toContain('"offsetHours":null')
    expect((await answerOf(await put(body))).body).toEqual({ error: HOURS_MISSING })
  })

  it('1.5 hours is refused: the hours are a whole number', async () => {
    const res = await put([hoursBefore(1.5)])
    expect(await answerOf(res)).toEqual({
      status: 400,
      body: { error: 'Enter the hours as a whole number, such as 24.' },
    })
    expect(state.transactions).toBe(0)
  })

  it('721 hours is refused, and says what the most is', async () => {
    const res = await put([hoursBefore(721)])
    expect(await answerOf(res)).toEqual({
      status: 400,
      body: {
        error: 'A reminder cannot be sent more than 720 hours (30 days) before the appointment.',
      },
    })
    expect(state.transactions).toBe(0)
  })

  it.each([1, 2, 24, 48, 720])('%s hours is accepted', async (hours) => {
    const res = await put([hoursBefore(hours)])
    expect(res.status).toBe(200)
    expect(state.inserted).toEqual([expect.objectContaining({ offsetHours: hours })])
  })

  it('a text, a boolean or an object for the hours is refused like a missing number', async () => {
    for (const hours of ['24', true, { n: 24 }, [24]]) {
      const res = await put([hoursBefore(hours as never)])
      expect(await answerOf(res), JSON.stringify(hours)).toEqual({
        status: 400,
        body: { error: HOURS_MISSING },
      })
    }
    expect(state.transactions).toBe(0)
  })

  it('an on-booking stage has no hours: a number is refused, none (or null) is accepted', async () => {
    const refused = await put([{ ...onBooking(), offsetHours: 24 }])
    expect(await answerOf(refused)).toEqual({
      status: 400,
      body: {
        error:
          'A reminder sent when the appointment is booked has no hours. Leave the hours empty.',
      },
    })
    expect(state.transactions).toBe(0)

    expect((await put([onBooking()])).status).toBe(200)
    expect((await put([{ triggerType: 'on_booking', templateId: REMINDER.id }])).status).toBe(200)
    expect(state.inserted.every((row) => row.offsetHours === null)).toBe(true)
  })

  it('names no validation library: a refusal is one key, one sentence', async () => {
    for (const bad of [
      hoursBefore(-5),
      hoursBefore(1.5),
      hoursBefore(721),
      { triggerType: 'x' },
      7,
      null,
    ]) {
      const { body } = await answerOf(await put([bad]))
      expect(Object.keys(body as object)).toEqual(['error'])
      expect(JSON.stringify(body)).not.toMatch(/invalid_type|expected|issues|zod|path/i)
    }
  })
})

describe('PUT — how many, and the same twice', () => {
  const stages = (n: number) => Array.from({ length: n }, (_, i) => hoursBefore(i + 1))

  it('25 stages are refused; 24 are accepted', async () => {
    const refused = await put(stages(25))
    expect(await answerOf(refused)).toEqual({
      status: 400,
      body: { error: 'A list can have at most 24 reminders. Remove some and save again.' },
    })
    expect(state.transactions).toBe(0)

    const accepted = await put(stages(24))
    expect(accepted.status).toBe(200)
    expect(state.inserted).toHaveLength(24)
  })

  it('the count is checked first: 25 stages that are also wrong are refused for being 25', async () => {
    const res = await put([...stages(24), hoursBefore(-5)])
    expect((await answerOf(res)).body).toEqual({
      error: 'A list can have at most 24 reminders. Remove some and save again.',
    })
  })

  it('two stages with the same trigger, hours and template are refused, active or not', async () => {
    const DUPLICATE = 'Two reminders have the same timing and the same message. Remove one of them.'
    const same = await put([hoursBefore(24), hoursBefore(24)])
    expect(await answerOf(same)).toEqual({ status: 400, body: { error: DUPLICATE } })

    const oneOff = await put([hoursBefore(24), hoursBefore(24, REMINDER.id, { isActive: false })])
    expect((await answerOf(oneOff)).body).toEqual({ error: DUPLICATE })

    const booking = await put([onBooking(), onBooking()])
    expect((await answerOf(booking)).body).toEqual({ error: DUPLICATE })

    // …in either letter case: the template id is the same template.
    const cased = await put([hoursBefore(24), hoursBefore(24, REMINDER.id.toUpperCase())])
    expect((await answerOf(cased)).body).toEqual({ error: DUPLICATE })
    expect(state.transactions).toBe(0)
  })

  it('a different hour, template or trigger is not a copy', async () => {
    const res = await put([
      hoursBefore(24),
      hoursBefore(48),
      hoursBefore(24, SHORT.id),
      onBooking(),
      onBooking(SHORT.id),
    ])
    expect(res.status).toBe(200)
    expect(state.inserted).toHaveLength(5)
  })

  it.each([
    ['not JSON', '{"reminders": [', 400],
    ['no list', '{}', 400],
    ['a list that is not a list', '{"reminders": "none"}', 400],
    ['a stage that is not an object', '{"reminders": [7]}', 400],
    [
      'a trigger nobody knows',
      JSON.stringify({ reminders: [{ triggerType: 'sometime', templateId: REMINDER.id }] }),
      400,
    ],
    [
      'a template that is not an id',
      JSON.stringify({ reminders: [hoursBefore(24, 'not-a-uuid')] }),
      400,
    ],
    [
      'an isActive that is not true or false',
      JSON.stringify({ reminders: [hoursBefore(24, REMINDER.id, { isActive: 'yes' })] }),
      400,
    ],
  ])('%s is a 400 with a sentence, not a server error', async (_label, body, status) => {
    const res = await put(body)
    expect(res.status).toBe(status)
    const { error, ...rest } = (await res.json()) as { error: string }
    expect(typeof error).toBe('string')
    expect(error.length).toBeGreaterThan(10)
    expect(rest).toEqual({})
    expect(state.transactions).toBe(0)
  })
})

describe('PUT — isActive stays as it was sent', () => {
  it('a new stage sent switched off is stored switched off; sent nothing, it is on', async () => {
    await put([hoursBefore(24, REMINDER.id, { isActive: false }), hoursBefore(48)])
    expect(state.inserted).toEqual([
      expect.objectContaining({ offsetHours: 24, isActive: false }),
      expect.objectContaining({ offsetHours: 48, isActive: true }),
    ])
  })

  it('a stage already stored is switched off, and on, by what is sent, in place', async () => {
    state.stored = [
      stored('s-24', 'before_appointment', 24, REMINDER.id, true),
      stored('s-48', 'before_appointment', 48, REMINDER.id, false),
    ]
    const res = await put([
      hoursBefore(24, REMINDER.id, { isActive: false }),
      hoursBefore(48, REMINDER.id, { isActive: true }),
    ])
    expect(res.status).toBe(200)
    expect(state.updated).toEqual([
      { id: 's-24', values: expect.objectContaining({ isActive: false }) },
      { id: 's-48', values: expect.objectContaining({ isActive: true }) },
    ])
    expect(state.deleted).toEqual([])
    expect(state.inserted).toEqual([])
  })
})

// ── How it is written ─────────────────────────────────────────────────────────

describe('PUT — one save of a type at a time, written by difference', () => {
  it('takes the type’s advisory lock first, before anything is read or written', async () => {
    await put([hoursBefore(24)], 'default')
    expect(state.events[0]).toBe('begin')
    expect(state.events[1]).toBe(
      `execute select pg_advisory_xact_lock(hashtext($1)) ["atr:default"]`
    )
    expect(state.events.slice(-1)).toEqual(['commit'])
  })

  it('the lock is the same for the same type however its id is written', async () => {
    await put([hoursBefore(24)], TYPE_ID)
    const lower = state.events[1]
    state.events = []
    await put([hoursBefore(24)], TYPE_ID.toUpperCase())
    expect(state.events[1]).toBe(lower)
    expect(lower).toBe(`execute select pg_advisory_xact_lock(hashtext($1)) ["atr:${TYPE_ID}"]`)
  })

  it('locks the templates it checks, in id order, after the type’s lock and before it reads the stages', async () => {
    await put([hoursBefore(24, SHORT.id), hoursBefore(48, REMINDER.id)])
    const events = state.events
    const advisory = events.findIndex((e) => e.startsWith('execute'))
    const order = events.indexOf('order "reminder_templates"."id" asc')
    const lock = events.indexOf('lock reminder_templates update')
    const stages = events.indexOf('read appointment_type_reminders')
    expect(advisory).toBeGreaterThan(-1)
    expect(order).toBeGreaterThan(advisory)
    expect(lock).toBeGreaterThan(order)
    expect(stages).toBeGreaterThan(lock)
  })

  it('a save that changes nothing writes nothing: every stage keeps its id (and so its "already reminded" ledger)', async () => {
    state.stored = [
      stored('s-24', 'before_appointment', 24),
      stored('s-book', 'on_booking', null, SHORT.id),
    ]
    const res = await put([hoursBefore(24), onBooking(SHORT.id)])

    expect(await answerOf(res)).toEqual({ status: 200, body: { success: true } })
    expect(state.events.filter((e) => ['delete', 'update', 'insert'].includes(e))).toEqual([])
  })

  it('removes only the stages that are gone, adds only the new ones, and leaves the rest alone', async () => {
    state.stored = [
      stored('s-24', 'before_appointment', 24),
      stored('s-48', 'before_appointment', 48),
      stored('s-book', 'on_booking', null),
    ]
    const res = await put([hoursBefore(24), hoursBefore(2, SHORT.id), onBooking()])

    expect(res.status).toBe(200)
    expect(state.deleted).toEqual([['s-48']])
    expect(state.updated).toEqual([])
    expect(state.inserted).toEqual([
      expect.objectContaining({
        appointmentTypeId: null,
        triggerType: 'before_appointment',
        offsetHours: 2,
        templateId: SHORT.id,
        isActive: true,
      }),
    ])
  })

  it('a stage whose hours or template changed is a new stage: the old one goes, the new one comes', async () => {
    state.stored = [stored('s-24', 'before_appointment', 24)]
    await put([hoursBefore(36)])
    expect(state.deleted).toEqual([['s-24']])
    expect(state.inserted).toEqual([expect.objectContaining({ offsetHours: 36 })])

    state.deleted = []
    state.inserted = []
    await put([hoursBefore(24, SHORT.id)])
    expect(state.deleted).toEqual([['s-24']])
    expect(state.inserted).toEqual([expect.objectContaining({ templateId: SHORT.id })])
  })

  it('an empty list removes every stage of the type, in one delete, without reading any template', async () => {
    state.stored = [stored('s-24', 'before_appointment', 24), stored('s-book', 'on_booking', null)]
    const res = await put([])
    expect(res.status).toBe(200)
    expect(state.deleted).toEqual([['s-24', 's-book']])
    expect(state.events).not.toContain('read reminder_templates')
  })

  it('stages of a type are inserted with that type’s id; the default has none', async () => {
    await put([hoursBefore(24)], TYPE_ID)
    expect(state.inserted).toEqual([expect.objectContaining({ appointmentTypeId: TYPE_ID })])
    state.inserted = []
    await put([hoursBefore(24)], TYPE_ID.toUpperCase())
    expect(state.inserted).toEqual([expect.objectContaining({ appointmentTypeId: TYPE_ID })])
  })

  it('nothing is written when a template cannot be filled: the refusal comes before the first write', async () => {
    state.stored = [stored('s-24', 'before_appointment', 24)]
    const res = await put([hoursBefore(48, CONFIRM_LINK.id)])
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toMatch(/^The stage 48 hours before/)
    expect(state.events.filter((e) => ['delete', 'update', 'insert'].includes(e))).toEqual([])
    // The transaction ended (nothing to undo) and its locks with it.
    expect(state.events.at(-1)).toBe('commit')
  })

  it('a unique violation (someone saved the same stage at the same moment) is a 409 with a sentence, not a 500', async () => {
    state.insertFails = Object.assign(new Error('Failed query'), {
      cause: { code: '23505', constraint: 'appointment_type_reminders_unique_stage' },
    })
    const res = await put([hoursBefore(24)])
    expect(await answerOf(res)).toEqual({
      status: 409,
      body: {
        error:
          'These reminders were saved by someone else a moment ago. Reload the page and try again.',
        code: 'STAGES_CHANGED',
      },
    })
    expect(state.events.at(-1)).toBe('rollback')
  })
})
