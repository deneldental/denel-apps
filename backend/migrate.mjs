/**
 * migrate.mjs
 *
 * Direct SQL migration runner for backend.
 *
 * Bypasses drizzle-kit CLI and drizzle-orm's internal hash tracking entirely.
 * Uses a simple custom tracking table keyed by migration TAG
 * (e.g. "0001_foamy_taskmaster") so this works correctly whether the database
 * was created via push or migrate.
 *
 * Order of operations:
 *  1. Create a `__applied_migrations` tracking table (tag-based) if needed.
 *  2. For each migration in `meta/_journal.json` order, if its tag isn't
 *     recorded, apply it.
 *  3. Each migration runs inside its OWN transaction. Every statement in the
 *     file must succeed; the tag is recorded in that same transaction (first,
 *     see the note on locks below). On any error the whole migration rolls
 *     back and the runner aborts — so a migration is never half-applied, and a
 *     never-applied (or aborted) migration is never recorded as done
 *     (code-report-v1 C11).
 *
 * Re-run safety: an already-applied migration is skipped by tag. A migration
 * that errors leaves NO partial state (the transaction rolled back), so it can
 * be re-run after the SQL is fixed. The runner deliberately does NOT swallow
 * "already exists" — that masked non-idempotent migrations and let the runner
 * record a half-applied migration as done. New migrations must therefore be
 * idempotent: `CREATE ... IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, and
 * `ADD CONSTRAINT` guarded by a preceding `DROP CONSTRAINT IF EXISTS` or a
 * `pg_constraint` existence check (code-report-v1 H16).
 *
 * Locks (audit 2, L2-1). Production migrates BEFORE the new container starts,
 * so the old one is serving traffic while a migration runs. A migration that
 * needs a lock on a table (an ALTER on `session`, which every request reads)
 * queues behind any open transaction that has read that table — a pg_dump
 * holds one for its whole run — and every later request on the table queues
 * behind IT: a sign-in outage. So:
 *   - every migration's transaction sets `SET LOCAL lock_timeout`, 15 s, before
 *     its first statement (a migration may ask for less in its own first
 *     statement), and a timeout aborts the run cleanly (55P03, rolled back,
 *     nothing recorded): run it again when the other transaction has finished;
 *   - two runners (a manual run beside the deploy's, the staging job beside a
 *     local one) take turns, one migration at a time. The first statements of
 *     each migration's transaction wait (up to 120 s) for the other runner's
 *     transaction with `pg_advisory_xact_lock`, then look the tag up again:
 *     that look is the one that decides, because the other runner may have
 *     applied the migration while this one waited, and then it is skipped, not
 *     applied twice. (The applied tags read at the start only let a run skip,
 *     without taking the lock, what was applied long ago.) The tracking table
 *     is created the same way, in its own short transaction, so two runners
 *     starting on an empty database cannot race to create it. The tag is
 *     recorded BEFORE the statements, right after that look and in the same
 *     transaction: the finance migrations 0030-0041 end with a COMMIT of their
 *     own, which ends this transaction and releases its lock, and a tag
 *     recorded after the statements would leave a gap in which the other
 *     runner applies the migration a second time. Recorded first, the tag is
 *     committed together with the lock being released, and rolled back with
 *     everything else when a statement fails;
 *   - the lock is TRANSACTION-scoped on purpose: COMMIT or ROLLBACK releases
 *     it, so it works on any endpoint. A session lock (`pg_advisory_lock` for
 *     the whole run, `pg_advisory_unlock` at the end) does not: a
 *     transaction-pooling proxy (pgbouncer, Neon's `-pooler` host) gives each
 *     statement to whichever server connection is free, so the lock is taken
 *     on one, the unlock runs on another, and the first stays locked inside
 *     the pool: every later run would then wait out its 120 s and fail until
 *     the pooler recycled that connection. No direct connection is needed.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MIGRATIONS_DIR = path.join(__dirname, 'migrations')

const DATABASE_URL = process.env.DATABASE_URL
if (!DATABASE_URL) {
  console.error('ERROR: DATABASE_URL environment variable is not set.')
  process.exit(1)
}

// Strip sslmode from the URL — newer pg versions treat sslmode=require as
// verify-full, which fails against DigitalOcean/Neon self-signed CA certs.
// We handle SSL explicitly via { ssl: { rejectUnauthorized: false } } instead.
const cleanUrl = DATABASE_URL.replace(/([?&])sslmode=[^&]*/g, '$1')
  .replace(/[?&]$/, '')
  .replace(/\?&/, '?')

// A local Postgres (the opt-in `dev:local` flow) has no TLS, so only force SSL
// for remote hosts. Mirrors getDb()'s isLocalHost handling in src/db/index.ts.
// `FRAMADA_LOCAL_DB=1` (scripts/dev-local.mjs) covers a bare Podman/WSL machine
// IP the regex can't recognise.
const isLocalHost =
  process.env.FRAMADA_LOCAL_DB === '1' ||
  /@(localhost|127\.0\.0\.1|host\.docker\.internal|framada-db-1|db)([:/]|$)/.test(cleanUrl)
let client = new pg.Client({
  connectionString: cleanUrl,
  ssl: isLocalHost ? false : { rejectUnauthorized: false },
})

async function connectWithSslFallback() {
  try {
    await client.connect()
  } catch (err) {
    if (err.message && err.message.includes('The server does not support SSL connections')) {
      console.warn('  ⚠️ Server does not support SSL. Retrying without SSL...')
      client = new pg.Client({ connectionString: cleanUrl, ssl: false })
      await client.connect()
    } else {
      throw err
    }
  }
}

