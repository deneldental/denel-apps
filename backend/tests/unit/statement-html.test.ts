/**
 * P2-21 — what the patient's account statement PDF says (Task 8.6 of the production walk's fix round).
 *
 * `renderStatementHtml` is given the lines `buildStatementLines` made and draws them: a Balance
 * column, an opening and a closing balance, totals that add up, and "Credit on account" beside
 * "Amount due now". It prints words a person reads ("Mobile Money", "Payment reversed"), never a
 * stored slug, and never a text staff typed. Pure and DB-free.
 */
import { describe, expect, it } from 'vitest'
import { renderStatementHtml, type StatementPdfInput } from '../../src/lib/statement-html'
import {
  buildStatementLines,
  type StatementInvoice,
  type StatementPayment,
  type StatementSource,
} from '../../src/lib/statement-lines'

const at = (time: string, day = '2026-11-10') =>
  new Date(`${day}T${time.length === 5 ? `${time}:00` : time}.000Z`)

const WINDOW = {
  from: new Date('2026-11-01T00:00:00.000Z'),
  to: new Date('2026-11-10T23:59:59.999Z'),
}

const invoice = (
  over: Partial<StatementInvoice> & Pick<StatementInvoice, 'id' | 'invoiceNumber'>
) =>
  ({
    type: 'one_time',
    status: 'issued',
    archived: false,
    amount: 0,
    issuedAt: null,
    createdAt: at('08:00', '2026-11-01'),
    planId: null,
    ...over,
  }) as StatementInvoice

const payment = (over: Partial<StatementPayment> & Pick<StatementPayment, 'id'>) =>
  ({
    paymentNumber: null,
    method: 'cash',
    status: 'posted',
    direction: 'incoming',
    partyType: 'patient',
    amount: 0,
    unallocatedAmount: 0,
    createdAt: at('08:00'),
    postedAt: null,
    reversedAt: null,
    ...over,
  }) as StatementPayment

/** The walk's patient: charges 600.00, received 680.00, reversed 80.00, closing 0.00. */
function walk(extra: Partial<StatementSource> = {}): StatementSource {
  return {
    invoices: [
      invoice({
        id: 'i3',
        invoiceNumber: 'INV-3',
        amount: 20000,
        issuedAt: at('17:50'),
        // The estimate's note, stored the old way: it must never reach the PDF.
        ...({ description: 'Anxious patient, offer sedation' } as object),
      }),
      invoice({ id: 'i4', invoiceNumber: 'INV-4', amount: 40000, issuedAt: at('18:30') }),
    ],
    invoiceLineNames: new Map([
      ['i3', ['Filling']],
      ['i4', ['Zirconia crown (Lab case LC-000001)']],
    ]),
    plans: new Map(),
    payments: [
      payment({
        id: 'p1',
        paymentNumber: 'PMT-1',
        amount: 10000,
        unallocatedAmount: 10000,
        createdAt: at('17:40'),
      }),
      payment({ id: 'p2', paymentNumber: 'PMT-2', amount: 12000, createdAt: at('18:05:00') }),
      payment({
        id: 'p3',
        paymentNumber: 'PMT-3',
        method: 'mobile_money',
        amount: 8000,
        status: 'reversed',
        createdAt: at('18:05:01'),
        reversedAt: at('18:15'),
      }),
      payment({ id: 'p4', paymentNumber: 'PMT-4', amount: 8000, createdAt: at('18:16') }),
      payment({ id: 'p5', paymentNumber: 'PMT-5', amount: 30000, createdAt: at('18:40:00') }),
      payment({
        id: 'p6',
        paymentNumber: 'PMT-6',
        method: 'wallet',
        amount: 10000,
        createdAt: at('18:40:01'),
      }),
    ],
    allocations: [
      { paymentId: 'p2', invoiceNumber: 'INV-3', amount: 12000 },
      { paymentId: 'p3', invoiceNumber: 'INV-3', amount: 8000 },
      { paymentId: 'p4', invoiceNumber: 'INV-3', amount: 8000 },
      { paymentId: 'p5', invoiceNumber: 'INV-4', amount: 30000 },
      { paymentId: 'p6', invoiceNumber: 'INV-4', amount: 10000 },
    ],
    creditNotes: [],
    walletTransactions: [],
    methodLabels: new Map([
      ['cash', 'Cash'],
      ['mobile_money', 'Mobile Money'],
      ['wallet', 'Wallet credit'],
    ]),
    ...extra,
  }
}

/** The figure beside a label in the totals block, as printed ("+GHS 600.00", "-GHS 680.00", "GHS 0.00"). */
function totalsRow(html: string, label: string): string | undefined {
  const match = html.match(new RegExp(`<span>${label}</span><span class="num[^"]*">([^<]*)</span>`))
  return match?.[1].replace('&minus;', '-')
}

function render(over: Partial<StatementPdfInput> = {}, source: StatementSource = walk()) {
  const lines = buildStatementLines(source, WINDOW)
  return renderStatementHtml({
    clinicName: 'Denel Dental',
    clinicPhone: '0302 000 000',
    clinicAddress: 'Accra',
    patientName: 'Ama Mensah',
    patientIdDisplay: '#FDM000001',
    fromDate: WINDOW.from,
    toDate: WINDOW.to,
    entries: lines.entries,
    opening: lines.opening,
    totals: lines.totals,
    amountDue: 0,
    creditOnAccount: 0,
    generatedAt: new Date('2026-11-11T09:00:00.000Z'),
    generatedByName: 'Reception',
    ...over,
  })
}

