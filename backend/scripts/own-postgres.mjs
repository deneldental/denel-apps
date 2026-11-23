/**
 * own-postgres.mjs — a Postgres you run yourself (a native install, a Windows
 * service) in place of the docker-compose.dev.yml container. Used by
 * dev-local.mjs (which database to point at) and db-local.mjs (up/down/reset).
 *
 * Its address is looked up in this order:
 *   1. LOCAL_DATABASE_URL in the environment
 *   2. backend/.db-local-url — the first line that is not blank or a `#` comment.
 *      Gitignored, per machine. Every terminal reads it at once, whereas a
 *      Windows user variable reaches only programs started after it was set.
 * Neither set → null, and both scripts use the container as before.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const URL_FILE = path.join(backendDir, '.db-local-url')
const READY_TIMEOUT_MS = 15_000
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

/** `env` and `file` are parameters so the lookup can be tested; callers use the defaults. */
export function ownPostgres(env = process.env, file = URL_FILE) {
  const fromEnv = env.LOCAL_DATABASE_URL?.trim()
  if (fromEnv) return { url: fromEnv, source: 'LOCAL_DATABASE_URL' }
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'))
  return line ? { url: line, source: 'backend/.db-local-url' } : null
}

/** host:port/database — never the user or password, so it is safe to print. */
export function describeUrl(url) {
  try {
    const u = new URL(url)
    return `${u.hostname}:${u.port || '5432'}${u.pathname}`
  } catch {
    return '(an address that does not parse)'
  }
}

async function connect(url) {
  const { default: pg } = await import('pg')
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 3000 })
  await client.connect()
  return client
}

/**
 * Why a connection failed, in words. `pg` reports a refused connection as an
 * AggregateError with an empty message and only a `code`, so read that too.
 * `notRunning` is true when nothing answered at all (a stopped service).
 */
export function connectionError(err) {
  const inner = err?.errors?.[0] ?? err
  const code = err?.code ?? inner?.code
  const text = err?.message || inner?.message || ''
  if (code === 'ECONNREFUSED') return { text: 'nothing is listening there (connection refused)', notRunning: true }
  if (code === 'ETIMEDOUT' || /timeout/i.test(text)) return { text: 'no answer in time', notRunning: true }
  return { text: text || code || 'unknown error', notRunning: false }
}

/** Wait until the database answers a query; throws the last error after the timeout. */
export async function waitForOwnPostgres(url) {
  const deadline = Date.now() + READY_TIMEOUT_MS
  for (;;) {
    try {
      const client = await connect(url)
      await client.query('select 1')
      await client.end()
      return
    } catch (err) {
      if (Date.now() >= deadline) throw err
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
  }
}

const quoteIdent = (name) => `"${name.replace(/"/g, '""')}"`

/**
 * What a reset would drop, checked before anything is touched: local addresses
 * only (a reset must never reach a remote database), and never the `postgres`
 * maintenance database the drop is run from. Throws a sentence when refused.
 */
export function resetTarget(url) {
  const u = new URL(url)
  if (!LOCAL_HOSTS.has(u.hostname)) {
    throw new Error(`refusing to reset ${describeUrl(url)}: only a database on this machine can be reset`)
  }
  // `pg` lets ?host= (and libpq ?hostaddr=) override the host part, so a
  // "localhost" address could still point at another machine.
  if (u.searchParams.has('host') || u.searchParams.has('hostaddr')) {
    throw new Error(
      `refusing to reset ${describeUrl(url)}: the address names a host in its query, which may be another machine`
    )
  }
  const database = decodeURIComponent(u.pathname.slice(1))
  const owner = decodeURIComponent(u.username)
  if (!database || database === 'postgres' || !owner) {
    throw new Error(
      `refusing to reset ${describeUrl(url)}: the address must name a user and a database other than "postgres"`
    )
  }
  u.pathname = '/postgres'
  return { database, owner, maintenanceUrl: u.toString() }
}

/**
 * Drop and re-create the target's database, owned by the address's user.
 * WITH (FORCE) closes other connections to it first (a running dev:local).
 */
export async function resetOwnPostgres({ database, owner, maintenanceUrl }) {
  const client = await connect(maintenanceUrl)
  try {
    await client.query(`DROP DATABASE IF EXISTS ${quoteIdent(database)} WITH (FORCE)`)
    await client.query(`CREATE DATABASE ${quoteIdent(database)} OWNER ${quoteIdent(owner)}`)
  } finally {
    await client.end()
  }
}
