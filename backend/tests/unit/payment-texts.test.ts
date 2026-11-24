/**
 * The payment texts, sent by their own senders (walk problems P1-12 / P1-13, Task 4.4).
 *
 * Each shipped text is tried the three ways a store can hold it: in the one spelling migration
 * 0236 gives the shipped texts (`{patientName}`, `{treatmentTypes}`, `{clinicName}`), in the
 * spelling the first templates shipped with (`{Patientname}`, `{treatmenttypes}`, `{ClinicName}`),
 * and not at all (the sender's built-in text). Every way, nothing is left in braces.
 *
 * The senders take their database as an argument; a fake one answers the template and patient
 * reads, and the clinic's name comes from a faked Clinic Info.
 */
import { SMS_TEMPLATE_REGISTRY } from '@denel/utils'
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  branding: { name: 'Smile Dental Clinic', shortName: 'Smile Dental' } as Record<string, unknown>,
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
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))
vi.mock('../../src/lib/branding', () => ({ getBranding: vi.fn(async () => state.branding) }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import type { DB } from '../../src/db'
import { sendPaymentReceiptSms } from '../../src/lib/payment-receipt-sms'
import { sendSMS } from '../../src/lib/sms'
import { sendPlanCreatedSms } from '../../src/routes/payment-plans'

const PATIENT = {
  id: 'p-1',
  name: 'Ama Mensah',
  phone: '0240000001',
  isChild: false,
  guardianPhone: null,
}

/** A database that answers `select … from <table>` with `rows[<table>]`, however the query goes on. */
function fakeDb(rows: Record<string, unknown[]>): DB {
  const answer = (data: unknown[]) => {
    const query: Record<string, unknown> = {
      where: () => query,
      limit: () => query,
      orderBy: () => query,
      // biome-ignore lint/suspicious/noThenProperty: a fake Drizzle query — awaitable as well as chainable.
      then: (res: (v: unknown[]) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve(data).then(res, rej),
    }
    return query
  }
  return {
    select: () => ({ from: (table: unknown) => answer(rows[getTableName(table as never)] ?? []) }),
  } as unknown as DB
}

/** What the store holds for the template: `null` = nothing stored. */
const stored = (text: string | null) => (text === null ? [] : [{ messageTemplate: text }])

function sentMessage(): string {
  expect(sendSMS).toHaveBeenCalledTimes(1)
  return vi.mocked(sendSMS).mock.calls[0][0][0].message
}

const OVERRIDES = ['PAYMENT_SMS', 'PAYMENT_PLAN_SMS', 'PAYMENT_PLAN_CREATED_SMS']

beforeEach(() => {
  // Whatever the shell holds, the tests start from the shipped texts.
  for (const name of OVERRIDES) vi.stubEnv(name, '')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  state.branding = { name: 'Smile Dental Clinic', shortName: 'Smile Dental' }
})

describe('the payment confirmation text', () => {
  const EXPECTED =
    'Dear Ama Mensah, thank you for your payment of GHS 450.00 for Scaling and Polishing. Thank you!'

  async function send(text: string | null) {
    await sendPaymentReceiptSms(fakeDb({ reminder_templates: stored(text) }), {
      patient: PATIENT,
      amount: 45000,
      balance: null,
      description: 'Scaling and Polishing - Cash payment',
      userId: 'u-1',
    })
    return sentMessage()
  }

  it('the shipped text, spelled one way, fills every placeholder', async () => {
    expect(await send(SMS_TEMPLATE_REGISTRY['payment:confirmation'].defaultText)).toBe(EXPECTED)
  })

  it('a text stored in the first spelling still fills', async () => {
    expect(
      await send(
        'Dear {Patientname}, thank you for your payment of GHS {amount} for {treatmenttypes}. Thank you!'
      )
    ).toBe(EXPECTED)
  })

  it('with nothing stored it sends the shipped text', async () => {
    expect(await send(null)).toBe(EXPECTED)
  })

  it('PAYMENT_SMS still wins over the shipped text', async () => {
    vi.stubEnv('PAYMENT_SMS', 'Paid {amount}, {Patientname}')
    expect(await send(null)).toBe('Paid 450.00, Ama Mensah')
  })

  // 3-23: money in a patient text is written the way the plan text writes it, with the thousands
  // separator — the same patient was told "GHS 1200.00" and "GHS 1,200.00" on one day.
  it('writes an amount of a thousand cedis or more with the separator', async () => {
    await sendPaymentReceiptSms(fakeDb({ reminder_templates: stored(null) }), {
      patient: PATIENT,
      amount: 125000,
      balance: null,
      description: 'Crown - Cash payment',
      userId: 'u-1',
    })
    expect(sentMessage()).toBe(
      'Dear Ama Mensah, thank you for your payment of GHS 1,250.00 for Crown. Thank you!'
    )
  })

  it("texts a child's guardian, since the child has no phone of their own", async () => {
    await sendPaymentReceiptSms(fakeDb({ reminder_templates: stored(null) }), {
      patient: { ...PATIENT, phone: null, isChild: true, guardianPhone: '0200000002' },
      amount: 45000,
      balance: null,
      description: 'Scaling and Polishing - Cash payment',
      userId: 'u-1',
    })
    expect(vi.mocked(sendSMS).mock.calls[0][0][0].phone).toBe('0200000002')
  })

  it('sends nothing, and says nothing failed, when there is nobody to text', async () => {
    const result = await sendPaymentReceiptSms(fakeDb({ reminder_templates: stored(null) }), {
      patient: { ...PATIENT, phone: null },
      amount: 45000,
      balance: null,
      userId: 'u-1',
    })
    expect(result).toEqual({ sent: false })
    expect(sendSMS).not.toHaveBeenCalled()
  })
})

describe('the payment text with a balance (a plan payment)', () => {
  const EXPECTED =
    'Dear Ama Mensah, thank you for your payment of GHS 450.00 for Scaling and Polishing. Your current balance is GHS 1,200.00. Thank you!'

  async function send(text: string | null) {
    await sendPaymentReceiptSms(fakeDb({ reminder_templates: stored(text) }), {
      patient: PATIENT,
      amount: 45000,
      balance: 120000,
      description: 'Scaling and Polishing - Plan payment',
      paymentPlanId: 'plan-1',
      userId: 'u-1',
    })
    return sentMessage()
  }

  it('the shipped text, spelled one way, fills every placeholder', async () => {
    expect(await send(SMS_TEMPLATE_REGISTRY['payment:with_balance'].defaultText)).toBe(EXPECTED)
  })

  it('a text stored in the first spelling still fills', async () => {
    expect(
      await send(
        'Dear {Patientname}, thank you for your payment of GHS {amount} for {treatmenttypes}. Your current balance is GHS {balance}. Thank you!'
      )
    ).toBe(EXPECTED)
  })

  it('with nothing stored it sends the shipped text', async () => {
    expect(await send(null)).toBe(EXPECTED)
  })

  it('a plan that is paid off says the balance is GHS 0.00 — that balance is known', async () => {
    await sendPaymentReceiptSms(fakeDb({ reminder_templates: stored(null) }), {
      patient: PATIENT,
      amount: 45000,
      balance: 0,
      description: 'Scaling and Polishing - Plan payment',
      paymentPlanId: 'plan-1',
      userId: 'u-1',
    })
    expect(sentMessage()).toContain('Your current balance is GHS 0.00. Thank you!')
  })

  // 3-26: when the plan's balance could not be read (`balance` null) the text used to say
  // "Your current balance is GHS 0.00" — a figure nobody knew, said to a patient who still owes.
  it('a plan payment whose balance is unknown sends the plain confirmation, not "GHS 0.00"', async () => {
    await sendPaymentReceiptSms(fakeDb({ reminder_templates: stored(null) }), {
      patient: PATIENT,
      amount: 45000,
      balance: null,
      description: 'Scaling and Polishing - Plan payment',
      paymentPlanId: 'plan-1',
      userId: 'u-1',
    })
    expect(sentMessage()).toBe(
      'Dear Ama Mensah, thank you for your payment of GHS 450.00 for Scaling and Polishing. Thank you!'
    )
  })

  it('an unknown balance uses the stored confirmation text, not the with-balance one', async () => {
    await sendPaymentReceiptSms(
      fakeDb({ reminder_templates: stored('Paid {amount} by {patientName}') }),
      {
        patient: PATIENT,
        amount: 45000,
        balance: null,
        description: 'Scaling and Polishing - Plan payment',
        paymentPlanId: 'plan-1',
        userId: 'u-1',
      }
    )
    expect(sentMessage()).toBe('Paid 450.00 by Ama Mensah')
  })
})

describe('the payment-plan text', () => {
  const EXPECTED =
    'Dear Ama Mensah, a payment plan of GHS 2,000.00 has been set up for your treatment (Scaling and Polishing). Payable in 5 installments of GHS 400.00. Thank you for choosing Smile Dental.'

  async function send(text: string | null) {
    await sendPlanCreatedSms({
      db: fakeDb({ patients: [PATIENT], reminder_templates: stored(text) }) as never,
      patientId: PATIENT.id,
      planTotal: 200000,
      scheduleType: 'fixed',
      numberOfInstallments: 5,
      lines: [{ description: 'Scaling and Polishing' }],
      userId: 'u-1',
    })
    return sentMessage()
  }

  it('the shipped text, spelled one way, fills every placeholder', async () => {
    expect(await send(SMS_TEMPLATE_REGISTRY['payment_plan:created'].defaultText)).toBe(EXPECTED)
  })

  it('a text stored in the first spelling still fills', async () => {
    expect(
      await send(
        'Dear {Patientname}, a payment plan of GHS {total} has been set up for your treatment ({treatmenttypes}). Payable in {installments} installments of GHS {perInstallment}. Thank you for choosing {ClinicName}.'
      )
    ).toBe(EXPECTED)
  })

  it('with nothing stored it sends the shipped text', async () => {
    expect(await send(null)).toBe(EXPECTED)
  })

  it("names the clinic by its full name when Clinic Info's Short name is blank", async () => {
    state.branding = { name: 'Smile Dental Clinic', shortName: '' }
    expect(await send(null)).toMatch(/Thank you for choosing Smile Dental Clinic\.$/)
  })
})

// Final review R2-9b: the plan text picked the number with its own `isChild && guardianPhone` line
// instead of `contactPhoneOf`: the same answer except a number that is only spaces, which it texted.
describe('the payment-plan text uses the one phone rule (R2-9b)', () => {
  async function planSms(patient: Record<string, unknown>) {
    await sendPlanCreatedSms({
      db: fakeDb({ patients: [patient], reminder_templates: stored(null) }) as never,
      patientId: PATIENT.id,
      planTotal: 200000,
      scheduleType: 'fixed',
      numberOfInstallments: 5,
      lines: [{ description: 'Scaling and Polishing' }],
      userId: 'u-1',
    })
  }

  it('a number that is only spaces is nobody: nothing is sent', async () => {
    await planSms({ ...PATIENT, phone: '   ' })
    await planSms({ ...PATIENT, isChild: true, phone: null, guardianPhone: '  ' })

    expect(sendSMS).not.toHaveBeenCalled()
  })

  it("a child is texted at the guardian's number, trimmed", async () => {
    await planSms({ ...PATIENT, isChild: true, phone: '0240000001', guardianPhone: ' 0200000002 ' })

    expect(vi.mocked(sendSMS).mock.calls[0][0][0].phone).toBe('0200000002')
  })
})

// Batch B2, 3-11: a flexible plan was texted "Payable in flexible installments of GHS {whole total}"
// — each instalment the whole plan. It has its own text now, `payment:plan_flexible`, which makes no
// promise of an instalment; a fixed plan keeps its text (the exact instalments are on the plan).
describe('the payment-plan text of a flexible plan', () => {
  const FLEXIBLE =
    'Dear Ama Mensah, a payment plan of GHS 2,000.00 has been set up for your treatment (Scaling and Polishing). You can pay in amounts that suit you until the full amount is cleared.'

  async function send(
    flexibleText: string | null,
    over: { scheduleType?: 'fixed' | 'flexible'; numberOfInstallments?: number | null } = {}
  ) {
    await sendPlanCreatedSms({
      db: fakeDb({ patients: [PATIENT], reminder_templates: stored(flexibleText) }) as never,
      patientId: PATIENT.id,
      planTotal: 200000,
      scheduleType: 'flexible',
      numberOfInstallments: null,
      lines: [{ description: 'Scaling and Polishing' }],
      userId: 'u-1',
      ...over,
    })
    return sentMessage()
  }

  it('with nothing stored it sends the shipped flexible text', async () => {
    expect(await send(null)).toBe(FLEXIBLE)
  })

  it('never says "installments" or states the whole total as one', async () => {
    const text = await send(null)

    expect(text).not.toMatch(/instal/i)
    expect(text).not.toContain('Payable in')
    // The total appears once: as the plan's total, not as an instalment.
    expect(text.match(/2,000\.00/g)).toHaveLength(1)
  })

  it('uses the key of its own, so CRM → SMS Templates edits it', async () => {
    // A database that has a stored text ONLY for the flexible key: the sender must ask for that key.
    const asked: unknown[][] = []
    const keyed = {
      select: () => ({
        from: (table: unknown) => {
          const name = getTableName(table as never)
          const answer = (data: unknown[]) => {
            const query: Record<string, unknown> = {
              where: (condition: unknown) => {
                if (name === 'reminder_templates') {
                  const { params } = new PgDialect().sqlToQuery(condition as never)
                  asked.push(params)
                  const rows =
                    params[0] === 'payment:plan_flexible'
                      ? [
                          {
                            messageTemplate:
                              'Plan {total} for {treatmentTypes}, {patientName}: pay when you can.',
                          },
                        ]
                      : []
                  return Object.assign(Promise.resolve(rows), { limit: async () => rows })
                }
                return query
              },
              limit: () => query,
              // biome-ignore lint/suspicious/noThenProperty: a fake Drizzle query — awaitable as well as chainable.
              then: (res: (v: unknown[]) => unknown, rej?: (e: unknown) => unknown) =>
                Promise.resolve(data).then(res, rej),
            }
            return query
          }
          return answer(name === 'patients' ? [PATIENT] : [])
        },
      }),
    }

    await sendPlanCreatedSms({
      db: keyed as never,
      patientId: PATIENT.id,
      planTotal: 200000,
      scheduleType: 'flexible',
      numberOfInstallments: null,
      lines: [{ description: 'Scaling and Polishing' }],
      userId: 'u-1',
    })

    expect(sentMessage()).toBe(
      'Plan 2,000.00 for Scaling and Polishing, Ama Mensah: pay when you can.'
    )
    expect(asked.map((params) => params[0])).toEqual(['payment:plan_flexible'])
  })

  it('a text stored in the first spelling still fills', async () => {
    expect(
      await send(
        'Dear {Patientname}, plan {total} for {treatmenttypes}. Thank you for choosing {ClinicName}.'
      )
    ).toBe(
      'Dear Ama Mensah, plan 2,000.00 for Scaling and Polishing. Thank you for choosing Smile Dental.'
    )
  })

  it('a fixed plan with no instalment count is a flexible one for the patient too', async () => {
    expect(await send(null, { scheduleType: 'fixed', numberOfInstallments: null })).toBe(FLEXIBLE)
  })

  it('a fixed plan keeps its own text, with its instalments', async () => {
    await sendPlanCreatedSms({
      db: fakeDb({ patients: [PATIENT], reminder_templates: stored(null) }) as never,
      patientId: PATIENT.id,
      planTotal: 200000,
      scheduleType: 'fixed',
      numberOfInstallments: 5,
      lines: [{ description: 'Scaling and Polishing' }],
      userId: 'u-1',
    })

    expect(sentMessage()).toBe(
      'Dear Ama Mensah, a payment plan of GHS 2,000.00 has been set up for your treatment (Scaling and Polishing). Payable in 5 installments of GHS 400.00. Thank you for choosing Smile Dental.'
    )
  })

  it('the fixed-plan override in the environment does not touch the flexible text', async () => {
    vi.stubEnv('PAYMENT_PLAN_CREATED_SMS', 'FIXED ONLY {installments}')
    try {
      expect(await send(null)).toBe(FLEXIBLE)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

// Task 8.21-C (P2-170): the plan summary text was logged with type `bulk`, so a transactional text mixed
// with real bulk campaigns in the SMS log and in any count of bulk texts. It has its own type,
// `payment_plan`: NOT `payment_reminder`, the type whose `sent` rows start the reminder's 24-hour cooldown.
describe('the payment-plan text is logged as its own type (P2-170)', () => {
  async function plan(scheduleType: 'fixed' | 'flexible') {
    await sendPlanCreatedSms({
      db: fakeDb({ patients: [PATIENT], reminder_templates: stored(null) }) as never,
      patientId: PATIENT.id,
      planTotal: 200000,
      scheduleType,
      numberOfInstallments: scheduleType === 'fixed' ? 5 : null,
      lines: [{ description: 'Scaling and Polishing' }],
      userId: 'u-1',
    })
    expect(sendSMS).toHaveBeenCalledTimes(1)
    return vi.mocked(sendSMS).mock.calls[0]
  }

  it.each([
    'fixed',
    'flexible',
  ] as const)('a %s plan is texted as type payment_plan', async (kind) => {
    const [recipients, from, type, sentById] = await plan(kind)

    expect(type).toBe('payment_plan')
    expect(recipients[0]).toMatchObject({ phone: '0240000001', patientId: 'p-1' })
    expect(from).toBeUndefined()
    expect(sentById).toBe('u-1')
  })

  it('is never the payment reminder type, which would start that reminder’s cooldown', async () => {
    const [, , type] = await plan('fixed')

    expect(type).not.toBe('payment_reminder')
    expect(type).not.toBe('bulk')
  })
})

// Task 8.9 (P2-25): a child's payment texts go to the guardian's number, so they are addressed to the
// guardian and say whom the payment or the plan is for. They used to greet the child ("Dear Kojo
// Mensah, thank you for your payment") on a parent's phone.
describe("a child's payment and plan texts (Task 8.9)", () => {
  const CHILD = {
    ...PATIENT,
    name: 'Kojo Mensah',
    phone: null,
    isChild: true,
    guardianName: 'Abena Mensimah',
    guardianPhone: '0200000002',
  }

  async function receipt(patient: Record<string, unknown>, over: { balance?: number | null } = {}) {
    await sendPaymentReceiptSms(fakeDb({ reminder_templates: stored(null) }), {
      patient: patient as never,
      amount: 45000,
      balance: over.balance ?? null,
      description: 'Scaling and Polishing - Plan payment',
      ...(over.balance != null ? { paymentPlanId: 'plan-1' } : {}),
      userId: 'u-1',
    })
    return vi.mocked(sendSMS).mock.calls[0][0][0]
  }

  async function plan(patient: Record<string, unknown>, scheduleType: 'fixed' | 'flexible') {
    await sendPlanCreatedSms({
      db: fakeDb({ patients: [patient], reminder_templates: stored(null) }) as never,
      patientId: PATIENT.id,
      planTotal: 200000,
      scheduleType,
      numberOfInstallments: scheduleType === 'fixed' ? 5 : null,
      lines: [{ description: 'Scaling and Polishing' }],
      userId: 'u-1',
    })
    return vi.mocked(sendSMS).mock.calls[0][0][0]
  }

  it('the payment confirmation greets the guardian and names the child', async () => {
    const sent = await receipt(CHILD)

    expect(sent.phone).toBe('0200000002')
    expect(sent.message).toBe(
      'Dear Abena Mensimah, thank you for your payment of GHS 450.00 for Scaling and Polishing for Kojo. Thank you!'
    )
  })

  it('the payment text with a balance greets the guardian and names the child', async () => {
    expect((await receipt(CHILD, { balance: 120000 })).message).toBe(
      'Dear Abena Mensimah, thank you for your payment of GHS 450.00 for Scaling and Polishing for Kojo. Your current balance is GHS 1,200.00. Thank you!'
    )
  })

  it('the fixed plan text greets the guardian and names the child', async () => {
    const sent = await plan(CHILD, 'fixed')

    expect(sent.phone).toBe('0200000002')
    expect(sent.message).toBe(
      'Dear Abena Mensimah, a payment plan of GHS 2,000.00 has been set up for your treatment for Kojo (Scaling and Polishing). Payable in 5 installments of GHS 400.00. Thank you for choosing Smile Dental.'
    )
  })

  it('the flexible plan text greets the guardian and names the child', async () => {
    expect((await plan(CHILD, 'flexible')).message).toBe(
      'Dear Abena Mensimah, a payment plan of GHS 2,000.00 has been set up for your treatment for Kojo (Scaling and Polishing). You can pay in amounts that suit you until the full amount is cleared.'
    )
  })

  it("with no guardian name it is 'Parent/Guardian'", async () => {
    const noName = { ...CHILD, guardianName: null }

    expect((await receipt(noName)).message).toMatch(/^Dear Parent\/Guardian, thank you for your /)
    vi.mocked(sendSMS).mockClear()
    expect((await plan(noName, 'flexible')).message).toMatch(
      /^Dear Parent\/Guardian, a payment plan/
    )
  })

  it('a child reached on their own phone is addressed as themselves, and nothing says "for"', async () => {
    const own = { ...CHILD, phone: '0240000009', guardianPhone: null }

    expect((await receipt(own)).message).toBe(
      'Dear Kojo Mensah, thank you for your payment of GHS 450.00 for Scaling and Polishing. Thank you!'
    )
  })

  it('a text stored with the old tokens still fills ({Patientname} is the patient)', async () => {
    await sendPaymentReceiptSms(
      fakeDb({
        reminder_templates: stored(
          'Dear {Patientname}, thank you for your payment of GHS {amount} for {treatmenttypes}. Thank you!'
        ),
      }),
      {
        patient: CHILD as never,
        amount: 45000,
        balance: null,
        description: 'Scaling and Polishing - Cash payment',
        userId: 'u-1',
      }
    )

    expect(sentMessage()).toBe(
      'Dear Kojo Mensah, thank you for your payment of GHS 450.00 for Scaling and Polishing. Thank you!'
    )
  })
})
