/**
 * Migrations never queue behind a long transaction, and two runners take turns (audit 2, L2-1).
 *
 * DB-free: the real `migrate.mjs` runs here, in a child process, against a stand-in for `pg` that
 * writes down every statement it is sent together with the transaction it was sent in. So what is
 * pinned is what the runner DOES: the order of its statements, that the lock and the look that
 * decides are inside the transaction of the migration they guard, and what it says when it fails.
 * The same behaviour against Postgres — the 55P03 after the timeout, a sign-in lookup that is not
 * held longer than the timeout, two runners that each skip what the other applied — was proved on a
 * scratch database (see the fix report).
 *
 * Production runs `migrate.mjs` BEFORE the new container starts, so the old container is serving
 * while a migration waits for a lock. An ALTER on `session` needs an ACCESS EXCLUSIVE lock and
 * queues behind any open transaction that has read the table (a pg_dump holds one for its whole
 * run, twice a day); Better Auth reads `session` on every request, so every request then queues
 * behind the ALTER: a sign-in outage. A lock that cannot be had in a few seconds must fail the
 * migration instead, cleanly, and the operator runs it again.
 *
 * The lock that makes two runners take turns is taken INSIDE each migration's transaction
 * (`pg_advisory_xact_lock`), never as a session lock held for the whole run: behind a
 * transaction-pooling proxy (Neon's `-pooler` host, pgbouncer) a session lock is taken on one
 * server connection and released on another, which leaves it held in the pool and fails every later
 * run. The price of a lock that belongs to the transaction: a migration file that COMMITs by itself
 * (the finance migrations 0030-0041 do) releases it early, so the tag is recorded BEFORE the
 * statements, in the same transaction, and the file's own COMMIT commits the tag as it lets go.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const BACKEND = resolve(__dirname, '../..')
const MIGRATIONS = join(BACKEND, 'migrations')
const RUNNER = readFileSync(join(BACKEND, 'migrate.mjs'), 'utf8')

/** The migration's first statement, without comment lines (statements split as migrate.mjs does). */
function firstStatement(file: string): string {
  const first = readFileSync(join(MIGRATIONS, file), 'utf8').split('--> statement-breakpoint')[0]
  return first
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// -- A stand-in for `pg` ------------------------------------------------------------------------

/**
 * Answers the runner's queries from a scenario and appends each one to a log file as
 * `{ sql, params, tx }`, where `tx` is the number of the transaction it was sent inside (null when
 * it was sent outside any). A query whose text ends with `COMMIT;` is a migration file that ends the
 * transaction itself, as the finance migrations do: the transaction is over after it. A rule in
 * `scenario.fail` makes the statements whose text contains `on` throw (the `nth` time one is sent,
 * or every time).
 */
const FAKE_PG = `
const fs = require('node:fs')
const scenario = JSON.parse(process.env.FAKE_PG_SCENARIO)
const logFile = process.env.FAKE_PG_LOG
const eol = String.fromCharCode(10)
const sent = {}
let transaction = 0
let open = false

class Client {
  async connect() {
    fs.writeFileSync(logFile, '')
  }
  async end() {}
  async query(text, params) {
    const sql = String(text).trim()
    if (sql === 'BEGIN') {
      transaction += 1
      open = true
    }
    const entry = { sql, params: params || null, tx: open ? transaction : null }
    fs.appendFileSync(logFile, JSON.stringify(entry) + eol)
    if (sql === 'COMMIT' || sql === 'ROLLBACK' || sql.endsWith('COMMIT;')) open = false
    for (const rule of scenario.fail || []) {
      if (!sql.includes(rule.on)) continue
      sent[rule.on] = (sent[rule.on] || 0) + 1
      if (rule.nth === undefined || rule.nth === sent[rule.on]) {
        const error = new Error(rule.message || 'simulated failure')
        error.code = rule.code
        throw error
      }
    }
    if (sql.startsWith('SELECT tag FROM')) {
      const rows = (scenario.applied || []).map((tag) => ({ tag }))
      return { rows, rowCount: rows.length }
    }
    if (sql.startsWith('SELECT 1 FROM')) {
      const hit = (scenario.recordedUnderLock || []).includes(params[0])
      return { rows: hit ? [{ one: 1 }] : [], rowCount: hit ? 1 : 0 }
    }
    return { rows: [], rowCount: 0 }
  }
}

module.exports = { Client }
`

interface Logged {
  sql: string
  params: unknown[] | null
  tx: number | null
}

interface Scenario {
  /** Tags the first read (before any lock) finds applied. */
  applied?: string[]
  /** Tags another runner records while this one waits for the lock: the look under the lock finds them. */
  recordedUnderLock?: string[]
  /** Statements that fail: the ones whose text contains `on`, the `nth` time one is sent (default: each time). */
  fail?: Array<{ on: string; code?: string; message?: string; nth?: number }>
}

interface Outcome {
  status: number | null
  stdout: string
  stderr: string
  log: Logged[]
}

const FIRST = '0001_first'
const SECOND = '0002_second'
const FIRST_STATEMENTS = ['CREATE TABLE a (id int);', 'ALTER TABLE a ADD COLUMN b int;']
const SECOND_STATEMENTS = ['ALTER TABLE a ADD COLUMN c int;']

/** A finance-migration-shaped file: its own BEGIN and COMMIT, sent as one query (no breakpoints). */
const LEGACY = '0001_ends_its_own_transaction'
const LEGACY_FILE = 'BEGIN;\nALTER TABLE a ADD COLUMN d int;\nCOMMIT;'

const WAIT = `SET LOCAL lock_timeout = '120s'`
const LOCK = `SELECT pg_advisory_xact_lock(hashtext('denel:migrate'))`
const LOOK = `SELECT 1 FROM "__applied_migrations" WHERE tag = $1`
const TABLE_TIMEOUT = `SET LOCAL lock_timeout = '15s'`
const RECORD = `INSERT INTO "__applied_migrations" (tag) VALUES ($1)`
const CREATE_TRACKING = expect.stringContaining('CREATE TABLE IF NOT EXISTS "__applied_migrations"')
const APPLIED_READ = 'SELECT tag FROM "__applied_migrations"'

let root: string
let base: string
let legacy: string
let runs = 0

/** A folder with a copy of the real runner, the stand-in `pg` and the given migrations. */
function makeProject(name: string, migrations: Array<[string, string]>): string {
  const project = join(root, name)
  mkdirSync(join(project, 'node_modules', 'pg'), { recursive: true })
  mkdirSync(join(project, 'migrations', 'meta'), { recursive: true })
  writeFileSync(join(project, 'migrate.mjs'), RUNNER)
  writeFileSync(
    join(project, 'node_modules', 'pg', 'package.json'),
    JSON.stringify({ name: 'pg', main: 'index.cjs' })
  )
  writeFileSync(join(project, 'node_modules', 'pg', 'index.cjs'), FAKE_PG)
  writeFileSync(
    join(project, 'migrations', 'meta', '_journal.json'),
    JSON.stringify({ entries: migrations.map(([tag], idx) => ({ idx, tag })) })
  )
  for (const [tag, sql] of migrations) {
    writeFileSync(join(project, 'migrations', `${tag}.sql`), sql)
  }
  return project
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'migrate-locks-'))
  base = makeProject('base', [
    [FIRST, FIRST_STATEMENTS.join('\n--> statement-breakpoint\n')],
    [SECOND, SECOND_STATEMENTS.join('\n')],
  ])
  legacy = makeProject('legacy', [[LEGACY, LEGACY_FILE]])
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

