/**
 * Migration 0245 EXECUTED against `clinic_settings` (Task 8.11, flow 2.19: insurance hidden until the
 * clinic uses it, one switch brings it back).
 *
 * tests/unit/insurance-hidden-migration.test.ts reads the SQL; this one runs it. A statement that looks
 * right but overwrites an administrator's choice, drops a neighbouring key or touches another row passes
 * the first and fails here. What matters:
 *
 *   - no `module_visibility` row: it is inserted as {"insurance": false};
 *   - a row that is an object without the key: the flag is MERGED in and every other key keeps its value;
 *   - `insurance` already true or already false: the row is untouched (a choice is never overwritten);
 *   - a value that is not a jsonb object (array, string, number, boolean, JSON null): untouched;
 *   - no other row of `clinic_settings` is ever written;
 *   - a SECOND run changes nothing.
 *
 * The migration is already applied to the owner's walk database, so the live row holds
 * {"insurance": false} and nothing here depends on it: every test deletes that row INSIDE a transaction
 * that is always rolled back (`withRollback`), writes the row it needs (or none), runs the migration's
 * statement exactly as `migrate.mjs` does (the file split at the breakpoint, comment lines gone) and
 * reads the result. The database is unchanged afterwards.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/insurance-hidden-migration.test.ts
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { asc, eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import { clinicSettings } from '../../src/db/schema'
import { isLocalDb } from './_session'
import { noDb, withRollback } from './_setup'

const FILE = '0245_insurance_hidden_by_default.sql'
const SQL_FILE = readFileSync(join(resolve(__dirname, '../../migrations'), FILE), 'utf8')

/** The statements, as `migrate.mjs` splits them, without their comment lines. */
const STATEMENTS = SQL_FILE.split('--> statement-breakpoint')
  .map((chunk) =>
    chunk
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n')
      .trim()
  )
  .filter(Boolean)

const KEY = 'module_visibility'
/** Another key of the same table, which the migration must never touch. */
const NEIGHBOUR_KEY = 'it:module_visibility_neighbour'
const NEIGHBOUR_VALUE = '{"insurance": true, "labs": false}'
/** A long time ago: a row the migration writes gets `now()`, one it leaves alone keeps this. */
const LONG_AGO = '2020-01-01 00:00:00'

/** The migration's statements, in order, in `tx`, run the way `migrate.mjs` runs them: as plain text. */
async function applyMigration(tx: DB): Promise<void> {
  for (const statement of STATEMENTS) await tx.execute(sql.raw(statement))
}

/**
 * Put the setting in the state a case needs: the row removed, then written as exactly `json` (the TEXT
 * of a jsonb value, so a JSON null or an array can be stored too), or not written at all. Also writes a
 * neighbouring row, so a test can see that no other key is touched. A lock this test cannot get fails
 * it after 5 seconds instead of queueing the owner's work.
 */
async function setUp(tx: DB, json: string | null): Promise<void> {
  await tx.execute(sql`SET LOCAL lock_timeout = '5s'`)
  await tx.delete(clinicSettings).where(eq(clinicSettings.key, KEY))
  if (json !== null) {
    await tx.execute(
      sql`INSERT INTO clinic_settings (key, value, "updatedAt") VALUES (${KEY}, ${json}::jsonb, ${LONG_AGO}::timestamp)`
    )
  }
  await tx.delete(clinicSettings).where(eq(clinicSettings.key, NEIGHBOUR_KEY))
  await tx.execute(
    sql`INSERT INTO clinic_settings (key, value, "updatedAt") VALUES (${NEIGHBOUR_KEY}, ${NEIGHBOUR_VALUE}::jsonb, ${LONG_AGO}::timestamp)`
  )
}

type Row = { key: string; value: unknown; updatedAt: string }

/** Every row of the table, as plain data, in an order that does not depend on the run. */
async function snapshot(tx: DB): Promise<Row[]> {
  const rows = await tx
    .select({
      key: clinicSettings.key,
      value: clinicSettings.value,
      updatedAt: clinicSettings.updatedAt,
    })
    .from(clinicSettings)
    .orderBy(asc(clinicSettings.key))
  return rows.map((r) => ({ key: r.key, value: r.value, updatedAt: r.updatedAt.toISOString() }))
}

const onlyKey = (rows: Row[], key: string) => rows.filter((r) => r.key === key)
const withoutKey = (rows: Row[], key: string) => rows.filter((r) => r.key !== key)
const LONG_AGO_ISO = new Date(LONG_AGO).toISOString()

