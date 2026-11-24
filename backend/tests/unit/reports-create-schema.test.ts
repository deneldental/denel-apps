/**
 * Task 8.5 (P2-35, found on the way): `POST /api/reports` has to accept what the daily report form
 * really sends. The form's `balances` is an ARRAY of `{ method, amount }` (the shape the table's
 * column, the report detail page and the reports app all document), and a restock line taken from a
 * draft with no inventory item carries `inventoryId: null`. The route's schema was written for a
 * record of balances and an optional (never null) inventory id, and the route's tests sent `{}`: the
 * real payload answered 400 and the daily report could not be submitted at all.
 *
 * DB-free: the schema is exercised, and (Task 8.21-D1, P2-177) the pure helpers that pick apart the
 * products a report sells: merging a product listed twice, pricing each line from the item the server
 * holds, the sentences that refuse one. The route itself is pinned in `integration/reports-create.test.ts`,
 * `routes/reports-create-failure.test.ts` and `integration/store-report-submit.test.ts`.
 */
import { describe, expect, it } from 'vitest'
import {
  createDailyReportSchema,
  mergeSoldLines,
  priceSoldLines,
  ReportRefusal,
  retailTotalOf,
} from '../../src/routes/reports'

const ITEM_ID = '3f2b9f8e-6d8c-4a3b-9a55-1d6f2f0f0a01'
const PRODUCT_ID = '3f2b9f8e-6d8c-4a3b-9a55-1d6f2f0f0a02'
const SALE_ID = '3f2b9f8e-6d8c-4a3b-9a55-1d6f2f0f0a03'

/**
 * What `daily-report-form.tsx` hands to `createDailyReport`, as it reaches the server: through JSON,
 * so a `Date` is its ISO text and a key holding `undefined` is gone.
 */
function sentByTheForm(overrides: Record<string, unknown> = {}): unknown {
  return JSON.parse(
    JSON.stringify({
      reportDate: new Date('2026-11-10T00:00:00.000Z'),
      checkedInCount: 5,
      newPatientsCount: 1,
      totalPayments: 70000,
      totalExpenses: 5000,
      balances: [
        { method: 'cash', amount: 45000 },
        { method: 'mobile_money', amount: 20000 },
      ],
      inventoryUsed: [{ id: ITEM_ID, quantity: 2 }],
      productsSold: [{ id: PRODUCT_ID, quantity: 1 }],
      restockedItems: [
        // A draft recorded from the dashboard's Low Stock card for an item that is not in the catalogue.
        {
          inventoryId: null,
          inventoryType: 'inventory',
          name: 'Gloves',
          quantityAdded: 10,
          location: null,
        },
        {
          inventoryId: ITEM_ID,
          inventoryType: 'inventory',
          name: 'Mask',
          quantityAdded: 4,
          location: 'Store',
        },
      ],
      saleIds: [SALE_ID],
      additionalNote: undefined,
      isMissedReport: false,
      adminNote: undefined,
      ...overrides,
    })
  )
}

describe('the daily report the form submits', () => {
  it('accepts the payload the daily report form really sends', () => {
    const parsed = createDailyReportSchema.safeParse(sentByTheForm())

    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true)
  })

  it('keeps the balances as the list of methods and amounts the form typed', () => {
    const parsed = createDailyReportSchema.safeParse(sentByTheForm())

    expect(parsed.success && parsed.data.balances).toEqual([
      { method: 'cash', amount: 45000 },
      { method: 'mobile_money', amount: 20000 },
    ])
  })

  it('keeps a restock line that has no inventory item', () => {
    const parsed = createDailyReportSchema.safeParse(sentByTheForm())

    expect(parsed.success && parsed.data.restockedItems?.[0]).toMatchObject({
      inventoryId: null,
      name: 'Gloves',
      quantityAdded: 10,
    })
  })

  it('accepts the overspent payload: no balances, and a note about who is owed', () => {
    const parsed = createDailyReportSchema.safeParse(
      sentByTheForm({ balances: [], additionalNote: 'We owe the lab GHS 250.00' })
    )

    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true)
  })

  it('accepts a late report, with the administrator’s reason', () => {
    const parsed = createDailyReportSchema.safeParse(
      sentByTheForm({ isMissedReport: true, adminNote: 'The internet was down' })
    )

    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true)
  })
})

describe('a daily report that is not what the form sends', () => {
  it.each([
    ['a balance with no amount', { balances: [{ method: 'cash' }] }],
    ['a balance with no method', { balances: [{ amount: 100 }] }],
    ['an amount that is not whole pesewas', { balances: [{ method: 'cash', amount: 10.5 }] }],
    ['a negative amount', { balances: [{ method: 'cash', amount: -1 }] }],
    ['balances that are not a list', { balances: { cash: 100 } }],
    ['a missing balances list', { balances: undefined }],
  ])('is refused for %s', (_what, overrides) => {
    expect(createDailyReportSchema.safeParse(sentByTheForm(overrides)).success).toBe(false)
  })
})

// ── Task 8.21-D1 (P2-177): the products a report sells ───────────────────────────────────────────

