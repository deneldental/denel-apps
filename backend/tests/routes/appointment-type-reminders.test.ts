/**
 * PUT /api/appointment-type-reminders/:typeId — a reminder stage only uses a template it can fill
 * (Task 4.4 fix round 2, review I2; walk problem P1-33).
 *
 * A stage fills only the free-form placeholders. The screen does not offer a template that needs
 * more, but PUT is open to every `appointments:update` holder, and it bound any template — so the
 * confirmation-link text ({doctor}, {url}) could be put on the 24-hour stage and every patient got
 * the braces. PUT now reads the submitted templates in one query and refuses an unknown one (it
 * used to be a foreign-key 500) and a binding a stage cannot fill. A stage identical to one already
 * stored is let through, so a screen that re-sends a legacy stage beside a new one is not locked out.
 *
 * Errors and the id format are pinned in appointment-type-reminders-errors.test.ts; what a save
 * refuses (hours, count, copies) and how it is written (one lock per type, by difference) in
 * appointment-type-reminders-save.test.ts.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

type Template = { id: string; name: string; messageTemplate: string }
type Stage = {
  triggerType: string
  offsetHours: number | null
  templateId: string
}

const state = vi.hoisted(() => ({
  /** Every template in the store. */
  templates: [] as Array<{ id: string; name: string; messageTemplate: string }>,
  /** The stages stored for the type being saved. */
  stored: [] as Array<{ triggerType: string; offsetHours: number | null; templateId: string }>,
  /** Whether the save's transaction ran, and what it inserted and switched. */
  replaced: false,
  inserted: [] as Array<Record<string, unknown>>,
  switched: [] as Array<Record<string, unknown>>,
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

import { appointmentTypeReminders, reminderTemplates } from '../../src/db/schema'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { appointmentTypeRemindersApp } from '../../src/routes/appointment-type-reminders'

/**
 * The save runs in one transaction. Inside it the templates read answers with every template in the
 * store (the route asks for the submitted ids and locks them; the double hands back what it holds
 * and the route must pick), and the stages read answers with the type's stored stages. The writes
 * are recorded: the inserts, and the stages whose switch was turned.
 */
function fakeDb() {
  const tx = {
    execute: async () => undefined,
    select: () => {
      let table: unknown
      const b = {
        from(t: unknown) {
          table = t
          return b
        },
        where: () => b,
        orderBy: () => b,
        for: () => b,
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
          if (table !== reminderTemplates && table !== appointmentTypeReminders) {
            return Promise.reject(new Error('unexpected table')).then(resolve, reject)
          }
          const rows =
            table === reminderTemplates
              ? state.templates
              : state.stored.map((s, i) => ({ id: `stored-${i}`, isActive: true, ...s }))
          return Promise.resolve(rows).then(resolve, reject)
        },
      }
      return b
    },
    delete: () => ({ where: async () => undefined }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          state.switched.push(values)
        },
      }),
    }),
    insert: () => ({
      values: async (rows: Array<Record<string, unknown>>) => {
        state.inserted.push(...rows)
      },
    }),
  }
  return {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      state.replaced = true
      return fn(tx)
    },
  }
}

const app = new Hono<HonoEnv>()
app.route('/api/appointment-type-reminders', appointmentTypeRemindersApp)

