/**
 * The one-off production scripts ship in the image (audit 2, L2-2).
 *
 * The production image carries `dist/` only - no `src/`, no `tsx` - so a script the owner is to run
 * on the VPS (`docker compose run --rm backend node dist/scripts/<name>.js`) has to be an entry of
 * the tsup bundle, or it cannot run there at all. `suspend-deactivated-staff-logins` closes the gap
 * Task 4.8 left for staff who were already deactivated when it shipped; it must also stay a DRY RUN
 * unless `--apply` is given, since it suspends real people's logins.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const BACKEND = resolve(__dirname, '../..')
const read = (file: string) => readFileSync(resolve(BACKEND, file), 'utf8')

describe('scripts the owner runs on the VPS are bundled', () => {
  const tsup = read('tsup.config.ts')
  const entries = [...tsup.matchAll(/'(src\/scripts\/[\w-]+\.ts)'/g)].map((m) => m[1])

  it.each([
    'src/scripts/backfill-payment-plan-tags.ts',
    'src/scripts/suspend-deactivated-staff-logins.ts',
    'src/scripts/seed-rbac.ts',
    'src/scripts/seed-admin.ts',
  ])('%s is a tsup entry', (script) => {
    expect(entries).toContain(script)
  })

  it('the entry list is read (this test cannot go blind)', () => {
    expect(entries.length).toBeGreaterThanOrEqual(8)
  })
})

describe('suspend-deactivated-staff-logins', () => {
  const script = read('src/scripts/suspend-deactivated-staff-logins.ts')

  it('writes only when --apply is passed', () => {
    expect(script).toMatch(/const APPLY = process\.argv\.includes\('--apply'\)/)
    expect(script).toMatch(/suspendDeactivatedLogins\(db, \{ apply: APPLY \}\)/)
    // No other way to switch it on.
    expect(script.match(/apply: /g)).toHaveLength(1)
  })

  it('names the command to run on the VPS, dry run first', () => {
    expect(script).toContain(
      'docker compose run --rm backend node dist/scripts/suspend-deactivated-staff-logins.js'
    )
    expect(script).toContain(
      'Nothing was written. Review the lists above, then run again with --apply.'
    )
  })

  it('prints staff IDs and counts: nothing it imports reads a name, a number or an e-mail', () => {
    const lib = read('src/lib/deactivated-login-cleanup.ts')
    const select = lib.slice(lib.indexOf('.select({'), lib.indexOf('.from(staff)'))
    expect(select).toMatch(/userId|staffId|status|deletedAt|banned|banExpires/)
    expect(select).not.toMatch(/fullName|email|phone|name:/)
    // …and a failure is reported by its kind, not by the database's message.
    expect(script).not.toMatch(/err(or)?\.message|error\.stack/)
  })
})