function run(scenario: Scenario = {}, project: string = base): Outcome {
  runs += 1
  const logFile = join(root, `log-${runs}.jsonl`)
  const r = spawnSync(process.execPath, [join(project, 'migrate.mjs')], {
    cwd: project,
    encoding: 'utf8',
    env: {
      ...process.env,
      // Nothing here can reach a database: `pg` is the stand-in.
      DATABASE_URL: 'postgresql://nobody:nothing@localhost:5432/none',
      FRAMADA_LOCAL_DB: '1',
      FAKE_PG_LOG: logFile,
      FAKE_PG_SCENARIO: JSON.stringify(scenario),
    },
  })
  const log = readFileSync(logFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Logged)
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, log }
}

const flat = (sql: string) => sql.replace(/\s+/g, ' ')

/** The statements sent inside each transaction, in order. */
function grouped(out: Outcome): Logged[][] {
  const groups = new Map<number, Logged[]>()
  for (const e of out.log) {
    if (e.tx !== null) groups.set(e.tx, [...(groups.get(e.tx) ?? []), e])
  }
  return [...groups.values()]
}

/** What was sent inside each transaction, in order. */
const transactions = (out: Outcome): string[][] =>
  grouped(out).map((group) => group.map((e) => flat(e.sql)))

/** What was sent outside any transaction. */
const outside = (out: Outcome) => out.log.filter((e) => e.tx === null).map((e) => flat(e.sql))

