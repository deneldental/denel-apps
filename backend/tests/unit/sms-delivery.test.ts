/**
 * Where an outgoing SMS goes, and which Hubtel account and sender it uses.
 *
 * `sendSMS` runs against the REAL env schema (`config/env.ts`), because part of
 * the local-development rule lives in that schema's defaults. Hubtel is a
 * `fetch` stub; the Integrations KV, branding and the database are faked at
 * their module edge.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { logger } from '../../src/lib/logger'

type HubtelCard = { clientId: string; clientSecret: string; senderId: string }

const state = vi.hoisted(() => ({
  card: null as HubtelCard | null,
  rows: [] as Array<Record<string, unknown>>,
  brandingReads: 0,
  brandingFails: false,
}))

vi.mock('../../src/lib/integrations', () => ({
  getHubtelConfig: vi.fn(async () => state.card),
}))
vi.mock('../../src/lib/branding', () => ({
  getBranding: vi.fn(async () => {
    state.brandingReads++
    if (state.brandingFails) throw new Error('connection refused')
    return { smsSenderId: 'BrandSender', name: 'Smile Dental Clinic', shortName: 'Smile Dental' }
  }),
}))
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => ({
    insert: () => ({
      values: async (rows: Record<string, unknown> | Array<Record<string, unknown>>) => {
        state.rows.push(...(Array.isArray(rows) ? rows : [rows]))
      },
    }),
  })),
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

/** Every variable that decides routing, pinned so the caller's shell cannot leak in. */
const BASE_ENV: Record<string, string | undefined> = {
  DATABASE_URL: 'postgresql://localhost:5432/test',
  BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
  BETTER_AUTH_URL: 'http://localhost:3000',
  // Local development is "neither variable set" — see resolvedEnvironment().
  NODE_ENV: undefined,
  APP_ENV: undefined,
  TRUSTED_IP_MODE: undefined,
  PRIVATE_FILE_REF_SECRET: undefined,
  PORTAL_URL: undefined,
  PATIENT_PORTAL_URL: undefined,
  SMS_REDIRECT_PHONE: undefined,
  SMS_DEV_SEND_TO_REAL_RECIPIENTS: undefined,
  SMS_STUB_FILE: undefined,
  HUBTEL_CLIENT_ID: undefined,
  HUBTEL_CLIENT_SECRET: undefined,
  HUBTEL_SENDER_ID: undefined,
}
// Everything a deployed instance must have to start (config/env.ts).
const PRODUCTION = {
  APP_ENV: 'production',
  TRUSTED_IP_MODE: 'off',
  PRIVATE_FILE_REF_SECRET: 'test-file-ref-secret-at-least-32-characters',
  PORTAL_URL: 'https://portal.deneldental.com',
  PATIENT_PORTAL_URL: 'https://app.deneldental.com',
}

const CARD: HubtelCard = {
  clientId: 'card-id',
  clientSecret: 'card-secret',
  senderId: 'CardSender',
}
const PATIENT_SMS = [
  { phone: '0240000001', message: 'Your appointment is tomorrow', patientId: 'p-1' },
]

/** Fresh modules per test: validateBackendEnv() caches the parsed env. */
async function loadSms(overrides: Record<string, string | undefined> = {}) {
  vi.resetModules()
  for (const [name, value] of Object.entries({ ...BASE_ENV, ...overrides })) {
    vi.stubEnv(name, value)
  }
  const { validateBackendEnv } = await import('../../src/config/env')
  validateBackendEnv()
  return import('../../src/lib/sms')
}

type HubtelRequest = { url: string; auth: string | null; body: Record<string, unknown> }

/** Records every request to Hubtel and answers like Hubtel's single-send API. */
function stubHubtel(): HubtelRequest[] {
  const requests: HubtelRequest[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({
        url: String(url),
        auth: new Headers(init?.headers).get('authorization'),
        body: JSON.parse(String(init?.body ?? '{}')),
      })
      return new Response(
        JSON.stringify({
          rate: 0.03,
          messageId: 'hubtel-msg-1',
          status: 0,
          networkId: '62001',
          clientReference: null,
          statusDescription: 'Request successfully processed',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })
  )
  return requests
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  state.card = null
  state.rows.length = 0
  state.brandingReads = 0
  state.brandingFails = false
})

