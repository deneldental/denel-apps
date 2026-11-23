/**
 * P2-21 — the patient's account statement adds up (Task 8.6 of the production walk's fix round).
 *
 * The old statement staged every payment row, every wallet row and every invoice, gave all three
 * a sign by guesswork and added the "credits" up: the walk's patient was shown GHS 980.00 of
 * credits against GHS 600.00 of charges and "No balance due". `buildStatementLines` is a net-position
 * statement: one line per money movement, positive = the patient owes, `effect` = signed pesewas, a
 * running balance from an opening balance, and totals that add up.
 *
 * Pure and DB-free (model: receipt-allocations.test.ts). The same walk, run through the real services
 * against a real database, is `integration/patient-statement-reconciliation.test.ts`.
 *
 * The walk (10 Nov 2026, times illustrative): cash 100.00 kept as credit; INV-3 Filling 200.00;
 * cash 120.00 and Mobile Money 80.00 towards it; the Mobile Money payment reversed; cash 80.00;
 * INV-4 Zirconia crown 400.00; cash 300.00 towards it and 100.00 of the patient's own credit.
 */
import { describe, expect, it } from 'vitest'
import {
  buildStatementLines,
  type StatementCreditNote,
  type StatementInvoice,
  type StatementPayment,
  type StatementSource,
  type StatementWalletRow,
} from '../../src/lib/statement-lines'

/** A moment on 10 Nov 2026 (UTC, the clinic's zone). */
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

const walletRow = (over: Partial<StatementWalletRow> & Pick<StatementWalletRow, 'id'>) =>
  ({
    type: 'credit',
    amount: 0,
    sourceType: 'payment',
    createdAt: at('08:00'),
    ...over,
  }) as StatementWalletRow

const creditNote = (over: Partial<StatementCreditNote> & Pick<StatementCreditNote, 'id'>) =>
  ({
    creditNoteNumber: 'CN-1',
    invoiceId: 'i3',
    status: 'posted',
    amount: 0,
    postedAt: at('08:00'),
    createdAt: at('08:00'),
    ...over,
  }) as StatementCreditNote

const LABELS = new Map([
  ['cash', 'Cash'],
  ['mobile_money', 'Mobile Money'],
  // The name an administrator gave it in Settings: not its slug in title case ("Card Pos").
  ['card_pos', 'Card / POS'],
  ['wallet', 'Wallet credit'],
])

const source = (over: Partial<StatementSource> = {}): StatementSource => ({
  invoices: [],
  invoiceLineNames: new Map(),
  plans: new Map(),
  payments: [],
  allocations: [],
  creditNotes: [],
  walletTransactions: [],
  methodLabels: LABELS,
  ...over,
})

/** The walk's patient, before the top-up. */
function walk(): StatementSource {
  return source({
    invoices: [
      invoice({ id: 'i3', invoiceNumber: 'INV-3', amount: 20000, issuedAt: at('17:50') }),
      invoice({ id: 'i4', invoiceNumber: 'INV-4', amount: 40000, issuedAt: at('18:30') }),
    ],
    invoiceLineNames: new Map([
      ['i3', ['Filling']],
      ['i4', ['Zirconia crown (Lab case LC-000001)']],
    ]),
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
    // The wallet's own mirror of the payments above: it must not be counted again.
    walletTransactions: [
      walletRow({
        id: 'w1',
        type: 'credit',
        amount: 10000,
        sourceType: 'payment',
        createdAt: at('17:40'),
      }),
      walletRow({
        id: 'w2',
        type: 'debit',
        amount: 10000,
        sourceType: 'payment',
        createdAt: at('18:40:01'),
      }),
    ],
  })
}

/** kind, reference, effect, balance after: the lines a patient reads. */
const shape = (entries: ReturnType<typeof buildStatementLines>['entries']) =>
  entries.map((e) => [e.kind, e.reference, e.effect, e.balanceAfter])