const put = (reminders: Array<Stage & { isActive?: boolean }>, typeId = 'default') =>
  app.request(`/api/appointment-type-reminders/${typeId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reminders }),
  })

const REMINDER: Template = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Appointment — Reminder',
  messageTemplate:
    'Hello {patientName}, this is a reminder of your dental appointment on {date} at {time}. Please call us if you need to reschedule.',
}
const CONFIRM_LINK: Template = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Appointment — Confirmation link',
  messageTemplate:
    'Hi {name}, reminder: appointment at {ClinicName} on {date} at {time} with {doctor}. Confirm or cancel: {url}',
}
const UNKNOWN_ID = '33333333-3333-4333-8333-333333333333'

beforeEach(() => {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'u-1',
    email: 'admin@deneldental.com',
    name: 'Admin',
    role: 'user',
    roleId: 'admin',
  })
  vi.mocked(checkPermission).mockResolvedValue(true)
  state.templates = [REMINDER, CONFIRM_LINK]
  state.stored = []
  state.replaced = false
  state.inserted = []
  state.switched = []
})
afterEach(() => vi.clearAllMocks())

describe('PUT /api/appointment-type-reminders/:typeId — the templates a stage may use', () => {
  it('a template a reminder can fill is accepted and saved', async () => {
    const res = await put([
      { triggerType: 'before_appointment', offsetHours: 24, templateId: REMINDER.id },
      { triggerType: 'on_booking', offsetHours: null, templateId: REMINDER.id },
    ])
    expect(res.status).toBe(200)
    expect(state.inserted).toEqual([
      expect.objectContaining({ offsetHours: 24, templateId: REMINDER.id }),
      expect.objectContaining({ triggerType: 'on_booking', templateId: REMINDER.id }),
    ])
  })

  it("a new stage on a template a reminder can't fill is refused, and nothing is written", async () => {
    const res = await put([
      { triggerType: 'before_appointment', offsetHours: 2, templateId: REMINDER.id },
      { triggerType: 'before_appointment', offsetHours: 24, templateId: CONFIRM_LINK.id },
    ])
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toBe(
      'The stage 24 hours before the appointment cannot use "Appointment — Confirmation link": a reminder fills only {firstName}, {patientName}, {clinicName}, {date}, {time}, {recipientName}, {recipientFirstName} and {forPatient}, so the patient would see {name}, {doctor} and {url} typed out as they are — choose another template for that stage.'
    )
    expect(state.inserted).toEqual([])
    expect(state.switched).toEqual([])
  })

  it('an on-booking stage is held to the same rule', async () => {
    const res = await put([
      { triggerType: 'on_booking', offsetHours: null, templateId: CONFIRM_LINK.id },
    ])
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toMatch(
      /^The on-booking stage cannot use "Appointment — Confirmation link"/
    )
    expect(state.inserted).toEqual([])
  })

  // Batch B1, 3-2: a double-brace text looked "fillable" to the check and reached the patient as `{Ama}`.
  it('a new stage on a template written with {{firstName}} is refused, named as typed (3-2)', async () => {
    const DOUBLE_BRACE: Template = {
      id: '44444444-4444-4444-8444-444444444444',
      name: 'Hello with double braces',
      messageTemplate: 'Hi {{firstName}}, see you on {{date}}.',
    }
    state.templates = [REMINDER, DOUBLE_BRACE]
    const res = await put([
      { triggerType: 'before_appointment', offsetHours: 24, templateId: DOUBLE_BRACE.id },
    ])
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toBe(
      'The stage 24 hours before the appointment cannot use "Hello with double braces": a reminder fills only {firstName}, {patientName}, {clinicName}, {date}, {time}, {recipientName}, {recipientFirstName} and {forPatient}, so the patient would see {{firstName}} and {{date}} typed out as they are — choose another template for that stage.'
    )
    expect(state.inserted).toEqual([])
  })

  it('an unknown template is a 400, not a database error', async () => {
    const res = await put([
      { triggerType: 'before_appointment', offsetHours: 24, templateId: UNKNOWN_ID },
    ])
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toBe(
      'A reminder stage names a template that does not exist; choose one from the list.'
    )
    expect(state.inserted).toEqual([])
  })

  it('a stage identical to one already stored is kept, even on such a template', async () => {
    // The walk's 24-hour stage uses the confirmation link. Adding a 2-hour stage re-sends it
    // unchanged; that must not lock the screen out (the stage is flagged there instead).
    state.stored = [
      { triggerType: 'before_appointment', offsetHours: 24, templateId: CONFIRM_LINK.id },
    ]
    const res = await put([
      {
        triggerType: 'before_appointment',
        offsetHours: 24,
        templateId: CONFIRM_LINK.id,
        isActive: false,
      },
      { triggerType: 'before_appointment', offsetHours: 2, templateId: REMINDER.id },
    ])
    expect(res.status).toBe(200)
    // The stored stage stays (its switch is turned off, in place); only the new one is added.
    expect(state.switched).toEqual([expect.objectContaining({ isActive: false })])
    expect(state.inserted).toEqual([expect.objectContaining({ offsetHours: 2 })])

    // …but moving it to another time is a new binding.
    state.inserted = []
    const moved = await put([
      { triggerType: 'before_appointment', offsetHours: 48, templateId: CONFIRM_LINK.id },
    ])
    expect(moved.status).toBe(400)
    expect(state.inserted).toEqual([])
  })

  it('an empty list still clears the stages without reading anything', async () => {
    const res = await put([])
    expect(res.status).toBe(200)
    expect(state.replaced).toBe(true)
    expect(state.inserted).toEqual([])
  })
})
