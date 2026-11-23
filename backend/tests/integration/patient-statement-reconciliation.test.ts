/**
 * P2-21 — a patient's statement agrees with the books (Task 8.6 of the production walk's fix round).
 *
 * The invariant: for a window that ends now, and a patient with no written-off invoice,
 *
 *     closing balance  =  amount due  -  credit on account (the wallet)
 *
 * The old statement broke it for the walk's patient (GHS 980.00 of "credits" against GHS 600.00 of
 * charges, "No balance due"); the pure builder is pinned by unit/statement-lines.test.ts, and this file
 * replays the walk — and a harder one — through the REAL services against a real database: receive
 * payment, issue an invoice, post a draft payment, reverse a payment, refund a deposit, post a credit note
 * larger than the balance. Every test runs in `withRollback`: nothing is committed.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/patient-statement-reconciliation.test.ts
 */
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import { invoices, payments } from '../../src/db/schema'
import {
  loadPaymentMethodLabels,
  type PaymentMethod,
  paymentMethodLabel,
} from '../../src/lib/channel-accounts'
import { createDraftCreditNote, postCreditNote } from '../../src/lib/credit-note-service'
import { issueInvoice } from '../../src/lib/invoice-service'
import { getWalletBalance } from '../../src/lib/ledger-service'
import {
  createDraftPayment,
  postPayment,
  postRefund,
  recordLegacyPayment,
  reversePayment,
} from '../../src/lib/payment-service'
import { buildLedgerEntries } from '../../src/routes/patient-statements'
import {
  accountIdByCode,
  anyUserId,
  makeDraftInvoice,
  makePatient,
  uniqueDocNumber,
} from './_fixtures'
import { noDb, withRollback } from './_setup'

const DAY = 86_400_000

/** A window round "now": everything these tests make is made inside it. */
const around = () => ({ from: new Date(Date.now() - 2 * DAY), to: new Date(Date.now() + 2 * DAY) })

/** The walk's patient up to the point the statement was generated (before the top-up). */
async function replayTheWalk(tx: DB) {
  const userId = await anyUserId(tx)
  const patientId = await makePatient(tx)
  const revAcct = await accountIdByCode(tx, '4100')

  // 100.00 in cash, taken before any invoice exists: it stays as credit on account.
  const deposit = await recordLegacyPayment(
    tx,
    { patientId, amount: 10000, method: 'cash' },
    userId
  )

  // INV-3, 200.00; 120.00 in cash and 80.00 in Mobile Money in one split payment; the Mobile Money
  // part is reversed (a wrong number); 80.00 in cash makes up the difference.
  const filling = await makeDraftInvoice(tx, {
    patientId,
    userId,
    amount: 20000,
    revenueAccountId: revAcct,
  })
  await issueInvoice(tx, filling.invoiceId, userId)
  const split = await recordLegacyPayment(
    tx,
    {
      patientId,
      invoiceId: filling.invoiceId,
      sources: [
        { method: 'cash', amount: 12000 },
        // A method an administrator set up in Settings, not one of the closed canonical list.
        { method: 'mobile_money' as PaymentMethod, amount: 8000 },
      ],
    },
    userId
  )
  const mobileMoney = split.payments.find((p) => p.payment.method === 'mobile_money')
  if (!mobileMoney) throw new Error('the split should have a Mobile Money payment')
  await reversePayment(tx, mobileMoney.payment.id, { userId, reason: 'IT wrong number' })
  await recordLegacyPayment(
    tx,
    { patientId, invoiceId: filling.invoiceId, amount: 8000, method: 'cash' },
    userId
  )

  // INV-4, 400.00: 300.00 in cash and 100.00 of the patient's own credit.
  const crown = await makeDraftInvoice(tx, {
    patientId,
    userId,
    amount: 40000,
    revenueAccountId: revAcct,
  })
  await issueInvoice(tx, crown.invoiceId, userId)
  await recordLegacyPayment(
    tx,
    { patientId, invoiceId: crown.invoiceId, amount: 30000, method: 'cash' },
    userId
  )
  await recordLegacyPayment(
    tx,
    { patientId, invoiceId: crown.invoiceId, amount: 10000, method: 'wallet' },
    userId
  )

  return { userId, patientId, revAcct, deposit, filling, crown, mobileMoney: mobileMoney.payment }
}