describe('buildStatementLines', () => {
  it('the acceptance rows give the exact lines, effects, running balance and totals — both variants', () => {
    // Variant 1: statement generated before the top-up.
    const first = buildStatementLines(walk(), WINDOW)

    expect(first.opening).toBe(0)
    expect(shape(first.entries)).toEqual([
      ['payment', 'PMT-1', -10000, -10000],
      ['charge', 'INV-3', 20000, 10000],
      ['payment', 'PMT-2', -12000, -2000],
      ['payment', 'PMT-3', -8000, -10000],
      ['payment_reversed', 'PMT-3', 8000, -2000],
      ['payment', 'PMT-4', -8000, -10000],
      ['charge', 'INV-4', 40000, 30000],
      ['payment', 'PMT-5', -30000, 0],
      ['credit_applied', 'PMT-6', 0, 0],
    ])
    expect(first.entries.map((e) => e.type)).toEqual([
      'Payment received',
      'Invoice',
      'Payment received',
      'Payment received',
      'Payment reversed',
      'Payment received',
      'Invoice',
      'Payment received',
      'Credit applied',
    ])
    expect(first.entries.map((e) => e.description)).toEqual([
      'Cash, kept as credit on account',
      'Filling',
      'Cash, for INV-3',
      'Mobile Money, for INV-3',
      'Mobile Money',
      'Cash, for INV-3',
      'Zirconia crown (Lab case LC-000001)',
      'Cash, for INV-4',
      'GHS 100.00 of your credit applied to INV-4',
    ])
    expect(first.entries.map((e) => e.at)).toEqual([
      '2026-11-10T17:40:00.000Z',
      '2026-11-10T17:50:00.000Z',
      '2026-11-10T18:05:00.000Z',
      '2026-11-10T18:05:01.000Z',
      '2026-11-10T18:15:00.000Z',
      '2026-11-10T18:16:00.000Z',
      '2026-11-10T18:30:00.000Z',
      '2026-11-10T18:40:00.000Z',
      '2026-11-10T18:40:01.000Z',
    ])
    expect(first.totals).toEqual({
      charges: 60000,
      received: 68000,
      reversed: 8000,
      refunds: 0,
      creditNotes: 0,
      adjustments: 0,
      closing: 0,
    })

    // Variant 2: the 50.00 top-up (cash, kept as credit) is on the statement too.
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
    topUp.walletTransactions.push(
      walletRow({
        id: 'w3',
        type: 'credit',
        amount: 5000,
        sourceType: 'payment',
        createdAt: at('19:00'),
      })
    )
    const second = buildStatementLines(topUp, WINDOW)

    expect(shape(second.entries).at(-1)).toEqual(['payment', 'PMT-7', -5000, -5000])
    expect(second.entries.at(-1)?.description).toBe('Cash, kept as credit on account')
    expect(second.totals).toEqual({
      charges: 60000,
      received: 73000,
      reversed: 8000,
      refunds: 0,
      creditNotes: 0,
      adjustments: 0,
      closing: -5000,
    })
  })

  it('adds up the same way once the check-in fee is an invoice and a payment (Task 8.1)', () => {
    const src = walk()
    src.invoices.push(
      invoice({ id: 'i2', invoiceNumber: 'INV-2', amount: 10000, issuedAt: at('17:30') })
    )
    src.invoiceLineNames.set('i2', ['Consultation'])
    src.payments.push(
      payment({ id: 'p0', paymentNumber: 'PMT-0', amount: 10000, createdAt: at('17:31') })
    )
    src.allocations.push({ paymentId: 'p0', invoiceNumber: 'INV-2', amount: 10000 })

    const result = buildStatementLines(src, WINDOW)

    expect(shape(result.entries).slice(0, 2)).toEqual([
      ['charge', 'INV-2', 10000, 10000],
      ['payment', 'PMT-0', -10000, 0],
    ])
    expect(result.totals).toEqual({
      charges: 70000,
      received: 78000,
      reversed: 8000,
      refunds: 0,
      creditNotes: 0,
      adjustments: 0,
      closing: 0,
    })
  })

  it('totals add up: closing = opening + charges - received + reversed + refunds - credit notes + adjustments', () => {
    const src = walk()
    src.payments.push(
      payment({
        id: 'r1',
        paymentNumber: 'PMT-R',
        direction: 'outgoing',
        amount: 2500,
        createdAt: at('19:10'),
      })
    )
    src.creditNotes.push(
      creditNote({
        id: 'c1',
        creditNoteNumber: 'CN-1',
        invoiceId: 'i4',
        amount: 4000,
        postedAt: at('19:20'),
      })
    )
    src.walletTransactions.push(
      walletRow({
        id: 'w9',
        type: 'credit',
        amount: 1500,
        sourceType: 'adjustment',
        createdAt: at('19:30'),
      })
    )

    const { opening, totals, entries } = buildStatementLines(src, WINDOW)

    expect(totals.closing).toBe(
      opening +
        totals.charges -
        totals.received +
        totals.reversed +
        totals.refunds -
        totals.creditNotes +
        totals.adjustments
    )
    expect(totals.closing).toBe(entries.at(-1)?.balanceAfter)
    expect(totals.closing).toBe(2500 - 4000 - 1500)
  })

  it('a reversal gives two lines', () => {
    const src = source({
      invoices: [
        invoice({ id: 'i3', invoiceNumber: 'INV-3', amount: 20000, issuedAt: at('09:00') }),
      ],
      invoiceLineNames: new Map([['i3', ['Filling']]]),
      payments: [
        payment({
          id: 'p3',
          paymentNumber: 'PMT-3',
          method: 'mobile_money',
          amount: 8000,
          status: 'reversed',
          createdAt: at('10:00'),
          reversedAt: at('10:20'),
        }),
      ],
      allocations: [{ paymentId: 'p3', invoiceNumber: 'INV-3', amount: 8000 }],
    })

    const { entries, totals } = buildStatementLines(src, WINDOW)

    const mine = entries.filter((e) => e.reference === 'PMT-3')
    expect(mine.map((e) => [e.kind, e.type, e.effect, e.at])).toEqual([
      ['payment', 'Payment received', -8000, '2026-11-10T10:00:00.000Z'],
      ['payment_reversed', 'Payment reversed', 8000, '2026-11-10T10:20:00.000Z'],
    ])
    // The reversal says what was reversed and nothing about why: the reason is staff's.
    expect(mine[1].description).toBe('Mobile Money')
    expect(totals.received).toBe(8000)
    expect(totals.reversed).toBe(8000)
    expect(totals.closing).toBe(20000)
  })

  it('a wallet-method payment has effect 0 and is in no total', () => {
    const src = source({
      invoices: [
        invoice({ id: 'i4', invoiceNumber: 'INV-4', amount: 40000, issuedAt: at('09:00') }),
      ],
      invoiceLineNames: new Map([['i4', ['Crown']]]),
      payments: [
        payment({
          id: 'p6',
          paymentNumber: 'PMT-6',
          method: 'wallet',
          amount: 10000,
          createdAt: at('10:00'),
        }),
      ],
      allocations: [{ paymentId: 'p6', invoiceNumber: 'INV-4', amount: 10000 }],
    })

    const { entries, totals } = buildStatementLines(src, WINDOW)

    const note = entries.find((e) => e.reference === 'PMT-6')
    expect(note).toMatchObject({
      kind: 'credit_applied',
      effect: 0,
      description: 'GHS 100.00 of your credit applied to INV-4',
      balanceAfter: 40000,
    })
    // Not received money (it was counted when it came in), so it is in no total.
    expect(totals).toEqual({
      charges: 40000,
      received: 0,
      reversed: 0,
      refunds: 0,
      creditNotes: 0,
      adjustments: 0,
      closing: 40000,
    })
  })

  it('a reversed wallet-method payment is two notes, still with effect 0 and in no total', () => {
    const src = source({
      payments: [
        payment({
          id: 'p6',
          paymentNumber: 'PMT-6',
          method: 'wallet',
          amount: 10000,
          status: 'reversed',
          createdAt: at('10:00'),
          reversedAt: at('10:30'),
        }),
      ],
      allocations: [{ paymentId: 'p6', invoiceNumber: 'INV-4', amount: 10000 }],
    })

    const { entries, totals } = buildStatementLines(src, WINDOW)

    expect(entries.map((e) => [e.kind, e.effect, e.balanceAfter])).toEqual([
      ['credit_applied', 0, 0],
      ['credit_reversed', 0, 0],
    ])
    expect(totals.received).toBe(0)
    expect(totals.reversed).toBe(0)
    expect(totals.closing).toBe(0)
  })

  it('wallet rows of payment / refund / credit_note / invoice_charge never appear; adjustment does', () => {
    const src = source({
      walletTransactions: [
        walletRow({
          id: 'w1',
          type: 'credit',
          amount: 10000,
          sourceType: 'payment',
          createdAt: at('09:00'),
        }),
        walletRow({
          id: 'w2',
          type: 'debit',
          amount: 3000,
          sourceType: 'refund',
          createdAt: at('09:10'),
        }),
        walletRow({
          id: 'w3',
          type: 'credit',
          amount: 4000,
          sourceType: 'credit_note',
          createdAt: at('09:20'),
        }),
        walletRow({
          id: 'w4',
          type: 'debit',
          amount: 5000,
          sourceType: 'invoice_charge',
          createdAt: at('09:30'),
        }),
        walletRow({
          id: 'w5',
          type: 'credit',
          amount: 2000,
          sourceType: 'adjustment',
          createdAt: at('09:40'),
        }),
        walletRow({
          id: 'w6',
          type: 'debit',
          amount: 500,
          sourceType: 'adjustment',
          createdAt: at('09:50'),
        }),
      ],
    })

    const { entries, totals } = buildStatementLines(src, WINDOW)

    expect(entries.map((e) => [e.kind, e.type, e.description, e.effect, e.balanceAfter])).toEqual([
      ['adjustment', 'Account credit', 'Credit added by the clinic', -2000, -2000],
      ['adjustment', 'Account credit', 'Credit removed by the clinic', 500, -1500],
    ])
    // Its own line in the totals, so the printed totals still add up to the closing balance.
    expect(totals.adjustments).toBe(-1500)
    expect(totals.closing).toBe(-1500)
  })

  it('a draft payment is absent', () => {
    const src = source({
      payments: [
        payment({
          id: 'd1',
          paymentNumber: 'PMT-D1',
          status: 'draft',
          amount: 7000,
          createdAt: at('09:00'),
        }),
        payment({
          id: 'd2',
          paymentNumber: 'PMT-D2',
          status: 'draft',
          direction: 'outgoing',
          amount: 3000,
          createdAt: at('09:10'),
        }),
        payment({
          id: 'd3',
          paymentNumber: 'PMT-D3',
          status: 'draft',
          method: 'wallet',
          amount: 1000,
          createdAt: at('09:20'),
        }),
      ],
    })

    const { entries, totals } = buildStatementLines(src, WINDOW)

    expect(entries).toEqual([])
    expect(totals.closing).toBe(0)
  })

  it('a refund adds, a credit note subtracts', () => {
    const src = source({
      invoices: [
        invoice({ id: 'i3', invoiceNumber: 'INV-3', amount: 20000, issuedAt: at('09:00') }),
        invoice({
          id: 'i5',
          invoiceNumber: 'INV-5',
          amount: 9000,
          status: 'written_off',
          issuedAt: at('09:01'),
        }),
      ],
      invoiceLineNames: new Map([['i3', ['Filling']]]),
      payments: [
        payment({
          id: 'r1',
          paymentNumber: 'PMT-R1',
          direction: 'outgoing',
          amount: 2500,
          createdAt: at('10:00'),
        }),
        // A supplier's payment and a refund that never posted are not the patient's.
        payment({
          id: 'r2',
          paymentNumber: 'PMT-R2',
          direction: 'outgoing',
          partyType: 'supplier',
          amount: 99900,
          createdAt: at('10:05'),
        }),
        payment({
          id: 'r3',
          paymentNumber: 'PMT-R3',
          direction: 'outgoing',
          status: 'reversed',
          amount: 1100,
          createdAt: at('10:06'),
        }),
      ],
      creditNotes: [
        creditNote({
          id: 'c1',
          creditNoteNumber: 'CN-1',
          invoiceId: 'i3',
          amount: 4000,
          postedAt: at('11:00'),
        }),
        creditNote({
          id: 'c2',
          creditNoteNumber: 'CN-2',
          invoiceId: 'i3',
          status: 'draft',
          amount: 1000,
        }),
        creditNote({
          id: 'c3',
          creditNoteNumber: 'CN-3',
          invoiceId: 'i3',
          status: 'void',
          amount: 1200,
        }),
        // Against an invoice the statement leaves out (a write-off): the note goes with it.
        creditNote({
          id: 'c4',
          creditNoteNumber: 'CN-4',
          invoiceId: 'i5',
          amount: 9000,
          postedAt: at('11:05'),
        }),
      ],
    })

    const { entries, totals } = buildStatementLines(src, WINDOW)

    expect(shape(entries)).toEqual([
      ['charge', 'INV-3', 20000, 20000],
      ['refund', 'PMT-R1', 2500, 22500],
      ['credit_note', 'CN-1', -4000, 18500],
    ])
    expect(entries[1]).toMatchObject({ type: 'Refund', description: 'Cash' })
    expect(entries[2]).toMatchObject({ type: 'Credit note', description: 'Credit against INV-3' })
    expect(totals).toMatchObject({ refunds: 2500, creditNotes: 4000, closing: 18500 })
  })

  it('leaves out a draft, void, written-off or archived invoice, and dates a charge at its issue', () => {
    const src = source({
      invoices: [
        invoice({
          id: 'a',
          invoiceNumber: 'INV-A',
          amount: 1000,
          status: 'draft',
          createdAt: at('08:00'),
        }),
        invoice({
          id: 'b',
          invoiceNumber: 'INV-B',
          amount: 2000,
          status: 'void',
          createdAt: at('08:01'),
        }),
        invoice({
          id: 'c',
          invoiceNumber: 'INV-C',
          amount: 3000,
          status: 'written_off',
          createdAt: at('08:02'),
        }),
        invoice({
          id: 'd',
          invoiceNumber: 'INV-D',
          amount: 4000,
          archived: true,
          createdAt: at('08:03'),
        }),
        invoice({
          id: 'e',
          invoiceNumber: 'INV-E',
          amount: 5000,
          status: 'partially_paid',
          createdAt: at('08:04'),
          issuedAt: at('12:00'),
        }),
        invoice({
          id: 'f',
          invoiceNumber: 'INV-F',
          amount: 6000,
          status: 'paid',
          createdAt: at('13:00'),
        }),
      ],
    })

    const { entries } = buildStatementLines(src, WINDOW)

    // Issued at noon (not created at 08:04); an invoice that was never stamped with an issue time
    // is dated at its creation.
    expect(entries.map((e) => [e.reference, e.at])).toEqual([
      ['INV-E', '2026-11-10T12:00:00.000Z'],
      ['INV-F', '2026-11-10T13:00:00.000Z'],
    ])
  })

  it('opening = the sum before the window', () => {
    // 18:10 to 18:30:30: the first four lines are before it, the 18:40 ones after it.
    const result = buildStatementLines(walk(), { from: at('18:10'), to: at('18:30:30') })

    expect(result.opening).toBe(-10000)
    expect(shape(result.entries)).toEqual([
      ['payment_reversed', 'PMT-3', 8000, -2000],
      ['payment', 'PMT-4', -8000, -10000],
      ['charge', 'INV-4', 40000, 30000],
    ])
    // What happened after the window is not in the closing balance.
    expect(result.totals).toEqual({
      charges: 40000,
      received: 8000,
      reversed: 8000,
      refunds: 0,
      creditNotes: 0,
      adjustments: 0,
      closing: 30000,
    })
  })

  it('counts a line exactly at the start or the end of the window as inside it', () => {
    const result = buildStatementLines(walk(), { from: at('18:15'), to: at('18:16') })

    expect(shape(result.entries)).toEqual([
      ['payment_reversed', 'PMT-3', 8000, -2000],
      ['payment', 'PMT-4', -8000, -10000],
    ])
    expect(result.opening).toBe(-10000)
  })

  it('a window with nothing in it still shows where the account stood', () => {
    const result = buildStatementLines(walk(), {
      from: new Date('2026-12-01T00:00:00.000Z'),
      to: new Date('2026-12-02T00:00:00.000Z'),
    })

    expect(result.entries).toEqual([])
    expect(result.opening).toBe(0)
    expect(result.totals.closing).toBe(0)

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
    const later = buildStatementLines(topUp, {
      from: new Date('2026-12-01T00:00:00.000Z'),
      to: new Date('2026-12-02T00:00:00.000Z'),
    })
    expect(later.opening).toBe(-5000)
    expect(later.totals.closing).toBe(-5000)
  })

  it('the method label comes from the lookup, with a fallback for an unknown slug', () => {
    const src = source({
      payments: [
        payment({
          id: 'p1',
          paymentNumber: 'PMT-1',
          method: 'mobile_money',
          amount: 1000,
          createdAt: at('09:00'),
        }),
        payment({
          id: 'p2',
          paymentNumber: 'PMT-2',
          method: 'hubtel_pos',
          amount: 2000,
          createdAt: at('09:10'),
        }),
        payment({
          id: 'p3',
          paymentNumber: 'PMT-3',
          method: 'bank_transfer',
          amount: 3000,
          createdAt: at('09:20'),
        }),
        payment({
          id: 'p4',
          paymentNumber: 'PMT-4',
          method: 'card_pos',
          amount: 4000,
          createdAt: at('09:30'),
        }),
      ],
    })

    const { entries } = buildStatementLines(src, WINDOW)

    expect(entries.map((e) => e.description)).toEqual([
      'Mobile Money',
      // No row in the lookup for it: its slug in title case, never the slug as stored.
      'Hubtel Pos',
      'Bank Transfer',
      // The lookup's own name, which is not what its slug would be in title case.
      'Card / POS',
    ])
    expect(JSON.stringify(entries)).not.toContain('mobile_money')
    expect(JSON.stringify(entries)).not.toContain('hubtel_pos')
    expect(JSON.stringify(entries)).not.toContain('card_pos')
  })

  it('says what a payment was for: the invoices, and the part that stayed as credit', () => {
    const src = source({
      payments: [
        payment({
          id: 'p1',
          paymentNumber: 'PMT-1',
          amount: 30000,
          unallocatedAmount: 2000,
          createdAt: at('09:00'),
        }),
        // Old payments that name no invoice and kept nothing as credit say only how they were paid.
        payment({ id: 'p2', paymentNumber: 'PMT-2', amount: 5000, createdAt: at('09:10') }),
      ],
      allocations: [
        { paymentId: 'p1', invoiceNumber: 'INV-1', amount: 10000 },
        { paymentId: 'p1', invoiceNumber: 'INV-2', amount: 18000 },
        { paymentId: 'p1', invoiceNumber: 'INV-1', amount: 0 },
      ],
    })

    const { entries } = buildStatementLines(src, WINDOW)

    expect(entries.map((e) => e.description)).toEqual([
      'Cash, for INV-1, INV-2, with GHS 20.00 kept as credit on account',
      'Cash',
    ])
  })

  it('an invoice whose description is a note prints its lines', () => {
    const noted = invoice({
      id: 'n1',
      invoiceNumber: 'INV-N1',
      amount: 25000,
      issuedAt: at('09:00'),
      // The estimate's note, as the old code stored it. The builder is not even given the field.
      ...({ description: 'Anxious patient, offer sedation', internalNote: 'secret' } as object),
    })
    const src = source({
      invoices: [
        noted,
        invoice({ id: 'n2', invoiceNumber: 'INV-N2', amount: 100, issuedAt: at('09:10') }),
        invoice({
          id: 'pl',
          invoiceNumber: 'INV-PL',
          type: 'plan_total',
          planId: 'plan-1',
          amount: 100000,
          issuedAt: at('09:20'),
        }),
        invoice({
          id: 'pl2',
          invoiceNumber: 'INV-PL2',
          type: 'plan_total',
          planId: 'missing',
          amount: 200,
          issuedAt: at('09:30'),
        }),
        invoice({
          id: 'pl3',
          invoiceNumber: 'INV-PL3',
          type: 'plan_total',
          planId: 'missing',
          amount: 300,
          issuedAt: at('09:40'),
        }),
      ],
      invoiceLineNames: new Map([
        // Distinct names, in line order.
        ['n1', ['Filling', 'Filling', 'Scaling', '  ', 'Filling']],
        ['pl', ['Crown']],
        ['pl3', ['Bridge']],
      ]),
      plans: new Map([['plan-1', { numberOfInstallments: 4, amountPerInstallment: 25000 }]]),
    })

    const { entries } = buildStatementLines(src, WINDOW)
    const text = new Map(entries.map((e) => [e.reference, e.description]))

    expect(text.get('INV-N1')).toBe('Filling, Scaling')
    // No lines at all: its number, never a text somebody typed.
    expect(text.get('INV-N2')).toBe('Invoice INV-N2')
    expect(text.get('INV-PL')).toBe('Treatment plan total — 4 installments of GHS 250.00')
    expect(text.get('INV-PL2')).toBe('Treatment plan total (INV-PL2)')
    expect(text.get('INV-PL3')).toBe('Bridge')
    expect(JSON.stringify(entries)).not.toContain('Anxious patient')
    expect(JSON.stringify(entries)).not.toContain('secret')
  })

  it("a payment's own description is never printed", () => {
    const typed = '[Ledger Adjustment by Akua] patient said keep this off her bill'
    const src = source({
      invoices: [
        invoice({ id: 'i3', invoiceNumber: 'INV-3', amount: 20000, issuedAt: at('09:00') }),
      ],
      payments: [
        payment({
          id: 'p1',
          paymentNumber: 'PMT-1',
          amount: 5000,
          createdAt: at('10:00'),
          ...({ description: typed } as object),
        }),
        payment({
          id: 'p2',
          paymentNumber: 'PMT-2',
          direction: 'outgoing',
          amount: 1000,
          createdAt: at('10:05'),
          ...({ description: typed } as object),
        }),
        payment({
          id: 'p3',
          paymentNumber: 'PMT-3',
          method: 'wallet',
          amount: 1000,
          createdAt: at('10:06'),
          ...({ description: typed } as object),
        }),
      ],
      creditNotes: [
        creditNote({
          id: 'c1',
          creditNoteNumber: 'CN-1',
          invoiceId: 'i3',
          amount: 1000,
          postedAt: at('10:10'),
          ...({ reason: 'goodwill', reasonNotes: typed } as object),
        }),
      ],
      walletTransactions: [
        walletRow({
          id: 'w1',
          type: 'credit',
          amount: 700,
          sourceType: 'adjustment',
          createdAt: at('10:20'),
          ...({ description: typed } as object),
        }),
      ],
    })

    const result = buildStatementLines(src, WINDOW)

    expect(result.entries.length).toBe(6)
    expect(JSON.stringify(result)).not.toContain('Ledger Adjustment')
    expect(JSON.stringify(result)).not.toContain('keep this off')
  })

  it('a payment is dated when it was posted: after the invoice it paid, though created in the same transaction', () => {
    // The check-in fee and the estimate confirm create the payment in the transaction that issues its
    // invoice. The row's creation time is that transaction's start, a moment BEFORE the invoice's issue
    // (the owner's own INV-2026-00001: payment created 17:00:51.901, invoice issued 17:00:52.061), so
    // dated at its creation the payment would be printed above the invoice it pays.
    const src = source({
      invoices: [
        invoice({ id: 'i1', invoiceNumber: 'INV-1', amount: 25000, issuedAt: at('17:00:52') }),
      ],
      payments: [
        payment({
          id: 'p1',
          paymentNumber: 'PMT-1',
          amount: 25000,
          createdAt: at('17:00:51'),
          postedAt: at('17:00:53'),
        }),
        payment({
          id: 'p2',
          paymentNumber: 'PMT-2',
          method: 'wallet',
          amount: 1000,
          createdAt: at('17:00:51'),
          postedAt: at('17:00:54'),
        }),
        payment({
          id: 'p3',
          paymentNumber: 'PMT-3',
          direction: 'outgoing',
          amount: 500,
          createdAt: at('17:00:51'),
          postedAt: at('17:00:55'),
        }),
      ],
      allocations: [{ paymentId: 'p1', invoiceNumber: 'INV-1', amount: 25000 }],
    })

    const { entries } = buildStatementLines(src, WINDOW)

    expect(entries.map((e) => [e.reference, e.at])).toEqual([
      ['INV-1', '2026-11-10T17:00:52.000Z'],
      ['PMT-1', '2026-11-10T17:00:53.000Z'],
      ['PMT-2', '2026-11-10T17:00:54.000Z'],
      ['PMT-3', '2026-11-10T17:00:55.000Z'],
    ])
  })

  it('an old payment with no posting time is dated at its creation', () => {
    const src = source({
      payments: [
        payment({
          id: 'p1',
          paymentNumber: 'PMT-1',
          amount: 5000,
          createdAt: at('09:00'),
          postedAt: null,
        }),
      ],
    })

    const { entries } = buildStatementLines(src, WINDOW)

    expect(entries.map((e) => e.at)).toEqual(['2026-11-10T09:00:00.000Z'])
  })

  it('a payment drafted before the window and posted inside it is a line of the window', () => {
    const src = source({
      payments: [
        payment({
          id: 'p1',
          paymentNumber: 'PMT-1',
          amount: 5000,
          createdAt: at('09:00', '2026-11-05'),
          postedAt: at('09:00', '2026-11-10'),
        }),
      ],
    })

    const result = buildStatementLines(src, {
      from: new Date('2026-11-08T00:00:00.000Z'),
      to: new Date('2026-11-10T23:59:59.999Z'),
    })

    expect(result.opening).toBe(0)
    expect(shape(result.entries)).toEqual([['payment', 'PMT-1', -5000, -5000]])
  })

  it('lines at the same moment come out in a fixed order: the charge first, then what paid it', () => {
    const same = at('09:00')
    const src = source({
      invoices: [invoice({ id: 'i1', invoiceNumber: 'INV-1', amount: 5000, issuedAt: same })],
      payments: [payment({ id: 'p1', paymentNumber: 'PMT-1', amount: 5000, createdAt: same })],
      allocations: [{ paymentId: 'p1', invoiceNumber: 'INV-1', amount: 5000 }],
    })

    const forward = buildStatementLines(src, WINDOW)
    const backward = buildStatementLines(
      { ...src, payments: [...src.payments].reverse(), invoices: [...src.invoices].reverse() },
      WINDOW
    )

    expect(shape(forward.entries)).toEqual([
      ['charge', 'INV-1', 5000, 5000],
      ['payment', 'PMT-1', -5000, 0],
    ])
    expect(shape(backward.entries)).toEqual(shape(forward.entries))
  })
})
