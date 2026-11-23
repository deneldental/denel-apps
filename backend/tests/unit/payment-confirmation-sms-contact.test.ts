/**
 * Who the payment-confirmation text goes to (`lib/payment-confirmation-sms.ts`), final review R2-9b.
 *
 * It picked the number with its own `isChild && guardianPhone ? guardianPhone : phone`, where every
 * other text uses `contactPhoneOf` (lib/patient-contact.ts): the same answer except for a number
 * that is only spaces, which the old line counted as a number — it claimed the event's one text
 * (`payment_sms_sends`) and handed a patient the sender then had nobody to text. A patient with no
 * usable number is "no phone" before anything is claimed.
 */
import { getTableName } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/payment-receipt-sms', () => ({
  sendPaymentReceiptSms: vi.fn(async () => ({ sent: true })),
}))

import type { DB } from '../../src/db'
import { sendPaymentConfirmationSms } from '../../src/lib/payment-confirmation-sms'
import { sendPaymentReceiptSms } from '../../src/lib/payment-receipt-sms'

const PAYMENT = {
  id: 'pay-1',
  status: 'posted',
  direction: 'incoming',
  paymentGroupId: null,
  patientId: 'p-1',
  partyId: null,
  amount: 10000,
  paymentPlanId: null,
  description: 'Scaling',
}

const claims: unknown[] = []

function fakeDb(patient: Record<string, unknown>): DB {
  const answer = (data: unknown[]) => {
    const query: Record<string, unknown> = {
      where: () => query,
      limit: () => query,
      // biome-ignore lint/suspicious/noThenProperty: a fake Drizzle query — awaitable as well as chainable.
      then: (res: (v: unknown[]) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve(data).then(res, rej),
    }
    return query
  }
  const rows: Record<string, unknown[]> = { payments: [PAYMENT], patients: [patient] }
  return {
    select: () => ({ from: (table: unknown) => answer(rows[getTableName(table as never)] ?? []) }),
    insert: () => ({
      values: (value: unknown) => {
        claims.push(value)
        return { onConflictDoNothing: () => ({ returning: async () => [{ id: 'claim-1' }] }) }
      },
    }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  } as unknown as DB
}

const patientOf = (over: Record<string, unknown>) => ({
  id: 'p-1',
  name: 'Ama Mensah',
  phone: '0240000001',
  isChild: false,
  guardianPhone: null,
  ...over,
})

afterEach(() => {
  claims.length = 0
  vi.clearAllMocks()
})

describe('the confirmation text uses the one phone rule', () => {
  it.each([
    ['a number that is only spaces', { phone: '   ' }],
    ['no number at all', { phone: null }],
    [
      'a child whose guardian number is only spaces and who has no number of their own',
      {
        isChild: true,
        phone: null,
        guardianPhone: '   ',
      },
    ],
  ])('%s: "no phone", and nothing is claimed or sent', async (_label, over) => {
    const result = await sendPaymentConfirmationSms(fakeDb(patientOf(over)), {
      paymentId: 'pay-1',
      userId: 'u-1',
    })

    expect(result).toEqual({ sent: false, skipped: 'no_phone' })
    expect(claims).toEqual([])
    expect(sendPaymentReceiptSms).not.toHaveBeenCalled()
  })

  it('a child with a guardian number is texted (through the receipt sender)', async () => {
    const result = await sendPaymentConfirmationSms(
      fakeDb(patientOf({ isChild: true, phone: null, guardianPhone: ' 0200000002 ' })),
      { paymentId: 'pay-1', userId: 'u-1' }
    )

    expect(result).toEqual({ sent: true })
    expect(claims).toHaveLength(1)
    expect(sendPaymentReceiptSms).toHaveBeenCalledTimes(1)
  })

  it('an adult with a number is texted', async () => {
    const result = await sendPaymentConfirmationSms(fakeDb(patientOf({})), {
      paymentId: 'pay-1',
      userId: 'u-1',
    })

    expect(result).toEqual({ sent: true })
  })
})