describe('local development never texts a real recipient', () => {
  it('sends nothing without SMS_REDIRECT_PHONE, even with Hubtel keys saved', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms()

    const result = await sendSMS(PATIENT_SMS)

    expect(hubtel).toHaveLength(0)
    expect(result).toMatchObject({ success: true, data: { simulated: true } })
    // Still visible in the SMS log, addressed to the real recipient.
    expect(state.rows).toEqual([
      expect.objectContaining({ recipient: '0240000001', status: 'dev_simulated' }),
    ])
  })

  it('sends only to SMS_REDIRECT_PHONE when it is set', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms({ SMS_REDIRECT_PHONE: '0200000009' })

    await sendSMS(PATIENT_SMS)

    expect(hubtel).toHaveLength(1)
    expect(hubtel[0].url).toBe('https://sms.hubtel.com/v1/messages/send')
    expect(hubtel[0].body.To).toBe('233200000009')
    expect(hubtel[0].body.Content).toBe(
      '[Dev redirect from 0240000001] Your appointment is tomorrow'
    )
  })
})

describe('local development with SMS_DEV_SEND_TO_REAL_RECIPIENTS', () => {
  // What the suite itself runs with (vitest.config.ts `env`): afterEach's
  // vi.unstubAllEnvs() puts these back after every loadSms, so order does not matter.
  it('the test suite itself runs with the switch off, whatever Doppler holds', () => {
    expect((process.env.SMS_DEV_SEND_TO_REAL_RECIPIENTS ?? '').trim().toLowerCase()).not.toBe(
      'true'
    )
  })

  it('the test suite itself runs with no redirect phone, whatever Doppler holds', () => {
    // So a test that reaches the real sendSMS without a mock is simulated, never
    // texted to the owner's phone — even once Hubtel keys are saved locally.
    expect((process.env.SMS_REDIRECT_PHONE ?? '').trim()).toBe('')
  })

  it('devTextsRealRecipients() is true only in development with the switch on', async () => {
    expect(
      (await loadSms({ SMS_DEV_SEND_TO_REAL_RECIPIENTS: 'true' })).devTextsRealRecipients()
    ).toBe(true)
    expect(
      (await loadSms({ SMS_DEV_SEND_TO_REAL_RECIPIENTS: 'yes' })).devTextsRealRecipients()
    ).toBe(false)
    expect((await loadSms({ SMS_REDIRECT_PHONE: '0200000009' })).devTextsRealRecipients()).toBe(
      false
    )
    expect(
      (
        await loadSms({ ...PRODUCTION, SMS_DEV_SEND_TO_REAL_RECIPIENTS: 'true' })
      ).devTextsRealRecipients()
    ).toBe(false)
  })

  it('texts the real recipient, not SMS_REDIRECT_PHONE, when the switch is "true"', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms({
      SMS_DEV_SEND_TO_REAL_RECIPIENTS: 'true',
      SMS_REDIRECT_PHONE: '0200000009',
    })

    await sendSMS(PATIENT_SMS)

    expect(hubtel.map((r) => r.body.To)).toEqual(['233240000001'])
    expect(hubtel[0].body.Content).toBe('Your appointment is tomorrow')
    expect(state.rows).toEqual([
      expect.objectContaining({ recipient: '0240000001', content: 'Your appointment is tomorrow' }),
    ])
  })

  it('texts the real recipient with the switch on and no SMS_REDIRECT_PHONE', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms({ SMS_DEV_SEND_TO_REAL_RECIPIENTS: 'true' })

    await sendSMS(PATIENT_SMS)

    expect(hubtel.map((r) => r.body.To)).toEqual(['233240000001'])
  })

  it('accepts the switch in any case and with spaces', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms({ SMS_DEV_SEND_TO_REAL_RECIPIENTS: ' TRUE ' })

    await sendSMS(PATIENT_SMS)

    expect(hubtel.map((r) => r.body.To)).toEqual(['233240000001'])
  })

  it.each(['1', 'yes', 'on', 'false', ''])('leaves the redirect in force for %j', async (value) => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms({
      SMS_DEV_SEND_TO_REAL_RECIPIENTS: value,
      SMS_REDIRECT_PHONE: '0200000009',
    })

    await sendSMS(PATIENT_SMS)

    expect(hubtel.map((r) => r.body.To)).toEqual(['233200000009'])
    expect(String(hubtel[0].body.Content)).toMatch(/^\[Dev redirect from 0240000001\] /)
  })

  it('still sends nothing without Hubtel keys', async () => {
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms({ SMS_DEV_SEND_TO_REAL_RECIPIENTS: 'true' })

    const result = await sendSMS(PATIENT_SMS)

    expect(hubtel).toHaveLength(0)
    expect(result).toMatchObject({
      success: true,
      data: { simulated: true, reason: 'No Hubtel credentials' },
    })
  })
})

