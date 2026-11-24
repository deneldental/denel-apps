/**
 * A database stand-in for the Task 8.20-B2b route tests (not a test itself): it answers every read with
 * nothing (or with the rows a test put in `seen.answers`) and REMEMBERS THE CONDITION of every read and write
 * it was given, so a test can read the SQL a route asked and see whether the archived-patient condition is in it.
 *
 * It is the style of tests/routes/archived-patient-lists.test.ts (Task 8.20-B2a), shared by the files of this
 * task. A read is recorded when it is AWAITED (a `select` chain) or CALLED (a relational `findMany` /
 * `findFirst`), whether or not it had a `where`, so "the administrator's read carries no condition" can be
 * asserted as "the read was made, and its condition has no archived patient in it" and not as an absence.
 *
 * The `via` of a read names what it asked: `select:<table>` for a `db.select().from(table)` chain,
 * `query:<relation>.findMany|findFirst` for a relational read, `update:<table>`, `delete:<table>`,
 * `insert:<table>`, and `execute` for a raw `db.execute(sql)`. A relational read's options (its `with`) are
 * kept too, so a test can see which columns of a nested patient it asked for.
 *
 * `seen.answers[via]` is what every read of that kind answers; `seen.queues[via]` is a list of answers handed
 * out one per read, for a route that makes two reads of one table (a list and its count).
 */
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { DB } from '../../src/db'

export interface Read {
  via: string
  where: unknown
  options?: Record<string, unknown>
  /** What an `insert(...).values(v)` or an `update(...).set(v)` was given (absent for a read or a delete). */
  values?: unknown
}

export const seen = {
  /** Every read and write the routes made, in order: how it was made and its condition. */
  reads: [] as Read[],
  /** What a read answers, keyed by its `via` (a raw `execute` by the key `execute`): nothing = `[]`. */
  answers: {} as Record<string, unknown>,
  /** One answer per read of that `via`, in order, before `answers` is asked. */
  queues: {} as Record<string, unknown[]>,
}

export function resetSeen() {
  seen.reads.length = 0
  seen.answers = {}
  seen.queues = {}
}

function answerOf(via: string, fallback: unknown) {
  const queued = seen.queues[via]
  if (queued && queued.length > 0) return queued.shift()
  return via in seen.answers ? seen.answers[via] : fallback
}

/** A chain (`select().from`, `update`, `delete`, `insert`) that remembers its last `where`, answering when awaited. */
function chain(via: string) {
  let where: unknown
  let values: unknown
  let recorded = false
  const settle = () => {
    if (!recorded) {
      recorded = true
      seen.reads.push(values === undefined ? { via, where } : { via, where, values })
    }
    return answerOf(via, [])
  }
  const builder: Record<string, unknown> = {}
  for (const method of [
    'innerJoin',
    'leftJoin',
    'groupBy',
    'orderBy',
    'limit',
    'offset',
    'for',
    'having',
    'onConflictDoNothing',
    'onConflictDoUpdate',
  ])
    builder[method] = () => builder
  // The payload of a write is kept so a test can read WHAT was stored (a share link's X-ray ids), not only that
  // something was.
  for (const method of ['set', 'values'])
    builder[method] = (payload: unknown) => {
      values = payload
      return builder
    }
  builder.where = (condition: unknown) => {
    where = condition
    return builder
  }
  builder.returning = () => Promise.resolve(settle())
  // biome-ignore lint/suspicious/noThenProperty: the stand-in is drizzle's awaitable query builder
  builder.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(settle()).then(resolve, reject)
  return builder
}

export function fakeDb(): DB {
  const writer = (op: 'update' | 'delete' | 'insert') => (table: unknown) =>
    chain(`${op}:${getTableName(table as never)}`)

  const relational = (relation: string) => ({
    findMany: async (options?: Record<string, unknown>) => {
      const via = `query:${relation}.findMany`
      seen.reads.push({ via, where: options?.where, options })
      return answerOf(via, [])
    },
    findFirst: async (options?: Record<string, unknown>) => {
      const via = `query:${relation}.findFirst`
      seen.reads.push({ via, where: options?.where, options })
      return answerOf(via, undefined)
    },
  })

  const db = {
    select: () => ({
      from: (from: unknown) => chain(`select:${getTableName(from as never)}`),
    }),
    update: writer('update'),
    delete: writer('delete'),
    insert: writer('insert'),
    execute: async (statement: unknown) => {
      seen.reads.push({ via: 'execute', where: statement })
      return answerOf('execute', { rows: [] })
    },
    transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
    query: new Proxy({}, { get: (_target, relation) => relational(String(relation)) }),
  }
  return db as unknown as DB
}

/** The SQL text of a condition or statement (empty for no condition at all). */
export const sqlOf = (where: unknown): string =>
  where === undefined ? '' : new PgDialect().sqlToQuery(where as never).sql

/** The conditions of every read made `via` this table or relation. */
export const wheresOf = (via: string) =>
  seen.reads.filter((r) => r.via === via).map((r) => sqlOf(r.where))

/** The condition of the FIRST read made `via` it: empty text for a read that had none (or no read at all). */
export const whereOf = (via: string) => wheresOf(via)[0] ?? ''

/** The options (`with`, `columns`...) of the FIRST relational read made `via` it. */
export const optionsOf = (via: string) => seen.reads.find((r) => r.via === via)?.options

/** What the FIRST write made `via` it stored: the argument of its `values(...)` or `set(...)` (undefined = no write). */
export const valuesOf = (via: string) => seen.reads.find((r) => r.via === via)?.values

/** The condition a child table's read carries: "the row's patient is not archived" (`patientVisibleSql`). */
export const hidesChildOf = (table: string, column = 'patientId') =>
  new RegExp(
    `not exists \\(select 1 from "patients" archived_patient where archived_patient\\.id = "${table}"\\."${column}" and archived_patient\\.archived\\)`
  )

/** The condition on a query that reads `patients` itself (`visiblePatientsWhere`, `activePatientsOnly`). */
export const ACTIVE_PATIENT = /"patients"\."archived" = \$\d+/

/** Neither form: the archived patient is not asked about at all. */
export const NO_ARCHIVED_CONDITION = /archived_patient|"patients"\."archived"/
