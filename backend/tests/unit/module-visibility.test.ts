/**
 * Follow-up M-11 (final review 2, R7-1) — `isModuleSwitchedOff`, the server's reader of Module Visibility.
 *
 * Settings → Module Visibility writes one `clinic_settings` row, `module_visibility`: a jsonb object of
 * module id → visible. A module is off ONLY when its flag is explicitly `false` (the rule the portal's
 * `useModuleVisibility` applies for the menus and `useInsuranceEnabled` for Accept Payment), so no row, a
 * value that is not an object, or a key that is missing all mean "not off". Migration 0245 seeds
 * `{"insurance": false}` where nobody chose. Until now only the screens read it.
 *
 * DB-free: the database is a small fake that answers the one query the reader makes. (The same reader
 * against the real table is in `tests/integration/module-visibility.test.ts`.)
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'
import { isModuleSwitchedOff, MODULE_VISIBILITY_KEY } from '../../src/lib/module-visibility'

/** A database whose `clinic_settings` read finds `rows`; `asked` holds the WHERE of each read. */
function fakeDb(rows: Array<{ value: unknown }>) {
  const asked: unknown[] = []
  const db = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn((condition: unknown) => {
          asked.push(condition)
          return { limit: vi.fn(async () => rows) }
        }),
      })),
    })),
  }
  return { db: db as unknown as DB, asked }
}

const off = async (rows: Array<{ value: unknown }>, key = 'insurance') =>
  isModuleSwitchedOff(fakeDb(rows).db, key)

describe('isModuleSwitchedOff', () => {
  it('is off only when the module’s own flag is explicitly false', async () => {
    expect(await off([{ value: { insurance: false } }])).toBe(true)
    // Another module's flag is another module's business.
    expect(await off([{ value: { insurance: false, labs: true } }], 'labs')).toBe(false)
    expect(await off([{ value: { insurance: true, labs: false } }], 'labs')).toBe(true)
    expect(await off([{ value: { insurance: true, labs: false } }], 'insurance')).toBe(false)
  })

  it('is not off when the flag is true, or the key is missing', async () => {
    expect(await off([{ value: { insurance: true } }])).toBe(false)
    expect(await off([{ value: { labs: false } }])).toBe(false)
    expect(await off([{ value: {} }])).toBe(false)
  })

  it('is not off when there is no row at all (a clinic that never saved the setting)', async () => {
    expect(await off([])).toBe(false)
  })

  it('is not off when the value is not an object: a string, a number, a boolean, null or a list', async () => {
    for (const value of ['insurance', 'false', 0, 1, false, true, null, [false], ['insurance']]) {
      expect(await off([{ value }]), JSON.stringify(value)).toBe(false)
    }
  })

  it('is not off for a flag that is false-ish but is not the boolean false', async () => {
    for (const flag of ['false', 'off', 0, null, '', 'hidden']) {
      expect(await off([{ value: { insurance: flag } }]), JSON.stringify(flag)).toBe(false)
    }
  })

  it('reads the module_visibility row, and only that one', async () => {
    const { db, asked } = fakeDb([{ value: { insurance: false } }])

    await isModuleSwitchedOff(db, 'insurance')

    expect(MODULE_VISIBILITY_KEY).toBe('module_visibility')
    expect(asked).toHaveLength(1)
    const { params } = new PgDialect().sqlToQuery(asked[0] as never)
    expect(params).toContain('module_visibility')
  })

  it('does not swallow a failed read: a handler that asks must not go on as if the module were on', async () => {
    const db = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => {
              throw new Error('database unavailable')
            }),
          })),
        })),
      })),
    } as unknown as DB

    await expect(isModuleSwitchedOff(db, 'insurance')).rejects.toThrow('database unavailable')
  })
})
