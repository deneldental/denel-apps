/**
 * G04 — the decisions a payment receipt makes, shared by the on-screen slip and the printed one.
 * See project-docs/DENEL_FRAMADA_AUDIT_2026-10-25.md (G04) and step-10-handover.md.
 *
 * Two receipts print from the same data, so what they show about an invoice, a reversal and
 * untrusted text is decided once, here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  escapeHtml,
  formatReceiptDate,
  hasInvoiceTotals,
  methodStatusSuffix,
  receiptTotals,
  reversalBanner,
} from '@/shared/utils/receipt-display'

const invoiceAllocation = {
  invoiceNumber: 'INV-2026-000001',
  invoiceTotal: 50000,
  invoiceSubtotal: 50000,
  invoiceTaxTotal: 0,
}
/** What the server builds for a one-time payment: items, but no invoice behind them. */
const itemisedOnly = {
  invoiceNumber: '',
  invoiceTotal: null,
  invoiceSubtotal: null,
  invoiceTaxTotal: null,
}

describe('hasInvoiceTotals', () => {
  it('is true for a receipt of a real invoice', () => {
    expect(hasInvoiceTotals([invoiceAllocation])).toBe(true)
  })

  it('is false for an itemised one-time payment, which has no invoice to total', () => {
    expect(hasInvoiceTotals([itemisedOnly])).toBe(false)
  })

  it('is true when any one of several allocations is a real invoice', () => {
    expect(hasInvoiceTotals([itemisedOnly, invoiceAllocation])).toBe(true)
  })

  it('is true for an invoice that totals nothing, because there is still an invoice', () => {
    expect(hasInvoiceTotals([{ ...itemisedOnly, invoiceTotal: 0, invoiceSubtotal: 0 }])).toBe(true)
  })

  it.each([
    ['no allocations', []],
    ['nothing', undefined],
  ])('is false for %s', (_what, allocations) => {
    expect(hasInvoiceTotals(allocations)).toBe(false)
  })
})

describe('reversalBanner', () => {
  it('names a payment that has been reversed', () => {
    expect(reversalBanner('reversed')).toBe('REVERSED')
  })

  it('names a split of which some methods have been reversed', () => {
    expect(reversalBanner('partly_reversed')).toBe('PART REVERSED')
  })

  it.each([
    ['a payment still in force', 'posted'],
    ['an older server that does not say', undefined],
    ['something else', 'draft'],
  ])('says nothing for %s', (_what, status) => {
    expect(reversalBanner(status)).toBeNull()
  })
})

describe('methodStatusSuffix', () => {
  it('marks a method that has been reversed', () => {
    expect(methodStatusSuffix('reversed')).toBe(' (reversed)')
  })

  it.each([['posted'], [undefined], ['draft']])('marks nothing for %s', (status) => {
    expect(methodStatusSuffix(status)).toBe('')
  })
})

describe('escapeHtml', () => {
  it('turns the characters that make markup into plain text', () => {
    expect(escapeHtml(`<b onclick="x()">Tom & 'Jerry'</b>`)).toBe(
      '&lt;b onclick=&quot;x()&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/b&gt;'
    )
  })

  it('leaves ordinary text alone', () => {
    expect(escapeHtml('Scaling (Standard), Crown - paid in full')).toBe(
      'Scaling (Standard), Crown - paid in full'
    )
  })

  it('escapes an ampersand first, so an escape is not escaped twice', () => {
    expect(escapeHtml('&lt;')).toBe('&amp;lt;')
  })

  it('treats nothing as an empty string', () => {
    expect(escapeHtml(undefined)).toBe('')
    expect(escapeHtml(null)).toBe('')
  })
})

