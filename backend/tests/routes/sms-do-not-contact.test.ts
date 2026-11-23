/**
 * The patient "do not contact" flag is enforced on the marketing sends (batch B1, 3-6).
 *
 * `comms-consent.ts` calls itself "enforcement for every outreach send point" and nothing imported
 * it: a patient who opted out under the DPA flag still got the Holidays broadcast, the Birthday and
 * Follow-up sends, and the scheduler's birthday text. Now `POST /api/sms/send` drops them and says
 * how many it left out, and the two lists that feed the Birthday and Follow-up tabs no longer show
 * them.
 *
 * Final review R2-7: the endpoint is the outreach send — what a person types in a Bulk-style screen —
 * so it ALWAYS applies the flag (and the Bulk details), whatever `type` says: `type` only labels the
 * row in the SMS log. It used to skip both for `appointment`, `task`, `attendance`, `memo` and `test`,
 * which anyone with `sms:create` could name, and for a recipient with no `patientId`, which anyone
 * could leave off. A recipient with no `patientId` is now matched by its number against the patients
 * who opted out (their own number or a guardian's), so the flag still applies. The texts the system
 * sends itself (appointment reminders, task, attendance and memo texts) do not come through here.
 *
 * Task 8.12 (P2-32): an archived patient is left out of every one of these exactly as an opted-out one
 * is (`contactablePatientsWhere()` in `comms-consent.ts` is the one condition). The answer's field keeps
 * its name, `skippedDoNotContact`, and counts both.
 *
 * (The birthday text the scheduler sends is covered in tests/unit/scheduler-held-texts.test.ts.)
 */

import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  /** Of the ids asked about, who may be contacted (answer of the consent read). */
  contactable: [] as string[],
  /** The numbers of the patients who opted out (own and guardian), as the phone read answers. */
  optedOutRows: [] as Array<{ phone: string | null; guardianPhone: string | null }>,
  phoneReads: 0,
  consentReads: 0,
  /** The condition of every consent read (of these ids, who may be contacted), in order. */
  consentWheres: [] as unknown[],
  consentFails: false,
  patientArgs: [] as Array<Record<string, unknown>>,
  patients: [] as Array<Record<string, unknown>>,
  completed: [] as Array<Record<string, unknown>>,
}))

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
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => ({
    // Two consent reads: of these patient ids, who has not opted out; and the numbers of the
    // patients who have (the projection tells them apart).
    select: (projection: Record<string, unknown>) => ({
      from: () => ({
        where: async (condition: unknown) => {
          if (state.consentFails) throw new Error('connection refused')
          if (projection && 'guardianPhone' in projection) {
            state.phoneReads++
            return state.optedOutRows
          }
          state.consentReads++
          state.consentWheres.push(condition)
          return state.contactable.map((id) => ({ id }))
        },
      }),
    }),
    query: {
      patients: {
        findMany: vi.fn(async (args: Record<string, unknown>) => {
          state.patientArgs.push(args)
          return state.patients
        }),
      },
      appointments: { findMany: vi.fn(async () => state.completed) },
    },
  })),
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
import { recordCommsCost } from '../../src/lib/comms-cost'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { sendSMS } from '../../src/lib/sms'
import { smsApp } from '../../src/routes/sms'

const app = new Hono<HonoEnv>()
app.route('/api/sms', smsApp)

const USER = { id: 'u-1', email: 'u@x.test', name: 'U', role: null, roleId: 'receptionist' }

const OK = { phone: '0240000001', message: 'Happy holidays', patientId: 'p-1' }
const OPTED_OUT = { phone: '0240000002', message: 'Happy holidays', patientId: 'p-2' }
const AD_HOC = { phone: '0240000003', message: 'Happy holidays' }