describe('staging and production', () => {
  it('text the real recipient, ignoring SMS_REDIRECT_PHONE', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms({ ...PRODUCTION, SMS_REDIRECT_PHONE: '0200000009' })

    await sendSMS(PATIENT_SMS)

    expect(hubtel.map((r) => r.body.To)).toEqual(['233240000001'])
  })
})

describe('which Hubtel account and sender a message uses', () => {
  it('authenticates with the Integrations keys over the environment keys', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms({
      ...PRODUCTION,
      HUBTEL_CLIENT_ID: 'env-id',
      HUBTEL_CLIENT_SECRET: 'env-secret',
    })

    await sendSMS(PATIENT_SMS)

    expect(hubtel[0].auth).toBe('Basic Y2FyZC1pZDpjYXJkLXNlY3JldA==') // card-id:card-secret
  })

  it('falls back to the environment keys when Integrations has none', async () => {
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms({
      ...PRODUCTION,
      HUBTEL_CLIENT_ID: 'env-id',
      HUBTEL_CLIENT_SECRET: 'env-secret',
    })

    await sendSMS(PATIENT_SMS)

    expect(hubtel[0].auth).toBe('Basic ZW52LWlkOmVudi1zZWNyZXQ=') // env-id:env-secret
  })

  it('sends under the Integrations Sender ID when the caller names none, even with HUBTEL_SENDER_ID set', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms({ ...PRODUCTION, HUBTEL_SENDER_ID: 'EnvSender' })

    await sendSMS(PATIENT_SMS)

    expect(hubtel[0].body.From).toBe('CardSender')
  })

  // Batch B2, 3-10: a caller that keeps its own log row (the payment reminder) writes the sender the
  // text really went out under, so the result says which it was.
  it('says in its result which sender the text went out under', async () => {
    state.card = CARD
    stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    expect(await sendSMS(PATIENT_SMS)).toMatchObject({ success: true, from: 'CardSender' })
    expect(await sendSMS(PATIENT_SMS, 'ClinicName')).toMatchObject({ from: 'ClinicName' })
  })

  it('names the Clinic Info sender when Integrations has none', async () => {
    stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    // No Hubtel card: Clinic Info's sender ID (BrandSender, in the faked branding) is the answer.
    state.card = { ...CARD, senderId: '' }
    expect(await sendSMS(PATIENT_SMS)).toMatchObject({ from: 'BrandSender' })
  })

  it('names the sender on a text that was held back too', async () => {
    state.card = CARD
    stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    expect(await sendSMS([{ phone: '0240000001', message: 'Hi {url}' }])).toMatchObject({
      success: false,
      from: 'CardSender',
    })
  })
})