// Task 8.5 (P2-05): a receipt used to carry its date as the server's (or the browser's) locale TEXT and
// read it back with `new Date(text)`. A day-first text ("10/11/2026, 17:41:57") reads month-first for
// the days 1-12 (the wrong day) and is no date at all from the 13th. The server now sends ISO-8601 and
// every money document writes it the one way, in the clinic's zone, whatever the browser's language.
describe('formatReceiptDate', () => {
  afterEach(() => vi.useRealTimers())

  it('writes a payment’s own moment as 10 Nov 2026, 18:05 (24-hour, clinic time)', () => {
    expect(formatReceiptDate('2026-11-10T18:05:00Z')).toBe('10 Nov 2026, 18:05')
  })

  it('day 3 and day 13 print as dates, never swapped or raw', () => {
    expect(formatReceiptDate('2026-11-03T09:30:00.000Z')).toBe('3 Nov 2026, 09:30')
    expect(formatReceiptDate('2026-11-13T09:30:00.000Z')).toBe('13 Nov 2026, 09:30')
    expect(formatReceiptDate('2026-12-01T09:30:00.000Z')).toBe('1 Dec 2026, 09:30')
  })

  it('reads the instant, not the machine’s zone: an offset moves the clock, not the day', () => {
    // 23:30 at UTC-5 is 04:30 the next day in Accra (UTC).
    expect(formatReceiptDate('2026-11-10T23:30:00-05:00')).toBe('11 Nov 2026, 04:30')
  })

  it('markup comes back unchanged, to be escaped by whoever prints it', () => {
    expect(formatReceiptDate('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>')
    expect(formatReceiptDate('not a date')).toBe('not a date')
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty text', ''],
  ])('%s is now (fake timers)', (_what, value) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-01-01T09:30:00Z'))

    expect(formatReceiptDate(value)).toBe('1 Jan 2027, 09:30')
  })
})

