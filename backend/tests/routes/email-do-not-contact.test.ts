/**
 * The two e-mail doors are outreach too (Task 8.12, fix round 1).
 *
 * `POST /api/email/send-bulk` mailed EVERY patient with an address (or the ids it was given) and
 * `POST /api/email/send` mailed whatever the caller listed: neither read `doNotContact` or `archived`,
 * while the text door (`POST /api/sms/send`) has always left such a patient out on the server whatever
 * the caller sends. Both now ask the one condition, `contactablePatientsWhere()` / `filterContactable`
 * (`lib/comms-consent.ts`), and answer how many they left out (`skippedDoNotContact`, the name the text
 * door uses). A batch where everyone is left out is a 400 and nothing is sent.
 *
 * The ORDER of the checks is part of the contract (the portal's gateway probe posts `{ recipients: [] }`
 * and reads the answer): the key's 409, then "no recipients", then each recipient's fields, and only
 * then the consent read.
 *
 * NOTHING IS E-MAILED HERE. Resend is configured on the machine these run on, so `sendEmail` is replaced,
 * the key is a fake one and `fetch` is stubbed to throw. The fake database answers a patient select by
 * evaluating what the query's condition asks of the two flags, the ids and the address, so a door that
 * drops its condition mails the flagged patients here and fails.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

interface Fixture {
  id: string
  name: string
  email: string | null
  archived: boolean
  doNotContact: boolean
}

const state = vi.hoisted(() => ({
  patients: [] as Fixture[],
  /** The projection keys of every select the routes made, in order. */
  selects: [] as string[],
  /** The database is unreachable: every select throws. */
  dbFails: false,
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
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => fakeDb()) }))
vi.mock('../../src/lib/comms-cost', () => ({ recordCommsCost: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/email', () => ({
  sendEmail: vi.fn(async (_env: unknown, recipients: Array<{ to: string }>) => ({
    success: true,
    sent: recipients.length,
    failed: 0,
    results: recipients.map((r) => ({ success: true, to: r.to })),
  })),
}))

/** The rows a patient select's condition keeps: the two flags, the listed ids, an address. */
function evaluate(condition: unknown): Fixture[] {
  if (!condition) return [...state.patients]
  const { sql, params } = new PgDialect().sqlToQuery(condition as never)
  const flagOf = (column: string) => {
    const marker = `"patients"."${column}" = $`
    const at = sql.indexOf(marker)
    return at < 0 ? undefined : params[Number.parseInt(sql.slice(at + marker.length), 10) - 1]
  }
  const archived = flagOf('archived')
  const optedOut = flagOf('doNotContact')
  const listed = sql.includes('"patients"."id" in (')
    ? params.filter((p): p is string => typeof p === 'string')
    : null
  const needsAddress = sql.includes('"patients"."email" is not null')
  return state.patients.filter(
    (p) =>
      (archived === undefined || p.archived === archived) &&
      (optedOut === undefined || p.doNotContact === optedOut) &&
      (!listed || listed.includes(p.id)) &&
      (!needsAddress || !!p.email)
  )
}

function fakeDb() {
  return {
    select: (projection: Record<string, unknown>) => {
      const keys = Object.keys(projection).sort().join(',')
      state.selects.push(keys)
      const answer = async (condition?: unknown) => {
        if (state.dbFails) throw new Error('connection refused')
        const rows = evaluate(condition)
        if (keys === 'total') return [{ total: rows.length }]
        if (keys === 'id') return rows.map(({ id }) => ({ id }))
        if (keys === 'email,id,name')
          return rows.map(({ id, email, name }) => ({ id, email, name }))
        throw new Error(`the fake database was asked for ${keys}`)
      }
      // A query is awaitable with or without a `where`, as Drizzle's is.
      return {
        from: () => ({
          where: answer,
          // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
          then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
            answer().then(resolve, reject),
        }),
      }
    },
  }
}

