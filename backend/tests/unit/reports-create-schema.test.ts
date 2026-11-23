/**
 * Task 8.5 (P2-35, found on the way): `POST /api/reports` has to accept what the daily report form
 * really sends. The form's `balances` is an ARRAY of `{ method, amount }` (the shape the table's
 * column, the report detail page and the reports app all document), and a restock line taken from a
 * draft with no inventory item carries `inventoryId: null`. The route's schema was written for a
 * record of balances and an optional (never null) inventory id, and the route's tests sent `{}`: the
 * real payload answered 400 and the daily report could not be submitted at all.
 *
 * DB-free: only the schema is exercised. The route itself is pinned in
 * `integration/reports-create.test.ts`.
 */
import { describe, expect, it } from 'vitest'
import { createDailyReportSchema } from '../../src/routes/reports'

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
