/**
 * HTTP-level tests for /api/reminders routes.
 *
 * Pins the fix for finding H1
 * (project-docs/patient-records-and-scheduling-audit.md): `GET
 * /payment/cooldown-status` had no permission check — any authenticated user
 * could pass an arbitrary `?phones=` list and learn whether/when a reminder
 * SMS was sent to any phone number. Now gates on `sms:read`, matching the
 * actual-send sibling's `sms:create`.
 *
 * And the payment reminder itself (batch B2, 3-10): the client named the patient, the phone and
 * the amount, and the server stated that amount as the debt without reading the ledger; the
 * 24-hour cooldown was a screen-only rule, so two clicks (or any caller) sent two texts; the
 * amount was written with the cedi sign, which is not in the GSM alphabet and made the one-message
 * text three; and the log row said `Denel` whatever sender the text really went out under.
 */
import { getTableName } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'
import { firstNonGsm7, smsSegments } from '../unit/_gsm7'

const state = vi.hoisted(() => ({
  patient: null as Record<string, unknown> | null,
  /** What the ledger says is outstanding, in cents (lib/plan-overdue.ts, mocked). */
  outstanding: 0,
  /** The `sms_messages` rows (`payment_reminder` and others), oldest first. */
  rows: [] as Array<Record<string, unknown>>,
  /** The `reminder_payment_cooldown_hours` setting, or null for none. */
  cooldownSetting: null as string | null,
  /** Everything the route did, in order. */
  steps: [] as string[],
  /** The write that marks a row after the send fails (the bookkeeping step of R2-8). */
  updateFails: false,
  rowCounter: 0,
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
vi.mock('../../src/db', () => ({ getDb: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn() }))
vi.mock('../../src/lib/plan-overdue', () => ({
  overdueAmountForPatient: vi.fn(async () => state.outstanding),
}))
vi.mock('../../src/lib/branding', () => ({
  getBranding: vi.fn(async () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' })),
}))

import { getDb } from '../../src/db'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { sendSMS } from '../../src/lib/sms'
import { remindersApp } from '../../src/routes/reminders'

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockCheckPermission = vi.mocked(checkPermission)

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/reminders', remindersApp)
  return app
}

const staff = {
  id: 'u-1',
  email: 'staff@deneldental.com',
  name: 'Staff',
  role: 'user',
  roleId: 'staff',
}

const PATIENT = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Ama Mensah',
  phone: '0240000001',
  isChild: false,
  guardianPhone: null,
}
const HOUR = 3_600_000

/**
 * A database that remembers what the route writes and reads it back, so a second request meets the
 * first one's row. `transaction` hands the same handle on, as a real one does.
 */
function fakeDb() {
  const db: Record<string, unknown> = {
    query: { patients: { findFirst: vi.fn(async () => state.patient) } },
    execute: vi.fn(async () => {
      state.steps.push('lock')
      return undefined
    }),
    select: () => ({
      from: (table: unknown) => {
        const name = getTableName(table as never)
        const answer = () =>
          name === 'clinic_settings'
            ? state.cooldownSetting === null
              ? []
              : [{ value: state.cooldownSetting }]
            : [...state.rows]
                .filter((r) => r.type === 'payment_reminder' && r.status === 'sent')
                .sort((a, b) => (b.sentAt as Date).getTime() - (a.sentAt as Date).getTime())
        return {
          where: () => {
            if (name === 'sms_messages') state.steps.push('cooldown-read')
            const rows = answer()
            // Both shapes the route may read with: `.limit(1)` and `.orderBy(...)`.
            return {
              limit: async () => rows,
              orderBy: async () => rows,
            }
          },
        }
      },
    }),
    insert: () => ({
      values: (row: Record<string, unknown>) => {
        state.steps.push('insert')
        const entry = { id: `row-${++state.rowCounter}`, sentAt: new Date(), ...row }
        state.rows.push(entry)
        return { returning: async () => [{ id: entry.id }] }
      },
    }),
    // Marks the row the route reserved (the most recent one): its status, or its sender.
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          state.steps.push('update')
          if (state.updateFails) throw new Error('database unreachable')
          Object.assign(state.rows[state.rows.length - 1], values)
        },
      }),
    }),
  }
  // What the transaction wrote is committed when it returns: the send must come after this. The
  // advisory lock is taken inside the transaction and held until it ends, so transactions for the
  // same number run one after another, as they do on Postgres.
  let held: Promise<void> = Promise.resolve()
  db.transaction = async (fn: (tx: unknown) => unknown) => {
    const before = held
    let release: () => void = () => undefined
    held = new Promise<void>((resolve) => {
      release = resolve
    })
    await before
    try {
      const answer = await fn(db)
      state.steps.push('commit')
      return answer
    } finally {
      release()
    }
  }
  return db as unknown as ReturnType<typeof getDb>
}