import { recordCommsCost } from '../../src/lib/comms-cost'
import { sendEmail } from '../../src/lib/email'
import { logError } from '../../src/lib/logger'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { emailApp } from '../../src/routes/email'

const app = new Hono<HonoEnv>().route('/api/email', emailApp)
// What `app.ts` does with an error nobody caught: log it and answer a plain 500 with a sentence. Without
// it Hono's own handler prints the stack trace of every thrown error into the run.
app.onError((err, c) => {
  logError(err, { context: '[onError] Unhandled error' })
  return c.json({ error: 'Internal server error' }, 500)
})
const USER = { id: 'u-1', email: 'u@x.test', name: 'U', role: null, roleId: 'receptionist' }
const EVERYONE_LEFT_OUT =
  'Nothing was sent: every patient in this batch has asked not to be contacted or is archived.'

const patient = (id: string, over: Partial<Fixture> = {}): Fixture => ({
  id,
  name: `Name of ${id}`,
  email: `${id}@example.test`,
  archived: false,
  doNotContact: false,
  ...over,
})
const AMA = patient('p-ok', { name: 'Ama Mensah' })
const ARCHIVED = patient('p-archived', { archived: true })
const OPTED_OUT = patient('p-optout', { doNotContact: true })
const BOTH = patient('p-both', { archived: true, doNotContact: true })
const NO_ADDRESS = patient('p-noaddress', { email: null })
const ARCHIVED_NO_ADDRESS = patient('p-archived-noaddress', { email: '', archived: true })

const mail = (p: Fixture) => ({
  to: p.email ?? 'nobody@example.test',
  subject: 'A word from the clinic',
  html: '<p>Hello</p>',
  patientId: p.id,
})
const WALK_IN = {
  to: 'walkin@example.test',
  subject: 'A word from the clinic',
  html: '<p>Hello</p>',
}

