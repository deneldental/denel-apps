/**
 * Task 8.21-C fix round 1 (I-2): `POST /api/appointment-workflow/:id/send-confirmation` says "sent" only
 * for a text that went out.
 *
 * The route wrote the new link token, `confirmationSentAt = now`, and cleared the patient's earlier answer,
 * THEN called `sendSMS`, and never undid any of it: a refused, held or thrown text left a stamp for a text
 * nobody received (the Activities card then shows "Sent 10:15" and asks "already sent"), a token that killed
 * the link the patient already held, and a wiped Yes or No; a throw also left all of that behind a bare 500.
 * `routes/analytics.ts` counts the stamp as "confirmations sent".
 *
 * Now: the token goes in first (the link must resolve when the text lands) together with the cleared
 * answer, and `confirmationSentAt` is written in a SECOND update only after `sendSMS` answered success. On a
 * refused text, a held one or a throw, the previous token, answer and answer time are put back in ONE
 * compare-and-set update (`WHERE id = :id AND confirmationToken = :newToken`), so a second person's later
 * press, which rotated the token again, is not undone. No transaction is held over the Hubtel call.
 *
 * The database is a small stateful double: it applies the route's updates to one row and reads each
 * update's WHERE through the SQL dialect, so the compare-and-set predicate is what decides whether a
 * restore lands. The real-driver version of the same rule is in
 * `tests/integration/appointment-answers-omit-token.test.ts`.
 */
import { SMS_TEMPLATE_REGISTRY } from '@denel/utils'
import { getTableName } from 'drizzle-orm'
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
vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => ({})) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn().mockResolvedValue(null),
  syncAppointmentUpdated: vi.fn().mockResolvedValue(null),
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn() }))
vi.mock('../../src/lib/pending-medical-record-service', () => ({
  ensurePendingMedicalRecord: vi.fn().mockResolvedValue({}),
}))

import { getDb } from '../../src/db'
import { createAuditLog } from '../../src/lib/audit'
import { logError } from '../../src/lib/logger'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { sendSMS } from '../../src/lib/sms'
import { appointmentWorkflowApp } from '../../src/routes/appointment-workflow'

const CSRF = 'f'.repeat(64)
const OLD_TOKEN = 'old-token-the-patient-holds'
const OLD_SENT = new Date('2026-11-20T09:00:00.000Z')
const OLD_ANSWERED = new Date('2026-11-20T09:30:00.000Z')

const admin = {
  id: 'u-admin',
  email: 'admin@deneldental.com',
  name: 'Admin',
  role: 'user',
  roleId: 'admin',
}

/** What the visit's confirmation columns hold. */
type Confirmation = {
  token: string | null
  response: string | null
  respondedAt: Date | null
  sentAt: Date | null
}

const state = {
  row: {
    token: OLD_TOKEN,
    response: 'yes',
    respondedAt: OLD_ANSWERED,
    sentAt: OLD_SENT,
  } as Confirmation,
  /** Every update, in order: its values and what its WHERE said. */
  writes: [] as Array<{
    values: Record<string, unknown>
    hasTokenPredicate: boolean
    applied: boolean
  }>,
  /** Everything that happened, in order. */
  steps: [] as string[],
  /** Make the n-th update (1-based) throw. */
  failWrite: null as number | null,
}

const FIELD_OF: Record<string, keyof Confirmation> = {
  confirmationToken: 'token',
  confirmationResponse: 'response',
  confirmationRespondedAt: 'respondedAt',
  confirmationSentAt: 'sentAt',
}

/**
 * The visit, Clinic Info, the template read, and an `update` that applies its values to `state.row`. An update
 * whose WHERE names `confirmationToken` lands only while the row still holds the token it names.
 */
function fakeDb() {
  const visit = () => ({
    id: 'appt-1',
    status: 'scheduled',
    date: new Date('2026-11-25T10:30:00Z'),
    confirmationToken: state.row.token,
    confirmationSentAt: state.row.sentAt,
    confirmationResponse: state.row.response,
    confirmationRespondedAt: state.row.respondedAt,
    patient: {
      id: 'p-1',
      name: 'Ama Mensah',
      phone: '0240000001',
      isChild: false,
      guardianPhone: null,
    },
    doctor: { user: { name: 'Dr Kofi Asante' } },
  })
  const rowsOf = (table: unknown) =>
    getTableName(table as never) === 'clinic_settings'
      ? [
          {
            key: 'integration_branding',
            value: { name: 'Smile Dental Clinic', shortName: 'Smile Dental' },
          },
        ]
      : []
  return {
    query: { appointments: { findFirst: vi.fn(async () => visit()) } },
    select: () => ({
      from: (table: unknown) => ({ where: () => ({ limit: async () => rowsOf(table) }) }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async (condition: Parameters<PgDialect['sqlToQuery']>[0]) => {
          const n = state.writes.length + 1
          if (state.failWrite === n) throw new Error('database unreachable')
          const { sql, params } = new PgDialect().sqlToQuery(condition)
          const hasTokenPredicate = /"confirmationToken" =/.test(sql)
          const named = params.find((p) => typeof p === 'string' && p !== 'appt-1')
          // Compare and set: the write lands only while the row holds the token the WHERE names.
          const applied = !hasTokenPredicate || state.row.token === named
          if (applied) {
            for (const [key, value] of Object.entries(values)) {
              const field = FIELD_OF[key]
              if (field) (state.row as Record<string, unknown>)[field] = value
            }
          }
          state.steps.push(applied ? `write:${Object.keys(values).join(',')}` : 'write:refused')
          state.writes.push({ values, hasTokenPredicate, applied })
        },
      }),
    }),
  } as unknown as ReturnType<typeof getDb>
}