async function send(body: Record<string, unknown>) {
  const res = await app.request('/api/sms/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

/** `/send` hands the batch to a background task (setTimeout 0): wait for it. */
async function sentBatches() {
  await vi.waitFor(() => expect(sendSMS).toHaveBeenCalled())
  return vi.mocked(sendSMS).mock.calls.map(([recipients]) => recipients)
}

beforeEach(() => {
  vi.clearAllMocks()
  state.contactable = []
  state.optedOutRows = []
  state.phoneReads = 0
  state.consentReads = 0
  state.consentWheres = []
  state.consentFails = false
  state.patientArgs.length = 0
  state.patients = []
  state.completed = []
  vi.mocked(getCurrentUser).mockResolvedValue(USER as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})
afterEach(() => vi.useRealTimers())

describe('POST /api/sms/send — a patient who opted out is not texted a marketing message (3-6)', () => {
  it.each([
    'bulk',
    'birthday',
    'followup',
  ])('a %s send leaves out the opted-out patient, keeps the rest, and says how many it left out', async (type) => {
    state.contactable = ['p-1']

    const answer = await send({ recipients: [OK, OPTED_OUT, AD_HOC], type })

    expect(answer.status).toBe(202)
    expect(answer.body).toMatchObject({
      success: true,
      status: 'accepted',
      accepted: 2,
      skippedDoNotContact: 1,
    })
    expect(await sentBatches()).toEqual([[OK, AD_HOC]])
  })

  it('a send with no type is a bulk send, so it is filtered too', async () => {
    state.contactable = ['p-1']

    const answer = await send({ recipients: [OK, OPTED_OUT] })

    expect(answer.body).toMatchObject({ accepted: 1, skippedDoNotContact: 1 })
    expect(await sentBatches()).toEqual([[OK]])
  })

  // R2-7: `type` only labels the log row; the flag and the Bulk details are applied for every type.
  it.each([
    'appointment',
    'task',
    'attendance',
    'memo',
    'test',
    'something-nobody-has-heard-of',
  ])('a %s send is filtered too: the type is only a label', async (type) => {
    state.contactable = ['p-1']

    const answer = await send({ recipients: [OK, OPTED_OUT], type })

    expect(answer.body).toMatchObject({ accepted: 1, skippedDoNotContact: 1 })
    expect(await sentBatches()).toEqual([[OK]])
  })

  it.each([
    'bulk',
    'appointment',
    'memo',
    undefined,
  ])('the Bulk details are filled for a %s send', async (type) => {
    state.contactable = ['p-1', 'p-2']

    await send({ recipients: [OK], ...(type ? { type } : {}) })
    await sentBatches()

    expect(vi.mocked(sendSMS).mock.calls[0][4]).toEqual({ fillBulk: true })
  })

  it('the type is passed on as the label of the log row', async () => {
    state.contactable = ['p-1']

    await send({ recipients: [OK], type: 'appointment' })
    await sentBatches()

    expect(vi.mocked(sendSMS).mock.calls[0][2]).toBe('appointment')
  })

  describe('a recipient with no patientId is matched by its number (R2-7)', () => {
    it('an ad-hoc number that is an opted-out patient’s own number is left out, whatever its spelling', async () => {
      state.optedOutRows = [{ phone: '024 000 0003', guardianPhone: null }]
      state.contactable = ['p-1']

      const answer = await send({
        recipients: [{ ...AD_HOC, phone: '+233240000003' }, OK],
        type: 'bulk',
      })

      expect(answer.body).toMatchObject({ accepted: 1, skippedDoNotContact: 1 })
      expect(await sentBatches()).toEqual([[OK]])
      expect(state.phoneReads).toBe(1)
    })

    it('a number that is an opted-out patient’s GUARDIAN number is left out too', async () => {
      state.optedOutRows = [{ phone: null, guardianPhone: '0200000009' }]

      const answer = await send({
        recipients: [{ phone: '0200000009', message: 'Hi' }],
        type: 'bulk',
      })

      expect(answer.status).toBe(200)
      expect(answer.body).toMatchObject({ status: 'skipped', accepted: 0, skippedDoNotContact: 1 })
    })

    it('a number nobody opted out is kept', async () => {
      state.optedOutRows = [{ phone: '0240000099', guardianPhone: null }]

      const answer = await send({ recipients: [AD_HOC], type: 'bulk' })

      expect(answer.body).toMatchObject({ accepted: 1, skippedDoNotContact: 0 })
      expect(await sentBatches()).toEqual([[AD_HOC]])
    })

    it('is read only when some recipient has no patientId, and only once', async () => {
      state.contactable = ['p-1']
      await send({ recipients: [OK], type: 'bulk' })
      expect(state.phoneReads).toBe(0)

      await send({ recipients: [AD_HOC, { ...AD_HOC, phone: '0240000004' }], type: 'bulk' })
      expect(state.phoneReads).toBe(1)
      // Let the two background sends finish before the next test starts.
      await vi.waitFor(() => expect(sendSMS).toHaveBeenCalledTimes(2))
    })

    it('when that read fails nothing is sent either', async () => {
      state.consentFails = true

      const answer = await send({ recipients: [AD_HOC], type: 'bulk' })

      expect(answer.status).toBe(500)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(sendSMS).not.toHaveBeenCalled()
    })
  })

  it('a batch where everyone opted out sends nothing and says so', async () => {
    state.contactable = []

    const answer = await send({ recipients: [OK, OPTED_OUT], type: 'bulk' })

    expect(answer.status).toBe(200)
    expect(answer.body).toMatchObject({
      success: true,
      status: 'skipped',
      accepted: 0,
      skippedDoNotContact: 2,
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sendSMS).not.toHaveBeenCalled()
    expect(createAuditLog).not.toHaveBeenCalled()
  })

  // Task 8.12 (P2-32): this read IS the choke point of every Bulk, birthday and follow-up send. An
  // archived patient is left out of all of them, and is counted with the patients who asked not to be
  // contacted (the answer's field keeps its name, `skippedDoNotContact`).
  it('the consent read behind a send asks for patients who are neither opted out nor archived', async () => {
    state.contactable = ['p-1']

    await send({ recipients: [OK, OPTED_OUT], type: 'bulk' })
    await sentBatches()

    expect(state.consentWheres).toHaveLength(1)
    const { sql, params } = new PgDialect().sqlToQuery(state.consentWheres[0] as never)
    expect(sql).toContain('"patients"."doNotContact" = $')
    expect(sql).toContain('"patients"."archived" = $')
    expect(params.filter((p) => p === false)).toHaveLength(2)
    expect(params).toEqual(expect.arrayContaining(['p-1', 'p-2']))
  })

  it('a batch with nobody left to text names both reasons', async () => {
    state.contactable = []

    const answer = await send({ recipients: [OK, OPTED_OUT], type: 'bulk' })

    expect(answer.body.message).toBe(
      'Nothing was sent: every patient in this batch has asked not to be contacted or is archived.'
    )
  })

  it('books the cost and the audit entry for what was sent, not for who was left out', async () => {
    state.contactable = ['p-1']

    await send({ recipients: [OK, OPTED_OUT, AD_HOC], type: 'bulk' })
    await sentBatches()
    await vi.waitFor(() => expect(createAuditLog).toHaveBeenCalled())

    expect(recordCommsCost).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ channel: 'sms', count: 2 })
    )
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        changes: expect.objectContaining({ recipientsCount: 2, skippedDoNotContact: 1 }),
      })
    )
  })

  it('sends nothing when the consent read fails — it never guesses', async () => {
    state.consentFails = true

    const answer = await send({ recipients: [OK, OPTED_OUT], type: 'bulk' })

    expect(answer.status).toBe(500)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sendSMS).not.toHaveBeenCalled()
  })

  it('still refuses an empty batch', async () => {
    expect((await send({ recipients: [], type: 'bulk' })).status).toBe(400)
  })
})