// Task 8.22-B (P2-204): a receipt's Subtotal and Total ignored a discount (Subtotal GHS 550.00, Total GHS
// 550.00 beside PAID GHS 525.00). The rows are now worked out once, here, from the invoices' own figures,
// for the printed receipt and the on-screen slip alike: Subtotal - Discount + Surcharge + Taxes = Total.
describe('receiptTotals', () => {
  const figures = (subtotal: number | null, taxes: number | null, total: number | null) => ({
    invoiceNumber: 'INV-2026-000001',
    invoiceSubtotal: subtotal,
    invoiceTaxTotal: taxes,
    invoiceTotal: total,
  })

  it('takes the invoice’s own total, and the difference is the discount', () => {
    expect(receiptTotals([figures(55000, 0, 52500)])).toEqual({
      subtotal: 55000,
      taxes: 0,
      discount: 2500,
      surcharge: 0,
      total: 52500,
      ownTotals: true,
    })
  })

  it('an invoice with no discount has none, and its total is Subtotal + Taxes', () => {
    expect(receiptTotals([figures(25000, 3750, 28750)])).toEqual({
      subtotal: 25000,
      taxes: 3750,
      discount: 0,
      surcharge: 0,
      total: 28750,
      ownTotals: true,
    })
  })

  it('a total above Subtotal + Taxes is a surcharge, never a negative discount', () => {
    expect(receiptTotals([figures(50000, 0, 52500)])).toMatchObject({
      discount: 0,
      surcharge: 2500,
      total: 52500,
    })
  })

  it('adds the allocations up, each with its own discount', () => {
    expect(
      receiptTotals([figures(55000, 0, 52500), figures(30000, 0, 29000), figures(20000, 0, 20000)])
    ).toEqual({
      subtotal: 105000,
      taxes: 0,
      discount: 3500,
      surcharge: 0,
      total: 101500,
      ownTotals: true,
    })
  })

  it('falls back to Subtotal + Taxes when any allocation carries no total (an older receipt)', () => {
    expect(receiptTotals([figures(55000, 5000, null)])).toEqual({
      subtotal: 55000,
      taxes: 5000,
      discount: 0,
      surcharge: 0,
      total: 60000,
      ownTotals: false,
    })
    expect(receiptTotals([figures(55000, 0, 52500), figures(20000, 0, null)])).toMatchObject({
      discount: 0,
      total: 75000,
    })
  })

  it('does not invent a discount or a surcharge for an allocation with no subtotal', () => {
    expect(receiptTotals([figures(null, 0, 52500)])).toMatchObject({
      discount: 0,
      surcharge: 0,
      ownTotals: false,
    })
  })

  // Fix round 2 (M-4): the server sends `Number(inv.subtotal ?? 0)`, so an invoice that never stored a
  // subtotal arrives as 0, not null, beside a total above zero. That is "figures unknown", the same as a
  // null: read as figures it was a surcharge as large as the whole total ("Subtotal 0.00 / Surcharge 525.00").
  it('a subtotal of 0 beside a total above zero is unknown, like a null: no surcharge is invented', () => {
    expect(receiptTotals([figures(0, 0, 52500)])).toEqual({
      subtotal: 0,
      taxes: 0,
      discount: 0,
      surcharge: 0,
      total: 0,
      ownTotals: false,
    })
    // The older sum keeps its taxes, as it did for a null.
    expect(receiptTotals([figures(0, 2000, 52500)])).toMatchObject({
      surcharge: 0,
      total: 2000,
      ownTotals: false,
    })
    // "0 or less": there is no such thing as a negative subtotal either.
    expect(receiptTotals([figures(-100, 0, 52500)])).toMatchObject({
      discount: 0,
      surcharge: 0,
      ownTotals: false,
    })
  })

  // A null is unknown on its own, whatever the other figure is: a null subtotal beside a total of 0, or a null
  // total beside a subtotal of 0, is not caught by the "subtotal of 0 beside a total above zero" rule above.
  it('a missing subtotal or a missing total is unknown even when the other figure is 0', () => {
    expect(receiptTotals([figures(null, 0, 0)])).toMatchObject({ ownTotals: false })
    expect(receiptTotals([figures(0, 0, null)])).toMatchObject({ ownTotals: false })
  })

  it('one allocation of unknown figures makes the whole receipt unknown, as a null one does', () => {
    expect(receiptTotals([figures(55000, 0, 52500), figures(0, 0, 20000)])).toMatchObject({
      discount: 0,
      surcharge: 0,
      total: 55000,
      ownTotals: false,
    })
  })

  it('an invoice that totals nothing is still a real invoice, with figures of its own', () => {
    expect(receiptTotals([figures(0, 0, 0)])).toMatchObject({
      discount: 0,
      surcharge: 0,
      total: 0,
      ownTotals: true,
    })
  })

  // Fix round 2 (M-5): netted across the invoices, a discount on one and a surcharge on another cancelled
  // out (Discount 15.00 for a 25.00 discount and a 10.00 surcharge; equal and opposite ones printed
  // neither). Each invoice is now netted on its own and the rows are summed, so both show and still add up.
  it('nets each allocation on its own: a discount on one invoice and a surcharge on another both show', () => {
    expect(receiptTotals([figures(55000, 0, 52500), figures(20000, 0, 21000)])).toEqual({
      subtotal: 75000,
      taxes: 0,
      discount: 2500,
      surcharge: 1000,
      total: 73500,
      ownTotals: true,
    })
  })

  it('equal and opposite figures on two invoices are not erased', () => {
    expect(receiptTotals([figures(10000, 0, 9000), figures(10000, 0, 11000)])).toMatchObject({
      discount: 1000,
      surcharge: 1000,
      total: 20000,
    })
  })

  // An invoice's own header carries its discount and surcharge (`discount_total`, `surcharge_total`), and
  // `total = subtotal + surcharge - discount + tax` is a database rule. A caller that has them (the invoice
  // slip) passes them, and an invoice with BOTH is printed exactly instead of as its difference.
  describe('with the invoice’s own header figures', () => {
    const withHeader = (
      subtotal: number,
      taxes: number,
      total: number,
      discount: number | null,
      surcharge: number | null
    ) => ({
      ...figures(subtotal, taxes, total),
      invoiceDiscountTotal: discount,
      invoiceSurchargeTotal: surcharge,
    })

    it('uses them exactly, a discount and a surcharge on one invoice included', () => {
      expect(receiptTotals([withHeader(50000, 0, 47000, 5000, 2000)])).toEqual({
        subtotal: 50000,
        taxes: 0,
        discount: 5000,
        surcharge: 2000,
        total: 47000,
        ownTotals: true,
      })
    })

    it('uses them with taxes too: Subtotal - Discount + Surcharge + Taxes = Total', () => {
      expect(receiptTotals([withHeader(100000, 13500, 105500, 10000, 2000)])).toMatchObject({
        discount: 10000,
        surcharge: 2000,
        taxes: 13500,
        total: 105500,
      })
    })

    it('nets instead when the header figures do not make the invoice’s total', () => {
      // 500.00 - 50.00 + 20.00 is 470.00, not the 480.00 the invoice says.
      expect(receiptTotals([withHeader(50000, 0, 48000, 5000, 2000)])).toMatchObject({
        discount: 2000,
        surcharge: 0,
        total: 48000,
      })
    })

    it('nets instead when the header carries only one of the two figures', () => {
      expect(receiptTotals([withHeader(50000, 0, 47000, 5000, null)])).toMatchObject({
        discount: 3000,
        surcharge: 0,
      })
      expect(receiptTotals([withHeader(50000, 0, 47000, null, 2000)])).toMatchObject({
        discount: 3000,
        surcharge: 0,
      })
      expect(
        receiptTotals([{ ...figures(50000, 0, 47000), invoiceDiscountTotal: 5000 }])
      ).toMatchObject({ discount: 3000, surcharge: 0 })
    })

    it('does not use a negative header figure, even when the three make the total', () => {
      // -10.00 and -40.00 do add up to 470.00, but there is no such thing as a negative discount.
      expect(receiptTotals([withHeader(50000, 0, 47000, -1000, -4000)])).toMatchObject({
        discount: 3000,
        surcharge: 0,
      })
    })

    it('is per allocation: an invoice with a header and one without are summed', () => {
      expect(
        receiptTotals([withHeader(50000, 0, 47000, 5000, 2000), figures(20000, 0, 19000)])
      ).toEqual({
        subtotal: 70000,
        taxes: 0,
        discount: 6000,
        surcharge: 2000,
        total: 66000,
        ownTotals: true,
      })
    })
  })

  it('reads a missing tax figure as no tax, as it always did', () => {
    const noTaxFigure = { invoiceSubtotal: 55000, invoiceTotal: 52500 }

    expect(receiptTotals([noTaxFigure])).toMatchObject({ taxes: 0, discount: 2500, total: 52500 })
  })

  it.each([
    [[figures(55000, 0, 52500)]],
    [[figures(100000, 13500, 103500)]],
    [[figures(50000, 0, 52500)]],
    [[figures(55000, 0, 52500), figures(30000, 0, 29000)]],
    [[figures(55000, 5000, null)]],
    [[figures(0, 0, 0)]],
    // Figures that do not even come from one invoice still read as a sum.
    [[figures(10000, 2000, 99999)]],
    // Fix round 2: a discount on one invoice and a surcharge on another, figures that are unknown, and an
    // invoice's own header figures (consistent, and not).
    [[figures(55000, 0, 52500), figures(20000, 0, 21000)]],
    [[figures(0, 0, 52500)]],
    [[figures(55000, 0, 52500), figures(0, 0, 20000)]],
    [[{ ...figures(50000, 0, 47000), invoiceDiscountTotal: 5000, invoiceSurchargeTotal: 2000 }]],
    [[{ ...figures(50000, 0, 48000), invoiceDiscountTotal: 5000, invoiceSurchargeTotal: 2000 }]],
  ])('always adds up: Subtotal - Discount + Surcharge + Taxes = Total (%#)', (allocations) => {
    const t = receiptTotals(allocations)
    expect(t.subtotal - t.discount + t.surcharge + t.taxes).toBe(t.total)
  })

  // An invoice is one or the other (its difference is netted); only a receipt of SEVERAL invoices, or an
  // invoice's own header figures, can show both.
  it.each([
    [figures(55000, 0, 52500)],
    [figures(50000, 0, 52500)],
    [figures(100000, 13500, 103500)],
    [figures(10000, 2000, 99999)],
    [figures(0, 0, 52500)],
  ])('one invoice without header figures has a discount or a surcharge, never both (%#)', (a) => {
    const t = receiptTotals([a])
    expect(t.discount === 0 || t.surcharge === 0).toBe(true)
  })

  it('has nothing to total for no allocations', () => {
    expect(receiptTotals(undefined)).toEqual({
      subtotal: 0,
      taxes: 0,
      discount: 0,
      surcharge: 0,
      total: 0,
      ownTotals: false,
    })
    expect(receiptTotals([])).toMatchObject({
      discount: 0,
      surcharge: 0,
      total: 0,
      ownTotals: false,
    })
  })
})