// Bulk SMS's {{clinicName}} used to be the SENDER ID ("Denel"), while its preview said "Denel
// Dental": neither was the clinic's name. It is now the name every patient text uses (Task 4.4).
describe('Bulk SMS placeholders', () => {
  const BULK = [
    {
      phone: '0240000001',
      message: 'Hello {{firstName}}, warm wishes from {{clinicName}}',
      patientName: 'Ama Mensah',
      patientId: 'p-1',
    },
  ]
  // What POST /api/sms/send asks for the texts people write in Bulk SMS (batch B2, 3-16): the second
  // fill pass is opt-in, so every other text is sent exactly as its own sender wrote it.
  const BULK_FILL = { fillBulk: true }

  it("{{clinicName}} is filled with the clinic's SMS name, not the sender ID", async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    await sendSMS(BULK, undefined, 'bulk', undefined, BULK_FILL)

    expect(hubtel[0].body.From).toBe('CardSender')
    expect(hubtel[0].body.Content).toBe('Hello Ama, warm wishes from Smile Dental')
    expect(state.rows).toEqual([
      expect.objectContaining({ content: 'Hello Ama, warm wishes from Smile Dental' }),
    ])
  })

  it('a message without {{clinicName}} makes no branding read', async () => {
    state.card = CARD
    stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    await sendSMS(PATIENT_SMS)

    expect(state.brandingReads).toBe(0)
  })

  it('reads the clinic name once for the whole batch', async () => {
    state.card = CARD
    stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    await sendSMS(
      [...BULK, { ...BULK[0], phone: '0240000002', patientId: 'p-2' }],
      undefined,
      'bulk',
      undefined,
      BULK_FILL
    )

    expect(state.brandingReads).toBe(1)
  })

  // Fix round 2 (review I5): a template written with single braces — the shipped texts' spelling —
  // went out to every Bulk recipient with its braces. Bulk fills its three names in both spellings.
  it('fills {firstName}, {patientName} and {clinicName} in single braces too, whatever their capitals', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    await sendSMS(
      [
        {
          phone: '0240000001',
          message:
            'Hi {firstName} ({PatientName}, {{patientName}}), from {CLINICNAME} and {{clinicName}}',
          patientName: 'Ama Mensah',
          patientId: 'p-1',
        },
      ],
      undefined,
      'bulk',
      undefined,
      BULK_FILL
    )

    expect(hubtel[0].body.Content).toBe(
      'Hi Ama (Ama Mensah, Ama Mensah), from Smile Dental and Smile Dental'
    )
    expect(state.brandingReads).toBe(1)
  })

  it('fills in one pass, and a $ in a value is literal', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    await sendSMS(
      [
        {
          phone: '0240000001',
          message: 'Dear {patientName}, from {clinicName}',
          patientName: '$& Co $1',
          patientId: 'p-1',
        },
        { phone: '0240000002', message: 'Dear {patientName} / {firstName}', patientId: 'p-2' },
      ],
      undefined,
      'bulk',
      undefined,
      BULK_FILL
    )

    // Two recipients go out as one personalized batch.
    const sent = (hubtel[0].body.personalizedRecipients as Array<{ Content: string }>).map(
      (r) => r.Content
    )
    expect(sent[0]).toBe('Dear $& Co $1, from Smile Dental')
    // No name on the recipient: "Patient" for the patient's name, "Valued Patient" as before.
    expect(sent[1]).toBe('Dear Patient / Valued Patient')
  })

  // 3-17: the greeting skips a title (one rule, @denel/utils firstNameOf).
  it('greets by the first name that is not a title', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    await sendSMS(
      [{ phone: '0240000001', message: 'Hi {firstName}', patientName: 'Dr. Ama Boateng' }],
      undefined,
      'bulk',
      undefined,
      BULK_FILL
    )

    expect(hubtel[0].body.Content).toBe('Hi Ama')
  })

  it('a branding read that fails still sends, with the built-in name', async () => {
    state.card = CARD
    state.brandingFails = true
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    const result = await sendSMS(BULK, undefined, 'bulk', undefined, BULK_FILL)

    expect(result).toMatchObject({ success: true })
    expect(hubtel[0].body.Content).toBe('Hello Ama, warm wishes from Denel Dental')
  })
})

