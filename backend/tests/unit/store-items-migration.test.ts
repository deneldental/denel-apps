/**
 * Migration 0247 - Task 8.21-D1 of the production walk's fix round (P2-175): the Store counts stock in
 * single items. DB-free: these tests read the SQL and the journal. The same statements are run on a real
 * database, inside a transaction that is rolled back, by tests/integration/store-report-submit.test.ts
 * (the numbers: a 12-pack floss of 5 packs at GHS 70 a pack becomes 60 items at GHS 5.83 an item, and its
 * two stored sales are restated to the cost of one item).
 *
 * Add Product used to keep stock in PACKS, the price per ITEM and the cost per PACK, so a sale of 3 floss
 * took 3 packs off the stock and stored a profit of (1000 - 7000) * 3. From this task on every retail
 * quantity is a number of items, `costPrice` is the cost of ONE item and the pack column is no longer
 * read. The migration converts what was made with a pack: the sales first (they read the item's pack and
 * cost as they still are), then the items.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const MIGRATIONS = resolve(__dirname, '../../migrations')
const TAG_0246 = '0246_specialist_registration_number'
const TAG_0247 = '0247_store_stock_in_items'
const A_DAY = 86_400_000

/** The statements of a migration, split where `migrate.mjs` splits them, without comment lines, spaces tidied. */
function statementsOf(tag: string): string[] {
  return readFileSync(join(MIGRATIONS, `${tag}.sql`), 'utf8')
    .split('--> statement-breakpoint')
    .map((chunk) =>
      chunk
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean)
}

interface JournalEntry {
  idx: number
  version: string
  when: number
  tag: string
  breakpoints: boolean
}
const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as {
  entries: JournalEntry[]
}
const at = (tag: string) => journal.entries.findIndex((e) => e.tag === tag)

describe('migration 0247', () => {
  const SQL = statementsOf(TAG_0247)
  const [salesStatement, itemsStatement] = SQL

  it('is two UPDATEs: the stored sales first, then the items (the sales read the pack and the cost the items still hold)', () => {
    expect(SQL).toHaveLength(2)
    expect(salesStatement).toMatch(/^UPDATE "sales" /)
    expect(itemsStatement).toMatch(/^UPDATE "items" /)
  })

  it('touches only retail products that were made with a pack: sellable, and a pack above 1', () => {
    for (const statement of SQL) {
      expect(statement).toMatch(/"sellable" = true/)
      expect(statement).toMatch(/"quantityPerPack" > 1/)
    }
    // A consumable, a product with a pack of 1 and a product with no pack to speak of are not in the WHERE's reach.
    expect(itemsStatement).toMatch(/WHERE "sellable" = true AND "quantityPerPack" > 1;?$/)
  })

  it('turns the items into single items: the stock times the pack, the cost per item rounded, the pack set to 1', () => {
    expect(itemsStatement).toMatch(/"stockQuantity" = "stockQuantity" \* "quantityPerPack"/)
    expect(itemsStatement).toMatch(/ROUND\("costPrice"::numeric \/ "quantityPerPack"\)/)
    expect(itemsStatement).toMatch(/"quantityPerPack" = 1(,| WHERE)/)
    // No cost stays no cost (the Add Product form stores a zero cost as NULL).
    expect(itemsStatement).toMatch(/CASE WHEN "costPrice" IS NULL THEN NULL ELSE /)
  })

  it('restates each stored sale from ITS OWN stored cost, divided by the pack, and works its profit out again from the unit price', () => {
    expect(salesStatement).toMatch(/FROM "items" AS i /)
    expect(salesStatement).toMatch(/s\."itemId" = i\."id"/)
    expect(salesStatement).toMatch(
      /"costPrice" = ROUND\(s\."costPrice"::numeric \/ i\."quantityPerPack"\)::integer/
    )
    expect(salesStatement).toMatch(
      /"profit" = \(s\."unitPrice" - ROUND\(s\."costPrice"::numeric \/ i\."quantityPerPack"\)::integer\) \* s\."quantity"/
    )
  })

  it('never reads the item`s CURRENT cost for a sale (a cost edited or cleared after the sale must not re-value it) and has no guard on it', () => {
    // A sale's cost is a per-pack snapshot of its own time: sales.costPrice is NOT NULL, so the NULL that
    // dividing a missing item cost would give cannot arise, and no guard on the item's cost is needed.
    expect(salesStatement).not.toMatch(/i\."costPrice"/)
    expect(salesStatement).not.toMatch(/IS NOT NULL/)
  })

  it('is guarded by the pack it clears, so a second run finds nothing to do', () => {
    // The items statement sets the pack to 1 and its WHERE asks for a pack above 1; the sales statement is
    // guarded by the same condition on the item, and the items still hold their pack when it runs.
    expect(itemsStatement).toMatch(/"quantityPerPack" = 1/)
    expect(salesStatement).toMatch(/i\."quantityPerPack" > 1/)
  })

  it('changes no column and removes nothing: no ALTER, DROP, DELETE, INSERT or TRUNCATE', () => {
    for (const statement of SQL) {
      expect(statement).not.toMatch(/\b(ALTER|DROP|DELETE|INSERT|TRUNCATE)\b/i)
    }
  })

  it('says in its first lines what it rewrites and how to undo it', () => {
    const header = readFileSync(join(MIGRATIONS, `${TAG_0247}.sql`), 'utf8')
      .split('\n')
      .slice(0, 60)
      .filter((line) => line.trim().startsWith('--'))
      .join('\n')
    expect(header).toMatch(/rewrit/i)
    expect(header).toMatch(/undo/i)
    expect(header).toMatch(/before/i)
    // And why a sale is divided by the pack and not re-costed from the item.
    expect(header).toMatch(/snapshot/i)
  })
})

describe('the journal', () => {
  it('has 0247 straight after 0246, a day later', () => {
    expect(at(TAG_0246)).toBeGreaterThan(-1)
    expect(at(TAG_0247)).toBe(at(TAG_0246) + 1)

    const previous = journal.entries[at(TAG_0246)]
    expect(journal.entries[at(TAG_0247)]).toEqual({
      idx: 247,
      version: '7',
      when: previous.when + A_DAY,
      tag: TAG_0247,
      breakpoints: true,
    })
  })
})