/** How long one migration may wait for a lock on a table before the run is aborted. */
const MIGRATION_LOCK_TIMEOUT = '15s'
/** How long a run waits for another runner's migration to commit before giving up. */
const RUN_LOCK_WAIT = '120s'
/** The one advisory-lock key every runner of this project takes. */
const RUN_LOCK = `hashtext('denel:migrate')`

/**
 * Inside an open transaction: wait for any other runner's transaction to end (but not for ever),
 * then hold the run lock until this one ends. COMMIT or ROLLBACK releases it, on whatever
 * connection the endpoint hands the statements to (see the header on why it is not a session lock).
 */
async function takeRunLock() {
  await client.query(`SET LOCAL lock_timeout = '${RUN_LOCK_WAIT}'`)
  try {
    await client.query(`SELECT pg_advisory_xact_lock(${RUN_LOCK})`)
  } catch (err) {
    if (err.code === '55P03') {
      throw new Error(
        `another migration run has held the migration lock for more than ${RUN_LOCK_WAIT}. Wait for it to finish, then run the migrations again.`
      )
    }
    throw err
  }
}

async function main() {
  await connectWithSslFallback()
  console.log('Connected to database.')

  const journal = JSON.parse(
    fs.readFileSync(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf-8')
  )
  const entries = journal.entries // [{ idx, tag, ... }]

  // 1. Create tracking table if needed: in its own short transaction behind the run lock, so two
  //    runners starting on an empty database cannot race to create it (Postgres answers the loser
  //    with a duplicate-key error from its own catalog).
  await client.query('BEGIN')
  try {
    await takeRunLock()
    await client.query(`
      CREATE TABLE IF NOT EXISTS "__applied_migrations" (
        tag TEXT PRIMARY KEY,
        applied_at TIMESTAMP DEFAULT NOW()
      )
    `)
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  }

  // 2. Get already-applied tags. Only a fast path: a tag read here is applied for good, so it is
  //    skipped without taking the lock; one that is missing may have been applied since, and the
  //    look that decides is the one made under the lock, in each migration's transaction below.
  const { rows } = await client.query(`SELECT tag FROM "__applied_migrations"`)
  const appliedTags = new Set(rows.map((r) => r.tag))

  let appliedCount = 0
  let skippedCount = 0

  for (const entry of entries) {
    const tag = entry.tag // e.g. "0001_foamy_taskmaster"

    if (appliedTags.has(tag)) {
      console.log(`  ⏭  Skipping ${tag} (already applied)`)
      skippedCount++
      continue
    }

    const sqlFile = path.join(MIGRATIONS_DIR, `${tag}.sql`)
    if (!fs.existsSync(sqlFile)) {
      // A journal entry with no SQL file means the migration set is
      // inconsistent — continuing risks applying later migrations on top of a
      // missing one. Fail loudly.
      throw new Error(`SQL file not found for journal tag "${tag}" — migration set is inconsistent`)
    }

    const sql = fs.readFileSync(sqlFile, 'utf-8')

    // Split on `--> statement-breakpoint` when present (drizzle-kit
    // migrations); a file with no breakpoints runs as one multi-statement
    // query. Either way every statement runs inside the SAME transaction
    // below, so the migration is atomic.
    const statements = sql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)

    // 3. One transaction per migration: all statements + the tag record commit
    //    together, or nothing does.
    await client.query('BEGIN')
    try {
      // First: wait for any other runner's migration to commit, and hold the run lock until this
      // transaction ends.
      await takeRunLock()
      // The look that decides whether this migration still has to be applied. The tags read above
      // may be out of date: the runner that held the lock before us may have applied this very
      // migration while we waited. Nothing has been written, so end the transaction and move on.
      const recorded = await client.query(`SELECT 1 FROM "__applied_migrations" WHERE tag = $1`, [
        tag,
      ])
      if (recorded.rowCount > 0) {
        await client.query('ROLLBACK')
        console.log(`  ⏭  Skipping ${tag} (applied by another run while this one waited)`)
        skippedCount++
        continue
      }

      console.log(`  Applying ${tag} (${statements.length} statement(s))...`)
      // Then, so a migration that needs a lock on a table fails after a few seconds rather than
      // queueing behind a long transaction while every request queues behind it. A migration may
      // lower it again in its own first statement.
      await client.query(`SET LOCAL lock_timeout = '${MIGRATION_LOCK_TIMEOUT}'`)
      // Recorded before the statements, not after (see the header): a file that ends the
      // transaction itself must commit the tag in the same breath as it releases the lock.
      await client.query(`INSERT INTO "__applied_migrations" (tag) VALUES ($1)`, [tag])
      for (const stmt of statements) {
        await client.query(stmt)
      }
      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK')
      console.error(`  ✗ ${tag} failed — rolled back, NOT recorded as applied.`)
      console.error(`    ${err.message}${err.code ? ` (${err.code})` : ''}`)
      if (err.code === '55P03') {
        console.error(
          '    A lock could not be taken in time: another connection (a database backup, a long\n' +
            '    report) is using the table. Nothing was changed. Run the migrations again when it is done.'
        )
      }
      throw err
    }

    console.log(`  ✓ Applied ${tag}`)
    appliedCount++
  }

  console.log(`\n✓ Done. Applied: ${appliedCount}, Skipped: ${skippedCount}`)
  await client.end()
}

main().catch((err) => {
  console.error('Migration failed:', err.message)
  process.exit(1)
})