// Batch B2, 3-16: `sendSMS` ran Bulk SMS's three-detail fill over EVERY text, after the sender had
// filled its own. A patient called `{firstName}` was greeted "Valued Patient", and a memo title
// holding `{clinicName}` was rewritten — the one-pass guarantee the tests claim did not hold. The
// second pass is now opt-in (`fillBulk`), set only by POST /api/sms/send for the texts people write
// in a Bulk-style screen (tests/routes/sms-send.test.ts).
describe('the second fill pass is opt-in (3-16)', () => {
  it('a text is sent as its own sender wrote it: {firstName} is not rewritten to "Valued Patient"', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    // A code is not looked at by the last-line guard, so the text goes out and shows what the
    // default does to it: nothing.
    const result = await sendSMS([
      { phone: '0240000001', message: 'Code 123456 for {firstName}', sensitive: true },
    ])

    expect(result.success).toBe(true)
    expect(hubtel[0].body.Content).toBe('Code 123456 for {firstName}')
  })

  it('a patient called {firstName} is not greeted "Valued Patient": the text is held, as typed', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    // The sender put the patient's name in the text; the name looks like a detail. Nothing fills it
    // a second time, so it is the last-line guard, not a rewrite, that decides.
    const result = await sendSMS(
      [{ phone: '0240000001', message: 'Hi {firstName}, see you soon', patientId: 'p-1' }],
      undefined,
      'appointment'
    )

    expect(hubtel).toHaveLength(0)
    expect(result).toMatchObject({
      success: false,
      error: 'The text still contains {firstName}; it was not sent',
    })
    expect(JSON.stringify(state.rows)).not.toContain('Valued Patient')
  })

  it('a memo title holding {clinicName} is not replaced with the clinic name', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    const result = await sendSMS(
      [
        {
          phone: '0240000001',
          message: 'New memo: Welcome to {clinicName}. Open the app to read.',
        },
      ],
      undefined,
      'memo'
    )

    expect(hubtel).toHaveLength(0)
    expect(result).toMatchObject({ success: false })
    expect(JSON.stringify(state.rows)).not.toContain('Smile Dental')
  })

  it('a text that does not opt in makes no branding read', async () => {
    state.card = CARD
    stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    await sendSMS([{ phone: '0240000001', message: 'Code {clinicName}', sensitive: true }])

    expect(state.brandingReads).toBe(0)
  })

  it('asking for the fill with fillBulk: false is the same as not asking', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    await sendSMS(
      [{ phone: '0240000001', message: 'Code for {firstName}', sensitive: true }],
      undefined,
      'bulk',
      undefined,
      { fillBulk: false }
    )

    expect(hubtel[0].body.Content).toBe('Code for {firstName}')
  })

  it('a Bulk text fills all three details, in both spellings', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    await sendSMS(
      [
        {
          phone: '0240000001',
          message: 'Hi {firstName} / {{patientName}}, from {clinicName}',
          patientName: 'Ama Mensah',
        },
      ],
      undefined,
      'bulk',
      undefined,
      { fillBulk: true }
    )

    expect(hubtel[0].body.Content).toBe('Hi Ama / Ama Mensah, from Smile Dental')
  })

  it('the dev redirect prefix still goes on a text that does not opt in', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms({ SMS_REDIRECT_PHONE: '0200000099' })

    await sendSMS([{ phone: '0240000001', message: 'Code 1', sensitive: true }])

    expect(hubtel[0].body.To).toBe('233200000099')
    expect(hubtel[0].body.Content).toBe('[Dev redirect from 0240000001] Code 1')
  })
})

