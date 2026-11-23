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
