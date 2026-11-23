/**
 * Follow-up M-11 (final review 2, R7-1) — `isModuleSwitchedOff` against the REAL `clinic_settings` table.
 *
 * tests/unit/module-visibility.test.ts pins the rule against a fake database; this one proves what a fake
 * cannot: that the jsonb value comes back from Postgres as the object (or the string, the list, the null)
 * that was stored, so the rule "off ONLY when the module's flag is explicitly false" holds for every shape
 * a clinic's row can end up in. Migration 0245 seeds `{"insurance": false}`; the live row of the owner's
 * walk database may say that, and nothing here depends on it: every case deletes the row INSIDE a
 * transaction that is always rolled back (`withRollback`), writes the row it needs (or none) and reads.
 * The database is unchanged afterwards.
 *
 *   cd backend && node ../.superpowers/sdd/production-walkthrough-plan/db-serial.cjs -- node scripts/dev-local.mjs vitest run tests/integration/module-visibility.test.ts
 */
import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import { clinicSettings } from '../../src/db/schema'
import { isModuleSwitchedOff, MODULE_VISIBILITY_KEY } from '../../src/lib/module-visibility'
import { isLocalDb } from './_session'
import { noDb, withRollback } from './_setup'

/**
 * Put the setting in the state a case needs: the row removed, then written as exactly `json` (the TEXT of
 * a jsonb value, so a JSON null, a string or a list can be stored too), or not written at all. A lock this
 * test cannot get fails it after 5 seconds instead of queueing the owner's work.
 */
async function setUp(tx: DB, json: string | null): Promise<void> {
  await tx.execute(sql`SET LOCAL lock_timeout = '5s'`)
  await tx.delete(clinicSettings).where(eq(clinicSettings.key, MODULE_VISIBILITY_KEY))
  if (json !== null) {
    await tx.execute(
      sql`INSERT INTO clinic_settings (key, value) VALUES (${MODULE_VISIBILITY_KEY}, ${json}::jsonb)`
    )
  }
}

describe.skipIf(noDb || !isLocalDb)('isModuleSwitchedOff on the real clinic_settings', () => {
  it.each([
    ['{"insurance": false}', 'insurance', true],
    ['{"insurance": false, "labs": true}', 'insurance', true],
    ['{"insurance": false, "labs": true}', 'labs', false],
    ['{"labs": false}', 'labs', true],
    ['{"labs": false}', 'insurance', false],
    ['{"insurance": true}', 'insurance', false],
    ['{}', 'insurance', false],
    // The flag must be the boolean false, not something that merely looks like it.
    ['{"insurance": "false"}', 'insurance', false],
    ['{"insurance": 0}', 'insurance', false],
    ['{"insurance": null}', 'insurance', false],
    // A value that is not an object is not a setting anybody chose.
    ['"insurance"', 'insurance', false],
    ['[false]', 'insurance', false],
    ['["insurance"]', 'insurance', false],
    ['null', 'insurance', false],
    ['false', 'insurance', false],
    ['0', 'insurance', false],
  ])('%s asked about %s: switched off is %s', async (json, moduleKey, expected) => {
    await withRollback(async (tx) => {
      await setUp(tx, json)

      expect(await isModuleSwitchedOff(tx, moduleKey)).toBe(expected)
    })
  })

  it('no row at all (a clinic that never saved the setting) is not off', async () => {
    await withRollback(async (tx) => {
      await setUp(tx, null)

      expect(await isModuleSwitchedOff(tx, 'insurance')).toBe(false)
    })
  })

  it('follows the setting as an administrator changes it: off, then on again with no deploy', async () => {
    await withRollback(async (tx) => {
      await setUp(tx, '{"insurance": false}')
      expect(await isModuleSwitchedOff(tx, 'insurance')).toBe(true)

      await tx
        .update(clinicSettings)
        .set({ value: { insurance: true } })
        .where(eq(clinicSettings.key, MODULE_VISIBILITY_KEY))

      expect(await isModuleSwitchedOff(tx, 'insurance')).toBe(false)
    })
  })
})
