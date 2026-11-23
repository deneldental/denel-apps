/**
 * The dev scripts' "Postgres you run yourself" (scripts/own-postgres.mjs): where
 * its address comes from, what a reset may drop, and how a failed connection is
 * put into words. Pure functions only — db-local.mjs's `up` and `reset` against
 * a live server were checked by hand (production-walkthrough-plan.md, Task 0).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  connectionError,
  describeUrl,
  ownPostgres,
  resetTarget,
} from '../../scripts/own-postgres.mjs'

const URL_A = 'postgresql://denel:denel@localhost:5434/denel'
const URL_B = 'postgresql://other:pw@localhost:5432/other'

let dir: string | null = null
function urlFile(text: string): string {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-postgres-'))
  const file = path.join(dir, '.db-local-url')
  fs.writeFileSync(file, text)
  return file
}

afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = null
})

describe('where the address comes from', () => {
  it('LOCAL_DATABASE_URL wins over the file', () => {
    expect(ownPostgres({ LOCAL_DATABASE_URL: URL_B }, urlFile(URL_A))).toEqual({
      url: URL_B,
      source: 'LOCAL_DATABASE_URL',
    })
  })

  it('a blank LOCAL_DATABASE_URL counts as unset', () => {
    expect(ownPostgres({ LOCAL_DATABASE_URL: '  ' }, urlFile(URL_A))).toEqual({
      url: URL_A,
      source: 'backend/.db-local-url',
    })
  })

  it('the file: its first line that is not blank or a # comment, CRLF or not', () => {
    const file = urlFile(`# the clinic's own Postgres\r\n\r\n  ${URL_A}  \r\n${URL_B}\r\n`)
    expect(ownPostgres({}, file)).toEqual({ url: URL_A, source: 'backend/.db-local-url' })
  })

  it('a file of only comments means the container', () => {
    expect(ownPostgres({}, urlFile('# nothing here yet\n\n'))).toBeNull()
  })

  it('no file at all means the container', () => {
    const missing = path.join(os.tmpdir(), 'own-postgres-no-such-dir', '.db-local-url')
    expect(ownPostgres({}, missing)).toBeNull()
  })
})

describe('describeUrl', () => {
  it('shows host, port and database, never the user or the password', () => {
    const shown = describeUrl('postgresql://denel:s3cret@localhost:5434/denel')
    expect(shown).toBe('localhost:5434/denel')
    expect(shown).not.toContain('s3cret')
    expect(shown).not.toContain('denel@')
  })
})

describe('what a reset may drop', () => {
  it.each([
    'db.example.com',
    '10.0.0.5',
    'ep-cool-name.eu-central-1.aws.neon.tech',
  ])('refuses a database on another machine (%s)', (host) => {
    expect(() => resetTarget(`postgresql://u:p@${host}:5432/x`)).toThrow(
      /only a database on this machine can be reset/
    )
  })

  it.each([
    '?host=db.example.com',
    '?sslmode=disable&host=db.example.com',
    '?hostaddr=10.0.0.5',
  ])('refuses a local-looking address whose query names another host (%s)', (query) => {
    expect(() => resetTarget(`postgresql://u:p@localhost:5432/x${query}`)).toThrow(
      /names a host in its query/
    )
  })

  it('accepts a query that names no host', () => {
    expect(
      resetTarget('postgresql://denel:denel@localhost:5434/denel?sslmode=disable').database
    ).toBe('denel')
  })

  it('refuses the postgres maintenance database the drop runs from', () => {
    expect(() => resetTarget('postgresql://denel:denel@localhost:5434/postgres')).toThrow(
      /other than "postgres"/
    )
  })

  it('refuses an address that names no database', () => {
    expect(() => resetTarget('postgresql://denel:denel@localhost:5434/')).toThrow(/must name/)
  })

  it('refuses an address that names no user (the new database needs an owner)', () => {
    expect(() => resetTarget('postgresql://localhost:5434/denel')).toThrow(/must name/)
  })

  it.each([
    'localhost',
    '127.0.0.1',
    '[::1]',
  ])('accepts this machine (%s) and drops from the postgres database', (host) => {
    expect(resetTarget(`postgresql://denel:denel@${host}:5434/denel`)).toEqual({
      database: 'denel',
      owner: 'denel',
      maintenanceUrl: `postgresql://denel:denel@${host}:5434/postgres`,
    })
  })
})

describe('connectionError', () => {
  const refused = () =>
    Object.assign(new Error('connect ECONNREFUSED ::1:5999'), { code: 'ECONNREFUSED' })

  it('a refused connection — pg: AggregateError, empty message, code only — is said in words', () => {
    const err = Object.assign(new AggregateError([refused()], ''), { code: 'ECONNREFUSED' })
    expect(connectionError(err)).toEqual({
      text: 'nothing is listening there (connection refused)',
      notRunning: true,
    })
  })

  it('a refusal carried only by the inner error is recognised too', () => {
    expect(connectionError(new AggregateError([refused()], ''))).toEqual({
      text: 'nothing is listening there (connection refused)',
      notRunning: true,
    })
  })

  it("Postgres's own sentence passes through, and is not blamed on a stopped service", () => {
    const err = Object.assign(new Error('password authentication failed for user "denel"'), {
      code: '28P01',
    })
    expect(connectionError(err)).toEqual({
      text: 'password authentication failed for user "denel"',
      notRunning: false,
    })
  })

  it('a timeout counts as nothing answering', () => {
    expect(connectionError(new Error('Connection terminated due to connection timeout'))).toEqual({
      text: 'no answer in time',
      notRunning: true,
    })
  })
})