describe.skipIf(noDb)('P2-21 — the statement reconciles with the books', () => {
  it('closing = amountDue − wallet; totals as the acceptance', async () => {
    await withRollback(async (tx) => {
      const { userId, patientId } = await replayTheWalk(tx)

      const before = await buildLedgerEntries(tx, patientId, around().from, around().to)

      // The acceptance: charges 600.00, received 680.00, reversed 80.00, closing 0.00, "No balance
      // due", credit on account 0.00 — not the 980.00 of "credits" the old PDF added up.
      expect(before.opening).toBe(0)
      expect(before.totals).toEqual({
        charges: 60000,
        received: 68000,
        reversed: 8000,
        refunds: 0,
        creditNotes: 0,
        adjustments: 0,
        closing: 0,
      })
      expect(before.amountDue).toBe(0)
      expect(before.creditOnAccount).toBe(0)
      const walletBefore = await getWalletBalance(tx, patientId)
      expect(before.totals.closing).toBe(before.amountDue - walletBefore)
      expect(before.entries.at(-1)?.balanceAfter).toBe(0)

      // One line per money movement: 2 invoices, 5 payments received, 1 reversal, and the patient's own
      // credit applied (a note). The wallet's mirror rows of those payments are not lines.
      const kinds = before.entries.map((e) => e.kind).sort()
      expect(kinds).toEqual(
        [
          'charge',
          'charge',
          'payment',
          'payment',
          'payment',
          'payment',
          'payment',
          'payment_reversed',
          'credit_applied',
        ].sort()
      )

      // A payment is printed after the invoice it pays. Its row is created when the transaction starts,
      // a moment before the invoice is issued (the check-in and the estimate confirm do both in one
      // transaction), so it is dated when it was posted.
      for (const charge of before.entries.filter((e) => e.kind === 'charge')) {
        const paying = before.entries.filter(
          (e) =>
            (e.kind === 'payment' || e.kind === 'credit_applied') &&
            e.description.includes(charge.reference as string)
        )
        expect(paying.length, `payments of ${charge.reference}`).toBeGreaterThan(0)
        for (const payment of paying) {
          expect(before.entries.indexOf(payment)).toBeGreaterThan(before.entries.indexOf(charge))
        }
      }

      // Words, not stored slugs; nothing typed by staff.
      const labels = await loadPaymentMethodLabels(tx)
      const mobileMoneyLabel = paymentMethodLabel(labels, 'mobile_money')
      expect(mobileMoneyLabel).not.toBe('mobile_money')
      const text = JSON.stringify(before.entries)
      expect(text).toContain(`${mobileMoneyLabel}, for INV-`)
      expect(text).not.toContain('mobile_money')
      expect(before.entries.find((e) => e.kind === 'credit_applied')?.description).toMatch(
        /^GHS 100\.00 of your credit applied to INV-/
      )
      // The label is the name Settings gives the method (an administrator may rename "Cash"), so it is
      // read from the lookup like the Mobile Money one above, not written out.
      const cashLabel = paymentMethodLabel(labels, 'cash')
      expect(
        before.entries.find((e) => e.description === `${cashLabel}, kept as credit on account`)
      ).toBeTruthy()
      // The invoices print the names of their lines.
      expect(before.entries.filter((e) => e.kind === 'charge').map((e) => e.description)).toEqual([
        'IT line',
        'IT line',
      ])

      // The 50.00 top-up (cash, kept as credit): received 730.00, closing -50.00, credit on account 50.00.
      await recordLegacyPayment(tx, { patientId, amount: 5000, method: 'cash' }, userId)
      const after = await buildLedgerEntries(tx, patientId, around().from, around().to)

      expect(after.totals).toEqual({
        charges: 60000,
        received: 73000,
        reversed: 8000,
        refunds: 0,
        creditNotes: 0,
        adjustments: 0,
        closing: -5000,
      })
      expect(after.creditOnAccount).toBe(5000)
      expect(after.amountDue).toBe(0)
      expect(after.totals.closing).toBe(after.amountDue - (await getWalletBalance(tx, patientId)))
    })
  })

  it('a credit note over the cap (the excess becomes wallet credit), a deposit refund and a reversal: closing = amountDue − wallet', async () => {
    // The credit-note line uses `cn.amount`, while the books credit AR with that amount PLUS its share
    // of the invoice's tax (credit-note-service.ts). The two are the same for the tax-exempt services a
    // dental clinic sells, which is what this invoice is, so the statement stays exact.
    await withRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const revAcct = await accountIdByCode(tx, '4100')

      // An invoice for 100.00, 60.00 of it paid: 40.00 still owed.
      const invoice = await makeDraftInvoice(tx, {
        patientId,
        userId,
        amount: 10000,
        revenueAccountId: revAcct,
      })
      await issueInvoice(tx, invoice.invoiceId, userId)
      await recordLegacyPayment(
        tx,
        { patientId, invoiceId: invoice.invoiceId, amount: 6000, method: 'cash' },
        userId
      )

      // A goodwill credit note for the whole 100.00: 40.00 settles what is owed and the other 60.00
      // is the patient's money back, which lands in the wallet.
      const note = await createDraftCreditNote(
        tx,
        { invoiceId: invoice.invoiceId, reason: 'goodwill', amount: 10000 },
        userId
      )
      await postCreditNote(tx, note.id, userId, { includeTaxReversal: false })
      expect(await getWalletBalance(tx, patientId)).toBe(6000)

      // 20.00 of that credit is refunded in cash.
      await postRefund(tx, { patientId, amount: 2000, method: 'cash' }, userId)
      expect(await getWalletBalance(tx, patientId)).toBe(4000)

      // A 30.00 deposit by card, then reversed: it comes and goes. (Card / POS is a method an
      // administrator set up: the statement names it as Settings does.)
      const deposit = await createDraftPayment(
        tx,
        { patientId, amount: 3000, method: 'card_pos' as PaymentMethod },
        userId
      )
      await postPayment(tx, deposit.payment.id, userId)
      await reversePayment(tx, deposit.payment.id, { userId, reason: 'IT entered twice' })
      expect(await getWalletBalance(tx, patientId)).toBe(4000)

      const statement = await buildLedgerEntries(tx, patientId, around().from, around().to)

      expect(statement.totals).toEqual({
        charges: 10000,
        received: 9000, // 60.00 on the invoice and the 30.00 deposit, gross
        reversed: 3000,
        refunds: 2000,
        creditNotes: 10000,
        adjustments: 0,
        closing: -4000,
      })
      const wallet = await getWalletBalance(tx, patientId)
      expect(wallet).toBe(4000)
      expect(statement.amountDue).toBe(0)
      expect(statement.creditOnAccount).toBe(4000)
      expect(statement.totals.closing).toBe(statement.amountDue - wallet)
      expect(statement.entries.at(-1)?.balanceAfter).toBe(statement.totals.closing)

      // The lines say what they are.
      const byKind = (kind: string) => statement.entries.filter((e) => e.kind === kind)
      expect(byKind('refund')).toHaveLength(1)
      expect(byKind('refund')[0]).toMatchObject({ type: 'Refund', effect: 2000 })
      expect(byKind('credit_note')).toHaveLength(1)
      expect(byKind('credit_note')[0]).toMatchObject({
        type: 'Credit note',
        effect: -10000,
        description: `Credit against ${invoice.invoiceNumber}`,
      })
      expect(byKind('payment_reversed')).toHaveLength(1)
      // The name Settings gives the method, not the slug and not the slug in title case.
      const labels = await loadPaymentMethodLabels(tx)
      expect(labels.get('card_pos'), 'the card_pos method is set up in Settings').toBeTruthy()
      const cardLabel = paymentMethodLabel(labels, 'card_pos')
      expect(byKind('payment_reversed')[0].description).toBe(cardLabel)
      expect(statement.entries.map((e) => e.description)).toContain(
        `${cardLabel}, kept as credit on account`
      )
      expect(JSON.stringify(statement.entries)).not.toContain('card_pos')
      // One line per movement: the invoice, two payments, the reversal of one, the credit note and the
      // refund. None of the wallet's mirror rows (the excess of the credit note, the refund, the
      // reversal's debit) is a line of its own.
      expect(statement.entries).toHaveLength(6)
    })
  })

  it('a window that ends before today still has the right opening and closing balance', async () => {
    await withRollback(async (tx) => {
      const { patientId, deposit, filling } = await replayTheWalk(tx)

      // Move the first two events — the deposit and the issue of INV-3 — to three days ago; everything
      // else happened today.
      const threeDaysAgo = new Date(Date.now() - 3 * DAY)
      await tx
        .update(payments)
        // A payment is dated when it was posted, so both moments go back.
        .set({ createdAt: threeDaysAgo, postedAt: threeDaysAgo })
        .where(eq(payments.id, deposit.payments[0].payment.id))
      await tx
        .update(invoices)
        .set({ issuedAt: new Date(threeDaysAgo.getTime() + 60_000) })
        .where(eq(invoices.id, filling.invoiceId))

      // A statement for the days before today: the deposit and the invoice, and where it ended.
      const past = await buildLedgerEntries(
        tx,
        patientId,
        new Date(Date.now() - 5 * DAY),
        new Date(Date.now() - 1 * DAY)
      )
      expect(past.opening).toBe(0)
      expect(past.entries.map((e) => [e.kind, e.effect])).toEqual([
        ['payment', -10000],
        ['charge', 20000],
      ])
      expect(past.totals).toMatchObject({ charges: 20000, received: 10000, closing: 10000 })

      // A statement for today starts from there, and ends where the books end.
      const today = await buildLedgerEntries(
        tx,
        patientId,
        new Date(Date.now() - 1 * DAY),
        new Date(Date.now() + DAY)
      )
      expect(today.opening).toBe(10000)
      expect(today.totals.closing).toBe(today.amountDue - (await getWalletBalance(tx, patientId)))
      expect(today.totals.closing).toBe(0)
      // The running balance goes on from the opening balance, not from zero.
      expect(today.entries[0].balanceAfter).toBe(today.opening + today.entries[0].effect)

      // What is owed now does not depend on the window.
      expect(past.amountDue).toBe(today.amountDue)
      expect(past.creditOnAccount).toBe(today.creditOnAccount)
    })
  })

  // An invoice from before invoice lines existed (a legacy import) kept the names of what it billed in the
  // deprecated `treatments` list. The statement reads that as the last resort, and otherwise says the
  // invoice's number: never the invoice's description, which has held the doctor's note on the estimate.
  it('an old invoice with no lines is described by the treatments it kept, else by its number', async () => {
    await withRollback(async (tx) => {
      const patientId = await makePatient(tx)
      const base = {
        patientId,
        type: 'one_time',
        status: 'issued',
        description: 'Anxious patient, offer sedation',
      }
      const hour = 60 * 60 * 1000
      const [named, bare] = await tx
        .insert(invoices)
        .values([
          {
            ...base,
            invoiceNumber: uniqueDocNumber('INV'),
            amount: 15000,
            subtotal: 15000,
            total: 15000,
            balance: 15000,
            issuedAt: new Date(Date.now() - 2 * hour),
            treatments: [
              { treatmentId: 't1', name: 'Scaling and polishing', amount: 10000 },
              { treatmentId: 't2', name: 'Fluoride', amount: 5000 },
            ],
          },
          {
            ...base,
            invoiceNumber: uniqueDocNumber('INV'),
            amount: 2000,
            subtotal: 2000,
            total: 2000,
            balance: 2000,
            issuedAt: new Date(Date.now() - hour),
            treatments: [],
          },
        ])
        .returning({ invoiceNumber: invoices.invoiceNumber })

      const statement = await buildLedgerEntries(tx, patientId, around().from, around().to)

      expect(statement.entries.map((e) => [e.reference, e.description])).toEqual([
        [named.invoiceNumber, 'Scaling and polishing, Fluoride'],
        [bare.invoiceNumber, `Invoice ${bare.invoiceNumber}`],
      ])
      expect(JSON.stringify(statement)).not.toContain('Anxious patient')
      expect(statement.totals).toMatchObject({ charges: 17000, closing: 17000 })
      expect(statement.amountDue).toBe(17000)
    })
  })
})