/** The tags whose transaction recorded them and then COMMITted: what the database would hold. */
function committedTags(out: Outcome): unknown[] {
  const tags: unknown[] = []
  for (const group of grouped(out)) {
    const record = group.find((e) => e.sql === RECORD)
    if (record && group.at(-1)?.sql === 'COMMIT') tags.push(record.params?.[0])
  }
  return tags
}

/** The tracking table's transaction: the run lock first, the table, commit. */
const trackingTable = ['BEGIN', WAIT, LOCK, CREATE_TRACKING, 'COMMIT']

/**
 * One migration that is applied: the lock, the look that decides, the 15 s, the record, its
 * statements, commit.
 */
const applying = (statements: string[]) => [
  'BEGIN',
  WAIT,
  LOCK,
  LOOK,
  TABLE_TIMEOUT,
  RECORD,
  ...statements,
  'COMMIT',
]

/** Never a session lock: it would not survive a transaction-pooling endpoint. */
function expectNoSessionLock(out: Outcome) {
  for (const e of out.log) {
    expect(e.sql, 'a session-level advisory lock').not.toMatch(/pg_advisory_(lock|unlock)/)
  }
}

describe('migrate.mjs — the run lock', () => {
  it('takes the lock inside each migration’s transaction, looks the tag up under it, then sets the 15 s and applies', () => {
    const out = run()

    expect(out.status).toBe(0)
    expect(transactions(out)).toEqual([
      trackingTable,
      applying(FIRST_STATEMENTS),
      applying(SECOND_STATEMENTS),
    ])
    // The only thing sent outside a transaction is the first, unlocked read of the applied tags.
    expect(outside(out)).toEqual([APPLIED_READ])
    // The tag looked up and the tag recorded are the migration's own.
    expect(out.log.filter((e) => e.sql === LOOK).map((e) => e.params)).toEqual([[FIRST], [SECOND]])
    expect(committedTags(out)).toEqual([FIRST, SECOND])
    expect(out.stdout).toContain('Applied: 2, Skipped: 0')
    expectNoSessionLock(out)
  })

  it('creates the tracking table in its own transaction behind the lock, before it reads the applied tags', () => {
    const out = run()
    const sqls = out.log.map((e) => flat(e.sql))

    expect(sqls.slice(0, 5)).toEqual(trackingTable)
    expect(sqls[5]).toBe(APPLIED_READ)
    // One transaction for the table, committed before the read.
    expect(out.log.slice(0, 5).every((e) => e.tx === 1)).toBe(true)
    expect(out.log[5].tx).toBeNull()
  })

  it('skips a migration another runner recorded while this one waited for the lock, and writes nothing for it', () => {
    const out = run({ recordedUnderLock: [FIRST] })

    expect(out.status).toBe(0)
    expect(transactions(out)).toEqual([
      trackingTable,
      // Lock, look: found. Rolled back, nothing applied, nothing recorded.
      ['BEGIN', WAIT, LOCK, LOOK, 'ROLLBACK'],
      applying(SECOND_STATEMENTS),
    ])
    expect(out.log.some((e) => FIRST_STATEMENTS.includes(e.sql))).toBe(false)
    expect(committedTags(out)).toEqual([SECOND])
    expect(out.stdout).toContain(`Skipping ${FIRST} (applied by another run while this one waited)`)
    expect(out.stdout).toContain('Applied: 1, Skipped: 1')
    expectNoSessionLock(out)
  })

  it('does not take the lock for a migration the first read found applied', () => {
    const out = run({ applied: [FIRST] })

    expect(out.status).toBe(0)
    expect(transactions(out)).toEqual([trackingTable, applying(SECOND_STATEMENTS)])
    expect(out.log.some((e) => e.params?.[0] === FIRST)).toBe(false)
    expect(out.stdout).toContain(`Skipping ${FIRST} (already applied)`)
    expect(out.stdout).toContain('Applied: 1, Skipped: 1')
  })

  it('records the tag before the statements, so a file that COMMITs by itself commits the tag as it lets go of the lock', () => {
    const out = run({}, legacy)

    expect(out.status).toBe(0)
    // The record is sent before the file, in the very transaction that holds the lock…
    expect(transactions(out)).toEqual([
      trackingTable,
      [
        'BEGIN',
        WAIT,
        LOCK,
        LOOK,
        TABLE_TIMEOUT,
        RECORD,
        'BEGIN; ALTER TABLE a ADD COLUMN d int; COMMIT;',
      ],
    ])
    // …so the file's own COMMIT is what commits it, and the runner's COMMIT after that finds
    // nothing open (Postgres only warns).
    expect(out.log.at(-1)).toMatchObject({ sql: 'COMMIT', tx: null })
    expect(out.log.find((e) => e.sql === RECORD)?.params).toEqual([LEGACY])
  })

  it('waiting too long for another runner stops the run with a sentence, rolled back, nothing applied', () => {
    // The second lock request is the first migration's (the first is the tracking table's).
    const out = run({ fail: [{ on: 'pg_advisory_xact_lock', code: '55P03', nth: 2 }] })

    expect(out.status).toBe(1)
    expect(out.stderr).toContain(
      'another migration run has held the migration lock for more than 120s'
    )
    expect(transactions(out)).toEqual([trackingTable, ['BEGIN', WAIT, LOCK, 'ROLLBACK']])
    expect(committedTags(out)).toEqual([])
    expect(out.log.some((e) => FIRST_STATEMENTS.includes(e.sql))).toBe(false)
    // The hint about a table another connection is using is not true here, so it is not given.
    expect(out.stderr).not.toContain('A lock could not be taken in time')
    expectNoSessionLock(out)
  })

  it('waiting too long for the lock before the tracking table is made says the same, and makes nothing', () => {
    const out = run({ fail: [{ on: 'pg_advisory_xact_lock', code: '55P03', nth: 1 }] })

    expect(out.status).toBe(1)
    expect(out.stderr).toContain(
      'another migration run has held the migration lock for more than 120s'
    )
    expect(transactions(out)).toEqual([['BEGIN', WAIT, LOCK, 'ROLLBACK']])
    expect(out.log.some((e) => e.sql.includes('CREATE TABLE'))).toBe(false)
  })
})

