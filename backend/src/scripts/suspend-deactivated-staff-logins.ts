/**
 * suspend-deactivated-staff-logins.ts
 *
 * One-off: suspend the logins of staff who were deactivated, suspended or deleted BEFORE
 * "deactivated means deactivated" (Task 4.8) shipped. From then on deactivating a staff record
 * suspends its login in the same transaction; this script does the same for the records that were
 * already dead when that code arrived (the production database was filled from the legacy snapshot),
 * whose owners can otherwise still sign in to the portal and the HR app with their password.
 * See `lib/deactivated-login-cleanup.ts` for the rule and the guarantees.
 *
 * A DRY RUN by default: it prints counts and staff IDs (FDM-S…) and writes nothing. Never a name, a
 * phone number or an e-mail address. Review the lists, then run again with --apply. Safe to re-run:
 * a login it suspended is suspended, so the second run finds nothing.
 *
 *   - Logins whose staff records are ALL inactive, suspended or deleted: suspended (with --apply),
 *     their phones' trust and sessions ended, each login in its own transaction.
 *   - Logins that ALSO have an active record (a duplicate, a re-hire), and logins that are an
 *     Administrator: never touched. Listed for an Administrator to decide.
 *
 * Before go-live, on the VPS (the image ships `dist/` only, so this is the bundled copy):
 *   docker compose run --rm backend node dist/scripts/suspend-deactivated-staff-logins.js          # report only
 *   docker compose run --rm backend node dist/scripts/suspend-deactivated-staff-logins.js --apply  # write
 *
 * Against the local database: `node scripts/dev-local.mjs tsx src/scripts/suspend-deactivated-staff-logins.ts`.
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from '../db/schema'
import { sslOptionFor } from '../lib/db-ssl'
import { suspendDeactivatedLogins } from '../lib/deactivated-login-cleanup'

const DATABASE_URL = process.env.DATABASE_URL
if (!DATABASE_URL) throw new Error('DATABASE_URL environment variable is required')

const APPLY = process.argv.includes('--apply')

const cleanUrl = DATABASE_URL.replace(/([?&])sslmode=[^&]*/g, '$1')
  .replace(/[?&]$/, '')
  .replace(/\?&/, '?')
const pool = new Pool({ connectionString: cleanUrl, ssl: sslOptionFor(cleanUrl) })
const db = drizzle(pool, { schema })

/** Staff IDs, a few to a line, indented. */
function printIds(groups: Array<{ staffIds: string[] }>) {
  const ids = groups.flatMap((g) => g.staffIds)
  for (let i = 0; i < ids.length; i += 6) console.log(`    ${ids.slice(i, i + 6).join(', ')}`)
}

async function main() {
  const host = new URL(cleanUrl).host
  console.log(`${APPLY ? 'APPLY' : 'DRY RUN'} — logins of deactivated staff on ${host}\n`)

  const report = await suspendDeactivatedLogins(db, { apply: APPLY })

  console.log(
    `Logins whose staff records are all inactive, suspended or deleted, and still open: ${report.toSuspend.length}`
  )
  printIds(report.toSuspend)
  console.log(
    `\nLogins left alone (a staff record of theirs is still active, or the login is an Administrator's, so a person decides): ${report.leftAlone.length}`
  )
  printIds(report.leftAlone)

  if (APPLY) {
    console.log('\n── Result ───────────────────────────')
    console.log(`Suspended:                    ${report.suspended}`)
    console.log(`Skipped (reactivated since):  ${report.skipped}`)
    console.log(`Failed:                       ${report.failed.length}`)
    for (const f of report.failed) console.log(`    ${f.staffIds.join(', ')} (${f.reason})`)
    if (report.failed.length > 0) process.exitCode = 1
  } else if (report.toSuspend.length > 0) {
    console.log('\nNothing was written. Review the lists above, then run again with --apply.')
  } else {
    console.log('\nNothing to do.')
  }
}

main()
  .catch((err) => {
    // The kind of failure, not its message: a database message can carry the values it was handling.
    console.error(`Failed (${err?.cause?.code ?? err?.code ?? err?.name ?? 'Error'}).`)
    process.exitCode = 1
  })
  .finally(() => pool.end())