async function post(path: string, body: unknown) {
  const res = await app.request(`/api/email${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  // A failure the app did not answer in JSON (a thrown error is a plain 500) leaves an empty body.
  const answer = (await res.json().catch(() => ({}))) as Record<string, unknown>
  return { status: res.status, body: answer }
}

/** The addresses the (replaced) gateway was handed, in order. */
const mailedTo = () =>
  vi.mocked(sendEmail).mock.calls.flatMap(([, recipients]) => recipients.map((r) => r.to))

beforeEach(() => {
  vi.clearAllMocks()
  state.patients = [AMA, ARCHIVED, OPTED_OUT, BOTH, NO_ADDRESS, ARCHIVED_NO_ADDRESS]
  state.selects = []
  state.dbFails = false
  vi.stubEnv('RESEND_API_KEY', 're_not_a_real_key')
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('a test must never reach the network: Resend is configured on this machine')
    })
  )
  vi.mocked(getCurrentUser).mockResolvedValue(USER as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('POST /api/email/send-bulk — the all-patients audience', () => {
  it('send-bulk: an archived patient and an opted-out patient are left out of the all-patients audience, and the answer counts them', async () => {
    const answer = await post('/send-bulk', {
      subject: 'Holiday hours',
      html: '<p>Dear {PatientName}</p>',
    })

    expect(answer.status).toBe(200)
    expect(mailedTo()).toEqual(['p-ok@example.test'])
    expect(vi.mocked(sendEmail).mock.calls[0][1]).toEqual([
      {
        to: 'p-ok@example.test',
        subject: 'Holiday hours',
        html: '<p>Dear Ama Mensah</p>',
        patientId: 'p-ok',
      },
    ])
    // Three patients have an address and were left out (archived, opted out, both); the two with no
    // address are not "left out": they were never an audience.
    expect(answer.body).toMatchObject({ success: true, sent: 1, total: 1, skippedDoNotContact: 3 })
    // The cost is booked for what the gateway accepted, not for who was left out.
    expect(recordCommsCost).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ channel: 'email', count: 1 })
    )
  })

  it('send-bulk: listed ids are filtered the same way', async () => {
    const answer = await post('/send-bulk', {
      subject: 'Holiday hours',
      html: '<p>Hello</p>',
      patientIds: ['p-ok', 'p-archived', 'p-optout', 'p-noaddress', 'p-unknown'],
    })

    expect(answer.status).toBe(200)
    expect(mailedTo()).toEqual(['p-ok@example.test'])
    expect(answer.body).toMatchObject({ sent: 1, total: 1, skippedDoNotContact: 2 })
  })

  it('send-bulk: when every patient with an address is left out nothing is sent and the answer says why', async () => {
    state.patients = [ARCHIVED, OPTED_OUT, BOTH, NO_ADDRESS]

    const answer = await post('/send-bulk', { subject: 'Holiday hours', html: '<p>Hello</p>' })

    expect(answer.status).toBe(400)
    expect(answer.body).toMatchObject({
      success: false,
      error: EVERYONE_LEFT_OUT,
      skippedDoNotContact: 3,
    })
    expect(sendEmail).not.toHaveBeenCalled()
    expect(recordCommsCost).not.toHaveBeenCalled()
  })

  it('send-bulk: with no address on file at all it still says so, as before', async () => {
    state.patients = [NO_ADDRESS, ARCHIVED_NO_ADDRESS]

    const answer = await post('/send-bulk', { subject: 'Holiday hours', html: '<p>Hello</p>' })

    expect(answer.status).toBe(400)
    expect(answer.body).toMatchObject({
      success: false,
      error: 'No patients with email addresses found',
    })
    expect(sendEmail).not.toHaveBeenCalled()
  })
})

describe('POST /api/email/send — the recipients a caller lists', () => {
  it('send: a recipient whose patient is archived or opted out is dropped, one with no patientId is kept', async () => {
    const answer = await post('/send', {
      recipients: [mail(AMA), mail(ARCHIVED), mail(OPTED_OUT), WALK_IN],
      type: 'custom',
    })

    expect(answer.status).toBe(200)
    // In the order they were listed; the walk-in address is an ad-hoc recipient, kept as the text door keeps one.
    expect(mailedTo()).toEqual(['p-ok@example.test', 'walkin@example.test'])
    expect(vi.mocked(sendEmail).mock.calls[0][3]).toBe('custom')
    expect(answer.body).toMatchObject({ success: true, sent: 2, failed: 0, skippedDoNotContact: 2 })
    // The cost is booked for what was accepted (2), not for what the caller listed (4).
    expect(recordCommsCost).toHaveBeenCalledTimes(1)
    expect(recordCommsCost).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ channel: 'email', count: 2 })
    )
  })

  it('send: a batch of ad-hoc addresses alone is sent without a single read of the patients', async () => {
    const answer = await post('/send', { recipients: [WALK_IN] })

    expect(answer.status).toBe(200)
    expect(mailedTo()).toEqual(['walkin@example.test'])
    expect(answer.body).toMatchObject({ skippedDoNotContact: 0 })
    expect(state.selects).toEqual([])
  })

  it('send: nobody is matched by phone number (an address is not a number)', async () => {
    await post('/send', { recipients: [mail(AMA), WALK_IN] })

    // Only the consent read of the listed patient: the opted-out NUMBERS were never read.
    expect(state.selects).toEqual(['id'])
  })

  it('send: when every recipient is left out nothing is sent and the answer says why', async () => {
    const answer = await post('/send', {
      recipients: [mail(ARCHIVED), mail(OPTED_OUT), mail(BOTH)],
    })

    expect(answer.status).toBe(400)
    expect(answer.body).toEqual({
      success: false,
      error: EVERYONE_LEFT_OUT,
      skippedDoNotContact: 3,
    })
    expect(sendEmail).not.toHaveBeenCalled()
    expect(recordCommsCost).not.toHaveBeenCalled()
  })

  it('send: a partly failed send still says how many were left out', async () => {
    vi.mocked(sendEmail).mockResolvedValueOnce({
      success: false,
      sent: 1,
      failed: 1,
      results: [
        { success: true, to: 'p-ok@example.test' },
        { success: false, to: 'walkin@example.test', error: 'Resend API error' },
      ],
    })

    const answer = await post('/send', { recipients: [mail(AMA), mail(ARCHIVED), WALK_IN] })

    expect(answer.status).toBe(207)
    expect(answer.body).toMatchObject({
      success: false,
      sent: 1,
      failed: 1,
      skippedDoNotContact: 1,
    })
    expect(recordCommsCost).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ count: 1 })
    )
  })
})

describe('a read that fails never lets a batch go out unfiltered', () => {
  it.each([
    ['/send', { recipients: [mail(AMA), WALK_IN] }],
    ['/send-bulk', { subject: 'Holiday hours', html: '<p>Hello</p>' }],
  ])('%s: when the read of who may be e-mailed fails nothing is sent', async (path, body) => {
    state.dbFails = true

    const answer = await post(path, body)

    expect(answer.status).toBe(500)
    expect(answer.body).toEqual({ error: 'Internal server error' })
    // The failure is logged, not swallowed.
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'connection refused' }),
      expect.anything()
    )
    expect(sendEmail).not.toHaveBeenCalled()
    expect(recordCommsCost).not.toHaveBeenCalled()
  })
})

// The portal's gateway probe (`getEmailConfigStatus` in portals/src/lib/actions/email.ts) posts
// `{ recipients: [] }` and reads the answer: "not configured" means the key is missing, "recipient"
// means the key check already passed. The consent filter sits AFTER every check the probe can reach.
describe('the order of the checks is unchanged', () => {
  it('send: the gateway probe with no recipients still answers as before', async () => {
    const answer = await post('/send', { recipients: [] })

    expect(answer.status).toBe(400)
    expect(answer.body).toEqual({ error: 'No recipients provided' })
    expect(sendEmail).not.toHaveBeenCalled()
    expect(state.selects).toEqual([])
  })

  it('send: and with the key missing the probe still gets the 409, before the body is read', async () => {
    vi.stubEnv('RESEND_API_KEY', '')

    const probe = await post('/send', { recipients: [] })
    expect(probe.status).toBe(409)
    expect(probe.body).toEqual({ error: 'Email service not configured (RESEND_API_KEY missing)' })

    // Even a batch that would otherwise be refused for its patients meets the 409 first.
    const batch = await post('/send', { recipients: [mail(ARCHIVED)] })
    expect(batch.status).toBe(409)
    expect(state.selects).toEqual([])
  })

  it('send-bulk: the missing key is the 409 first, then the subject and body check, then the patients', async () => {
    vi.stubEnv('RESEND_API_KEY', '')
    const missingKey = await post('/send-bulk', { subject: 'S', html: '<p>H</p>' })
    expect(missingKey.status).toBe(409)
    vi.stubEnv('RESEND_API_KEY', 're_not_a_real_key')

    const missingBody = await post('/send-bulk', { subject: 'S' })
    expect(missingBody.status).toBe(400)
    expect(missingBody.body).toEqual({ error: 'subject and html are required' })
    expect(state.selects).toEqual([])
  })

  it('send: a recipient with a missing field is refused before any patient is read', async () => {
    const answer = await post('/send', {
      recipients: [mail(ARCHIVED), { to: 'x@example.test', subject: '', html: '<p>H</p>' }],
    })

    expect(answer.status).toBe(400)
    expect(answer.body).toEqual({ error: 'Each recipient must have to, subject, and html' })
    expect(state.selects).toEqual([])
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it.each([
    '/send',
    '/send-bulk',
  ])('%s: no session is a 401 and no permission a 403, before anything else', async (path) => {
    vi.mocked(getCurrentUser).mockResolvedValueOnce(null)
    expect((await post(path, { recipients: [] })).status).toBe(401)

    vi.mocked(checkPermission).mockResolvedValueOnce(false)
    expect((await post(path, { recipients: [] })).status).toBe(403)
    expect(sendEmail).not.toHaveBeenCalled()
  })
})