function send() {
  const app = new Hono<HonoEnv>()
  app.route('/api/appointment-workflow', appointmentWorkflowApp)
  return app.request('/api/appointment-workflow/appt-1/send-confirmation', {
    method: 'POST',
    headers: {
      cookie: `csrf_token=${CSRF}`,
      'x-csrf-token': CSRF,
      'content-type': 'application/json',
    },
  })
}

async function answer() {
  const res = await send()
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

/** Make `sendSMS` answer, recording its place in the order of events. */
function smsAnswers(result: unknown | (() => unknown)) {
  vi.mocked(sendSMS).mockImplementation((async () => {
    state.steps.push('send')
    const out = typeof result === 'function' ? (result as () => unknown)() : result
    if (out instanceof Error) throw out
    return out
  }) as never)
}

beforeEach(() => {
  vi.stubEnv('PORTAL_URL', 'https://portal.example.test')
  state.row = { token: OLD_TOKEN, response: 'yes', respondedAt: OLD_ANSWERED, sentAt: OLD_SENT }
  state.writes = []
  state.steps = []
  state.failWrite = null
  vi.mocked(getCurrentUser).mockResolvedValue(admin)
  vi.mocked(checkPermission).mockResolvedValue(true)
  vi.mocked(getDb).mockReturnValue(fakeDb())
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  vi.mocked(getDb).mockReturnValue({} as never)
})

const auditChanges = () =>
  (vi.mocked(createAuditLog).mock.calls[0]?.[1] as { changes?: Record<string, unknown> }).changes

describe('a text that went out', () => {
  beforeEach(() => smsAnswers({ success: true }))

  it('writes the new token first, and the "sent" stamp only AFTER the text went out', async () => {
    const { status, json } = await answer()

    expect(status).toBe(200)
    expect(json).toMatchObject({ success: true, smsSent: true })
    expect(String(json.confirmationUrl)).toMatch(
      /^https:\/\/portal\.example\.test\/c\/[0-9a-f-]{36}$/
    )
    expect(state.steps).toEqual([
      'write:confirmationToken,confirmationResponse,confirmationRespondedAt,updatedAt',
      'send',
      'write:confirmationSentAt,updatedAt',
    ])
  })

  it('leaves the row with the new token, no earlier answer and the stamp of this send', async () => {
    await answer()

    expect(state.row.token).not.toBe(OLD_TOKEN)
    expect(state.row.token).toMatch(/^[0-9a-f-]{36}$/)
    expect(state.row.response).toBeNull()
    expect(state.row.respondedAt).toBeNull()
    expect(state.row.sentAt?.getTime()).toBeGreaterThan(OLD_SENT.getTime())
  })

  it('the token write does not carry the stamp, and the stamp write does not carry the token', async () => {
    await answer()

    expect(Object.keys(state.writes[0].values)).not.toContain('confirmationSentAt')
    expect(Object.keys(state.writes[1].values)).toEqual(['confirmationSentAt', 'updatedAt'])
  })

  it('the audit row says when it was sent', async () => {
    await answer()

    expect(auditChanges()).toMatchObject({ smsSent: true, smsError: null })
    expect(auditChanges()?.confirmationSentAt).toEqual(expect.any(String))
  })

  it('a stamp that cannot be written after the text went out does not turn a sent text into a failure', async () => {
    state.failWrite = 2

    const { status, json } = await answer()

    expect(status).toBe(200)
    expect(json).toMatchObject({ success: true, smsSent: true })
    expect(logError).toHaveBeenCalledTimes(1)
  })
})

describe.each([
  [
    'refused by the provider',
    { success: false, error: 'The provider is down' },
    'The provider is down',
  ],
  [
    'held back for a detail nobody filled',
    {
      success: false,
      error: 'The text still contains {url}; it was not sent',
      failed: [{ phone: '0240000001', error: 'The text still contains {url}; it was not sent' }],
    },
    'The text still contains {url}; it was not sent',
  ],
])('a text %s', (_what, result, sentence) => {
  beforeEach(() => smsAnswers(result))

  it('is answered with its sentence, and no link, as before', async () => {
    const { status, json } = await answer()

    expect(status).toBe(200)
    expect(json).toEqual({ success: false, smsSent: false, smsError: sentence })
  })

  it('never stamps the visit as sent: the stamp is what it was', async () => {
    await answer()

    expect(state.row.sentAt).toBe(OLD_SENT)
    expect(state.steps.filter((s) => s.includes('confirmationSentAt'))).toEqual([])
  })

  it('puts back the token the patient holds, and the answer they gave, in ONE compare-and-set write', async () => {
    await answer()

    expect(state.row.token).toBe(OLD_TOKEN)
    expect(state.row.response).toBe('yes')
    expect(state.row.respondedAt).toBe(OLD_ANSWERED)
    expect(state.writes).toHaveLength(2)
    expect(state.writes[1]).toMatchObject({
      hasTokenPredicate: true,
      applied: true,
      values: {
        confirmationToken: OLD_TOKEN,
        confirmationResponse: 'yes',
        confirmationRespondedAt: OLD_ANSWERED,
      },
    })
  })

  it('does not undo a second person’s later press (the token changed again meanwhile)', async () => {
    smsAnswers(() => {
      // Between our token write and our failure, someone else pressed Send and rotated the token.
      state.row = {
        ...state.row,
        token: 'the-second-persons-token',
        response: null,
        respondedAt: null,
      }
      return result
    })

    await answer()

    expect(state.writes[1]).toMatchObject({ hasTokenPredicate: true, applied: false })
    expect(state.row.token).toBe('the-second-persons-token')
    expect(state.row.sentAt).toBe(OLD_SENT)
  })

  it('the audit row names no "sent" time', async () => {
    await answer()

    expect(auditChanges()).toMatchObject({ smsSent: false, smsError: sentence })
    expect(auditChanges()).not.toHaveProperty('confirmationSentAt')
  })

  it('a visit that was never texted goes back to having no token', async () => {
    state.row = { token: null, response: null, respondedAt: null, sentAt: null }

    await answer()

    expect(state.row).toEqual({ token: null, response: null, respondedAt: null, sentAt: null })
  })

  it('a restore that cannot be written is logged and still answered with the sentence', async () => {
    state.failWrite = 2

    const { status, json } = await answer()

    expect(status).toBe(200)
    expect(json).toMatchObject({ success: false, smsSent: false, smsError: sentence })
    expect(logError).toHaveBeenCalled()
  })
})

describe('a send that throws', () => {
  beforeEach(() => smsAnswers(new Error('Hubtel credentials not configured')))

  it('is answered with a sentence in the same shape, not a bare 500', async () => {
    const { status, json } = await answer()

    expect(status).toBe(200)
    expect(json).toEqual({
      success: false,
      smsSent: false,
      smsError: 'The confirmation text could not be sent.',
    })
  })

  it('is logged with the visit and the error, and no stack or message reaches the answer', async () => {
    const { json } = await answer()

    expect(logError).toHaveBeenCalledTimes(1)
    const [error, context] = vi.mocked(logError).mock.calls[0]
    expect(error).toBeInstanceOf(Error)
    expect(context).toMatchObject({
      route: 'appointment-workflow.send-confirmation',
      appointmentId: 'appt-1',
    })
    expect(JSON.stringify(json)).not.toContain('Hubtel credentials')
  })

  it('never stamps the visit, and puts back the token and the answer', async () => {
    await answer()

    expect(state.row).toEqual({
      token: OLD_TOKEN,
      response: 'yes',
      respondedAt: OLD_ANSWERED,
      sentAt: OLD_SENT,
    })
    expect(state.writes).toHaveLength(2)
    expect(state.writes[1]).toMatchObject({ hasTokenPredicate: true, applied: true })
  })

  it('writes the audit row as a failure', async () => {
    await answer()

    expect(auditChanges()).toMatchObject({
      smsSent: false,
      smsError: 'The confirmation text could not be sent.',
    })
    expect(auditChanges()).not.toHaveProperty('confirmationSentAt')
  })
})

describe('what did not change', () => {
  beforeEach(() => smsAnswers({ success: true }))

  it('the shipped text still goes out, and the log keeps it without the token', async () => {
    await answer()

    expect(sendSMS).toHaveBeenCalledTimes(1)
    const sent = vi.mocked(sendSMS).mock.calls[0][0][0]
    expect(sent.message).toContain('https://portal.example.test/c/')
    expect(sent.storedMessage).toContain('/c/')
    expect(sent.storedMessage).not.toBe(sent.message)
    // The registry's text, filled: nothing is left in braces.
    expect(SMS_TEMPLATE_REGISTRY['appointment:confirm_link'].defaultText).toContain('{url}')
    expect(sent.message).not.toMatch(/\{\w+\}/)
  })

  it('a visit that is not still to come is refused with 409 before anything is written or sent', async () => {
    vi.mocked(getDb).mockReturnValue({
      ...(fakeDb() as object),
      query: {
        appointments: {
          findFirst: vi.fn(async () => ({
            id: 'appt-1',
            status: 'cancelled',
            date: new Date('2026-11-25T10:30:00Z'),
            patient: { id: 'p-1', name: 'Ama', phone: '0240000001', isChild: false },
          })),
        },
      },
    } as never)

    const { status, json } = await answer()

    expect(status).toBe(409)
    expect(json.code).toBe('APPOINTMENT_NOT_UPCOMING')
    expect(state.writes).toEqual([])
    expect(sendSMS).not.toHaveBeenCalled()
  })
})
