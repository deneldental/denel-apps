/**
 * Ending a login's trusted phones reaches every staff record of that login (Task 4.5, review M2).
 *
 * A trusted device lets the Team app sign straight back in with no text code
 * (lib/staff-trusted-device.ts), and it is stored per staff RECORD. `staff.userId` is not unique,
 * so one login can hold trusted phones under two records; signing someone out used to clear only the
 * record in the URL. `revokeTrustedDevicesOfLogin` deletes the devices of every record whose
 * `userId` is the login, and takes a transaction so it can run before the sessions in the same one.
 *
 * The database is faked: the query is built with drizzle's own query builder and its SQL is read,
 * so nothing is sent anywhere.
 */
import { getTableName, type SQL } from 'drizzle-orm'
import { PgDialect, QueryBuilder } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import type { DbLike } from '../../src/lib/account-sessions'
import { revokeTrustedDevicesOfLogin } from '../../src/lib/staff-trusted-device'

describe('revokeTrustedDevicesOfLogin', () => {
  it('deletes the trusted devices of every staff record whose login is this one', async () => {
    const deletes: Array<{ table: string; where?: SQL }> = []
    const db = {
      // The subquery is built by drizzle's real query builder, so its SQL can be read.
      select: (projection: Record<string, never>) => new QueryBuilder().select(projection),
      delete(t: Parameters<typeof getTableName>[0]) {
        const op: { table: string; where?: SQL } = { table: getTableName(t) }
        deletes.push(op)
        return {
          where(w: SQL) {
            op.where = w
            return Promise.resolve([])
          },
        }
      },
    }

    await revokeTrustedDevicesOfLogin(db as unknown as DbLike, 'user-ama')

    expect(deletes.map((d) => d.table)).toEqual(['staff_trusted_devices'])
    const where = deletes[0].where
    if (!where) throw new Error('the delete had no WHERE')
    const { sql, params } = new PgDialect().sqlToQuery(where)
    expect(sql).toBe(
      '"staff_trusted_devices"."staffId" in (select "id" from "staff" where "staff"."userId" = $1)'
    )
    expect(params).toEqual(['user-ama'])
  })
})
