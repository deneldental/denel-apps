/**
 * Task 8.21-D2 (P2-175) — no retail screen counts packs any more.
 *
 * A retail product's stock and cost are single ITEMS (the server answers every product with a pack of 1 and
 * ignores a pack it is sent), so a screen that multiplies by a pack, asks for one, or says "packs" counts what
 * the shelf does not hold. This reads the retail screens with the real scanner (`_source-scan.ts`: comments
 * out, strings and JSX text kept) and fails, naming the file and the line, for the word or the field.
 *
 * `quantityPerPack` itself is named in one place only: `lib/actions/products.ts`, where `ProductInput` leaves
 * it out so that a form which sends a pack does not typecheck.
 */
import { describe, expect, it } from 'vitest'
import type { ProductInput } from '@/lib/actions/products'
import { portalSourceFiles, readPortalSource, withoutComments } from './_source-scan'

/** The screens of the Store and of Inventory → Products, and the reports and the dashboard pieces they feed. */
const RETAIL_SCREENS = [
  ...portalSourceFiles().filter((file) => file.startsWith('features/products/')),
  'shared/components/ui/products-multiselect.tsx',
  'features/reports/components/daily-report-form.tsx',
  'features/reports/lib/daily-report-retail.ts',
  'features/dashboard/components/restock-sheet.tsx',
  'features/inventory/components/add-inventory-sheet.tsx',
]

const PACK = /quantityPerPack|\bpacks?\b/i

describe('retail screens count items', () => {
  it('has found the screens (a scan that reads nothing proves nothing)', () => {
    expect(RETAIL_SCREENS.length).toBeGreaterThan(15)
    expect(RETAIL_SCREENS).toContain('features/products/components/add-product-sheet.tsx')
    expect(RETAIL_SCREENS).toContain('features/products/components/today-sales-panel.tsx')
  })

  it.each(RETAIL_SCREENS)('%s names no pack', (file) => {
    const lines = withoutComments(readPortalSource(file)).split('\n')
    const hits = lines
      .map((text, index) => ({ line: index + 1, text: text.trim() }))
      .filter(({ text }) => PACK.test(text))

    expect(hits).toEqual([])
  })

  // The property that matters is a TYPE property, so it is pinned by the compiler: `typecheck:tests` (a hard CI
  // gate) fails on the directive below if `ProductInput` ever accepts a pack again.
  it('a form cannot send a pack: ProductInput refuses quantityPerPack (checked by typecheck:tests)', () => {
    const items: ProductInput = { name: 'W10 Floss 50 m', stockQuantity: 60, costPrice: 583 }
    // @ts-expect-error the input type leaves the pack out: a form that sends one does not typecheck
    const withAPack: ProductInput = { name: 'W10 Floss 50 m', quantityPerPack: 12 }

    expect(items).not.toHaveProperty('quantityPerPack')
    expect(withAPack).toBeDefined()
  })

  it('names the pack field in one place only: the input type that leaves it out', () => {
    const naming = portalSourceFiles().filter((file) =>
      /quantityPerPack/.test(withoutComments(readPortalSource(file)))
    )

    expect(naming).toEqual(['lib/actions/products.ts'])
  })
})