describe('renderStatementHtml', () => {
  it("has 'Mobile Money' not mobile_money, 'Payment reversed', Opening and Closing; not the note text; names escaped", () => {
    const source = walk({
      invoiceLineNames: new Map([
        ['i3', ['Filling <script>alert(1)</script>']],
        ['i4', ['Zirconia crown (Lab case LC-000001)']],
      ]),
    })

    const html = render(
      { patientName: '<b>Ama & "Kofi"</b>', clinicName: "Denel & Sons's" },
      source
    )

    expect(html).toContain('Mobile Money')
    expect(html).not.toContain('mobile_money')
    expect(html).toContain('Payment reversed')
    expect(html).toContain('Opening balance')
    expect(html).toContain('Closing balance')
    // The estimate's note is not a line of the invoice: it is not printed.
    expect(html).not.toContain('Anxious patient')
    // Everything a person typed is escaped.
    expect(html).toContain('&lt;b&gt;Ama &amp; &quot;Kofi&quot;&lt;/b&gt;')
    expect(html).not.toContain('<b>Ama')
    expect(html).toContain('Filling &lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain('<script>')
    expect(html).toContain('Denel &amp; Sons&#39;s')
  })

  it('draws the walk: the lines, a running balance, and totals that add up', () => {
    const html = render()

    // The columns, with the new one.
    expect(html).toMatch(/<th[^>]*>Date<\/th>/)
    expect(html).toMatch(/<th[^>]*>Description<\/th>/)
    expect(html).toMatch(/<th[^>]*>Amount<\/th>/)
    expect(html).toMatch(/<th[^>]*>Balance<\/th>/)

    // The lines, in words.
    for (const text of [
      'INV-3',
      'Filling',
      'Zirconia crown (Lab case LC-000001)',
      'PMT-1',
      'Cash, kept as credit on account',
      'Cash, for INV-3',
      'Mobile Money, for INV-3',
      'GHS 100.00 of your credit applied to INV-4',
    ]) {
      expect(html, text).toContain(text)
    }

    // The totals block: every figure the statement's own lines add up to.
    expect(totalsRow(html, 'Opening balance')).toBe('GHS 0.00')
    expect(totalsRow(html, 'Charges')).toBe('+GHS 600.00')
    expect(totalsRow(html, 'Payments received')).toBe('-GHS 680.00')
    expect(totalsRow(html, 'Payments reversed')).toBe('+GHS 80.00')
    expect(totalsRow(html, 'Refunds')).toBe('+GHS 0.00')
    expect(totalsRow(html, 'Credit notes')).toBe('-GHS 0.00')
    expect(totalsRow(html, 'Closing balance')).toBe('GHS 0.00')

    // The old totals added every "credit" row into one figure: 980.00 against 600.00 of charges.
    expect(html).not.toContain('Total payments')
    expect(html).not.toContain('980.00')
  })

  it('says "No balance due" and the credit on account when the patient owes nothing', () => {
    const html = render({ amountDue: 0, creditOnAccount: 0 })

    expect(html).toContain('No balance due')
    expect(html).toContain('Credit on account')
    expect(html).not.toContain('Amount due now')
  })

  it('shows the top-up as credit on account and a negative closing balance', () => {
    const topUp = walk()
    topUp.payments.push(
      payment({
        id: 'p7',
        paymentNumber: 'PMT-7',
        amount: 5000,
        unallocatedAmount: 5000,
        createdAt: at('19:00'),
      })
    )

    const html = render({ amountDue: 0, creditOnAccount: 5000 }, topUp)

    expect(totalsRow(html, 'Payments received')).toBe('-GHS 730.00')
    expect(totalsRow(html, 'Closing balance')).toBe('-GHS 50.00')
    expect(html).toMatch(/Credit on account<\/span>\s*<span class="value">GHS 50\.00</)
  })

  it('says what is owed now, from the invoices, beside the closing balance of the period', () => {
    const html = render({ amountDue: 12500, creditOnAccount: 0 })

    expect(html).toContain('Amount due now')
    expect(html).toContain('GHS 125.00')
    expect(html).not.toContain('No balance due')
  })

  it('names the period; with no start it says "All activity to <date>", never 1970', () => {
    const all = render({ fromDate: null, toDate: new Date('2026-11-12T10:00:00.000Z') })
    expect(all).toContain('All activity to 2026-11-12')
    expect(all).not.toContain('1970')

    const dated = render()
    expect(dated).toContain('2026-11-01 &ndash; 2026-11-10')
    expect(dated).not.toContain('All activity to')
  })

  it('a statement with no activity still shows the balance it started from', () => {
    const html = render(
      {
        entries: [],
        opening: 12000,
        totals: {
          charges: 0,
          received: 0,
          reversed: 0,
          refunds: 0,
          creditNotes: 0,
          adjustments: 0,
          closing: 12000,
        },
      },
      walk()
    )

    expect(html).toContain('No account activity during this period.')
    expect(totalsRow(html, 'Opening balance')).toBe('GHS 120.00')
    expect(totalsRow(html, 'Closing balance')).toBe('GHS 120.00')
  })

  it('shows a clinic adjustment only when there is one', () => {
    const none = render()
    expect(none).not.toContain('Credit adjusted by the clinic')

    const adjusted = walk({
      walletTransactions: [
        {
          id: 'w1',
          type: 'credit',
          amount: 1500,
          sourceType: 'adjustment',
          createdAt: at('19:30'),
        },
      ],
    })
    const html = render({}, adjusted)
    expect(totalsRow(html, 'Credit adjusted by the clinic')).toBe('-GHS 15.00')
    expect(html).toContain('Credit added by the clinic')
  })
})