describe('migrate.mjs — a migration that cannot get its lock', () => {
  it('a lock timeout on a table (55P03) rolls back, commits no tag, says nothing was changed, exits 1', () => {
    const out = run({
      fail: [
        {
          on: 'ALTER TABLE a ADD COLUMN b',
          code: '55P03',
          message: 'canceling statement due to lock timeout',
        },
      ],
    })

    expect(out.status).toBe(1)
    expect(transactions(out)).toEqual([
      trackingTable,
      // The tag was sent with the rest, and goes with the rest.
      [
        'BEGIN',
        WAIT,
        LOCK,
        LOOK,
        TABLE_TIMEOUT,
        RECORD,
        FIRST_STATEMENTS[0],
        FIRST_STATEMENTS[1],
        'ROLLBACK',
      ],
    ])
    expect(committedTags(out)).toEqual([])
    expect(out.stderr).toContain('(55P03)')
    expect(out.stderr).toContain('A lock could not be taken in time')
    expect(out.stderr).toContain('Nothing was changed')
    expect(out.stderr).not.toContain('another migration run has held')
  })

  it('any other failure also rolls back and exits 1, without the lock hint', () => {
    const out = run({
      fail: [{ on: 'ALTER TABLE a ADD COLUMN c', code: '42701', message: 'column already exists' }],
    })

    expect(out.status).toBe(1)
    expect(transactions(out).at(-1)?.at(-1)).toBe('ROLLBACK')
    // The first migration is committed; the second one's tag was sent and rolled back with it.
    expect(committedTags(out)).toEqual([FIRST])
    expect(out.stderr).toContain('column already exists')
    expect(out.stderr).not.toContain('A lock could not be taken in time')
  })
})