describe('the products a report sells (Task 8.21-D1)', () => {
  const sold = (quantity: number) => sentByTheForm({ productsSold: [{ id: PRODUCT_ID, quantity }] })

  it('takes a quantity up to 100000 and refuses one above it: a typo is not a sale', () => {
    expect(createDailyReportSchema.safeParse(sold(100_000)).success).toBe(true)
    expect(createDailyReportSchema.safeParse(sold(100_001)).success).toBe(false)
  })

  it('wants whole items, never a fraction of one or less than none', () => {
    expect(createDailyReportSchema.safeParse(sold(2.5)).success).toBe(false)
    expect(createDailyReportSchema.safeParse(sold(-1)).success).toBe(false)
  })

  it('still takes a line of zero: it sells nothing, and the route drops it instead of refusing the day', () => {
    expect(createDailyReportSchema.safeParse(sold(0)).success).toBe(true)
  })

  it('keeps no price from the browser: a line is a product and a quantity', () => {
    const parsed = createDailyReportSchema.safeParse(
      sentByTheForm({ productsSold: [{ id: PRODUCT_ID, quantity: 2, unitPrice: 1, costPrice: 1 }] })
    )

    expect(parsed.success && parsed.data.productsSold).toEqual([{ id: PRODUCT_ID, quantity: 2 }])
  })
})

describe('mergeSoldLines (Task 8.21-D1)', () => {
  const A = '3f2b9f8e-6d8c-4a3b-9a55-1d6f2f0f0a0a'
  const B = '3f2b9f8e-6d8c-4a3b-9a55-1d6f2f0f0a0b'

  it('adds up a product listed twice into one line, in the order the products first appear', () => {
    expect(
      mergeSoldLines([
        { id: A, quantity: 3 },
        { id: B, quantity: 1 },
        { id: A, quantity: 2 },
      ])
    ).toEqual([
      { id: A, quantity: 5 },
      { id: B, quantity: 1 },
    ])
  })

  it('takes one uuid in capitals and in small letters for the same product (the stock check cannot be split by spelling)', () => {
    expect(
      mergeSoldLines([
        { id: A.toUpperCase(), quantity: 4 },
        { id: A, quantity: 1 },
      ])
    ).toEqual([{ id: A, quantity: 5 }])
  })

  it('drops a line that sells nothing, and answers no lines for no list', () => {
    expect(
      mergeSoldLines([
        { id: A, quantity: 0 },
        { id: B, quantity: 2 },
      ])
    ).toEqual([{ id: B, quantity: 2 }])
    expect(mergeSoldLines(undefined)).toEqual([])
    expect(mergeSoldLines([])).toEqual([])
  })
})

describe('priceSoldLines (Task 8.21-D1)', () => {
  const A = '3f2b9f8e-6d8c-4a3b-9a55-1d6f2f0f0a0a'
  const brush = {
    id: A,
    name: 'W10 Toothbrush',
    sellable: true,
    stockQuantity: 18,
    price: 1500,
    costPrice: 800,
  }
  const refusalOf = (run: () => unknown) => {
    try {
      run()
    } catch (error) {
      expect(error).toBeInstanceOf(ReportRefusal)
      return error as ReportRefusal
    }
    throw new Error('expected the lines to be refused')
  }

  it('prices each line from the item the server holds: its price, its cost of one item, the name', () => {
    const [line] = priceSoldLines([{ id: A, quantity: 2 }], new Map([[A, brush]]))

    expect(line).toEqual({
      id: A,
      name: 'W10 Toothbrush',
      quantity: 2,
      unitPrice: 1500,
      costPrice: 800,
    })
  })

  it('reads a price or a cost that was never set as 0', () => {
    const [line] = priceSoldLines(
      [{ id: A, quantity: 1 }],
      new Map([[A, { ...brush, price: null, costPrice: null }]])
    )

    expect(line).toMatchObject({ unitPrice: 0, costPrice: 0 })
  })

  it('accepts exactly what is in stock', () => {
    expect(priceSoldLines([{ id: A, quantity: 18 }], new Map([[A, brush]]))).toHaveLength(1)
  })

  it('refuses a line above the stock with a sentence that names the product, the stock and the ask (400)', () => {
    const refusal = refusalOf(() =>
      priceSoldLines([{ id: A, quantity: 20 }], new Map([[A, brush]]))
    )

    expect(refusal.status).toBe(400)
    expect(refusal.message).toBe('Not enough stock of "W10 Toothbrush": 18 available, 20 asked.')
  })

  it('says 0 available for a stock that went below zero before this fix', () => {
    const refusal = refusalOf(() =>
      priceSoldLines([{ id: A, quantity: 1 }], new Map([[A, { ...brush, stockQuantity: -4 }]]))
    )

    expect(refusal.message).toBe('Not enough stock of "W10 Toothbrush": 0 available, 1 asked.')
  })

  it('refuses a product that is not sold (a consumable) by its name, and one that is gone without a name', () => {
    const notSold = refusalOf(() =>
      priceSoldLines([{ id: A, quantity: 1 }], new Map([[A, { ...brush, sellable: false }]]))
    )
    expect(notSold.status).toBe(400)
    expect(notSold.message).toBe('The product "W10 Toothbrush" is no longer sold.')

    const gone = refusalOf(() => priceSoldLines([{ id: A, quantity: 1 }], new Map()))
    expect(gone.status).toBe(400)
    expect(gone.message).toBe(
      'A product in this report is no longer sold. Remove it and submit again.'
    )
  })

  it('stops at the first line that cannot be sold, in the order the report lists them', () => {
    const B = '3f2b9f8e-6d8c-4a3b-9a55-1d6f2f0f0a0b'
    const refusal = refusalOf(() =>
      priceSoldLines(
        [
          { id: B, quantity: 1 },
          { id: A, quantity: 99 },
        ],
        new Map([[A, brush]])
      )
    )

    expect(refusal.message).toContain('no longer sold')
  })
})

describe('retailTotalOf (Task 8.21-D1)', () => {
  it('is the sum of price times quantity over the lines, in pesewas', () => {
    expect(
      retailTotalOf([
        { unitPrice: 1500, quantity: 2 },
        { unitPrice: 1000, quantity: 3 },
      ])
    ).toBe(6000)
    expect(retailTotalOf([])).toBe(0)
  })
})