// Batch B1, 3-1 (b): the last line of defence. P1-33 was fixed for NEW reminder bindings, but a text
// that already holds a placeholder nobody filled — the walk's 24-hour stage on the confirmation-link
// text: `with {doctor}. Confirm or cancel: {url}` — was still sent like any other. A text with a
// placeholder-shaped token left in it after every fill is never sent; the refusal is a failed row in
// the SMS log, and the other recipients of the batch go out.
describe('a text with a placeholder left in it is never sent (3-1)', () => {
  const STAGE_TEXT =
    'Hi Ama Mensah, reminder: appointment at Denel on Tue, 3 Nov at 10:30 am with {doctor}. Confirm or cancel: {url}'
  const REFUSAL = 'The text still contains {doctor} and {url}; it was not sent'

  it('sends nothing, records a failed row with a plain error, and says so in the result', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    const result = await sendSMS(
      [{ phone: '0240000001', message: STAGE_TEXT, patientId: 'p-1' }],
      undefined,
      'appointment',
      'u-1'
    )

    expect(hubtel).toHaveLength(0)
    expect(result).toMatchObject({
      success: false,
      error: REFUSAL,
      failed: [{ phone: '0240000001', patientId: 'p-1', error: REFUSAL }],
    })
    expect(state.rows).toEqual([
      expect.objectContaining({
        recipient: '0240000001',
        content: STAGE_TEXT,
        type: 'appointment',
        status: `failed: ${REFUSAL}`,
        patientId: 'p-1',
        from: 'CardSender',
        sentById: 'u-1',
      }),
    ])
  })

  it('logs which placeholders, never who', async () => {
    state.card = CARD
    stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    await sendSMS([
      { phone: '0240000001', message: STAGE_TEXT, patientId: 'p-1', patientName: 'Ama Mensah' },
    ])

    const logged = JSON.stringify(vi.mocked(logger.error).mock.calls)
    expect(logged).toContain('doctor')
    expect(logged).toContain('url')
    expect(logged).not.toContain('0240000001')
    expect(logged).not.toContain('p-1')
    expect(logged).not.toContain('Ama Mensah')
  })

  it('a mixed batch sends the clean texts and holds back only the one with a placeholder left', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    const result = await sendSMS(
      [
        { phone: '0240000001', message: 'Hello Ama', patientId: 'p-1' },
        { phone: '0240000002', message: 'Confirm: {url}', patientId: 'p-2' },
        { phone: '0240000003', message: 'Hello Kofi', patientId: 'p-3' },
      ],
      undefined,
      'bulk'
    )

    expect(hubtel).toHaveLength(1)
    expect(hubtel[0].url).toBe('https://sms.hubtel.com/v1/messages/batch/personalized/send')
    expect(hubtel[0].body.personalizedRecipients).toEqual([
      { To: '233240000001', Content: 'Hello Ama' },
      { To: '233240000003', Content: 'Hello Kofi' },
    ])
    expect(result).toMatchObject({
      success: true,
      failed: [
        {
          phone: '0240000002',
          patientId: 'p-2',
          error: 'The text still contains {url}; it was not sent',
        },
      ],
    })
    expect(state.rows.map((r) => [r.recipient, String(r.status).split(':')[0]])).toEqual(
      expect.arrayContaining([
        ['0240000001', 'sent'],
        ['0240000002', 'failed'],
        ['0240000003', 'sent'],
      ])
    )
    expect(state.rows).toHaveLength(3)
  })

  it('holds back {{x}}, { x } and a half-open {x} as well', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    for (const message of ['Hi {{doctor}}', 'Hi { doctor }', 'Hi {doctor}}', 'Hi {{doctor}']) {
      const result = await sendSMS([{ phone: '0240000001', message }])
      expect(result.success, message).toBe(false)
    }
    expect(hubtel).toHaveLength(0)
  })

  it('also holds it back on a machine with no Hubtel keys (the dev simulation)', async () => {
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms()

    const result = await sendSMS([{ phone: '0240000001', message: STAGE_TEXT, patientId: 'p-1' }])

    expect(hubtel).toHaveLength(0)
    expect(result).toMatchObject({ success: false, error: REFUSAL })
    // A failed row, not a "dev_simulated" one: the log must not say this text was "sent".
    expect(state.rows).toEqual([expect.objectContaining({ status: `failed: ${REFUSAL}` })])
  })

  it('a name that looks like a placeholder is not filled again — and the text is held back', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    const result = await sendSMS(
      [{ phone: '0240000001', message: 'Dear {patientName}', patientName: '{clinicName}' }],
      undefined,
      'bulk',
      undefined,
      { fillBulk: true }
    )

    expect(hubtel).toHaveLength(0)
    expect(result).toMatchObject({
      success: false,
      error: 'The text still contains {clinicName}; it was not sent',
    })
  })

  it('a code or other sensitive text is not looked at', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    const result = await sendSMS([
      { phone: '0240000001', message: 'Your code is {123456}', sensitive: true },
    ])

    expect(result).toMatchObject({ success: true })
    expect(hubtel[0].body.Content).toBe('Your code is {123456}')
    expect(state.rows).toEqual([
      expect.objectContaining({ content: '[sensitive message redacted]' }),
    ])
  })

  it('a clean text sends as before, with no failed list', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    const result = await sendSMS([
      {
        phone: '0240000001',
        message: 'Confirm: https://portal.example/c/3f2a9c',
        storedMessage: 'Confirm: https://portal.example/c/[token redacted]',
      },
    ])

    expect(hubtel).toHaveLength(1)
    expect(result.success).toBe(true)
    expect('failed' in result).toBe(false)
  })

  it('the stub file used by the end-to-end tests never gets a held text', async () => {
    state.card = CARD
    const { mkdtempSync, readFileSync, existsSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const file = join(mkdtempSync(join(tmpdir(), 'sms-stub-')), 'out.ndjson')
    const { sendSMS } = await loadSms({ SMS_STUB_FILE: file })

    const held = await sendSMS([{ phone: '0240000001', message: STAGE_TEXT }])
    expect(held.success).toBe(false)
    expect(existsSync(file)).toBe(false)

    await sendSMS([{ phone: '0240000001', message: 'Hello Ama' }])
    expect(readFileSync(file, 'utf8')).toContain('Hello Ama')
  })
})

