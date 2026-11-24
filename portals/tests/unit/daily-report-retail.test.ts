/**
 * Task 8.21-D2 (P2-176) — the retail takings the daily report's till must include.
 *
 * A retail sale writes a `sales` row and an entry that puts the cash in the drawer, and no payment, so the
 * report's till (payments less refunds less expenses) left it out and the cash in the drawer could not be
 * declared. The server now expects payments − refunds − expenses + retail (the lines it prices itself, at
 * the item's own price, plus the totals of the legacy draft sales the submit finalises); these are the
 * browser's matching pieces, pure:
 *
 *  - `retailTakings`: the lines at the LIVE product list's prices plus the drafts' totals, or "not read" when
 *    a line cannot be priced (the list has not been read) and "no longer sold" when the list does not hold it
 *    (a figure that could not be read is never zero);
 *  - `linesToSend`: the picked lines less any a legacy draft sale already covers (the server takes stock for
 *    both, so a product would go out twice);
 *  - `cartLinesForReport`: the part of today's sales draft that goes to the report.
 */
import { describe, expect, it } from 'vitest'
import {
  cartLinesForReport,
  linesToSend,
  retailTakings,
} from '@/features/reports/lib/daily-report-retail'

const list = [
  { id: 'floss', price: 1000 },
  { id: 'gauze', price: 250 },
  { id: 'free-sample', price: null },
]

describe('retailTakings', () => {
  it('prices each line at the live list’s price and adds the legacy drafts’ totals', () => {
    const lines = [
      { id: 'floss', quantity: 3 },
      { id: 'gauze', quantity: 4 },
    ]

    expect(retailTakings({ lines, products: list, draftTotals: [700, 300] })).toEqual({
      status: 'ready',
      amount: 3 * 1000 + 4 * 250 + 700 + 300,
    })
  })

  it('a product with no price sells for nothing', () => {
    expect(
      retailTakings({
        lines: [{ id: 'free-sample', quantity: 5 }],
        products: list,
        draftTotals: [],
      })
    ).toEqual({ status: 'ready', amount: 0 })
  })

  it('with nothing to price the takings are the drafts’, whether or not the list has been read', () => {
    expect(retailTakings({ lines: [], products: undefined, draftTotals: [] })).toEqual({
      status: 'ready',
      amount: 0,
    })
    expect(retailTakings({ lines: [], products: undefined, draftTotals: [1200] })).toEqual({
      status: 'ready',
      amount: 1200,
    })
    expect(retailTakings({ lines: [], products: list, draftTotals: [] })).toEqual({
      status: 'ready',
      amount: 0,
    })
  })

  it('a line to price while the list has not been read is "not read", never zero', () => {
    expect(
      retailTakings({
        lines: [{ id: 'floss', quantity: 1 }],
        products: undefined,
        draftTotals: [700],
      })
    ).toEqual({ status: 'prices-unread' })
  })

  it('a line for a product the list no longer holds is "no longer sold", and names it', () => {
    expect(
      retailTakings({
        lines: [
          { id: 'floss', quantity: 1 },
          { id: 'gone', quantity: 2 },
          { id: 'gone-too', quantity: 1 },
        ],
        products: list,
        draftTotals: [],
      })
    ).toEqual({ status: 'no-longer-sold', productIds: ['gone', 'gone-too'] })
  })
})

describe('linesToSend', () => {
  it('drops a picked line whose product a legacy draft sale of the day already covers', () => {
    const picked = [
      { id: 'floss', quantity: 3 },
      { id: 'gauze', quantity: 1 },
    ]

    expect(linesToSend(picked, new Set(['floss']))).toEqual([{ id: 'gauze', quantity: 1 }])
  })

  it('keeps every line when no draft covers one', () => {
    const picked = [{ id: 'floss', quantity: 3 }]

    expect(linesToSend(picked, new Set())).toEqual(picked)
  })
})

describe('cartLinesForReport', () => {
  const cart = [
    { productId: 'floss', quantity: 3 },
    { productId: 'gone', quantity: 2 },
  ]

  it('leaves out a line whose product the list no longer holds', () => {
    expect(cartLinesForReport(cart, list)).toEqual([{ id: 'floss', quantity: 3 }])
  })

  it('hands over every line while the list has not been read (nothing says one is gone)', () => {
    expect(cartLinesForReport(cart, undefined)).toEqual([
      { id: 'floss', quantity: 3 },
      { id: 'gone', quantity: 2 },
    ])
  })

  it('hands over nothing for an empty draft', () => {
    expect(cartLinesForReport([], list)).toEqual([])
  })
})