describe.skipIf(noDb || !isLocalDb)('0245 on clinic_settings, run twice', () => {
  it('reads its statement from the file: one statement, which names only module_visibility', () => {
    expect(STATEMENTS).toHaveLength(1)
    expect(STATEMENTS[0]).toContain(`'${KEY}'`)
  })

  it('no row: it is inserted as {"insurance": false}, and no other row is touched', async () => {
    await withRollback(async (tx) => {
      await setUp(tx, null)
      const before = await snapshot(tx)
      expect(onlyKey(before, KEY)).toEqual([])

      await applyMigration(tx)
      const after = await snapshot(tx)

      const rows = onlyKey(after, KEY)
      expect(rows).toHaveLength(1)
      expect(rows[0].value).toEqual({ insurance: false })
      // A row the migration made is dated now, not long ago.
      expect(new Date(rows[0].updatedAt).getTime()).toBeGreaterThan(new Date(LONG_AGO).getTime())
      // Every other row is exactly as it was, down to its time.
      expect(withoutKey(after, KEY)).toEqual(withoutKey(before, KEY))
      expect(after).toHaveLength(before.length + 1)
    })
  })

  it('a row without the key: the flag is merged in and every other key keeps its value', async () => {
    await withRollback(async (tx) => {
      // Other modules the administrator hid or showed, a nested value, and a key that only CONTAINS the
      // word: none of them is `insurance`, so the flag is added beside them.
      const stored = {
        labs: false,
        xrays: true,
        nested: { list: [1, 2, { deep: null }] },
        insurance_note: 'keep me',
      }
      await setUp(tx, JSON.stringify(stored))
      const before = await snapshot(tx)

      await applyMigration(tx)
      const after = await snapshot(tx)

      expect(onlyKey(after, KEY)[0].value).toEqual({ ...stored, insurance: false })
      // Only `value` is written: the row's own time and every other row are as they were.
      expect(onlyKey(after, KEY)[0].updatedAt).toBe(LONG_AGO_ISO)
      expect(withoutKey(after, KEY)).toEqual(withoutKey(before, KEY))
      expect(after).toHaveLength(before.length)
    })
  })

  it('an empty object: the flag is merged in (an object with no keys has no choice in it)', async () => {
    await withRollback(async (tx) => {
      await setUp(tx, '{}')

      await applyMigration(tx)

      expect(onlyKey(await snapshot(tx), KEY)[0].value).toEqual({ insurance: false })
    })
  })

  it('insurance: true is never overwritten (the administrator switched it on)', async () => {
    await withRollback(async (tx) => {
      for (const stored of [{ insurance: true }, { insurance: true, labs: false, xrays: true }]) {
        await setUp(tx, JSON.stringify(stored))
        const before = await snapshot(tx)

        await applyMigration(tx)

        // The whole table is exactly as it was: the value, its time, and every other row.
        expect(await snapshot(tx), JSON.stringify(stored)).toEqual(before)
        expect(onlyKey(before, KEY)[0].value).toEqual(stored)
      }
    })
  })

  it('insurance: false is left alone too, with every other key as the administrator set it', async () => {
    await withRollback(async (tx) => {
      for (const stored of [{ insurance: false }, { insurance: false, labs: true, audit: false }]) {
        await setUp(tx, JSON.stringify(stored))
        const before = await snapshot(tx)

        await applyMigration(tx)

        expect(await snapshot(tx), JSON.stringify(stored)).toEqual(before)
      }
    })
  })

  it('a value that is not a jsonb object is untouched: an array, a string, a number, a boolean, JSON null', async () => {
    await withRollback(async (tx) => {
      // `["insurance"]` is the sharpest: the jsonb "has this key" operator is true for an array that holds
      // the word, so only the object check keeps the statement from appending to it.
      for (const stored of ['[]', '["insurance"]', '"insurance"', '0', 'true', 'null']) {
        await setUp(tx, stored)
        const before = await snapshot(tx)

        await applyMigration(tx)

        const after = await snapshot(tx)
        expect(after, stored).toEqual(before)
        expect(onlyKey(after, KEY)).toHaveLength(1)
        expect(onlyKey(after, KEY)[0].value, stored).toEqual(JSON.parse(stored))
      }
    })
  })

  it('a second run changes nothing, from a table with no row and from one with a row to merge into', async () => {
    await withRollback(async (tx) => {
      for (const stored of [null, '{"labs": false}']) {
        await setUp(tx, stored)

        await applyMigration(tx)
        const first = await snapshot(tx)
        await applyMigration(tx)
        const second = await snapshot(tx)

        expect(second, String(stored)).toEqual(first)
        expect(onlyKey(first, KEY)[0].value).toEqual(
          stored === null ? { insurance: false } : { labs: false, insurance: false }
        )
      }
    })
  })

  it('what an administrator does after it sticks: switching insurance on, then running it again, keeps it on', async () => {
    await withRollback(async (tx) => {
      await setUp(tx, null)
      await applyMigration(tx)
      // Settings → Module Visibility writes the whole map back with insurance true (a plain upsert).
      await tx
        .update(clinicSettings)
        .set({ value: { insurance: true, labs: true } })
        .where(eq(clinicSettings.key, KEY))

      await applyMigration(tx)

      expect(onlyKey(await snapshot(tx), KEY)[0].value).toEqual({ insurance: true, labs: true })
    })
  })
})
