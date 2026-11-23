/**
 * Which database a committing integration test may run against (T1 / 6-11).
 *
 * The guard used to look at the host alone, so a `DATABASE_URL` that named another project's
 * database on the owner's local server (`melarc_*`) passed it, and seven committing files had no
 * local guard at all (they gated on `DATABASE_URL` being set). Now the host must be this machine
 * AND the database must be `denel` or start with `denel_`; a file that fails the guard is SKIPPED
 * (`describe.skipIf`), never run and never failed.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { isLocalDatabaseUrl } from '../_local-db'
import { withoutComments } from './_source-scan'

const INTEGRATION = resolve(dirname(fileURLToPath(import.meta.url)), '../integration')

describe('isLocalDatabaseUrl', () => {
  it.each([
    'postgresql://denel:secret@localhost:5434/denel',
    'postgres://denel:secret@127.0.0.1:5434/denel',
    'postgresql://u:p@host.docker.internal:5433/denel',
    'postgresql://u:p@localhost:5432/denel_check',
    'postgresql://u:p@localhost:5432/denel_fixB3_check',
    'postgresql://localhost/denel',
    'postgresql://u:p@LOCALHOST:5434/DENEL',
    'postgresql://u:p@localhost:5434/denel?sslmode=disable',
  ])('accepts %s', (url) => {
    expect(isLocalDatabaseUrl(url)).toBe(true)
  })

  it.each([
    // Another project's database on the same local server: the case 6-11 is about.
    ['melarc_app on this machine', 'postgresql://u:p@localhost:5434/melarc_app'],
    ['melarc_dev on 127.0.0.1', 'postgresql://u:p@127.0.0.1:5434/melarc_dev'],
    ["the server's own postgres database", 'postgresql://u:p@localhost:5434/postgres'],
    ['a look-alike without the underscore', 'postgresql://u:p@localhost:5434/denelx'],
    ['the name only in the middle', 'postgresql://u:p@localhost:5434/my_denel'],
    ['the old project name', 'postgresql://u:p@localhost:5433/framada'],
    ['no database name', 'postgresql://u:p@localhost:5434'],
    ['an empty database name', 'postgresql://u:p@localhost:5434/'],
    // A host that is not this machine, whatever the database is called.
    ['Neon', 'postgresql://u:p@ep-cool-123-pooler.eu-central-1.aws.neon.tech/denel'],
    ['a remote host with a local-looking name', 'postgresql://u:p@db.example.com:5432/denel'],
    ['localhost only in the password', 'postgresql://u:localhost@db.example.com:5432/denel'],
    ['localhost as a sub-domain', 'postgresql://u:p@localhost.example.com:5432/denel'],
    ['not a database URL', 'http://localhost:3000/denel'],
    ['garbage', 'not a url'],
    ['empty', ''],
  ])('refuses %s', (_label, url) => {
    expect(isLocalDatabaseUrl(url)).toBe(false)
  })

  it('refuses a missing URL', () => {
    expect(isLocalDatabaseUrl(undefined)).toBe(false)
    expect(isLocalDatabaseUrl(null)).toBe(false)
  })
})

describe('the committing integration files are gated by it', () => {
  const files = readdirSync(INTEGRATION).filter((name) => name.endsWith('.test.ts'))
  const code = (name: string) => withoutComments(readFileSync(join(INTEGRATION, name), 'utf8'))

  it('there are files to check (this cannot go blind)', () => {
    expect(files.length).toBeGreaterThan(100)
  })

  it('isLocalDb is built from the guard, not from a host pattern of its own', () => {
    const session = code('_session.ts')

    expect(session).toContain('isLocalDatabaseUrl(RAW_DB_URL)')
    expect(session).not.toMatch(/docker\\\.internal/)
  })

  it('no integration file carries a host-only copy of the old check', () => {
    const copies = files.filter((name) => /@\(localhost\|127/.test(code(name)))

    expect(copies).toEqual([])
  })

  // These seven committed rows with no local guard at all (they gated on DATABASE_URL being set).
  it.each([
    'grant-login-route',
    'specialist-create-route',
    'specialist-status-route',
    'staff-personal-children',
    'lookups-employment-departments',
    'staff-profile-change-requests',
    'staff-registration-approve',
  ])("%s is skipped, not run, when the database is not this project's own", (name) => {
    const source = code(`${name}.test.ts`)

    expect(source).toMatch(/import \{[^}]*\bisLocalDb\b[^}]*\} from '\.\/_session'/)
    expect(source).toContain('describe.skipIf(!isLocalDb)')
    // No describe is left that runs on "a URL is set" alone.
    expect(source).not.toMatch(/skipIf\(noDb\)/)
    expect(source).not.toMatch(/describe\((?!\.)/)
  })
})
