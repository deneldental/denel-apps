/**
 * P2-147 — what counts as work in the daily report form.
 *
 * The sheet used to call every opened form changed (the form loads its figures the moment it appears),
 * so an untouched sheet asked "Discard unsaved changes?". It now asks only when the person has put
 * something in that closing would lose. What the form starts as is not work: the figures it reads itself,
 * the day, and the products it fills in from the day's sales cart. Restock entries and a lab bill's
 * Record are saved by their own calls, so they are not inputs here at all.
 */
import { describe, expect, it } from 'vitest'
import { type DailyReportWork, dailyReportHasWork } from '@/features/reports/lib/daily-report-work'

/** The form the moment it opens, for today: nothing typed, one empty till row, nothing chosen, no reason box. */
const UNTOUCHED: DailyReportWork = {
  adminNote: '',
  reasonBoxShown: false,
  additionalNote: '',
  balances: [{ method: '', amount: '' }],
  selectedInventory: [],
  selectedProducts: [],
  preloadedProducts: [],
}

const work = (changes: Partial<DailyReportWork>) => dailyReportHasWork({ ...UNTOUCHED, ...changes })

describe('dailyReportHasWork', () => {
  it('an untouched form is not work', () => {
    expect(dailyReportHasWork(UNTOUCHED)).toBe(false)
  })

  describe('what the person types or chooses is work', () => {
    it('the reason a late report is late, while its box is shown', () => {
      expect(work({ adminNote: 'Internet outage', reasonBoxShown: true })).toBe(true)
    })

    it('the note about who the clinic owes', () => {
      expect(work({ additionalNote: 'Owes the lab GHS 400' })).toBe(true)
    })

    it('a payment method chosen for the till count', () => {
      expect(work({ balances: [{ method: 'cash', amount: '' }] })).toBe(true)
    })

    it('an amount typed for the till count, a zero included', () => {
      expect(work({ balances: [{ method: '', amount: '120.50' }] })).toBe(true)
      expect(work({ balances: [{ method: '', amount: '0' }] })).toBe(true)
    })

    it('a second till row with something in it', () => {
      expect(
        work({
          balances: [
            { method: '', amount: '' },
            { method: 'momo', amount: '' },
          ],
        })
      ).toBe(true)
    })

    it('an inventory item chosen', () => {
      expect(work({ selectedInventory: [{ id: 'inv-1', quantity: 2 }] })).toBe(true)
    })

    it('a product chosen that the sales cart did not put there', () => {
      expect(work({ selectedProducts: [{ id: 'prod-9', quantity: 1 }] })).toBe(true)
    })
  })

  // Task 8.20-C (the review's M5): the reason is asked only of an administrator closing a report for a past
  // day, and is sent only then. Typed and then hidden (the day moved back to today), it is not on the form
  // any more and would not be sent, so closing the sheet loses nothing the person can see.
  describe('a reason that is not shown is not work', () => {
    it('a reason typed, with its box no longer shown (the day is back to today, or not an administrator)', () => {
      expect(work({ adminNote: 'Internet outage', reasonBoxShown: false })).toBe(false)
    })

    it('the same reason is work again once the box is shown', () => {
      expect(work({ adminNote: 'Internet outage', reasonBoxShown: true })).toBe(true)
    })

    it('a shown box with nothing in it is nothing, spaces included', () => {
      expect(work({ adminNote: '', reasonBoxShown: true })).toBe(false)
      expect(work({ adminNote: '   ', reasonBoxShown: true })).toBe(false)
    })

    it('does not hide the rest of the form: other work still counts while the reason is hidden', () => {
      expect(
        work({
          adminNote: 'Internet outage',
          reasonBoxShown: false,
          additionalNote: 'Owes the lab',
        })
      ).toBe(true)
    })
  })

  describe('what the form starts as is not work', () => {
    it('blank rows added to the till count are nothing yet', () => {
      expect(
        work({
          balances: [
            { method: '', amount: '' },
            { method: '', amount: '' },
          ],
        })
      ).toBe(false)
    })

    it('a note of spaces says nothing', () => {
      expect(work({ adminNote: '   ', reasonBoxShown: true, additionalNote: ' ' })).toBe(false)
      expect(work({ balances: [{ method: '', amount: '  ' }] })).toBe(false)
    })

    it('the products the sales cart put in are not the person’s work, in any order', () => {
      const cart = [
        { id: 'prod-1', quantity: 3 },
        { id: 'prod-2', quantity: 1 },
      ]
      expect(work({ selectedProducts: cart, preloadedProducts: cart })).toBe(false)
      expect(work({ selectedProducts: [...cart].reverse(), preloadedProducts: cart })).toBe(false)
    })
  })

  describe('a change to what the sales cart put in is work', () => {
    const cart = [
      { id: 'prod-1', quantity: 3 },
      { id: 'prod-2', quantity: 1 },
    ]

    it('another product on top of the cart’s', () => {
      expect(
        work({
          selectedProducts: [...cart, { id: 'prod-9', quantity: 1 }],
          preloadedProducts: cart,
        })
      ).toBe(true)
    })

    it('a different quantity of a cart product', () => {
      expect(
        work({
          selectedProducts: [
            { id: 'prod-1', quantity: 4 },
            { id: 'prod-2', quantity: 1 },
          ],
          preloadedProducts: cart,
        })
      ).toBe(true)
    })

    it('a cart product taken out', () => {
      expect(work({ selectedProducts: [cart[0]], preloadedProducts: cart })).toBe(true)
    })

    it('a different product with the same number of products', () => {
      expect(
        work({
          selectedProducts: [
            { id: 'prod-1', quantity: 3 },
            { id: 'prod-7', quantity: 1 },
          ],
          preloadedProducts: cart,
        })
      ).toBe(true)
    })
  })

  it('work in any one place is enough, whatever else is untouched', () => {
    expect(
      work({
        adminNote: 'Late',
        reasonBoxShown: true,
        balances: [{ method: 'cash', amount: '10' }],
        selectedInventory: [{ id: 'inv-1', quantity: 1 }],
      })
    ).toBe(true)
  })
})