describe('the lists behind the Birthday and Follow-up tabs leave out patients who opted out (3-6)', () => {
  it('upcoming birthdays: the query asks only for patients who may be contacted', async () => {
    const res = await app.request('/api/sms/upcoming-birthdays')

    expect(res.status).toBe(200)
    const where = state.patientArgs[0].where
    expect(where).toBeDefined()
    const { sql, params } = new PgDialect().sqlToQuery(where as never)
    expect(sql).toContain('"patients"."doNotContact" = $1')
    // Task 8.12 (P2-32): an archived patient is not offered for a birthday text either.
    expect(sql).toContain('"patients"."archived" = $2')
    expect(params).toEqual([false, false])
  })

  it("upcoming birthdays: a child's birthday is texted at the guardian's number", async () => {
    const dob = new Date()
    state.patients = [
      {
        id: 'p-2',
        name: 'Kofi Mensah',
        phone: null,
        dob,
        isChild: true,
        guardianPhone: '0200000002',
      },
    ]

    const res = await app.request('/api/sms/upcoming-birthdays')
    const body = (await res.json()) as { data: Array<{ patientId: string; phone: string }> }

    expect(body.data[0]).toMatchObject({ patientId: 'p-2', phone: '0200000002' })
  })

  // Final-fix V-11 (V-10's follow-up): this list filters in JavaScript, so it asks the pure twin of the
  // SQL rule (`isRealBirthDate`, `lib/patient-birthday.ts`): a date of birth in the year 1900 or earlier
  // is the placeholder two routes store, never a birthday. (The tab that shows the list is mounted
  // nowhere; this keeps it from drifting if it is.) The fixtures are leap years, so the day is valid
  // on 29 February too, and are written at noon UTC so no server zone moves them to another day.
  it('upcoming birthdays: a placeholder date of birth is not a birthday, a real one is (1904 and 1992 are)', async () => {
    const today = new Date()
    const bornIn = (year: number) =>
      new Date(Date.UTC(year, today.getMonth(), today.getDate(), 12, 0, 0))
    const person = (id: string, dob: Date) => ({
      id,
      name: id,
      phone: '0240000001',
      dob,
      isChild: false,
      guardianPhone: null,
    })
    state.patients = [
      person('p-1900', bornIn(1900)),
      person('p-1896', bornIn(1896)),
      person('p-1904', bornIn(1904)),
      person('p-1992', bornIn(1992)),
    ]

    const res = await app.request('/api/sms/upcoming-birthdays')
    const body = (await res.json()) as { data: Array<{ patientId: string; daysUntil: number }> }

    expect(res.status).toBe(200)
    expect(body.data.map((row) => row.patientId).sort()).toEqual(['p-1904', 'p-1992'])
    expect(body.data.every((row) => row.daysUntil === 0)).toBe(true)
  })

  it('upcoming birthdays: a patient with no date of birth, or one that is not a date, is left out', async () => {
    const today = new Date()
    const real = new Date(Date.UTC(1992, today.getMonth(), today.getDate(), 12, 0, 0))
    const person = (id: string, dob: unknown) => ({
      id,
      name: id,
      phone: '0240000001',
      dob,
      isChild: false,
      guardianPhone: null,
    })
    state.patients = [
      person('p-none', null),
      person('p-text', 'not a date'),
      person('p-real', real),
    ]

    const res = await app.request('/api/sms/upcoming-birthdays')
    const body = (await res.json()) as { data: Array<{ patientId: string }> }

    expect(body.data.map((row) => row.patientId)).toEqual(['p-real'])
  })

  it('follow-ups: a patient who opted out is not listed, and a child shows the guardian number', async () => {
    const date = new Date().toISOString()
    state.completed = [
      {
        id: 'a-1',
        patientId: 'p-1',
        date,
        type: 'check_up',
        patient: {
          id: 'p-1',
          name: 'Ama',
          phone: '0240000001',
          isChild: false,
          doNotContact: false,
        },
      },
      {
        id: 'a-2',
        patientId: 'p-2',
        date,
        type: 'check_up',
        patient: {
          id: 'p-2',
          name: 'Esi',
          phone: '0240000002',
          isChild: false,
          doNotContact: true,
        },
      },
      {
        id: 'a-3',
        patientId: 'p-3',
        date,
        type: 'check_up',
        patient: {
          id: 'p-3',
          name: 'Kofi',
          phone: null,
          isChild: true,
          guardianPhone: '0200000003',
          doNotContact: false,
        },
      },
    ]

    const res = await app.request('/api/sms/followup-appointments')
    const body = (await res.json()) as { data: Array<{ patientId: string; phone: string }> }

    expect(body.data.map((r) => [r.patientId, r.phone])).toEqual([
      ['p-1', '0240000001'],
      ['p-3', '0200000003'],
    ])
  })

  // Task 8.12 (P2-32): the rows carry the whole patient, so an archived one is dropped in code, as the
  // opted-out one is.
  it('follow-ups: an archived patient is not listed either', async () => {
    const date = new Date().toISOString()
    const visit = (id: string, patient: Record<string, unknown>) => ({
      id: `a-${id}`,
      patientId: id,
      date,
      type: 'check_up',
      patient: { id, name: id, phone: '0240000001', isChild: false, ...patient },
    })
    state.completed = [
      visit('p-1', { doNotContact: false, archived: false }),
      visit('p-2', { doNotContact: false, archived: true }),
      visit('p-3', { doNotContact: true, archived: true }),
    ]

    const res = await app.request('/api/sms/followup-appointments')
    const body = (await res.json()) as { data: Array<{ patientId: string }> }

    expect(body.data.map((r) => r.patientId)).toEqual(['p-1'])
  })
})
