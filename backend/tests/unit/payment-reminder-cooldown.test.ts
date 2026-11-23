/**
 * The payment-reminder cooldown (lib/payment-reminder-cooldown.ts): the window and the last send,
 * read the same way for the dashboard button and for the send itself (batch B2, 3-10). DB-free.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_COOLDOWN_HOURS,
  isCoolingDown,
  lastPaymentReminderSent,
  paymentReminderCooldownHours,
} from '../../src/lib/payment-reminder-cooldown'

const HOUR = 3_600_000
const dialect = new PgDialect()

function settingsDb(value: string | null | 'throws') {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            if (value === 'throws') throw new Error('connection refused')
            return value === null ? [] : [{ value }]
          },
        }),
      }),
    }),
  } as never
}

describe('paymentReminderCooldownHours', () => {
  it('is 24 when no setting is saved', async () => {
    expect(await paymentReminderCooldownHours(settingsDb(null))).toBe(24)
    expect(DEFAULT_COOLDOWN_HOURS).toBe(24)
  })

  it('is the setting when it is a positive number', async () => {
    expect(await paymentReminderCooldownHours(settingsDb('48'))).toBe(48)
    expect(await paymentReminderCooldownHours(settingsDb('0.5'))).toBe(0.5)
  })

  it.each([['0'], ['-3'], ['abc'], ['']])('is 24 for a setting of %j', async (value) => {
    expect(await paymentReminderCooldownHours(settingsDb(value))).toBe(24)
  })

  it('is 24 when the setting cannot be read', async () => {
    expect(await paymentReminderCooldownHours(settingsDb('throws'))).toBe(24)
  })
})

describe('lastPaymentReminderSent', () => {
  function rowsDb(rows: Array<{ recipient: string; sentAt: Date }>) {
    const wheres: unknown[] = []
    const db = {
      select: () => ({
        from: () => ({
          where: (condition: unknown) => {
            wheres.push(condition)
            return { orderBy: async () => rows }
          },
        }),
      }),
    }
    return { db: db as never, wheres }
  }

  it('keeps the latest send per number', async () => {
    const { db } = rowsDb([
      { recipient: '0240000001', sentAt: new Date('2026-11-30T10:00:00Z') },
      { recipient: '0240000002', sentAt: new Date('2026-11-29T10:00:00Z') },
      { recipient: '0240000001', sentAt: new Date('2026-11-01T10:00:00Z') },
    ])

    const last = await lastPaymentReminderSent(db, ['0240000001', '0240000002', '0240000003'])

    expect(last.get('0240000001')).toEqual(new Date('2026-11-30T10:00:00Z'))
    expect(last.get('0240000002')).toEqual(new Date('2026-11-29T10:00:00Z'))
    expect(last.has('0240000003')).toBe(false)
  })

  it('reads only payment reminders that were sent, to these numbers', async () => {
    const { db, wheres } = rowsDb([])

    await lastPaymentReminderSent(db, ['0240000001'])

    const { sql, params } = dialect.sqlToQuery(wheres[0] as never)
    expect(sql).toContain('"type" = $1')
    expect(sql).toContain('"status" = $2')
    expect(sql).toContain('"recipient" in ($3)')
    expect(params).toEqual(['payment_reminder', 'sent', '0240000001'])
  })

  it('asks nothing about no numbers', async () => {
    const { db, wheres } = rowsDb([])

    expect((await lastPaymentReminderSent(db, [])).size).toBe(0)
    expect(wheres).toEqual([])
  })
})

describe('isCoolingDown', () => {
  const now = new Date('2026-11-30T12:00:00Z')

  it('is false when nothing was ever sent', () => {
    expect(isCoolingDown(undefined, 24, now)).toBe(false)
    expect(isCoolingDown(null, 24, now)).toBe(false)
  })

  it('is true inside the window and false outside it', () => {
    expect(isCoolingDown(new Date(now.getTime() - 23 * HOUR), 24, now)).toBe(true)
    expect(isCoolingDown(new Date(now.getTime() - 25 * HOUR), 24, now)).toBe(false)
  })

  it('the window ends exactly at its length: 24 hours ago is outside', () => {
    expect(isCoolingDown(new Date(now.getTime() - 24 * HOUR), 24, now)).toBe(false)
    expect(isCoolingDown(new Date(now.getTime() - 24 * HOUR + 1), 24, now)).toBe(true)
  })

  it('follows the setting', () => {
    expect(isCoolingDown(new Date(now.getTime() - 30 * HOUR), 48, now)).toBe(true)
    expect(isCoolingDown(new Date(now.getTime() - 30 * HOUR), 24, now)).toBe(false)
  })
})