describe('migrate.mjs — what is written in it', () => {
  it('says why the lock is transaction-scoped, and asks for no direct connection', () => {
    expect(RUNNER).toContain('TRANSACTION-scoped')
    expect(RUNNER).toContain('No direct connection is needed')
    expect(RUNNER).not.toMatch(/needs a direct connection/i)
  })

  it('never issues a session-level advisory lock or unlock', () => {
    const queries = RUNNER.split('\n').filter((line) => line.includes('client.query('))
    for (const line of queries) expect(line).not.toMatch(/pg_advisory_(lock|unlock)\b/)
    expect(RUNNER).toContain('pg_advisory_xact_lock')
  })
})

describe('migrations that change a table Better Auth reads', () => {
  // 0237 is the first migration that runs under the migrate-first deploy order (before the new
  // container starts, while the old one serves).
  const BETTER_AUTH_TABLES = /"(session|user|account|verification)"/
  const files = readdirSync(MIGRATIONS)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f) && Number(f.slice(0, 4)) >= 237)
    .sort()

  it('there are some to check (this test cannot go blind)', () => {
    expect(files).toContain('0237_session_app_scope.sql')
    expect(files).toContain('0238_reminder_stage_unique_session_index.sql')
  })

  it.each(files)('%s: a statement that needs a lock on one starts with a lock timeout', (file) => {
    const sql = readFileSync(join(MIGRATIONS, file), 'utf8')
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n')
    const changesTable =
      /\bALTER TABLE\s+"?(session|user|account|verification)"?\b/i.test(sql) ||
      new RegExp(
        `\\b(CREATE\\s+(UNIQUE\\s+)?INDEX|DROP\\s+INDEX)[^;]*\\bON\\s+${BETTER_AUTH_TABLES.source}`,
        'i'
      ).test(sql)
    if (!changesTable) return
    expect(firstStatement(file)).toMatch(/^SET LOCAL lock_timeout = '\d+(ms|s)';$/)
  })

  it('0237 and 0238 wait at most 5 seconds', () => {
    expect(firstStatement('0237_session_app_scope.sql')).toBe(`SET LOCAL lock_timeout = '5s';`)
    expect(firstStatement('0238_reminder_stage_unique_session_index.sql')).toBe(
      `SET LOCAL lock_timeout = '5s';`
    )
  })
})