// Final review R2-8: the Hubtel request had no timeout, so a stalled call held its caller (and, for
// the payment reminder, a pooled database connection and a lock) for as long as undici waits. It is
// given up on after 15 seconds: the answer is one plain sentence and the SMS log gets a failed row.
describe('a Hubtel request that never answers is given up on (R2-8)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  /** A fetch that answers nothing until it is aborted, like a stalled connection. */
  function stallingHubtel(): { signals: AbortSignal[] } {
    const signals: AbortSignal[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            const signal = init?.signal as AbortSignal
            signals.push(signal)
            signal.addEventListener('abort', () =>
              reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }))
            )
          })
      )
    )
    return { signals }
  }

  it('waits 15 seconds, then answers "The text could not be sent." and logs a failed row', async () => {
    state.card = CARD
    stallingHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)
    vi.useFakeTimers()

    let settled = false
    const pending = sendSMS(PATIENT_SMS).then((result) => {
      settled = true
      return result
    })
    await vi.advanceTimersByTimeAsync(14_999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    const result = await pending

    expect(result).toMatchObject({ success: false, error: 'The text could not be sent.' })
    expect(state.rows).toEqual([
      expect.objectContaining({
        recipient: '0240000001',
        status: expect.stringMatching(/^failed/),
      }),
    ])
  })

  it('a request that answers in time is not aborted, and leaves no timer behind', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)
    vi.useFakeTimers()

    const result = await sendSMS(PATIENT_SMS)

    expect(result.success).toBe(true)
    expect(hubtel).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('an error that is not a timeout keeps its own message', async () => {
    state.card = CARD
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed')
      })
    )
    const { sendSMS } = await loadSms(PRODUCTION)

    const result = await sendSMS(PATIENT_SMS)

    expect(result).toMatchObject({ success: false, error: 'fetch failed' })
  })
})

