/**
 * POST /api/sms/send (batch B2: 3-16, 3-15).
 *
 * 3-16 — `sendSMS` used to fill Bulk SMS's three details ({firstName}, {patientName}, {clinicName})
 * in EVERY text. The fill is now opt-in, and this route is the one place that asks for it: the texts
 * people write in a Bulk-style screen — Bulk SMS, Holidays and the CRM composer (`bulk`), the
 * Birthday tab (`birthday`) and the Follow-up tab (`followup`), which offer the same three details —
 * and a request that names no type (which `sendSMS` stores as bulk). The system's own senders
 * (appointment, task, attendance, memo, test texts) fill their own details and do not come through
 * here. Final review R2-7: this route asks for the fill for EVERY text sent through it — `type` only
 * labels the row in the SMS log, and a type of "appointment" typed by a caller is not a sender that
 * filled its own details.
 *
 * 3-15 — Hubtel refuses a sender name longer than 11 characters, and this route answered 202
 * "queued" before anything was sent, so "Denel Dental Clinic" was accepted and the whole batch was
 * rejected later, where nobody saw it. A longer name is a 400 before anything is queued.
 */

import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
  },
  validateBackendEnv: vi.fn(),
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/lib/rbac')
// Recipients here carry no patientId, so the consent read asks for the numbers of the patients who
// opted out (R2-7): nobody did.
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => ({ select: () => ({ from: () => ({ where: async () => [] }) }) })),
}))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))
vi.mock('../../src/lib/comms-cost', () => ({ recordCommsCost: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
  getHubtelCredentials: vi.fn(async () => ({ clientId: 'id', clientSecret: 'secret' })),
}))

import { createAuditLog } from '../../src/lib/audit'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { sendSMS } from '../../src/lib/sms'
import { smsApp } from '../../src/routes/sms'

const app = new Hono<HonoEnv>()
app.route('/api/sms', smsApp)

const USER = { id: 'u-1', email: 'u@x.test', name: 'U', role: null, roleId: 'receptionist' }
const RECIPIENT = { phone: '0240000001', message: 'Hello {{firstName}}', patientName: 'Ama Mensah' }

async function send(body: Record<string, unknown>) {
  const res = await app.request('/api/sms/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

/** `/send` hands the batch to a background task (setTimeout 0): wait for it. */
async function sendCalls() {
  await vi.waitFor(() => expect(sendSMS).toHaveBeenCalled())
  return vi.mocked(sendSMS).mock.calls
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getCurrentUser).mockResolvedValue(USER as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})
afterEach(() => vi.useRealTimers())

describe('POST /api/sms/send — who gets the Bulk SMS fill (3-16)', () => {
  it.each([
    'bulk',
    'birthday',
    'followup',
  ])('a %s text asks for the fill of the three details', async (type) => {
    await send({ recipients: [RECIPIENT], type })

    const [call] = await sendCalls()
    expect(call[2]).toBe(type)
    expect(call[4]).toEqual({ fillBulk: true })
  })

  it('a text that names no type is a Bulk text, so it asks for the fill too', async () => {
    await send({ recipients: [RECIPIENT] })

    const [call] = await sendCalls()
    expect(call[4]).toEqual({ fillBulk: true })
  })

  it.each([
    'appointment',
    'task',
    'attendance',
    'memo',
    'test',
  ])('a %s text asks for it too: the type only labels the log row', async (type) => {
    await send({ recipients: [RECIPIENT], type })

    const [call] = await sendCalls()
    expect(call[2]).toBe(type)
    expect(call[4]).toEqual({ fillBulk: true })
  })

  it('every chunk of a big batch asks the same way', async () => {
    const recipients = Array.from({ length: 501 }, (_, i) => ({
      phone: `02400${String(i).padStart(5, '0')}`,
      message: 'Hi {firstName}',
    }))

    await send({ recipients, type: 'bulk' })

    await vi.waitFor(() => expect(sendSMS).toHaveBeenCalledTimes(2))
    for (const call of vi.mocked(sendSMS).mock.calls) expect(call[4]).toEqual({ fillBulk: true })
  })
})

describe('POST /api/sms/send — the sender name (3-15)', () => {
  const SENT_NOTHING = async () => {
    // The background task starts on the next tick: give it room before saying nothing was queued.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sendSMS).not.toHaveBeenCalled()
    expect(createAuditLog).not.toHaveBeenCalled()
  }

  it('a name of 12 characters is a 400 with a plain sentence, and nothing is queued', async () => {
    const answer = await send({ recipients: [RECIPIENT], from: 'Smile Dental', type: 'bulk' })

    expect(answer.status).toBe(400)
    expect(answer.body).toEqual({ error: 'The sender name can be at most 11 characters.' })
    await SENT_NOTHING()
  })

  it('a long name is refused for every type of text', async () => {
    for (const type of ['bulk', 'birthday', 'followup']) {
      const answer = await send({ recipients: [RECIPIENT], from: 'Denel Dental Clinic', type })
      expect(answer.status, type).toBe(400)
    }
    await SENT_NOTHING()
  })

  it('the length is counted after the spaces around it are taken off', async () => {
    const refused = await send({ recipients: [RECIPIENT], from: '  Smile Dental  ' })
    expect(refused.status).toBe(400)
    await SENT_NOTHING()

    const accepted = await send({ recipients: [RECIPIENT], from: '  DenelDental  ' })
    expect(accepted.status).toBe(202)
    const [call] = await sendCalls()
    // What Hubtel gets has no stray spaces.
    expect(call[1]).toBe('DenelDental')
  })

  it('a name of exactly 11 characters is accepted and passed on as it is', async () => {
    const answer = await send({ recipients: [RECIPIENT], from: 'DenelDental' })

    expect(answer.status).toBe(202)
    const [call] = await sendCalls()
    expect(call[1]).toBe('DenelDental')
  })

  it('no name, or a blank one, leaves the choice to the configured sender', async () => {
    for (const from of [undefined, null, '', '   ']) {
      vi.mocked(sendSMS).mockClear()
      const answer = await send({ recipients: [RECIPIENT], from })
      expect(answer.status, JSON.stringify(from)).toBe(202)
      const [call] = await sendCalls()
      expect(call[1], JSON.stringify(from)).toBeUndefined()
    }
  })
})
