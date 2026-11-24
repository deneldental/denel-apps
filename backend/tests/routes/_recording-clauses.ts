/**
 * What the recording database stand-in (`_archived-recording-db.ts`) leaves out: the CLAUSES of a read that do not
 * change its answer, so a DB-free test can still see that a route asked for them (a test helper, not a test).
 *
 * The stand-in's `select().from(table)` chain answers with what a test queued whatever `.for('update')` or
 * `.orderBy(...)` it was given, so a route that forgets either would pass a test that only reads answers.
 * `recordClauses(db)` wraps the `select` of ONE stand-in and remembers, per table, every row lock asked for and
 * every ORDER BY (as the SQL it renders: `"invoice_lines"."line_number" asc`). The stand-in's own recording is
 * untouched.
 */
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { DB } from '../../src/db'

export type Clauses = {
  /** `table:strength` of every read that asked for a row lock (`.for('update')`), in order. */
  locks: string[]
  /** Every ORDER BY of a `select` chain: the table and the SQL of its columns, in order. */
  orders: Array<{ table: string; sql: string }>
}

export function recordClauses(db: DB): Clauses {
  const clauses: Clauses = { locks: [], orders: [] }
  const select = db.select.bind(db) as unknown as (...args: unknown[]) => {
    from: (table: unknown) => Record<string, unknown>
  }
  ;(db as unknown as { select: unknown }).select = (...args: unknown[]) => {
    const query = select(...args)
    return {
      from: (table: unknown) => {
        const name = getTableName(table as never)
        const chain = query.from(table)
        const lock = chain.for as (strength: string) => unknown
        chain.for = (strength: string) => {
          clauses.locks.push(`${name}:${strength}`)
          return lock(strength)
        }
        const order = chain.orderBy as (...columns: unknown[]) => unknown
        chain.orderBy = (...columns: unknown[]) => {
          clauses.orders.push({
            table: name,
            sql: columns.map((c) => new PgDialect().sqlToQuery(c as never).sql).join(', '),
          })
          return order(...columns)
        }
        return chain
      },
    }
  }
  return clauses
}