// Task 8.21-C (P2-173): the payment reminder writes ITS OWN log row, the cooldown reservation (type
// `payment_reminder`, with the patient), before it sends, and then `sendSMS` wrote a second row (type
// `bulk`, no patient) for the same text: one text, two rows, and a count of texts sent doubled. A caller
// that keeps the record itself passes `skipLog` and `sendSMS` writes none of its own, in every path; every
// other caller is unchanged.
describe('a caller that keeps its own log row asks for none (skipLog, P2-173)', () => {
  const SKIP = { skipLog: true }
  const TWO = [
    { phone: '0240000001', message: 'Your appointment is tomorrow', patientId: 'p-1' },
    { phone: '0240000002', message: 'Your appointment is tomorrow', patientId: 'p-2' },
  ]

  it('a text that was sent writes no row of its own, and the result still says it went out', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    const result = await sendSMS(PATIENT_SMS, undefined, 'bulk', 'u-1', SKIP)

    expect(hubtel).toHaveLength(1)
    expect(result).toMatchObject({ success: true, from: 'CardSender' })
    expect(state.rows).toEqual([])
  })

  it('without the option the same text writes its one row (every other caller is unchanged)', async () => {
    state.card = CARD
    stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    await sendSMS(PATIENT_SMS, undefined, 'bulk', 'u-1')
    expect(state.rows).toHaveLength(1)

    state.rows.length = 0
    await sendSMS(PATIENT_SMS, undefined, 'bulk', 'u-1', { skipLog: false })
    expect(state.rows).toHaveLength(1)
    await sendSMS(PATIENT_SMS, undefined, 'bulk', 'u-1', {})
    expect(state.rows).toHaveLength(2)
  })

  it('a text that was sent files the provider’s message id on its row (the one the reminder stores itself)', async () => {
    state.card = CARD
    stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    await sendSMS(PATIENT_SMS, undefined, 'bulk', 'u-1')

    expect(state.rows).toEqual([
      expect.objectContaining({ messageId: 'hubtel-msg-1', status: 'sent' }),
    ])
  })

  it('a batch of texts writes no rows of its own', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    const result = await sendSMS(TWO, undefined, 'bulk', undefined, SKIP)

    expect(hubtel[0].url).toBe('https://sms.hubtel.com/v1/messages/batch/personalized/send')
    expect(result.success).toBe(true)
    expect(state.rows).toEqual([])
  })

  it('a batch Hubtel answers message by message writes no rows of its own either', async () => {
    state.card = CARD
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              batchId: 'batch-1',
              messages: [
                { messageId: 'm-1', status: 'sent' },
                { messageId: 'm-2', status: 'sent' },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      )
    )
    const { sendSMS } = await loadSms(PRODUCTION)

    const result = await sendSMS(TWO, undefined, 'bulk', undefined, SKIP)

    expect(result.success).toBe(true)
    expect(state.rows).toEqual([])
  })

  it('a simulated development send writes no row of its own', async () => {
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms()

    const result = await sendSMS(PATIENT_SMS, undefined, 'bulk', undefined, SKIP)

    expect(hubtel).toHaveLength(0)
    expect(result).toMatchObject({ success: true, data: { simulated: true } })
    expect(state.rows).toEqual([])
  })

  it('a send Hubtel refused writes no failed row of its own, and the result still says it failed', async () => {
    state.card = CARD
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('bad request', { status: 400 }))
    )
    const { sendSMS } = await loadSms(PRODUCTION)

    const result = await sendSMS(PATIENT_SMS, undefined, 'bulk', undefined, SKIP)

    expect(result).toMatchObject({ success: false, error: 'Hubtel API error' })
    expect(state.rows).toEqual([])
  })

  it('a send that threw writes no failed row of its own, and the result still says it failed', async () => {
    state.card = CARD
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed')
      })
    )
    const { sendSMS } = await loadSms(PRODUCTION)

    const result = await sendSMS(PATIENT_SMS, undefined, 'bulk', undefined, SKIP)

    expect(result).toMatchObject({ success: false, error: 'fetch failed' })
    expect(state.rows).toEqual([])
  })

  it('a text held back for a detail nobody filled writes no row of its own, and is still not sent', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    const result = await sendSMS(
      [{ phone: '0240000001', message: 'Hi {url}', patientId: 'p-1' }],
      undefined,
      'bulk',
      undefined,
      SKIP
    )

    expect(hubtel).toHaveLength(0)
    expect(result).toMatchObject({
      success: false,
      error: 'The text still contains {url}; it was not sent',
    })
    expect(state.rows).toEqual([])
  })

  it('asking for no row does not change what is sent', async () => {
    state.card = CARD
    const hubtel = stubHubtel()
    const { sendSMS } = await loadSms(PRODUCTION)

    await sendSMS(PATIENT_SMS, undefined, 'bulk', undefined, SKIP)

    expect(hubtel[0].body).toMatchObject({
      From: 'CardSender',
      To: '233240000001',
      Content: 'Your appointment is tomorrow',
    })
  })
})