function remind(body: Record<string, unknown>) {
  return makeApp().request('/api/reminders/payment', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function reminded(body: Record<string, unknown> = { patientId: PATIENT.id }) {
  const res = await remind(body)
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

const sentTexts = () =>
  vi.mocked(sendSMS).mock.calls.flatMap(([recipients]) => recipients.map((r) => r.message))

beforeEach(() => {
  vi.clearAllMocks()
  state.patient = PATIENT
  state.outstanding = 45_000
  state.rows = []
  state.cooldownSetting = null
  state.steps = []
  state.updateFails = false
  state.rowCounter = 0
  vi.mocked(getDb).mockReturnValue(fakeDb())
  mockGetCurrentUser.mockResolvedValue(staff)
  mockCheckPermission.mockResolvedValue(true)
  vi.mocked(sendSMS).mockImplementation(async () => {
    state.steps.push('send')
    return { success: true, from: 'CardSender' }
  })
})
afterEach(() => vi.clearAllMocks())

describe('GET /api/reminders/payment/cooldown-status — permission gate [H1]', () => {
  it('returns 401 when unauthenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null)
    const res = await makeApp().request(
      '/api/reminders/payment/cooldown-status?phones=233241234567'
    )
    expect(res.status).toBe(401)
  })

  it('returns 403 when the caller lacks sms:read', async () => {
    mockGetCurrentUser.mockResolvedValue(staff)
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request(
      '/api/reminders/payment/cooldown-status?phones=233241234567'
    )
    expect(res.status).toBe(403)
  })

  it('returns 200 once checkPermission allows it', async () => {
    mockGetCurrentUser.mockResolvedValue(staff)
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request(
      '/api/reminders/payment/cooldown-status?phones=233241234567'
    )
    // The route swallows its own DB errors internally and still returns 200
    // with an empty map — this route never 500s, so 200 is the correct
    // "checkPermission was consulted and passed" signal here.
    expect(res.status).toBe(200)
  })
})

describe('POST /api/reminders/payment — who, how much, and the text (3-10)', () => {
  it('reads the amount, the name and the phone from the server, not from the request', async () => {
    const { status } = await reminded({
      patientId: PATIENT.id,
      // An old browser tab (or anyone with sms:create) still sends these. They are not used.
      patientName: 'Mallory',
      patientPhone: '0209999999',
      amountDue: 99_999_999,
      isChild: false,
      guardianPhone: null,
    })

    expect(status).toBe(200)
    expect(sentTexts()).toEqual([
      'Dear Ama Mensah, this is a gentle reminder about your outstanding payment of GHS 450.00. Please contact Smile Dental to arrange payment. Thank you!',
    ])
    expect(vi.mocked(sendSMS).mock.calls[0][0][0]).toMatchObject({ phone: '0240000001' })
  })

  it('a client that sends only the old fields is told to reload, and nothing is sent', async () => {
    const { status, body } = await reminded({
      patientName: 'Ama Mensah',
      patientPhone: '0240000001',
      amountDue: 45_000,
      isChild: false,
    })

    expect(status).toBe(400)
    expect(body.error).toBe('Reload the page and try again.')
    expect(sendSMS).not.toHaveBeenCalled()
  })

  it.each([
    [''],
    [42],
    [null],
    [['x']],
    ['not-a-uuid'],
    ['11111111-1111-4111-8111-11111111111'],
  ])('a patientId of %j is the same as none', async (patientId) => {
    const { status, body } = await reminded({ patientId })

    // Not a 500 from the database refusing the text as an id: the page is out of date, or the
    // request is not from it.
    expect(status).toBe(400)
    expect(body.error).toBe('Reload the page and try again.')
    expect(sendSMS).not.toHaveBeenCalled()
  })

  it('writes the amount as GHS and the grouped figure — one GSM-7 message, no cedi sign', async () => {
    state.outstanding = 123_456_789

    await reminded()

    const [text] = sentTexts()
    expect(text).toContain('GHS 1,234,567.89')
    expect(text).not.toContain('GH₵')
    expect(firstNonGsm7(text)).toBeNull()
    expect(smsSegments(text)).toBe(1)
  })

  it('is one message for an ordinary name and amount, and two at most for a very long name', async () => {
    state.patient = { ...PATIENT, name: 'Akosua Boateng-Mensah' }
    await reminded()
    expect(smsSegments(sentTexts()[0])).toBe(1)

    // The wording is the clinic's; a long name can only cost a second message, never the 70-character
    // kind (which is what the cedi sign did to every reminder: three messages).
    vi.mocked(sendSMS).mockClear()
    state.rows = []
    state.patient = { ...PATIENT, name: 'Nana Akosua Frimpomaa Boateng-Mensah' }
    await reminded()
    expect(firstNonGsm7(sentTexts()[0])).toBeNull()
    expect(smsSegments(sentTexts()[0])).toBe(2)
  })

  it("texts a child's guardian, and says no phone when there is nobody to text", async () => {
    state.patient = { ...PATIENT, phone: null, isChild: true, guardianPhone: '0200000002' }
    await reminded()
    expect(vi.mocked(sendSMS).mock.calls[0][0][0].phone).toBe('0200000002')

    vi.mocked(sendSMS).mockClear()
    state.patient = { ...PATIENT, phone: null, isChild: true, guardianPhone: null }
    const { status, body } = await reminded()
    expect(status).toBe(400)
    expect(body.error).toBe('This patient has no phone number.')
    expect(sendSMS).not.toHaveBeenCalled()
  })

  // Task 8.9 (P2-25): the guardian's number is the one texted, so the reminder is addressed to the
  // guardian and says whom the debt is for. It used to say "Dear Kojo Mensah, ... your outstanding
  // payment" to a parent. The dashboard's question shows this same text (paymentReminderText).
  describe('for a child (Task 8.9)', () => {
    const CHILD = {
      ...PATIENT,
      name: 'Kojo Mensah',
      phone: null,
      isChild: true,
      guardianName: 'Abena Mensimah',
      guardianPhone: '0200000002',
    }

    it('is addressed to the guardian and says it is for the child', async () => {
      state.patient = CHILD

      await reminded()

      expect(sentTexts()).toEqual([
        'Dear Abena Mensimah, this is a gentle reminder about your outstanding payment of GHS 450.00 for Kojo. Please contact Smile Dental to arrange payment. Thank you!',
      ])
      expect(vi.mocked(sendSMS).mock.calls[0][0][0].phone).toBe('0200000002')
    })

    it("with no guardian name it is addressed to 'Parent/Guardian'", async () => {
      state.patient = { ...CHILD, guardianName: null }

      await reminded()

      expect(sentTexts()[0]).toMatch(/^Dear Parent\/Guardian, this is a gentle reminder /)
    })

    it('a child reached on their own phone is addressed as themselves, and nothing says "for"', async () => {
      state.patient = { ...CHILD, phone: '0240000009', guardianPhone: null }

      await reminded()

      expect(sentTexts()).toEqual([
        'Dear Kojo Mensah, this is a gentle reminder about your outstanding payment of GHS 450.00. Please contact Smile Dental to arrange payment. Thank you!',
      ])
    })

    it("reads the guardian's name along with the patient's other columns", async () => {
      state.patient = CHILD

      await reminded()

      const db = vi.mocked(getDb).mock.results.at(-1)?.value as {
        query: { patients: { findFirst: ReturnType<typeof vi.fn> } }
      }
      expect(db.query.patients.findFirst.mock.calls[0][0].columns).toEqual({
        id: true,
        name: true,
        phone: true,
        isChild: true,
        guardianName: true,
        guardianPhone: true,
      })
    })
  })

  it('an unknown patient is a 404', async () => {
    state.patient = null

    const { status } = await reminded()

    expect(status).toBe(404)
    expect(sendSMS).not.toHaveBeenCalled()
  })

  it('refuses, in a sentence, when nothing is outstanding', async () => {
    state.outstanding = 0

    const { status, body } = await reminded()

    expect(status).toBe(409)
    expect(body).toMatchObject({
      error: 'This patient has nothing outstanding.',
      code: 'NOTHING_OUTSTANDING',
    })
    expect(sendSMS).not.toHaveBeenCalled()
    expect(state.rows).toEqual([])
  })
})

describe('POST /api/reminders/payment — the 24-hour cooldown belongs to the server (3-10)', () => {
  it('the second send within the window is refused, with a code, and sends nothing', async () => {
    const first = await reminded()
    expect(first.status).toBe(200)

    const second = await reminded()

    expect(second.status).toBe(429)
    expect(second.body).toMatchObject({ code: 'COOLDOWN' })
    expect(second.body.error).toMatch(/24 hours/)
    expect(sendSMS).toHaveBeenCalledTimes(1)
    expect(state.rows.filter((r) => r.type === 'payment_reminder')).toHaveLength(1)
  })

  it('a reminder 25 hours ago is outside the window', async () => {
    state.rows = [
      {
        type: 'payment_reminder',
        status: 'sent',
        recipient: '0240000001',
        sentAt: new Date(Date.now() - 25 * HOUR),
      },
    ]

    const { status } = await reminded()

    expect(status).toBe(200)
  })

  it('a reminder 2 hours ago is inside it', async () => {
    state.rows = [
      {
        type: 'payment_reminder',
        status: 'sent',
        recipient: '0240000001',
        sentAt: new Date(Date.now() - 2 * HOUR),
      },
    ]

    const { status, body } = await reminded()

    expect(status).toBe(429)
    expect(body.code).toBe('COOLDOWN')
  })

  it('the window is the one cooldown-status reports: the setting, read the same way', async () => {
    state.cooldownSetting = '48'
    state.rows = [
      {
        type: 'payment_reminder',
        status: 'sent',
        recipient: '0240000001',
        sentAt: new Date(Date.now() - 30 * HOUR),
      },
    ]

    const refused = await reminded()
    expect(refused.status).toBe(429)
    expect(refused.body.error).toMatch(/48 hours/)

    const res = await makeApp().request('/api/reminders/payment/cooldown-status?phones=0240000001')
    const status = (await res.json()) as {
      data: { lastSentMap: Record<string, string | null>; cooldownHours: number }
    }
    expect(status.data.cooldownHours).toBe(48)
    expect(status.data.lastSentMap['0240000001']).not.toBeNull()
  })

  it('what the POST records is what cooldown-status then reports', async () => {
    await reminded()

    const res = await makeApp().request('/api/reminders/payment/cooldown-status?phones=0240000001')
    const status = (await res.json()) as {
      data: { lastSentMap: Record<string, string | null> }
    }
    const reported = status.data.lastSentMap['0240000001']
    expect(reported).not.toBeNull()
    expect(Date.now() - new Date(reported as string).getTime()).toBeLessThan(60_000)
  })

  it('a failed send does not start the cooldown, so the clinic can try again', async () => {
    vi.mocked(sendSMS).mockResolvedValueOnce({ success: false, error: 'Hubtel API error' })

    const failed = await reminded()
    expect(failed.status).toBe(500)
    expect(failed.body.code).toBe('SMS_SEND_FAILED')
    // The attempt is still in the log, as a failure.
    expect(state.rows).toEqual([
      expect.objectContaining({ type: 'payment_reminder', status: 'failed' }),
    ])

    const again = await reminded()
    expect(again.status).toBe(200)
  })

  // Final review R2-8: the send used to run INSIDE the transaction, holding a pooled connection and
  // the per-number lock across the Hubtel call, and when the row was written after it and that write
  // failed, the text had gone out but the row (and the cooldown) was rolled back: a retry texted the
  // patient twice. The cooldown row is now written under the lock BEFORE the send and committed, the
  // send happens outside the lock, and the row is then marked.
  it('reserves the cooldown row under the lock and commits it BEFORE it sends', async () => {
    await reminded()

    expect(state.steps.slice(0, 4)).toEqual(['lock', 'cooldown-read', 'insert', 'commit'])
    expect(state.steps.indexOf('send')).toBeGreaterThan(state.steps.indexOf('commit'))
  })

  it('then sends outside the lock, and records the sender the text really went out under', async () => {
    await reminded()

    expect(state.steps).toEqual(['lock', 'cooldown-read', 'insert', 'commit', 'send', 'update'])
  })

  it('when bookkeeping fails after the text went out, the text is not lost and a retry cannot text twice', async () => {
    state.updateFails = true

    const first = await reminded()
    const retry = await reminded()

    // The text went out, so the clinic is told so; the reservation stays, so the retry is refused.
    expect(first.status).toBe(200)
    expect(retry.status).toBe(429)
    expect(retry.body.code).toBe('COOLDOWN')
    expect(sendSMS).toHaveBeenCalledTimes(1)
    expect(state.rows).toHaveLength(1)
    expect(state.rows[0].status).toBe('sent')
  })

  it('two requests at once cannot both send: the second meets the first one’s committed row', async () => {
    const [a, b] = await Promise.all([reminded(), reminded()])

    expect([a.status, b.status].sort()).toEqual([200, 429])
    expect(sendSMS).toHaveBeenCalledTimes(1)
  })

  it('a send that throws releases the reservation, so the patient can be reminded again', async () => {
    vi.mocked(sendSMS).mockRejectedValueOnce(new Error('network down'))

    const failed = await reminded()
    expect(failed.status).toBe(500)
    expect(failed.body.code).toBe('SMS_SEND_FAILED')
    expect(state.rows).toEqual([expect.objectContaining({ status: 'failed' })])

    expect((await reminded()).status).toBe(200)
  })

  it('a failed send whose release also fails keeps the reservation: no second text before the window passes', async () => {
    vi.mocked(sendSMS).mockResolvedValueOnce({ success: false, error: 'Hubtel API error' })
    state.updateFails = true

    const failed = await reminded()
    const retry = await reminded()

    expect(failed.status).toBe(500)
    expect(retry.status).toBe(429)
    expect(sendSMS).toHaveBeenCalledTimes(1)
  })

  it('a refused reminder takes the lock and sends nothing', async () => {
    state.rows = [
      {
        type: 'payment_reminder',
        status: 'sent',
        recipient: '0240000001',
        sentAt: new Date(Date.now() - HOUR),
      },
    ]

    await reminded()

    expect(state.steps).toEqual(['lock', 'cooldown-read', 'commit'])
  })
})

describe('POST /api/reminders/payment — the log row (3-10)', () => {
  it('names the sender the text really went out under, not "Denel"', async () => {
    await reminded()

    const [row] = state.rows
    expect(row).toMatchObject({
      type: 'payment_reminder',
      status: 'sent',
      recipient: '0240000001',
      patientId: PATIENT.id,
      from: 'CardSender',
      sentById: 'u-1',
    })
    expect(row.from).not.toBe('Denel')
    expect(row.content).toBe(sentTexts()[0])
  })

  it('leaves the sender to the database default when the send did not say', async () => {
    vi.mocked(sendSMS).mockResolvedValue({ success: true })

    await reminded()

    expect('from' in state.rows[0]).toBe(false)
    expect(state.steps).not.toContain('update')
  })

  it('names the clinic by its Short name in Clinic Info, and keeps what it sent', async () => {
    await reminded()

    const message = sentTexts()[0]
    expect(message).toMatch(
      /^Dear Ama Mensah, this is a gentle reminder about your outstanding payment of /
    )
    expect(message).toMatch(/\. Please contact Smile Dental to arrange payment\. Thank you!$/)
    expect(state.rows[0].content).toBe(message)
  })
})

// Task 8.21-C fix round 1 (minor 1): with `sendSMS`'s own row gone, the reservation row is the only record of
// the text, so it also learns the provider's message id (the SMS history's Check button reads
// `batchId || messageId`), in the same update that names the sender. A failed row stays the bare word
// `failed` (the patient app compares it exactly).
describe('POST /api/reminders/payment — the reservation row keeps the provider’s message id', () => {
  it('stores the message id with the sender, in ONE update', async () => {
    vi.mocked(sendSMS).mockResolvedValue({
      success: true,
      from: 'CardSender',
      data: { messageId: 'hubtel-msg-1', status: 0 },
    })

    await reminded()

    expect(state.rows[0]).toMatchObject({
      status: 'sent',
      from: 'CardSender',
      messageId: 'hubtel-msg-1',
    })
    expect(state.steps.filter((step) => step === 'update')).toHaveLength(1)
  })

  it('a message id with no sender is still stored', async () => {
    vi.mocked(sendSMS).mockResolvedValue({ success: true, data: { data: { messageId: 'm-2' } } })

    await reminded()

    expect(state.rows[0].messageId).toBe('m-2')
    expect('from' in state.rows[0]).toBe(false)
  })

  it.each([
    ['a simulated send', { simulated: true, reason: 'No Hubtel credentials' }],
    ['a stubbed send', { stubbed: true }],
    ['no data at all', undefined],
  ])('%s has no id to store: the row has none', async (_what, data) => {
    vi.mocked(sendSMS).mockResolvedValue({ success: true, data })

    await reminded()

    expect('messageId' in state.rows[0]).toBe(false)
  })

  it('a refused send keeps the bare status "failed" and no id', async () => {
    vi.mocked(sendSMS).mockResolvedValueOnce({ success: false, error: 'Hubtel API error' })

    await reminded()

    expect(state.rows[0].status).toBe('failed')
    expect('messageId' in state.rows[0]).toBe(false)
  })
})

// Task 8.21-C (P2-173): one reminder wrote TWO rows in the SMS log. The route writes the cooldown row
// itself (type `payment_reminder`, with the patient) before it sends, and `sendSMS` then wrote its own
// (type `bulk`, no patient, the same text), so the log read as two texts and a count of texts sent
// doubled. The reservation row is the record (the cooldown reads it), so this one call tells `sendSMS` to
// keep no row of its own (`skipLog`); every other sender is unchanged (tests/unit/sms-delivery.test.ts).
// tests/routes/reminders-one-log-row.test.ts runs the same route over the REAL `sendSMS`.
describe('POST /api/reminders/payment — one text, one log row (P2-173)', () => {
  it('asks sendSMS to write no log row of its own, and names the text a payment reminder', async () => {
    await reminded()

    expect(sendSMS).toHaveBeenCalledTimes(1)
    const [recipients, from, type, sentById, options] = vi.mocked(sendSMS).mock.calls[0]
    expect(recipients).toHaveLength(1)
    expect(from).toBeUndefined()
    expect(type).toBe('payment_reminder')
    expect(sentById).toBe('u-1')
    expect(options).toEqual({ skipLog: true })
  })

  it('the log holds one row for the reminder: the reservation, with the patient and the text', async () => {
    await reminded()

    expect(state.rows).toHaveLength(1)
    expect(state.rows[0]).toMatchObject({
      type: 'payment_reminder',
      status: 'sent',
      patientId: PATIENT.id,
      content: sentTexts()[0],
    })
  })

  it('a send that fails is still one row, marked failed, and the cooldown is released as before', async () => {
    vi.mocked(sendSMS).mockResolvedValueOnce({ success: false, error: 'Hubtel API error' })

    const failed = await reminded()

    expect(failed.status).toBe(500)
    expect(state.rows).toEqual([
      expect.objectContaining({ type: 'payment_reminder', status: 'failed' }),
    ])
    expect(vi.mocked(sendSMS).mock.calls[0][4]).toEqual({ skipLog: true })
    expect((await reminded()).status).toBe(200)
  })
})
